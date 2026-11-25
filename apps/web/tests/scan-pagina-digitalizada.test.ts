import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

import type { MathRecognitionProvider } from "@shared/ports/math-recognition";

import { createMathPass } from "@modules/scan/application/math-recognition";
import { BlankRegionError, isBlankRegion, type OpenedPdf } from "@modules/scan/application/pdf-document";
import type { ScanRun, ScanItemChanges } from "@modules/scan/application/scan-store";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * A página digitalizada — uma imagem JPEG com perfil ICC, como a da *Aritmética* de Baldor — no
 * pdf.js do servidor.
 *
 * O defeito: o pdf.js carregava o `@napi-rs/canvas` da pasta dele (1.0.5) e o app usava o 1.0.9; o
 * `drawImage` de um canvas de um módulo nativo no contexto do outro não desenha nada e não avisa, e
 * a página saía toda em branco. Página vetorial não desenha imagem, e por isso passava. Estes
 * testes fabricam a página digitalizada em vez de depender de um livro no disco.
 */

const W = 400;
const H = 560;
/** O papel de um livro digitalizado não é branco. */
const PAPER = 246;
/** As barras de "texto": caixas escuras, em pontos (a página tem o tamanho da imagem, 1 px = 1 pt). */
const BARS = [
  { x: 40, y: 60, w: 260, h: 14 },
  { x: 40, y: 100, w: 300, h: 14 },
  { x: 40, y: 140, w: 180, h: 14 },
];

async function jpegOf(bars: readonly (typeof BARS)[number][]): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = `rgb(${PAPER},${PAPER},${PAPER - 3})`;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#101010";
  for (const bar of bars) ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
  return new Uint8Array(await canvas.encode("jpeg", 92));
}

/** Um PDF de uma página: só a imagem JPEG, com o espaço de cor declarado por perfil ICC. */
async function scannedPdf(jpeg: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(jpeg);
  await image.embed();

  const icc = doc.context.register(
    PDFRawStream.of(doc.context.obj({ N: 3, Alternate: PDFName.of("DeviceRGB") }), new Uint8Array(readFileSync("tests/fixtures/scan/srgb.icc"))),
  );
  const imageStream = doc.context.lookup(image.ref) as PDFRawStream;
  imageStream.dict.set(PDFName.of("ColorSpace"), doc.context.obj([PDFName.of("ICCBased"), icc]));

  doc.addPage([W, H]).drawImage(image, { x: 0, y: 0, width: W, height: H });
  return await doc.save({ useObjectStreams: false });
}

async function decode(png: Uint8Array) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(Buffer.from(png));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data };
}

const luminanceAt = (img: { width: number; data: Uint8ClampedArray }, x: number, y: number) => img.data[(Math.floor(y) * img.width + Math.floor(x)) * 4]!;

