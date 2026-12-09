import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { Graphic, PageModel } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { bodySizeOf, itemMath } from "./estat-layout";

/**
 * O que os dois livros de Álgebra Linear (`book-schaum-alglin-v1`, `book-larson-alglin-v1`) têm em comum: a conta vem
 * **desenhada** (o Schaum da Bookman desenha vetor, matriz e fração como traços vetoriais) ou estragada na camada (o
 * Larson perde o igual e o menos), de modo que a camada serve para a estrutura e para a prosa, e a visão lê o **recorte
 * do item inteiro**. Duas coisas decidem isso, e as duas vêm do desenho da página:
 *
 * 1. **O recorte do item inclui os desenhos.** A região que o motor monta vai da primeira à última linha de texto, e a
 *    conta em destaque que é só desenho (sem uma linha de texto) ficaria de fora, no fim do item ou entre dois itens. O
 *    recorte cresce até cobrir os desenhos que caem entre o começo do item e o começo do seguinte (`extendRegions`).
 * 2. **Vai à visão o item com desenho de conta** ou com os sinais de matemática da camada (`estat-layout`).
 */

/** Acima disto na página é o cabeçalho corrente. */
const HEADER = 56;

const isRule = (g: Graphic): boolean => (g.y1 - g.y0 < 1.6 && g.x1 - g.x0 > 60) || (g.x1 - g.x0 < 1.6 && g.y1 - g.y0 > 60);

interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const boxOf = (region: ProposedRegion, page: PageModel): Box => ({
  x0: region.box.x * page.width,
  y0: region.box.y * page.height,
  x1: (region.box.x + region.box.width) * page.width,
  y1: (region.box.y + region.box.height) * page.height,
});

const inside = (g: Graphic, box: Box): boolean => {
  const cx = (g.x0 + g.x1) / 2;
  const cy = (g.y0 + g.y1) / 2;
  return cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1;
};

const EXTENDED: ReadonlySet<ScanKind> = new Set(["QUESTION", "ANSWER", "EXAMPLE", "CONTENT", "NOTE"]);

export interface ExtendOptions {
  /** A margem esquerda e a direita do corpo que o recorte pode alcançar (em pontos). */
  readonly leftBound?: number;
  readonly rightBound?: number;
  /** Onde o corpo acaba na página (acima do rodapé). */
  readonly bottomBound: (page: PageModel) => number;
}

/**
 * Estende cada recorte (item de texto) até os desenhos da faixa que vai do começo dele ao começo do item seguinte na
 * página. As figuras (`FIGURE`) mandam em quem as contém: o que cai dentro de uma figura não conta.
 */
export function extendRegions(drafts: readonly DraftItem[], pages: readonly PageModel[], options: ExtendOptions): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  // Os começos de tudo o que tem recorte na página, e as figuras.
  const starts = new Map<number, number[]>();
  const figures = new Map<number, Box[]>();
  for (const draft of drafts) {
    for (const region of draft.regions) {
      const page = byPage.get(region.pageNumber);
      if (!page) continue;
      const box = boxOf(region, page);
      (starts.get(region.pageNumber) ?? starts.set(region.pageNumber, []).get(region.pageNumber)!).push(box.y0);
      if (draft.kind === "FIGURE") (figures.get(region.pageNumber) ?? figures.set(region.pageNumber, []).get(region.pageNumber)!).push(box);
    }
  }
  return drafts.map((draft) => {
    if (!EXTENDED.has(draft.kind) || draft.regions.length === 0) return draft;
    const regions = draft.regions.map((region) => {
      const page = byPage.get(region.pageNumber);
      if (!page) return region;
      const box = boxOf(region, page);
      const next = (starts.get(region.pageNumber) ?? []).filter((y) => y > box.y1 - 1).sort((a, b) => a - b)[0];
      const limit = Math.min(next === undefined ? Number.POSITIVE_INFINITY : next - 1, options.bottomBound(page));
      const inFigure = (g: Graphic) => (figures.get(region.pageNumber) ?? []).some((figure) => inside(g, figure));
      const candidates = page.graphics.filter(
        (g) => (g.kind === "drawing" || g.kind === "image") && !isRule(g) && g.y0 > HEADER && g.y0 >= box.y0 - 2 && g.y1 <= limit + 2 && !inFigure(g),
      );
      if (candidates.length === 0) return region;
      const y1 = Math.max(box.y1, ...candidates.map((g) => g.y1 + 2));
      const x0 = Math.max(options.leftBound ?? 0, Math.min(box.x0, ...candidates.map((g) => g.x0 - 3)));
      const x1 = Math.min(options.rightBound ?? page.width, Math.max(box.x1, ...candidates.map((g) => g.x1 + 3)));
      return { ...region, box: toNormalizedBox({ x0, y0: box.y0, x1, y1 }, page) };
    });
    return { ...draft, regions };
  });
}

