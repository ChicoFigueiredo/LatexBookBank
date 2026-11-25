import "server-only";

import { PDFDocument } from "pdf-lib";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { StorageProvider } from "@/shared/ports";
import { asStorageKey, type AiImage, type AiProvider } from "@/shared/ports";
import type { FigureMatcher, FigureMatchRequest } from "@modules/questions/application/match-subquestion-figures";
import { figureHashOf, pairingSchema, parsePairing, type FigurePairing } from "@modules/questions/domain/subquestion-figure-pairing";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";

import { PdfjsDocumentReader } from "./pdfjs-document-reader";

/**
 * Mora no scan, como o `VisionStructureClassifier`, porque recorta o PDF com o leitor do scan.
 *
 * O emparelhador de figuras por modelo de visão: mostra a página da questão **com cada figura
 * numerada** (uma caixa vermelha e o número no canto, desenhadas por cima do recorte) e pergunta
 * qual é de qual letra, em JSON estrito. Numerar por cima é o que dá ao modelo um jeito de dizer
 * "a figura 2" sem ter de descrever o desenho. Onde cada figura está vem das âncoras `ILLUSTRATION`
 * do nó (ADR 0003), achadas pelo começo do hash que o nome do arquivo carrega.
 *
 * O prompt diz o que se quer (emparelhar) e o que não se quer (transcrever): a IA nunca escreve
 * texto da questão.
 */

const DPI = 120;
/** Margem em volta do que se mostra, na página normalizada: pega o rótulo que fica junto da figura. */
const PAD = 0.01;
const MAX_PAGES = 3;

export interface MatcherSnapshot {
  readonly nodeId: string;
  readonly part: string;
  readonly images: readonly AiImage[];
  readonly prompt: string;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Onde algo está numa página do livro. */
interface Placed {
  readonly sourceAssetId: string;
  readonly pageNumber: number;
  readonly box: Box;
}

const union = (boxes: readonly Box[]): Box => {
  const x0 = Math.min(...boxes.map((box) => box.x));
  const y0 = Math.min(...boxes.map((box) => box.y));
  const x1 = Math.max(...boxes.map((box) => box.x + box.width));
  const y1 = Math.max(...boxes.map((box) => box.y + box.height));
  const x = Math.max(0, x0 - PAD);
  const y = Math.max(0, y0 - PAD);
  return { x, y, width: Math.min(1, x1 + PAD) - x, height: Math.min(1, y1 + PAD) - y };
};

export function figurePrompt(letters: readonly string[], figures: number, pages: number): string {
  const sorted = [...letters].sort();
  return (
    `${pages > 1 ? "Estas imagens são recortes" : "Esta imagem é o recorte"} de uma questão de um livro de matemática. ` +
    `Há ${figures} figuras, cada uma dentro de uma caixa vermelha com um número de 1 a ${figures}. ` +
    `O texto da questão tem os rótulos ${sorted.map((letter) => `${letter})`).join(", ")}, e cada rótulo ` +
    "está impresso junto de uma das figuras (ao lado, em cima ou embaixo dela). " +
    "Diga qual figura numerada é a de cada rótulo. Cada rótulo tem exatamente uma figura, e cada figura " +
    "é de um rótulo só. NÃO transcreva nem copie nenhum texto da imagem.\n\n" +
    "Responda só com JSON: {\"pares\": [{\"letra\": \"a\", \"figura\": 2}, …] com um par por rótulo, " +
    "\"confianca\": de 0 a 1}."
  );
}

export class VisionFigureMatcher implements FigureMatcher {
  private readonly pdfs = new Map<string, Promise<OpenedPdf>>();
  private readonly books = new Map<string, Promise<PDFDocument>>();

  constructor(
    private readonly provider: AiProvider,
    private readonly model: string,
    private readonly storage: StorageProvider,
    private readonly options: { readonly signal?: AbortSignal; readonly onSnapshot?: (snapshot: MatcherSnapshot) => void } = {},
  ) {}

