import "server-only";

import path from "node:path";

import type { NormalizedBox } from "@/shared/geometry/normalized-box";
import { BlankRegionError, isBlankRegion, type OpenedPdf, type PdfDocumentOpener } from "@modules/scan/application/pdf-document";
import { glyphNameChar } from "@modules/scan/domain/page";
import { insertLost, lostGlyphs, splitMixedSizes } from "./pdfjs-lost-glyphs";
import type { Graphic, PagePixels, RawPage, RawSpan } from "@modules/scan/domain/page";
import type * as NapiCanvas from "@napi-rs/canvas";
import type * as PdfJsModule from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * O PDF lido no servidor, com o mesmo pdf.js que a tela usa (D49).
 *
 * Três coisas saem daqui, e nenhuma exige rasterizar a página (§23 do prompt 03): os trechos de
 * texto com fonte e posição, as imagens e os desenhos vetoriais — estes dois pela lista de
 * operadores, acompanhando a matriz de transformação corrente. Rasterizar só acontece quando
 * alguém pede um trecho em PNG, para reconhecer ou recortar.
 */

type PdfJs = typeof PdfJsModule;

/** Quanto esperar o pdf.js entregar a imagem da página antes de desistir dela e renderizar. */
const IMAGE_OBJECT_WAIT_MS = 8_000;

const GLYPH_NAME = /^(HS?)(\d{3,6})$/;

let pdfjsPromise: Promise<PdfJs> | null = null;

/**
 * O canvas nativo entra **antes** do pdf.js: o renderizador procura `Path2D`, `DOMMatrix` e
 * `ImageData` no escopo global, e no Node eles só existem se alguém os puser lá. Sem isso, a
 * leitura funciona e o primeiro recorte falha com um erro de tipo que não cita o canvas.
 */