/** Quantos desenhos de conta há dentro do recorte do item (fora as figuras e os filetes). */
export function drawingsIn(draft: DraftItem, pages: ReadonlyMap<number, PageModel>, figureBoxes: ReadonlyMap<number, readonly Box[]>): number {
  let count = 0;
  for (const region of draft.regions) {
    const page = pages.get(region.pageNumber);
    if (!page) continue;
    const box = boxOf(region, page);
    for (const g of page.graphics) {
      if ((g.kind !== "drawing" && g.kind !== "image") || isRule(g) || g.y0 <= HEADER || !inside(g, box)) continue;
      if ((figureBoxes.get(region.pageNumber) ?? []).some((figure) => inside(g, figure))) continue;
      count++;
    }
  }
  return count;
}

export function figureBoxesOf(drafts: readonly DraftItem[], pages: readonly PageModel[]): Map<number, Box[]> {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const out = new Map<number, Box[]>();
  for (const draft of drafts) {
    if (draft.kind !== "FIGURE") continue;
    for (const region of draft.regions) {
      const page = byPage.get(region.pageNumber);
      if (page) (out.get(region.pageNumber) ?? out.set(region.pageNumber, []).get(region.pageNumber)!).push(boxOf(region, page));
    }
  }
  return out;
}

const VISION_KINDS: ReadonlySet<ScanKind> = new Set(["QUESTION", "ANSWER", "EXAMPLE", "CONTENT", "NOTE"]);

export interface VisionPrompts {
  /** O nome do prompt (`vision-prompts.ts`) por tipo de item. */
  readonly of: (draft: DraftItem) => string;
  /** Faz o item sempre ir à visão (a resposta cuja conta é desenho). */
  readonly always?: (draft: DraftItem) => boolean;
}

/** Marca para a visão o item com desenho de conta ou com os sinais de matemática da camada. */
export function markVision(drafts: readonly DraftItem[], pages: readonly PageModel[], prompts: VisionPrompts, extra: (draft: DraftItem) => string[] = () => []): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const figureBoxes = figureBoxesOf(drafts, pages);
  const body = bodySizeOf(drafts.flatMap((draft) => draft.lines));
  return drafts.map((draft) => {
    if (!VISION_KINDS.has(draft.kind)) return draft;
    const reasons = [...itemMath(draft.lines, body).reasons, ...extra(draft)];
    const drawings = drawingsIn(draft, byPage, figureBoxes);
    if (drawings > 0) reasons.push(`${drawings} desenhos de conta no recorte`);
    if (prompts.always?.(draft) === true && reasons.length === 0) reasons.push("a conta da resposta é desenho");
    if (reasons.length === 0) return draft;
    return {
      ...draft,
      needsMath: true,
      latex: null,
      evidence: [...draft.evidence, `visão: ${reasons.join("; ")}`],
      metadata: { ...draft.metadata, visionPrompt: prompts.of(draft), keepTail: 1 },
    };
  });
}

/** "VETORES DE Rn" → "Vetores de Rn": a caixa-alta do título de seção vira frase, e o símbolo (Rn, Cn, R3) fica. */
export function sentenceCase(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, "");
  const upper = [...letters].filter((c) => c === c.toUpperCase()).length;
  if (letters === "" || upper / letters.length < 0.75) return text;
  const small = new Set(["DE", "DO", "DA", "DOS", "DAS", "E", "EM", "NO", "NA", "NOS", "NAS", "COM", "POR", "PARA", "A", "O", "AS", "OS", "OU", "AO", "AOS", "À"]);
  const words = text.split(/(\s+)/);
  let first = true;
  return words
    .map((word) => {
      if (/^\s+$/.test(word) || word === "") return word;
      const core = word.replace(/[^\p{L}\d]/gu, "");
      // Símbolo: R, C, K, Rn, Cn, R3, Pn(t), LU, etc. (curto, ou letra seguida de n/dígito).
      if (/^[A-Z]n?\d?$/.test(core) && core.length <= 2 && !small.has(core)) return word;
      const lower = word.toLocaleLowerCase("pt");
      const out = first || !small.has(core) ? lower.charAt(0).toLocaleUpperCase("pt") + lower.slice(1) : lower;
      first = false;
      return out;
    })
    .join("");
}

/**
 * As figuras de verdade entre as que o motor achou. A conta em destaque que é só desenho (a matriz, a fração) forma um
 * aglomerado de traços que o motor toma por figura; o diagrama tem legenda ("Figura 1-2"), é imagem, ou tem um traço grande
 * nas duas direções (a moldura, o eixo com a curva), coisa que a conta não tem.
 */
export function realFigures(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  return drafts.filter((draft) => {
    if (draft.kind !== "FIGURE") return true;
    if (draft.originalLabel !== null || draft.title !== null) return true;
    if (draft.metadata["figureKind"] === "raster" || draft.metadata["figureKind"] === "mixed") return true;
    if (draft.metadata["tableRows"] !== undefined) return true;
    const region = draft.regions[0];
    const page = region ? byPage.get(region.pageNumber) : undefined;
    if (!region || !page) return false;
    const box = boxOf(region, page);
    return page.graphics.some((g) => g.kind === "drawing" && inside(g, box) && g.x1 - g.x0 > 28 && g.y1 - g.y0 > 28);
  });
}