  async match(request: FigureMatchRequest): Promise<FigurePairing | null> {
    const images = await this.imagesOf(request);
    const prompt = figurePrompt(request.layout.letters, request.layout.figures.length, images.length);
    this.options.onSnapshot?.({ nodeId: request.nodeId, part: request.part, images, prompt });

    const result = await this.provider.run({
      model: this.model,
      messages: [{ role: "user", content: prompt, images }],
      temperature: 0,
      maxTokens: 400,
      jsonSchema: { name: "pares_letra_figura", schema: pairingSchema(request.layout) },
      ...(this.options.signal ? { signal: this.options.signal } : {}),
    });
    return parsePairing(result.text, request.layout);
  }

  /** O recorte de cada página da questão, com as figuras numeradas por cima. */
  private async imagesOf(request: FigureMatchRequest): Promise<AiImage[]> {
    const roles = request.part === "statement" ? ["PRIMARY", "CONTINUATION"] : ["ANSWER"];
    const node = await prisma.documentNode.findUniqueOrThrow({
      where: { id: request.nodeId },
      select: { publicationId: true, questionId: true },
    });
    const rows = await prisma.documentNodeAnchor.findMany({
      where: { documentNodeId: request.nodeId, role: { in: [...roles, "ILLUSTRATION"] } },
      orderBy: { sortOrder: "asc" },
      select: {
        role: true,
        sourceAnchor: {
          select: {
            sourceAssetId: true,
            pageNumber: true,
            xNormalized: true,
            yNormalized: true,
            widthNormalized: true,
            heightNormalized: true,
            cropAsset: { select: { sha256: true } },
          },
        },
      },
    });

    const placeOf = (anchor: (typeof rows)[number]["sourceAnchor"]): Placed => ({
      sourceAssetId: anchor.sourceAssetId,
      pageNumber: anchor.pageNumber,
      box: { x: anchor.xNormalized, y: anchor.yNormalized, width: anchor.widthNormalized, height: anchor.heightNormalized },
    });
    const regions = rows.filter((row) => roles.includes(row.role)).map((row) => placeOf(row.sourceAnchor));
    if (regions.length === 0) throw new Error("o nó não tem âncora da parte para recortar");

    // Cada figura do texto, pela posição, no lugar da página onde ela está.
    const figures: { readonly number: number; readonly place: Placed }[] = [];
    const lost: number[] = [];
    for (const [index, file] of request.files.entries()) {
      const hash = file === null ? null : figureHashOf(file);
      const matches = hash === null ? [] : rows.filter((row) => row.role === "ILLUSTRATION" && row.sourceAnchor.cropAsset?.sha256.startsWith(hash) === true);
      // A mesma figura em dois lugares (cópias da questão): a que está numa página do recorte.
      const found = matches.find((row) => regions.some((region) => region.pageNumber === row.sourceAnchor.pageNumber)) ?? matches[0];
      const place = found !== undefined ? placeOf(found.sourceAnchor) : file === null || hash === null ? null : await this.locateByCrop(node.publicationId, file, hash, regions);
      if (place === null) lost.push(index + 1);
      else figures.push({ number: index + 1, place });
    }
    if (lost.length > 0) throw new Error(`figura(s) ${lost.join(", ")} sem lugar na página`);

    const pages = [...new Set([...regions, ...figures.map((figure) => figure.place)].map((place) => place.pageNumber))].sort((a, b) => a - b);
    if (pages.length > MAX_PAGES) throw new Error(`o recorte passa de ${MAX_PAGES} páginas`);

    const out: AiImage[] = [];
    for (const pageNumber of pages) {
      const here = figures.filter((figure) => figure.place.pageNumber === pageNumber);
      const onPage = [...regions, ...here.map((figure) => figure.place)].filter((place) => place.pageNumber === pageNumber);
      const view = union(onPage.map((place) => place.box));
      const sourceAssetId = onPage[0]?.sourceAssetId ?? "";
      const pdf = await this.open(sourceAssetId);
      const plain = await pdf.renderRegion(pageNumber, view, DPI);
      out.push({ mimeType: "image/png", data: await numbered(plain, view, here.map((figure) => ({ number: figure.number, box: figure.place.box }))) });
    }
    return out;
  }