describe("a página digitalizada no pdf.js do servidor", () => {
  it("o PDF de teste é mesmo imagem com perfil ICC (e não vetor)", async () => {
    const bytes = await scannedPdf(await jpegOf(BARS));
    const text = Buffer.from(bytes).toString("latin1");
    expect(text).toContain("/ICCBased");
    expect(text).toContain("/DCTDecode");
  });

  it("o recorte da página inteira não sai em branco e é a imagem do livro", async () => {
    const jpeg = await jpegOf(BARS);
    const pdf = await new PdfjsDocumentReader().open(await scannedPdf(jpeg));

    const png = await pdf.renderRegion(1, { x: 0, y: 0, width: 1, height: 1 }, 72);
    const out = await decode(png);
    expect([out.width, out.height]).toEqual([W, H]);

    // O papel segue cinza (não virou o branco do fundo do canvas) e as barras seguem escuras.
    expect(luminanceAt(out, 5, 5)).toBeLessThan(252);
    expect(luminanceAt(out, 5, 5)).toBeGreaterThan(235);
    for (const bar of BARS) expect(luminanceAt(out, bar.x + bar.w / 2, bar.y + bar.h / 2)).toBeLessThan(60);

    // Igual ao esperado: a mesma imagem decodificada, pixel a pixel, a menos de arredondamento de cor.
    const { loadImage, createCanvas } = await import("@napi-rs/canvas");
    const source = await loadImage(Buffer.from(jpeg));
    const canvas = createCanvas(W, H);
    canvas.getContext("2d").drawImage(source, 0, 0);
    const expected = canvas.getContext("2d").getImageData(0, 0, W, H).data;
    let diff = 0;
    for (let i = 0; i < expected.length; i += 4) diff += Math.abs(expected[i]! - out.data[i]!);
    expect(diff / (expected.length / 4)).toBeLessThan(4);

    await pdf.close();
  });

  it("um trecho em outra resolução traz o conteúdo do lugar certo", async () => {
    const pdf = await new PdfjsDocumentReader().open(await scannedPdf(await jpegOf(BARS)));

    // A segunda barra, com folga, a 144 dpi (o dobro do ponto).
    const bar = BARS[1]!;
    const box = { x: (bar.x - 10) / W, y: (bar.y - 10) / H, width: (bar.w + 20) / W, height: (bar.h + 20) / H };
    const out = await decode(await pdf.renderRegion(1, box, 144));

    expect(out.width).toBeGreaterThan((bar.w + 20) * 1.9);
    expect(luminanceAt(out, out.width / 2, out.height / 2)).toBeLessThan(60);
    expect(luminanceAt(out, 2, 2)).toBeGreaterThan(235);

    await pdf.close();
  });

  it("vários recortes da mesma página saem da página já renderizada, idênticos ao recorte direto", async () => {
    // Desempenho: a página digitalizada é uma imagem enorme e o pdf.js a redesenha a cada recorte.
    // Do segundo pedido em diante a página é renderizada uma vez e só recortada (o cache por página);
    // o que a visão recebe não pode mudar, nem nas máscaras.
    const bytes = await scannedPdf(await jpegOf(BARS));
    const cached = await new PdfjsDocumentReader().open(bytes);
    const boxes = BARS.map((bar) => ({ x: (bar.x - 10) / W, y: (bar.y - 10) / H, width: (bar.w + 20) / W, height: (bar.h + 20) / H }));
    const masks = [{ x: 0.1, y: 0.1, width: 0.05, height: 0.05 }];

    for (const [index, box] of boxes.entries()) {
      const fresh = await new PdfjsDocumentReader().open(bytes);
      const direct = await fresh.renderRegion(1, box, 144, masks);
      await fresh.close();
      const viaCache = await cached.renderRegion(1, box, 144, masks);
      expect(Buffer.from(viaCache).equals(Buffer.from(direct)), `recorte ${index + 1}`).toBe(true);
    }

    // Outra resolução é outra página renderizada, não um recorte da anterior.
    const other = await decode(await cached.renderRegion(1, boxes[0]!, 72));
    expect(other.width).toBeLessThan((BARS[0]!.w + 20) * 1.1);

    await cached.close();
  });

  it("o recorte em branco também é recusado quando sai da página renderizada", async () => {
    const pdf = await new PdfjsDocumentReader().open(await scannedPdf(await jpegOf([])));
    const box = { x: 0.1, y: 0.1, width: 0.5, height: 0.2 };
    await expect(pdf.renderRegion(1, box, 72)).rejects.toBeInstanceOf(BlankRegionError);
    await expect(pdf.renderRegion(1, box, 72)).rejects.toBeInstanceOf(BlankRegionError);
    await expect(pdf.renderRegion(1, { ...box, y: 0.5 }, 72)).rejects.toBeInstanceOf(BlankRegionError);
    await pdf.close();
  });

  it("o recorte em branco de uma região que devia ter conteúdo não sai: BlankRegionError", async () => {
    // Página digitalizada sem tinta nenhuma: a renderização "funciona" e devolve papel.
    const pdf = await new PdfjsDocumentReader().open(await scannedPdf(await jpegOf([])));
    await expect(pdf.renderRegion(1, { x: 0.1, y: 0.1, width: 0.5, height: 0.2 }, 72)).rejects.toBeInstanceOf(BlankRegionError);
    await pdf.close();
  });

  it("a passada de reconhecimento não chama a IA com recorte em branco: vira aviso do item", async () => {
    const recognize = vi.fn();
    const recognizer: MathRecognitionProvider = { id: "fake-vision", recognize };
    const region = { pageNumber: 1, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } };
    const item = {
      id: "i",
      key: "K",
      kind: "CONTENT",
      originalLabel: "Ejercicio 161",
      pageNumber: 1,
      title: null,
      regions: [region],
      text: "texto",
      needsMath: true,
      metadata: {},
      reviewState: "NEEDS_REVIEW",
      mathResult: null,
    } as unknown as ScanItem;
    const pdf = {
      readPage: async (pageNumber: number) => ({ pageNumber, width: 400, height: 560, spans: [], graphics: [] }),
      renderRegion: async (pageNumber: number, box: typeof region.box) => {
        throw new BlankRegionError(pageNumber, box);
      },
    } as unknown as OpenedPdf;
    const saved: ScanItemChanges[] = [];

    const result = await createMathPass(recognizer, "m").run({
      run: { id: "r", profileId: "book-v1" } as ScanRun,
      items: [item],
      pdf,
      policy: "always",
      save: async (changes) => {
        saved.push(changes);
      },
      cancelled: async () => false,
    });

    expect(recognize).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    expect(result.calls).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("Ejercicio 161");
    expect(result.warnings[0]).toContain("em branco");
  });
});