async function load(): Promise<PdfJs> {
  const canvas = await import("@napi-rs/canvas");
  const scope = globalThis as Record<string, unknown>;
  scope["Path2D"] ??= canvas.Path2D;
  scope["DOMMatrix"] ??= canvas.DOMMatrix;
  scope["ImageData"] ??= canvas.ImageData;

  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

const loadPdfJs = (): Promise<PdfJs> => (pdfjsPromise ??= load());

/** Opções de `getDocument` que valem para toda leitura no servidor. */
async function nodeOptions() {
  const canvas = await import("@napi-rs/canvas");
  return { ...assetDirs(), CanvasFactory: createCanvasFactory(canvas) };
}

/**
 * As pastas de fontes padrão, CMaps, perfis ICC e decodificadores WASM, resolvidas a partir do
 * pacote — nunca caminho literal. No Node o pdf.js só as acha se alguém disser onde estão.
 *
 * O `createRequire` vem por `process.getBuiltinModule`, e não por `import`, de propósito: o
 * bundler do `next build` reconhece `createRequire(import.meta.url).resolve("…")` e troca a
 * chamada pelo NÚMERO do módulo no pacote (`dirname(716229)`), e a varredura falhava na release de
 * produção com "The \"path\" argument must be of type string. Received type number". No `next dev`
 * a chamada ficava de verdade, e por isso o defeito só aparecia em produção. Por este caminho o
 * bundler não reconhece o `require`, e a resolução acontece em tempo de execução, nos dois.
 */
function assetDirs(): { standardFontDataUrl: string; cMapUrl: string; iccUrl: string; wasmUrl: string } {
  const { createRequire } = process.getBuiltinModule("node:module");
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const dir = (name: string) => `${path.join(root, name)}${path.sep}`;

  return {
    standardFontDataUrl: dir("standard_fonts"),
    cMapUrl: dir("cmaps"),
    iccUrl: dir("iccs"),
    wasmUrl: dir("wasm"),
  };
}

/**
 * A fábrica de canvas do pdf.js, com o **mesmo** `@napi-rs/canvas` do app.
 *
 * Sem ela o pdf.js carrega o canvas por conta própria, a partir da pasta dele — e o gerenciador de
 * pacotes pode instalar ali outra versão (aqui: a 1.0.5, enquanto o app usa a 1.0.9). São dois
 * módulos nativos distintos: a imagem do JPEG é decodificada num canvas de um, a página é um canvas
 * do outro, e `drawImage` de um canvas "estrangeiro" **não desenha nada e não avisa**. O resultado
 * é a página digitalizada — uma imagem só — saindo toda em branco, e a visão recebendo um recorte
 * vazio. Página vetorial não tem imagem para desenhar, e por isso nunca mostrou o defeito.
 */
function createCanvasFactory(canvas: typeof NapiCanvas) {
  return class AppCanvasFactory {
    create(width: number, height: number) {
      if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
      const surface = canvas.createCanvas(width, height);
      return { canvas: surface, context: surface.getContext("2d") };
    }

    reset({ canvas: surface }: { canvas: { width: number; height: number } | null }, width: number, height: number) {
      if (!surface) throw new Error("Canvas is not specified");
      if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
      surface.width = width;
      surface.height = height;
    }

    destroy(entry: { canvas: { width: number; height: number } | null; context: unknown }) {
      if (!entry.canvas) throw new Error("Canvas is not specified");
      entry.canvas.width = entry.canvas.height = 0;
      entry.canvas = null;
      entry.context = null;
    }
  };
}

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m1: readonly number[], m2: readonly number[]): Matrix {
  const [a1 = 1, b1 = 0, c1 = 0, d1 = 1, e1 = 0, f1 = 0] = m1;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function applyToBox(m: Matrix, x0: number, y0: number, x1: number, y1: number) {
  const points = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([x = 0, y = 0]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const);

  return {
    x0: Math.min(...points.map((p) => p[0])),
    y0: Math.min(...points.map((p) => p[1])),
    x1: Math.max(...points.map((p) => p[0])),
    y1: Math.max(...points.map((p) => p[1])),
  };
}

/** Desenho maior que isto é moldura ou fundo de página, não conteúdo (TRI: 60%). */
const MAX_DRAWING_AREA = 0.6;
/** O traço que ainda é parte de uma equação (barra, raiz, chave, círculo), e não de uma figura. */
const MAX_PIECE_WIDTH = 140;
const MAX_PIECE_HEIGHT = 90;
const MAX_PIECES = 1500;
/** A página renderizada que vale guardar: 40 megapixels (160 MB de RGBA); acima disso o recorte é direto. */
const MAX_CACHED_PAGE_PIXELS = 40_000_000;
/** Distância, em pontos, para juntar traços vizinhos num desenho só. */
const DRAWING_MERGE_GAP = 2;

function mergeDrawings(drawings: Graphic[]): Graphic[] {
  const merged: Graphic[] = [];

  for (const drawing of drawings.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    let target = drawing;
    for (let i = merged.length - 1; i >= 0; i--) {
      const other = merged[i];
      if (!other) continue;
      const touches =
        other.x0 <= target.x1 + DRAWING_MERGE_GAP &&
        target.x0 <= other.x1 + DRAWING_MERGE_GAP &&
        other.y0 <= target.y1 + DRAWING_MERGE_GAP &&
        target.y0 <= other.y1 + DRAWING_MERGE_GAP;
      if (!touches) continue;
      target = {
        kind: "drawing",
        x0: Math.min(other.x0, target.x0),
        y0: Math.min(other.y0, target.y0),
        x1: Math.max(other.x1, target.x1),
        y1: Math.max(other.y1, target.y1),
      };
      merged.splice(i, 1);
    }
    merged.push(target);
  }

  return merged;
}

/**
 * Troca o caractere que o pdf.js deu pelo nome do glifo, quando o nome não tem Unicode.
 *
 * A MathematicalPi do *Cálculo* de Stewart (Cengage, Acrobat Distiller) renumera os glifos **a cada
 * objeto de fonte**: o código 3 é "=" num objeto, "+" noutro e "−" num terceiro, e a `/Differences` de
 * cada objeto diz qual. O pdf.js não acha Unicode para `H11005` e devolve o próprio código ("\u0003"),
 * e o código sozinho não diz o símbolo. O nome diz — e o nome de um glifo `H<n>` vira o caractere
 * `glyphNameChar(n)`, que vale em qualquer objeto de fonte. Só o glifo sem Unicode é trocado.
 */
export function withGlyphNames(text: string, table: readonly (string | undefined)[] | null): string {
  if (table === null) return text;
  let out = "";
  for (const char of text) {
    const name = table[char.codePointAt(0) ?? -1];
    const named = typeof name === "string" ? GLYPH_NAME.exec(name) : null;
    out += named ? glyphNameChar(named[1] === "HS", Number(named[2])) : char;
  }
  return out;
}

export class PdfjsDocumentReader implements PdfDocumentOpener {
  async open(bytes: Uint8Array): Promise<OpenedPdf> {
    const pdfjs = await loadPdfJs();
    // Cópia: o pdf.js transfere o buffer para o worker e o deixa inutilizável para quem chamou.
    const data = new Uint8Array(bytes);
    const task = pdfjs.getDocument({
      data,
      ...(await nodeOptions()),
      disableFontFace: true,
      useSystemFonts: false,
      // O `differences` da fonte (código → nome do glifo) só vem com as propriedades extras: é dele que
      // sai o símbolo do livro cuja fonte renumera os glifos a cada objeto de fonte (Stewart, ADR 0019).
      fontExtraProperties: true,
      verbosity: 0,
    });
    const doc = await task.promise;

    const readPage = async (pageNumber: number): Promise<RawPage> => {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const base = viewport.transform as Matrix;

      // A lista de operadores vem primeiro: é ela que carrega as fontes no `commonObjs`, de onde
      // sai o nome de verdade (`LMRoman10-Bold`) que a camada de texto não traz.
      const ops = await page.getOperatorList();
      const content = await page.getTextContent();

      const fontNames = new Map<string, string>();
      const fontNameOf = (id: string): string => {
        const known = fontNames.get(id);
        if (known !== undefined) return known;
        let name = id;
        try {
          const font = page.commonObjs.get(id) as { name?: unknown } | undefined;
          if (typeof font?.name === "string") name = font.name;
        } catch {
          // Fonte ainda não resolvida: o id interno serve para agrupar, só não diz o estilo.
        }
        fontNames.set(id, name);
        return name;
      };

      const glyphTables = new Map<string, readonly (string | undefined)[] | null>();
      const glyphTableOf = (id: string): readonly (string | undefined)[] | null => {
        const known = glyphTables.get(id);
        if (known !== undefined) return known;
        let table: readonly (string | undefined)[] | null = null;
        try {
          const font = page.commonObjs.get(id) as { differences?: unknown } | undefined;
          if (Array.isArray(font?.differences)) table = font.differences as (string | undefined)[];
        } catch {
          // Fonte ainda não resolvida: sem tabela, o texto segue como o pdf.js o deu.
        }
        glyphTables.set(id, table);
        return table;
      };

      // A unidade da largura dos glifos: `fontMatrix[0]` (1/1000 numa Type1, 1/2048 numa TrueType).
      const glyphUnits = new Map<string, number>();
      const glyphUnitOf = (id: string): number => {
        const known = glyphUnits.get(id);
        if (known !== undefined) return known;
        let unit = 0.001;
        try {
          const font = page.commonObjs.get(id) as { fontMatrix?: ArrayLike<number> } | undefined;
          const first = font?.fontMatrix?.[0];
          if (typeof first === "number" && Number.isFinite(first) && first > 0) unit = first;
        } catch {
          // Fonte ainda não resolvida: a unidade comum.
        }
        glyphUnits.set(id, unit);
        return unit;
      };

      const spans: RawSpan[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const m = multiply(base, item.transform as number[]);
        const size = Math.hypot(m[2], m[3]);
        if (!Number.isFinite(size) || size <= 0) continue;

        spans.push({
          text: withGlyphNames(item.str, glyphTableOf(item.fontName)),
          x0: m[4],
          x1: m[4] + item.width * viewport.scale,
          baseline: m[5],
          size,
          fontName: fontNameOf(item.fontName),
          endsLine: item.hasEOL,
        });
      }

      // O glifo que o pdf.js tomou por espaço em branco (o "+" da MathematicalPi do Stewart) volta pela lista de operadores.
      const runs: RawSpan[] = [];
      const lost = lostGlyphs({ ops, OPS: pdfjs.OPS as unknown as Record<string, number>, base, tableOf: glyphTableOf, nameOf: fontNameOf, unitOf: glyphUnitOf, runs });

      const { graphics, pieces } = collectGraphics(pdfjs, ops, base, viewport.width, viewport.height);
      page.cleanup();

      return { pageNumber, width: viewport.width, height: viewport.height, spans: splitMixedSizes(lost.length > 0 ? insertLost(spans, lost) : spans, runs), graphics, pieces };
    };

    /*
      O cache da página renderizada (desempenho da varredura de um livro digitalizado).

      A página digitalizada é uma imagem de ~15 megapixels: o pdf.js a decodifica e a redesenha a
      cada `render`, e um recorte de uma linha custava o mesmo que a página inteira (~0,6 s, contra
      ~0,1 s da fatia de PNG). Um livro de 600 páginas com dezenas de itens por página repetia isso
      mil vezes. Agora, na página digitalizada, quando o **mesmo** `página@dpi` é pedido duas vezes seguidas, a página
      inteira é renderizada uma vez e os pedidos seguintes só recortam dela. Uma página só fica
      guardada: trocar de página solta a anterior. O primeiro pedido continua sendo direto, para a
      página que só tem um recorte não pagar pela página inteira.
    */
    type PageSurface = { key: string; canvas: NapiCanvas.Canvas; width: number; height: number };
    let surface: PageSurface | null = null;
    let lastKey: string | null = null;
    /** A página que não vale guardar (vetorial ou enorme): não se pergunta de novo a cada recorte. */
    let declined: string | null = null;

    const dropSurface = () => {
      if (surface) surface.canvas.width = surface.canvas.height = 0;
      surface = null;
    };

    const isScannedPage = async (page: Awaited<ReturnType<typeof doc.getPage>>): Promise<boolean> => {
      const ops = await page.getOperatorList();
      const pageArea = page.view[2]! * page.view[3]!;
      return ops.fnArray.some((fn, i) => {
        if (fn !== pdfjs.OPS.paintImageXObject) return false;
        const [, iw, ih] = ops.argsArray[i] as [string, number, number];
        return iw * ih >= pageArea * 0.5;
      });
    };

    const renderWholePage = async (pageNumber: number, dpi: number, key: string): Promise<PageSurface | null> => {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: dpi / 72 });
      const width = Math.max(1, Math.ceil(viewport.width));
      const height = Math.max(1, Math.ceil(viewport.height));
      // Página enorme (cartaz, mapa): o recorte direto é mais barato que guardá-la.
      if (width * height > MAX_CACHED_PAGE_PIXELS) return null;
      // Só a página digitalizada. A vetorial rasteriza o trecho sozinho, e o recorte da página inteira
      // difere em alguns pixels de borda (antisserrilhado): o que o Fundamentos lê não muda.
      if (!(await isScannedPage(page))) return null;

      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      page.cleanup();
      return { key, canvas, width, height };
    };

    const renderRegion = async (
      pageNumber: number,
      box: NormalizedBox,
      dpi: number,
      masks: readonly NormalizedBox[] = [],
    ): Promise<Uint8Array> => {
      const key = `${pageNumber}@${dpi}`;
      const page = await doc.getPage(pageNumber);
      const scale = dpi / 72;
      const full = page.getViewport({ scale });
      const x = Math.floor(box.x * full.width);
      const y = Math.floor(box.y * full.height);
      const w = Math.max(1, Math.ceil(box.width * full.width));
      const h = Math.max(1, Math.ceil(box.height * full.height));

      if (surface?.key !== key) {
        dropSurface();
        if (lastKey === key && declined !== key) {
          surface = await renderWholePage(pageNumber, dpi, key);
          if (!surface) declined = key;
        }
      }
      lastKey = key;

      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(w, h);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, w, h);

      if (surface) {
        // O recorte sai da página já renderizada: só copia a janela do trecho.
        context.drawImage(surface.canvas, -x, -y);
      } else {
        // O deslocamento põe o canto do trecho na origem do canvas: só o trecho é desenhado.
        const viewport = page.getViewport({ scale, offsetX: -x, offsetY: -y });
        await page.render({
          canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        page.cleanup();
      }

      // Antes das máscaras: elas pintam de branco de propósito, e o que se confere é a renderização.
      if (isBlankRegion(context.getImageData(0, 0, w, h).data)) throw new BlankRegionError(pageNumber, box);

      // As figuras que são itens próprios: em branco, para o modelo não as transcrever como texto.
      context.fillStyle = "#ffffff";
      for (const mask of masks) {
        context.fillRect(mask.x * full.width - x, mask.y * full.height - y, mask.width * full.width, mask.height * full.height);
      }

      return new Uint8Array(await canvas.encode("png"));
    };

    /*
      A página como pixels, para o perfil que lê cor.

      A página digitalizada é **uma imagem só**, e é a imagem que interessa. Os pixels vêm dela
      decodificada pelo pdf.js (`page.objs`), reduzidos ao `dpi` pedido — a conta é exata e não
      redesenha nada; só a página sem imagem de página inteira (PDF nascido digital) passa pela
      renderização. (Antes da `CanvasFactory` própria, pintar essa imagem no canvas saía em branco;
      ver `createCanvasFactory`.)
    */
    const readPixels = async (pageNumber: number, dpi: number): Promise<PagePixels> => {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: dpi / 72 });
      const w = Math.max(1, Math.ceil(viewport.width));
      const h = Math.max(1, Math.ceil(viewport.height));

      const ops = await page.getOperatorList();
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (ops.fnArray[i] !== pdfjs.OPS.paintImageXObject) continue;
        const [id, iw, ih] = ops.argsArray[i] as [string, number, number];
        const pageArea = page.view[2]! * page.view[3]!;
        // Só a imagem que cobre a maior parte da página (em pixels do PDF, 1:1 com o ponto).
        if (!(iw * ih >= pageArea * 0.5)) continue;
        // O objeto chega quando o pdf.js termina de decodificar: o callback espera por ele.
        // Em alguns PDFs (o Hill, depois das páginas 1 a 5) o callback nunca volta e a varredura trava para sempre: passado o prazo,
        // a página cai na renderização, que não depende dele.
        const image = await new Promise<{ width: number; height: number; kind: number; data?: Uint8ClampedArray } | undefined>((resolve) => {
          const timer = setTimeout(() => resolve(undefined), IMAGE_OBJECT_WAIT_MS);
          page.objs.get(id, (object: { width: number; height: number; kind: number; data?: Uint8ClampedArray } | undefined) => {
            clearTimeout(timer);
            resolve(object);
          });
        });
        if (!image?.data || ![2, 3].includes(image.kind)) continue;
        const channels = image.kind === 2 ? 3 : 4;
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          const y0 = Math.floor((y * image.height) / h);
          const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / h));
          for (let x = 0; x < w; x++) {
            const x0 = Math.floor((x * image.width) / w);
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / w));
            let r = 0;
            let g = 0;
            let b = 0;
            let n = 0;
            for (let yy = y0; yy < y1; yy++) {
              for (let xx = x0; xx < x1; xx++) {
                const at = (yy * image.width + xx) * channels;
                r += image.data[at]!;
                g += image.data[at + 1]!;
                b += image.data[at + 2]!;
                n++;
              }
            }
            const o = (y * w + x) * 4;
            out[o] = r / n;
            out[o + 1] = g / n;
            out[o + 2] = b / n;
            out[o + 3] = 255;
          }
        }
        page.cleanup();
        return { width: w, height: h, data: out };
      }

      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(w, h);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, w, h);
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      page.cleanup();
      return { width: w, height: h, data: new Uint8ClampedArray(context.getImageData(0, 0, w, h).data) };
    };

    return {
      pageCount: doc.numPages,
      readPage,
      readPixels,
      renderRegion,
      close: () => {
        dropSurface();
        return task.destroy();
      },
    };
  }
}