  /**
   * A figura da resposta não tem âncora no nó, só o arquivo do recorte. O recorte vetorial guarda a
   * caixa que tirou da página (`MediaBox`, em pontos, de baixo para cima), e a conta de volta é a
   * inversa da do recorte: a referência é a `CropBox` da página do livro.
   */
  private async locateByCrop(publicationId: string, file: string, hash: string, regions: readonly Placed[]): Promise<Placed | null> {
    const pageNumber = Number(/^figura-p(\d+)-/.exec(file)?.[1]);
    if (!Number.isInteger(pageNumber)) return null;
    const source = regions.find((region) => region.pageNumber === pageNumber)?.sourceAssetId;
    if (source === undefined) return null;

    const asset = await prisma.asset.findFirst({
      where: { publicationId, kind: "CROP", mimeType: "application/pdf", sha256: { startsWith: hash } },
      select: { storageKey: true },
    });
    if (asset === null) return null;

    const crop = await PDFDocument.load((await this.storage.get(asStorageKey(asset.storageKey))).content, { updateMetadata: false });
    const figureBox = crop.getPage(0).getMediaBox();
    const book = await this.book(source);
    const page = book.getPage(pageNumber - 1);
    if (((page.getRotation().angle % 360) + 360) % 360 !== 0) return null;
    const cropBox = page.getCropBox();

    return {
      sourceAssetId: source,
      pageNumber,
      box: {
        x: (figureBox.x - cropBox.x) / cropBox.width,
        y: 1 - (figureBox.y + figureBox.height - cropBox.y) / cropBox.height,
        width: figureBox.width / cropBox.width,
        height: figureBox.height / cropBox.height,
      },
    };
  }

  private book(assetId: string): Promise<PDFDocument> {
    let opened = this.books.get(assetId);
    if (opened === undefined) {
      opened = (async () => {
        const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true } });
        return PDFDocument.load((await this.storage.get(asStorageKey(asset.storageKey))).content, { updateMetadata: false });
      })();
      this.books.set(assetId, opened);
    }
    return opened;
  }

  private open(assetId: string): Promise<OpenedPdf> {
    let opened = this.pdfs.get(assetId);
    if (opened === undefined) {
      opened = (async () => {
        const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true } });
        const { content } = await this.storage.get(asStorageKey(asset.storageKey));
        return new PdfjsDocumentReader().open(content);
      })();
      this.pdfs.set(assetId, opened);
    }
    return opened;
  }

  async close(): Promise<void> {
    for (const opened of this.pdfs.values()) await (await opened).close();
    this.pdfs.clear();
    this.books.clear();
  }
}

/** O recorte com uma caixa vermelha e o número de cada figura, no canto de cima à esquerda. */
async function numbered(png: Uint8Array, view: Box, marks: readonly { readonly number: number; readonly box: Box }[]): Promise<Uint8Array> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(Buffer.from(png));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);

  const badge = Math.max(22, Math.round(image.height / 14));
  context.lineWidth = 3;
  context.strokeStyle = "#e00000";
  context.font = `bold ${Math.round(badge * 0.8)}px sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (const { number, box } of marks) {
    const x = ((box.x - view.x) / view.width) * image.width;
    const y = ((box.y - view.y) / view.height) * image.height;
    context.strokeRect(x, y, (box.width / view.width) * image.width, (box.height / view.height) * image.height);
    context.fillStyle = "#e00000";
    context.fillRect(x, y, badge, badge);
    context.fillStyle = "#ffffff";
    context.fillText(String(number), x + badge / 2, y + badge / 2 + 1);
  }
  return new Uint8Array(await canvas.encode("png"));
}