describe("isBlankRegion", () => {
  const rgba = (pixels: number, value: number) => {
    const data = new Uint8ClampedArray(pixels * 4);
    for (let i = 0; i < pixels; i++) data.set([value, value, value, 255], i * 4);
    return data;
  };

  it("papel branco ou cinza claro é branco; transparente também", () => {
    expect(isBlankRegion(rgba(10_000, 255))).toBe(true);
    expect(isBlankRegion(rgba(10_000, 246))).toBe(true);
    expect(isBlankRegion(new Uint8ClampedArray(40_000))).toBe(true);
    expect(isBlankRegion(new Uint8ClampedArray(0))).toBe(true);
  });

  it("um traço fino basta para não ser branco", () => {
    const data = rgba(10_000, 255);
    for (let x = 0; x < 100; x++) data.set([0, 0, 0, 255], x * 4);
    expect(isBlankRegion(data)).toBe(false);
  });

  it("a poeira do scanner não conta como conteúdo", () => {
    const data = rgba(100_000, 250);
    data.set([0, 0, 0, 255], 40);
    expect(isBlankRegion(data)).toBe(true);
  });
});

/*
  Contra o livro de verdade: só onde o arquivo existe (é um acervo de 158 MB que não está no repositório).
  A p. 300 é a do "Ejercicio 161".
*/
const BALDOR_PDF = process.env["BALDOR_OCR_PDF"] ?? "data/storage/430b946f-f30a-4814-a02e-e3efc8f3d605/9b/9b57f68a109054e16dae3dc4c7465e9cc6b21712f28929c339674615d0af384d.pdf";

describe.skipIf(!existsSync(BALDOR_PDF))("a Aritmética de Baldor, de verdade", () => {
  it("a p. 300 sai com a tinta do livro, e não em branco", async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(BALDOR_PDF)));
    const png = await pdf.renderRegion(300, { x: 0, y: 0, width: 1, height: 1 }, 50);
    const out = await decode(png);

    let ink = 0;
    for (let i = 0; i < out.data.length; i += 4) if (out.data[i]! < 128) ink++;
    expect(ink / (out.data.length / 4)).toBeGreaterThan(0.02);
    await pdf.close();
  });
});