function collectGraphics(
  pdfjs: PdfJs,
  ops: { fnArray: number[]; argsArray: unknown[] },
  base: Matrix,
  pageWidth: number,
  pageHeight: number,
): { graphics: Graphic[]; pieces: Graphic[] } {
  const { OPS } = pdfjs;
  const images: Graphic[] = [];
  const drawings: Graphic[] = [];
  /*
    O recorte em vigor, junto da matriz: o que se pinta só aparece dentro dele (D78).

    O diagrama de Venn da p. 44 do Fundamentos vol. 1 desenha os círculos maiores que a figura e
    os corta com um recorte de 130 × 109; a caixa do círculo pintado, sem o recorte, subia até o
    exercício 51 — e a figura levava três exercícios de texto no arquivo e na máscara.
  */
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const stack: { ctm: Matrix; clip: Box }[] = [];
  let ctm: Matrix = IDENTITY;
  let clip: Box = { x0: 0, y0: 0, x1: pageWidth, y1: pageHeight };
  let clipping = false;
  const pageArea = pageWidth * pageHeight;

  const push = (kind: Graphic["kind"], x0: number, y0: number, x1: number, y1: number) => {
    if (![x0, y0, x1, y1].every(Number.isFinite)) return;
    const box = applyToBox(multiply(base, ctm), x0, y0, x1, y1);
    const clipped = {
      x0: Math.max(clip.x0, box.x0),
      y0: Math.max(clip.y0, box.y0),
      x1: Math.min(clip.x1, box.x1),
      y1: Math.min(clip.y1, box.y1),
    };
    if (clipped.x1 < clipped.x0 || clipped.y1 < clipped.y0) return;
    const area = (clipped.x1 - clipped.x0) * (clipped.y1 - clipped.y0);
    if (area > pageArea * MAX_DRAWING_AREA) return;
    (kind === "image" ? images : drawings).push({ kind, ...clipped });
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = (ops.argsArray[i] ?? []) as unknown[];

    switch (fn) {
      case OPS.save:
        stack.push({ ctm, clip });
        break;
      case OPS.restore: {
        const saved = stack.pop();
        ctm = saved?.ctm ?? IDENTITY;
        clip = saved?.clip ?? { x0: 0, y0: 0, x1: pageWidth, y1: pageHeight };
        break;
      }
      case OPS.clip:
      case OPS.eoClip:
        // O caminho que vem a seguir é o recorte, e não um desenho.
        clipping = true;
        break;
      case OPS.transform:
        ctm = multiply(ctm, args as number[]);
        break;
      case OPS.paintFormXObjectBegin: {
        stack.push({ ctm, clip });
        const matrix = args[0];
        if (Array.isArray(matrix) || ArrayBuffer.isView(matrix)) {
          ctm = multiply(ctm, Array.from(matrix as ArrayLike<number>));
        }
        break;
      }
      case OPS.paintFormXObjectEnd: {
        const saved = stack.pop();
        ctm = saved?.ctm ?? IDENTITY;
        clip = saved?.clip ?? clip;
        break;
      }
      case OPS.beginGroup: {
        stack.push({ ctm, clip });
        const group = args[0] as { matrix?: number[] } | undefined;
        if (group?.matrix) ctm = multiply(ctm, group.matrix);
        break;
      }
      case OPS.endGroup: {
        const saved = stack.pop();
        ctm = saved?.ctm ?? IDENTITY;
        clip = saved?.clip ?? clip;
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup:
        push("image", 0, 0, 1, 1);
        break;
      case OPS.constructPath: {
        const minMax = args[2] as ArrayLike<number> | null | undefined;
        // No pdf.js 5 a pintura vem no próprio caminho: `endPath` é caminho que não se pinta.
        const painted = args[0] !== OPS.endPath;
        if (minMax && minMax.length >= 4) {
          if (clipping) {
            const box = applyToBox(multiply(base, ctm), minMax[0] ?? NaN, minMax[1] ?? NaN, minMax[2] ?? NaN, minMax[3] ?? NaN);
            if ([box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)) {
              clip = { x0: Math.max(clip.x0, box.x0), y0: Math.max(clip.y0, box.y0), x1: Math.min(clip.x1, box.x1), y1: Math.min(clip.y1, box.y1) };
            }
          } else if (painted) {
            push("drawing", minMax[0] ?? NaN, minMax[1] ?? NaN, minMax[2] ?? NaN, minMax[3] ?? NaN);
          }
        }
        clipping = false;
        break;
      }
      default:
        break;
    }
  }

  // Os traços pequenos como foram desenhados, sem a fusão: o teto da raiz que toca o da raiz de
  // dentro some na fusão, e a barra de complemento sobre a letra some ao tocar a letra de baixo.
  const pieces = drawings.filter((drawing) => drawing.x1 - drawing.x0 <= MAX_PIECE_WIDTH && drawing.y1 - drawing.y0 <= MAX_PIECE_HEIGHT);
  return { graphics: [...images, ...mergeDrawings(drawings)], pieces: pieces.slice(0, MAX_PIECES) };
}
