import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import { zoneOfPage, type DocumentZone, type DraftItem } from "../capture-profile";
import type { Graphic, PageModel, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { bandsOf, escapeTex, joinText, mergeSystems, plainOf, renderBand, type Band, type BandLanguage, type Rect, type Rendered } from "./algebra-layout";
import { captionFor, figureDraft, figureSpots, placeFigures, type FigureCaption, type FigureSpot } from "./digital-figures";
import { fixHyphens } from "./elon-layout";
import type { Extent } from "./ocr-kit";
import { tidyLatex } from "./stewart-layout";

/**
 * O kit dos livros de álgebra linear em inglês (Friedberg, Meyer, Axler): a teoria (definições, teoremas, demonstrações,
 * exemplos), os exercícios por seção e as figuras, lidos do PDF de LaTeX.
 *
 * Cada livro é um `AlglinDialect`: o que muda de um para o outro é onde está o cabeçalho corrente, como se reconhece o
 * título de seção, o rótulo de teorema, o número do exercício e o fim de uma demonstração. O resto é comum:
 *
 * - **Prosa e conta**: nos livros de fonte Computer Modern (Friedberg e Meyer) a conta é refeita pela geometria dos glifos
 *   (`renderBand`), e vai à visão só o que a geometria não explica (matriz, parêntese alto, símbolo sem decodificar). No
 *   Axler, cuja camada de texto troca os símbolos de matemática, todo trecho com letra de matemática vai à visão e só a
 *   prosa pura vem da camada.
 * - **Itens**: a teoria vira `CONTENT` (um parágrafo, ou o bloco rotulado "Theorem 1.10 (nome)" com o enunciado, e a
 *   demonstração à parte); o exemplo vira `EXAMPLE`; o exercício, `QUESTION` dentro do `EXERCISE_GROUP` da seção.
 */

export const ENGLISH_WORDS = [
  "the", "and", "for", "let", "are", "has", "not", "one", "any", "all", "can", "its", "use", "say", "see", "set", "is", "of", "to", "in", "if", "or", "an", "as", "at", "by", "on", "we", "be", "so", "no", "it", "do", "up",
  "then", "that", "this", "with", "from", "each", "such", "thus", "hence", "also", "only", "both", "some", "than", "when", "where", "which", "whose", "these", "those", "there", "here", "every", "exactly", "least", "most",
  "over", "under", "into", "onto", "have", "been", "does", "show", "find", "prove", "write", "give", "true", "false", "case", "now", "our", "you", "may", "was", "were", "how", "why", "what", "who", "yes", "two", "three", "four",
  "five", "six", "ten", "new", "old", "say", "let", "get", "has", "had", "put", "take", "makes", "make", "word", "term", "form", "row", "rows", "col", "area", "unit", "norm", "line", "plane", "point", "value", "basis", "dim",
  "det", "tr", "rank", "span", "null", "range", "ker", "im", "max", "min", "sin", "cos", "exp", "log", "ln", "lim", "sup", "inf", "mod", "gcd", "diag", "trace", "real", "part", "zero", "ones", "odd", "even", "same", "next", "last",
  "first", "second", "third", "step", "side", "sides", "face", "faces", "edge", "edges", "node", "nodes", "path", "paths", "loop", "tree", "graph", "state", "states", "time", "times", "data", "test", "tests", "cost", "mass", "mass", "work",
  "ray", "rays", "arc", "arcs", "map", "maps", "sum", "sums", "map", "kind", "type", "size", "left", "right", "top", "all", "none", "else", "until", "while", "since", "because", "implies", "iff", "using", "given", "suppose", "assume",
];
export const ENGLISH: BandLanguage = { words: [...new Set(ENGLISH_WORDS)], linking: "" };

// ---------------------------------------------------------------------------------------------
// Tipos do dialeto
// ---------------------------------------------------------------------------------------------

export interface AlglinOpening {
  readonly number: string;
  readonly title: string;
  /** Os trechos da abertura (o número e o título grandes): não são corpo. */
  readonly spans: readonly TextSpan[];
  readonly rect: Rect;
}

/** O que um rótulo de teoria abre: o enunciado de um teorema, uma definição, uma demonstração, um exemplo. */
export interface AlglinLabel {
  readonly role: "statement" | "proof" | "example";
  /** "Theorem 1.10", "Definition", "Proof", "Example 6": o rótulo como está impresso. */
  readonly label: string;
  /** O número do item ("1.10"), quando há. */
  readonly number: string | null;
  /** O título do nó: "Theorem 1.10 (Replacement Theorem)"; `null` deixa a primeira frase fazer o título. */
  readonly title: string | null;
  /** Uma chave estável, quando o rótulo é numerado ("Example 6" em "1.6"). */
  readonly unique: string | null;
  /** A linha de base abaixo da qual o bloco já acabou (o fundo da caixa do teorema), na página em que ele abre. */
  readonly endY?: number;
}

export type AlglinEvent =
  | { readonly t: "section"; readonly level: "SECTION" | "SUBSECTION"; readonly number: string; readonly title: string; readonly extraBands?: number; readonly thenExercises?: string }
  | { readonly t: "exercises"; readonly group: string }
  | { readonly t: "question"; readonly number: string; readonly label: string }
  | { readonly t: "label"; readonly label: AlglinLabel }
  | { readonly t: "end" }
  | { readonly t: "skip" };

export interface AlglinContext {
  readonly band: Band;
  readonly plain: string;
  readonly first: TextSpan;
  readonly page: PageModel;
  readonly mode: "theory" | "exercises" | "skip";
  readonly section: { readonly number: string } | null;
  readonly chapter: { readonly number: string } | null;
  readonly group: string | null;
  /** O número do último exercício aberto no bloco (para exigir a sequência). */
  readonly lastQuestion: number | null;
  /** As faixas seguintes da página, para os títulos de duas linhas. */
  readonly next: readonly Band[];
}

export interface AlglinDialect {
  readonly code: string;
  readonly lang: BandLanguage;
  /** Abaixo disto (a linha de base) a página ainda é cabeçalho corrente. */
  readonly headerBaseline: number;
  /** Acima disto (a linha de base) começa o pé de página (nota de rodapé, número de página); `undefined` = sem pé. */
  readonly footerBaseline?: number;
  readonly left: number;
  readonly right: number;
  /** O recuo mínimo, a partir da margem, da primeira linha de um parágrafo. */
  readonly indent: number;
  /** `true`: a conta sai da geometria dos glifos. `false`: tudo com matemática vai à visão. */
  readonly geometry: boolean;
  /** Só com `geometry: false`: o trecho é de matemática (fonte de símbolos, itálico, caractere fora do ASCII). */
  readonly isMathSpan?: (span: TextSpan) => boolean;
  /** A fonte da prosa: as palavras dela (3 letras ou mais) não são produto de variáveis, mesmo quando o vocabulário não as conhece. */
  readonly proseFont?: RegExp;
  /** Parte uma faixa em duas colunas de exercícios ("5.  6." lado a lado); devolve a própria faixa quando não há o que partir. */
  readonly splitColumns?: boolean;
  readonly zones: (pages: readonly PageModel[]) => DocumentZone[];
  readonly opening: (page: PageModel, spans: readonly TextSpan[]) => AlglinOpening | null;
  /** O trecho que nunca é corpo (nota de margem, rótulo de figura, índice do capítulo). */
  readonly isSide?: (span: TextSpan, page: PageModel) => boolean;
  /** A borda direita da coluna de texto ao lado desta faixa (a nota de margem a estreita): a linha curta é a que não chega a ela. */
  readonly columnRight?: (band: Band, page: PageModel) => number;
  /** A fonte do desenho de linhas, parte da figura. */
  readonly isFigureFont?: (span: TextSpan) => boolean;
  readonly classify: (context: AlglinContext) => AlglinEvent | null;
  /** O bloco rotulado acaba depois desta faixa? (marca de fim de demonstração, caixa do teorema). */
  readonly blockEnds?: (block: { readonly label: AlglinLabel; readonly bands: readonly Band[] }, band: Band, page: PageModel, next: Band | undefined) => boolean;
  /** O bloco rotulado continua por vários parágrafos (a demonstração e o exemplo) ou só até o fim do parágrafo (o enunciado)? */
  readonly spansParagraphs: (label: AlglinLabel) => boolean;
  /** A visão (prompts pelo nome). */
  readonly prompts: { readonly item: string; readonly teoria: string; readonly exemplo: string; readonly equacao?: string };
  readonly digitalGuard: boolean;
  /**
   * As margens da coluna de texto desta página, quando mudam de uma página para outra (o livro com a coluna de figuras ora à
   * esquerda, ora à direita). Sem isto valem `left` e `right`.
   */
  readonly layout?: (page: PageModel) => { readonly left: number; readonly right: number };
  /**
   * A equação que o PDF traz como imagem (livro composto em fotolito): a imagem baixa dentro da coluna, sozinha na linha, é uma
   * equação em destaque — vira um item próprio, lido pela visão; a que está no meio de uma linha de texto é um símbolo, e a
   * faixa vai à visão. Só a imagem com esta altura (pontos) ou menos.
   */
  readonly equationImages?: { readonly maxHeight: number; readonly label: RegExp };
  /**
   * Com `equationImages`: a linha em destaque (centrada na coluna) que a geometria não leu, ou que traz número de equação, é um
   * item próprio — a visão lê só ela, e o parágrafo em volta fica com a prosa.
   */
  readonly equationBands?: boolean;
  /** A leitura própria de uma faixa (no lugar de `renderBand`): a coluna é a da página. */
  readonly renderBand?: (band: Band, column: { readonly left: number; readonly right: number }, pieces: readonly Graphic[]) => Rendered;
  /** As legendas de figura impressas na margem ou embaixo do desenho. */
  readonly captionsOf?: (page: PageModel, spans: readonly TextSpan[]) => readonly FigureCaption[];
  /** As tabelas desenhadas (legenda + filetes): cada uma vira uma figura inteira. */
  readonly tablesOf?: (page: PageModel, spans: readonly TextSpan[], column: { readonly left: number; readonly right: number }) => readonly { readonly rect: Rect; readonly caption: FigureCaption }[];
  /** Figura: o menor e o maior desenho que conta. */
  readonly figure: { readonly minWidth: number; readonly minHeight: number; readonly maxWidth: number };
  /** O fim da demonstração: o quadradinho desenhado no fim da linha. */
  readonly proofEndsAtMark?: boolean;
  readonly answerless?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------------------------

const PAD_X = 3;
const PAD_Y = 2;
/** A faixa de um item que a visão lê de uma vez: um recorte de até esta quantidade de faixas. */
const WINDOW = 14;
/** Até esta quantidade de faixas, o bloco que a visão precisa ler vai inteiro num recorte só. */
const WHOLE = 28;

export const live = (spans: readonly TextSpan[]): TextSpan[] => spans.filter((s) => s.text.trim() !== "");
export const leftmost = (band: Band): TextSpan | undefined => [...live(band.spans)].sort((a, b) => a.x0 - b.x0)[0];
export const hasUnreadable = (text: string): boolean => /[-�]/u.test(text);

export function rectOf(spans: readonly TextSpan[]): Rect {
  return { x0: Math.min(...spans.map((s) => s.x0)), y0: Math.min(...spans.map((s) => s.y0)), x1: Math.max(...spans.map((s) => s.x1)), y1: Math.max(...spans.map((s) => s.y1)) };
}

const extentOf = (rect: Rect): Extent => ({ x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 });

function grow(target: Map<number, Extent>, pageNumber: number, rect: Rect): void {
  const current = target.get(pageNumber);
  target.set(pageNumber, current ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) } : extentOf(rect));
}

function regionsOf(slices: ReadonlyMap<number, Extent>, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = pages.get(pageNumber);
      const e = slices.get(pageNumber);
      if (!page || !e) return [];
      const rect = { x0: e.x0 - PAD_X, x1: e.x1 + PAD_X, y0: e.y0 - PAD_Y, y1: e.y1 + PAD_Y };
      return [{ pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

/** O delimitador alto de matriz, chave ou determinante (CMEX) e a faixa de várias linhas: a geometria não os lê com segurança. */
export function matrixSuspect(band: Band): boolean {
  const big = band.spans.some((s) => /CMEX|MSAM|MSBM/i.test(s.fontName) && s.y1 - s.y0 >= 17 && /[-\[\]()|{}⎡⎢⎣⎤⎥⎦⎛⎜⎝⎞⎟⎠]/u.test(s.text));
  if (big) return true;
  const main = live(band.spans).filter((s) => s.size >= band.size * 0.93);
  const baselines = [...new Set(main.map((s) => Math.round(s.baseline / 3)))];
  // Três linhas de corpo na mesma faixa: as linhas de uma matriz que o delimitador desenhado ligou.
  return baselines.length >= 3;
}

const isDisplayBand = (band: Band, column: { readonly left: number; readonly right: number }): boolean => band.x0 >= column.left + 28 && band.x1 <= column.right - 30;

// ---------------------------------------------------------------------------------------------
// A leitura de uma página
// ---------------------------------------------------------------------------------------------

export interface ReadPage {
  readonly page: PageModel;
  readonly spans: readonly TextSpan[];
  readonly opening: AlglinOpening | null;
  readonly figures: readonly FigureSpot[];
  readonly bands: readonly Band[];
  readonly bars: readonly Graphic[];
  /** Os quadradinhos de fim de demonstração. */
  readonly marks: readonly Rect[];
  /** As equações em destaque que o PDF traz como imagem (`equationImages`), com o número impresso. */
  readonly equations: readonly { readonly rect: Rect; readonly label: string | null }[];
  readonly captions: readonly FigureCaption[];
  /** Os números de equação impressos à direita ("(19.3)"), fora do corpo. */
  readonly numbers: readonly TextSpan[];
  /** As tabelas: a figura inteira, com a legenda. */
  readonly tables: readonly { readonly rect: Rect; readonly caption: FigureCaption }[];
  readonly column: { readonly left: number; readonly right: number };
}

const controlToUnreadable = (span: TextSpan): TextSpan => (/[\u0000-\u0008\u000e-\u001f]/.test(span.text) ? { ...span, text: span.text.replace(/[\u0000-\u0008\u000e-\u001f]/g, UNREADABLE_SYMBOL) } : span);


/**
 * A figura traçada com a fonte de linhas do LaTeX (`picture`, LINEW): o PDF a entrega como centenas de pontinhos soltos, e
 * `figureSpots` só acha desenho inteiro. Aqui os pontinhos (e os trechos da fonte de linhas) que se tocam viram um aglomerado.
 */
function scatteredFigures(page: PageModel, body: readonly TextSpan[], d: AlglinDialect): FigureSpot[] {
  const dots: Rect[] = page.graphics.filter((g) => g.kind === "drawing" && g.x1 - g.x0 < 60 && g.y1 - g.y0 < 60 && g.y0 > d.headerBaseline - 4).map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));
  const lines = body.filter((s) => d.isFigureFont?.(s) === true).map((s) => ({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 }));
  const all = [...dots, ...lines];
  if (all.length < 8) return [];
  const gapOf = (a: Rect, b: Rect): number => Math.hypot(Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1)), Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1)));
  const groups: { rect: Rect; count: number }[] = [];
  for (const piece of all) {
    let rect = piece;
    let count = 1;
    for (let i = groups.length - 1; i >= 0; i--) {
      if (gapOf(groups[i]!.rect, rect) <= 12) {
        const g = groups.splice(i, 1)[0]!;
        rect = { x0: Math.min(g.rect.x0, rect.x0), y0: Math.min(g.rect.y0, rect.y0), x1: Math.max(g.rect.x1, rect.x1), y1: Math.max(g.rect.y1, rect.y1) };
        count += g.count;
        i = groups.length;
      }
    }
    groups.push({ rect, count });
  }
  return groups
    .filter((g) => g.count >= 8 && g.rect.x1 - g.rect.x0 >= d.figure.minWidth && g.rect.y1 - g.rect.y0 >= d.figure.minHeight && g.rect.x1 - g.rect.x0 <= d.figure.maxWidth)
    .map((g) => {
      let crop = g.rect;
      for (const s of body) {
        if (s.text.trim() === "" || (s.size >= 9.3 && d.isFigureFont?.(s) !== true)) continue;
        const near = gapOf(crop, s) <= 8;
        if (near) crop = { x0: Math.min(crop.x0, s.x0), y0: Math.min(crop.y0, s.y0), x1: Math.max(crop.x1, s.x1), y1: Math.max(crop.y1, s.y1) };
      }
      return { rect: g.rect, crop, kind: "vector" as const };
    });
}

/** Duas faixas na mesma linha de base, lado a lado (o título com a letra grande no meio): viram uma só. */
export function mergeSameLine(bands: readonly Band[]): Band[] {
  const flat = (band: Band): boolean => band.spans.every((s) => Math.abs(s.baseline - band.baseline) <= 1.5);
  const out: Band[] = [];
  for (const band of bands) {
    const mate = out.findIndex((other) => Math.abs(other.baseline - band.baseline) <= 1.5 && flat(other) && flat(band) && (band.x0 >= other.x1 - 1 || other.x0 >= band.x1 - 1) && Math.max(band.x0, other.x0) - Math.min(band.x1, other.x1) < 24);
    if (mate < 0) {
      out.push(band);
      continue;
    }
    const other = out[mate]!;
    const spans = [...other.spans, ...band.spans].sort((a, b) => a.x0 - b.x0);
    out[mate] = { spans, x0: Math.min(other.x0, band.x0), y0: Math.min(other.y0, band.y0), x1: Math.max(other.x1, band.x1), y1: Math.max(other.y1, band.y1), baseline: other.baseline, size: Math.max(other.size, band.size) };
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

/** Exercícios em colunas ("5.  6." lado a lado, várias linhas numa só faixa): cada número de exercício reúne as peças que lhe pertencem. */
export function splitQuestionColumns(bands: readonly Band[]): Band[] {
  const out: Band[] = [];
  const NUMBER = /^\d{1,3}\.[†‡∗*]?(?:\s|$)/;
  for (const band of bands) {
    const anchors = band.spans.filter((s) => NUMBER.test(s.text.trim()) && (s.x0 <= 70 || (s.x0 >= 150 && s.x0 <= 215)));
    const left = anchors.filter((s) => s.x0 <= 70).sort((a, b) => a.baseline - b.baseline);
    const right = anchors.filter((s) => s.x0 > 70).sort((a, b) => a.baseline - b.baseline);
    if (anchors.length < 2 || left.length === 0 || (right.length === 0 && left.length < 2)) {
      out.push(band);
      continue;
    }
    const cut = right.length > 0 ? Math.min(...right.map((s) => s.x0)) - 4 : Number.POSITIVE_INFINITY;
    const cells = new Map<TextSpan, TextSpan[]>(anchors.map((a) => [a, []]));
    for (const span of band.spans) {
      const column = (span.x0 + span.x1) / 2 < cut ? left : right;
      const owner = column.reduce((best, a) => (Math.abs(a.baseline - span.baseline) < Math.abs(best.baseline - span.baseline) ? a : best), column[0] ?? left[0]!);
      cells.get(owner)!.push(span);
    }
    for (const spans of cells.values()) {
      if (spans.length === 0) continue;
      const own = spans[0]!;
      out.push({ spans, x0: Math.min(...spans.map((s) => s.x0)), x1: Math.max(...spans.map((s) => s.x1)), y0: Math.min(...spans.map((s) => s.y0)), y1: Math.max(...spans.map((s) => s.y1)), baseline: own.baseline, size: band.size });
    }
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

const overlapsV = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * As imagens pequenas da coluna (`equationImages`): em destaque, sozinhas na linha, são equações; no meio de uma linha de
 * texto, são símbolos (um sinal, um sublinhado) e entram na faixa como um trecho ilegível, para a visão ler a faixa.
 */
function equationsOf(page: PageModel, body: readonly TextSpan[], column: { readonly left: number; readonly right: number }, d: AlglinDialect, figures: readonly FigureSpot[]): { equations: { rect: Rect; label: string | null }[]; symbols: TextSpan[]; labels: Set<TextSpan> } {
  const cfg = d.equationImages;
  const out = { equations: [] as { rect: Rect; label: string | null }[], symbols: [] as TextSpan[], labels: new Set<TextSpan>() };
  if (!cfg) return out;
  const images = page.graphics
    .filter((g) => g.kind === "image" && g.y1 - g.y0 <= cfg.maxHeight && g.y0 >= d.headerBaseline - 4 && g.x0 >= column.left - 8 && g.x1 <= column.right + 8)
    .filter((g) => !figures.some((f) => f.rect.x0 <= g.x0 + 2 && f.rect.x1 >= g.x1 - 2 && f.rect.y0 <= g.y0 + 2 && f.rect.y1 >= g.y1 - 2))
    .map((g): Rect => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));
  const prose = body.filter((s) => s.text.trim() !== "" && s.size >= 8.8 && !cfg.label.test(s.text.trim()));
  const display: Rect[] = [];
  for (const image of images) {
    const mid = (image.y0 + image.y1) / 2;
    // O texto da mesma linha, encostado na imagem (a menos de 18 pt dela): o símbolo no meio da frase.
    const mates = prose.filter((s) => s.baseline - 0.75 * s.size < mid && s.baseline + 0.25 * s.size > mid && Math.max(image.x0 - s.x1, s.x0 - image.x1, 0) <= 18);
    if (mates.length > 0) {
      const mate = mates.sort((a, b) => Math.abs(a.x0 - image.x0) - Math.abs(b.x0 - image.x0))[0]!;
      out.symbols.push({ text: UNREADABLE_SYMBOL, x0: image.x0, x1: image.x1, y0: mate.y0, y1: mate.y1, baseline: mate.baseline, size: mate.size, fontName: mate.fontName, bold: false, italic: false, math: true });
    } else display.push(image);
  }
  // As imagens da mesma equação (os dois lados do sinal, as linhas de um sistema) se juntam em uma.
  const rows: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const image of display.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const near = rows.find((r) => overlapsV(r, image) > 0.4 * Math.min(r.y1 - r.y0, image.y1 - image.y0) || image.y0 - r.y1 <= 4);
    if (near) {
      near.x0 = Math.min(near.x0, image.x0);
      near.y0 = Math.min(near.y0, image.y0);
      near.x1 = Math.max(near.x1, image.x1);
      near.y1 = Math.max(near.y1, image.y1);
    } else rows.push({ ...image });
  }
  for (const rect of rows) {
    const number = body.find((s) => cfg.label.test(s.text.trim()) && s.baseline >= rect.y0 - 4 && s.baseline <= rect.y1 + 10 && s.x0 >= column.right - 70);
    if (number) out.labels.add(number);
    out.equations.push({ rect: number ? { ...rect, x1: Math.max(rect.x1, number.x1) } : rect, label: number ? number.text.trim() : null });
  }
  return out;
}

export function readAlglinPage(page: PageModel, d: AlglinDialect): ReadPage {
  const all = page.lines.flatMap((line) => line.spans).map(controlToUnreadable);
  const column = d.layout?.(page) ?? { left: d.left, right: d.right };
  const body = all.filter((s) => s.baseline >= d.headerBaseline && (d.footerBaseline === undefined || s.baseline <= d.footerBaseline));
  const opening = d.opening(page, all);
  const taken = new Set<TextSpan>(opening?.spans ?? []);
  const tables = d.tablesOf?.(page, body, column) ?? [];
  const inTable = (s: TextSpan): boolean => tables.some((t) => (s.x0 + s.x1) / 2 >= t.rect.x0 - 2 && (s.x0 + s.x1) / 2 <= t.rect.x1 + 2 && s.baseline >= t.rect.y0 - 2 && s.baseline <= t.rect.y1 + 4);
  const figures = [
    ...figureSpots({
      graphics: page.graphics,
      pieces: page.pieces,
      spans: body,
      minWidth: d.figure.minWidth,
      minHeight: d.figure.minHeight,
      maxWidth: d.figure.maxWidth,
      maxHeight: 520,
      labelReach: { x: 6, top: 6, bottom: 6 },
      top: d.headerBaseline - 4,
    }),
    ...scatteredFigures(page, body, d),
  ]
    .filter((f) => !tables.some((t) => f.rect.x0 >= t.rect.x0 - 4 && f.rect.x1 <= t.rect.x1 + 4 && f.rect.y0 >= t.rect.y0 - 4 && f.rect.y1 <= t.rect.y1 + 4))
    .sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
  const found = equationsOf(page, body, column, d, figures);
  for (const label of found.labels) taken.add(label);
  // O número da equação à direita ("(19.3)") nunca é corpo: o das equações em imagem já foi achado, e o das linhas de texto sai aqui.
  const numbers = d.equationImages
    ? body.filter((s) => d.equationImages!.label.test(s.text.trim()) && s.x0 >= column.right - 70 && s.baseline > d.headerBaseline)
    : [];
  for (const number of numbers) taken.add(number);
  const inFigure = (s: TextSpan): boolean => {
    const cx = (s.x0 + s.x1) / 2;
    const cy = s.baseline - s.size * 0.3;
    const hit = figures.some((f) => cx >= f.crop.x0 - 2 && cx <= f.crop.x1 + 2 && cy >= f.crop.y0 - 2 && cy <= f.crop.y1 + 2);
    return hit && (d.isFigureFont?.(s) === true || s.text.trim().length <= 14 || s.size < 9);
  };
  const kept = body.filter((s) => !taken.has(s) && !inFigure(s) && !inTable(s) && !(d.isSide?.(s, page) ?? false));
  const withSymbols = found.symbols.length > 0 ? [...kept, ...found.symbols] : kept;
  const bars = page.pieces ?? [];
  const merged = mergeSameLine(mergeSystems(bandsOf(withSymbols, bars)));
  const bands = d.splitColumns === true ? splitQuestionColumns(merged) : merged;
  const marks = (page.graphics.filter((g) => g.kind === "drawing") as Rect[]).filter((g) => g.x1 - g.x0 >= 3 && g.x1 - g.x0 <= 12 && g.y1 - g.y0 >= 4 && g.y1 - g.y0 <= 12);
  const captions = d.captionsOf?.(page, all) ?? [];
  return { page, spans: kept, opening, figures, bands, bars, marks, equations: found.equations, captions, numbers, tables, column };
}

// ---------------------------------------------------------------------------------------------
// O construtor de itens
// ---------------------------------------------------------------------------------------------

interface Question {
  readonly key: string;
  readonly number: string;
  readonly label: string;
  readonly pageNumber: number;
  readonly bands: Band[];
  readonly bandPages: number[];
  readonly slices: Map<number, Extent>;
  readonly figures: DraftItem[];
  continued: boolean;
}

interface Group {
  readonly key: string;
  readonly code: string;
  readonly parentKey: string | null;
  readonly slices: Map<number, Extent>;
  readonly firstPage: number;
  readonly questions: Question[];
}

interface Block {
  readonly label: AlglinLabel | null;
  readonly bands: Band[];
  readonly bandPages: number[];
  readonly parentKey: string | null;
  /** O bloco já viu a palavra "Solution" (o exemplo do Meyer acaba depois do parágrafo dela). */
  sawSolution: boolean;
}

export function buildAlglinItems(source: readonly PageModel[], d: AlglinDialect): DraftItem[] {
  const zones = d.zones(source);
  const pages = source.filter((page) => !zoneOfPage(zones, page.pageNumber)?.skip);
  const geometry = new Map<number, { width: number; height: number }>(source.map((p) => [p.pageNumber, { width: p.width, height: p.height }]));
  const drafts: DraftItem[] = [];
  const figureDrafts: { draft: DraftItem; rect: Rect; page: { width: number; height: number } }[] = [];
  const usedKeys = new Set<string>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; usedKeys.has(key); n++) key = `${base}#${n}`;
    usedKeys.add(key);
    return key;
  };
  const base = (extra: Partial<DraftItem> & Pick<DraftItem, "key" | "kind" | "pageNumber" | "regions" | "text">): DraftItem => ({
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    printedPage: null,
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: {},
    evidence: [],
    metadata: {},
    lines: [],
    ...extra,
  });

  const bandPage = new Map<Band, number>();
  const pageOfBand = (band: Band): number => bandPage.get(band) ?? 0;
  const columns = new Map<number, { left: number; right: number }>();
  const columnOf = (pageNumber: number): { left: number; right: number } => columns.get(pageNumber) ?? { left: d.left, right: d.right };
  const barsByPage = new Map<number, readonly Graphic[]>(pages.map((p) => [p.pageNumber, p.pieces ?? []]));
  const barsOf = (n: number): readonly Graphic[] => barsByPage.get(n) ?? [];

  let chapter = null as { key: string; number: string } | null;
  let section = null as { key: string; number: string } | null;
  let subsection = null as { key: string } | null;
  let mode = "theory" as "theory" | "exercises" | "skip";
  let group = null as Group | null;
  let question = null as Question | null;
  let block = null as Block | null;
  let contentCount = 0;
  const parentKey = (): string | null => subsection?.key ?? section?.key ?? chapter?.key ?? null;

  // ---- A leitura de uma faixa ----

  const isMathBand = (band: Band): boolean => !d.geometry && band.spans.some((s) => d.isMathSpan?.(s) === true);

  function viewOf(band: Band, broken: readonly string[] = []): Rendered {
    if (d.renderBand) return d.renderBand(band, columnOf(pageOfBand(band)), barsOf(pageOfBand(band)));
    if (!d.geometry) {
      const plain = plainOf(band.spans);
      if (isMathBand(band) || hasUnreadable(plain)) return { plain, latex: null, onlyMath: false, failed: true, reason: "matemática na camada de texto do livro", result: false };
      return { plain, latex: escapeTex(plain), onlyMath: false, failed: false, result: false };
    }
    if (matrixSuspect(band)) return { plain: plainOf(band.spans), latex: null, onlyMath: false, failed: true, reason: "matriz ou delimitador alto", result: false };
    const learned = d.proseFont === undefined ? [] : [...new Set(band.spans.filter((s) => d.proseFont!.test(s.fontName.replace(/^[A-Z]{6}\+/, ""))).flatMap((s) => s.text.toLowerCase().match(/\p{L}{3,}/gu) ?? []))];
    const lang = learned.length > 0 ? { words: [...d.lang.words, ...learned], linking: d.lang.linking } : d.lang;
    const view = renderBand(band, barsOf(pageOfBand(band)), broken, lang);
    if (view.failed || hasUnreadable(view.plain)) return { ...view, failed: true, latex: null };
    return view;
  }

  function renderBands(bands: readonly Band[]): Rendered[] {
    const views = bands.map((band) => viewOf(band));
    for (let k = 1; k < views.length; k++) {
      if (!views[k - 1]!.plain.endsWith("-")) continue;
      const half = /\p{L}{2,}/u.exec(plainOf(bands[k]!.spans))?.[0]?.toLowerCase();
      const again = viewOf(bands[k]!, half ? [half] : []);
      if (!again.failed || views[k]!.failed) views[k] = again;
    }
    return views;
  }

  /** A faixa que começa uma letra de parte "(a)": abre uma linha, para o divisor de subquestões. */
  const startsPart = (plain: string): boolean => /^\(?[a-h]\)\s/.test(plain.trim()) || /^\([ivx]{1,4}\)\s/.test(plain.trim());

  /** A letra da parte que a leitura pôs dentro da conta — "$(a) (3, 1)$ e …", "$(b)$ Prove" — sai dela: o divisor de subquestões procura "(a)" no texto. */
  const partLabelOutOfMath = (latex: string): string =>
    latex
      .replace(/^(\s*)\$\(([a-h]|[ivx]{1,4})\)\s*\$\s*/, "$1($2) ")
      .replace(/^(\s*)\$\(([a-h]|[ivx]{1,4})\)\s+(?=\S)/, "$1($2) $");

  function renderText(views: readonly Rendered[], display: boolean, partsOnNewLines: boolean): { plain: string; latex: string } {
    const plainLines: string[] = [];
    const latexLines: string[] = [];
    let plainRun: string[] = [];
    let latexRun: string[] = [];
    const close = () => {
      if (plainRun.length > 0) {
        plainLines.push(joinText(plainRun));
        latexLines.push(partLabelOutOfMath(joinText(latexRun)));
      }
      plainRun = [];
      latexRun = [];
    };
    for (const view of views) {
      if (display && view.onlyMath && view.bare !== undefined) {
        close();
        plainLines.push(view.plain);
        latexLines.push(`\\[ ${view.bare} \\]`);
      } else {
        if (partsOnNewLines && startsPart(view.plain)) close();
        plainRun.push(view.plain);
        latexRun.push(view.latex ?? view.plain);
      }
    }
    close();
    return { plain: fixHyphens(plainLines.join("\n")), latex: fixHyphens(tidyLatex(latexLines.join("\n"))) };
  }

  const failedOf = (entry: { view: Rendered }) => entry.view.failed || hasUnreadable(entry.view.plain);

  // ---- A teoria ----

  function flushBlock(): void {
    const current = block;
    block = null;
    if (!current || current.bands.length === 0) return;
    current.bands.forEach((band, index) => bandPage.set(band, current.bandPages[index]!));
    const views = renderBands(current.bands);
    const rendered = current.bands.map((band, index) => ({ band, view: views[index]! }));
    // A visão lê o recorte inteiro de uma janela de faixas: janelas sem falha, vizinhas, ficam num item só.
    const windows: { items: typeof rendered; failed: boolean }[] = [];
    if (rendered.some(failedOf) && rendered.length <= WHOLE) windows.push({ items: rendered, failed: true });
    else if (rendered.some(failedOf)) {
      for (let start = 0; start < rendered.length; ) {
        let end = Math.min(rendered.length, start + WINDOW);
        while (end < rendered.length && end < start + WINDOW + 6 && isDisplayBand(rendered[end - 1]!.band, columnOf(pageOfBand(rendered[end - 1]!.band))) && isDisplayBand(rendered[end]!.band, columnOf(pageOfBand(rendered[end]!.band)))) end++;
        const items = rendered.slice(start, end);
        windows.push({ items, failed: items.some(failedOf) });
        start = end;
      }
    } else windows.push({ items: rendered, failed: false });
    const runs: { items: typeof rendered; failed: boolean }[] = [];
    for (const window of windows) {
      const last = runs.at(-1);
      if (last && !window.failed && !last.failed) last.items.push(...window.items);
      else runs.push({ items: [...window.items], failed: window.failed });
    }
    const label = current.label;
    runs.forEach((run, runIndex) => {
      const text = renderText(run.items.map((e) => e.view), true, false);
      if (text.plain.replace(/\s+/g, "").length < 3 && !run.failed) return;
      const slices = new Map<number, Extent>();
      for (const e of run.items) grow(slices, pageOfBand(e.band), e.band);
      const first = run.items[0]!.band;
      const needsMath = run.failed;
      const head = runIndex === 0 && label !== null;
      const isExample = head && label.role === "example";
      const failedBands = run.items.filter(failedOf);
      const reasons = needsMath ? [`${failedBands.length} faixa(s) que a camada de texto não explica (${[...new Set(failedBands.map((e) => e.view.reason ?? "símbolo ilegível"))].join(", ")}): a visão lê o recorte`] : [];
      const key = isExample && label.unique !== null ? uniqueKey(`EXAMPLE:${label.unique}`) : uniqueKey(`${isExample ? "EXAMPLE" : "CONTENT"}:${pageOfBand(first)}:${++contentCount}`);
      drafts.push(
        base({
          key,
          parentKey: current.parentKey,
          kind: isExample ? "EXAMPLE" : "CONTENT",
          originalLabel: head ? label.label : null,
          number: head ? label.number : null,
          title: head ? label.title : null,
          pageNumber: pageOfBand(first),
          regions: regionsOf(slices, geometry),
          text: text.plain,
          latex: needsMath ? null : text.latex,
          needsMath,
          confidenceParts: { pattern: 0.9, layout: needsMath ? 0.6 : 0.92, continuity: 0.9 },
          evidence: [
            head ? `rótulo "${label.label}" até o fim do ${label.role === "proof" ? "da demonstração" : label.role === "example" ? "do exemplo" : "do enunciado"}` : "parágrafo de teoria",
            needsMath ? "prosa e conta lidas do recorte" : d.geometry ? "texto da camada e conta refeita pela geometria dos glifos" : "prosa pura: texto da camada",
            ...reasons.map((reason) => `visão: ${reason}`),
          ],
          metadata: {
            visionPrompt: isExample ? d.prompts.exemplo : d.prompts.teoria,
            ...(d.digitalGuard ? { digitalGuard: 1 } : {}),
            ...(head ? { theoryKind: label.role } : {}),
          },
        }),
      );
    });
  }

  function startBlock(label: AlglinLabel | null): void {
    flushBlock();
    block = { label, bands: [], bandPages: [], parentKey: parentKey(), sawSolution: false };
  }

  // ---- Os títulos ----

  function openChapter(page: PageModel, opening: NonNullable<ReadPage["opening"]>): void {
    flushBlock();
    closeGroup();
    const key = uniqueKey(`CHAPTER:${opening.number}`);
    const slices = new Map<number, Extent>();
    grow(slices, page.pageNumber, opening.rect);
    chapter = { key, number: opening.number };
    section = null;
    subsection = null;
    mode = "theory";
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: `Chapter ${opening.number}`,
        number: opening.number,
        title: opening.title,
        pageNumber: page.pageNumber,
        regions: regionsOf(slices, geometry),
        text: `Chapter ${opening.number} ${opening.title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: 0.95 },
        evidence: ["abertura de capítulo"],
      }),
    );
  }

  function openSection(page: PageModel, event: Extract<AlglinEvent, { t: "section" }>, rect: Rect): void {
    flushBlock();
    closeGroup();
    const key = uniqueKey(`${event.level}:${event.number === "" ? event.title : event.number}`);
    const slices = new Map<number, Extent>();
    grow(slices, page.pageNumber, rect);
    if (event.level === "SECTION") {
      section = { key, number: event.number };
      subsection = null;
    } else subsection = { key };
    mode = "theory";
    drafts.push(
      base({
        key,
        parentKey: event.level === "SUBSECTION" ? (section?.key ?? chapter?.key ?? null) : (chapter?.key ?? null),
        kind: event.level,
        originalLabel: event.number === "" ? null : event.number,
        number: event.number === "" ? null : event.number,
        title: event.title,
        pageNumber: page.pageNumber,
        regions: regionsOf(slices, geometry),
        text: `${event.number} ${event.title}`.trim(),
        confidenceParts: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: ["título de seção"],
      }),
    );
  }

  // ---- Os exercícios ----

  function openGroup(page: PageModel, code: string, rect: Rect): void {
    flushBlock();
    closeGroup();
    subsection = null;
    const slices = new Map<number, Extent>();
    grow(slices, page.pageNumber, rect);
    group = { key: uniqueKey(`GROUP:${code}`), code, parentKey: section?.key ?? chapter?.key ?? null, slices, firstPage: page.pageNumber, questions: [] };
    question = null;
    mode = "exercises";
  }

  function closeGroup(): void {
    const closing = group;
    group = null;
    question = null;
    if (!closing || closing.questions.length === 0) return;
    const numbers = closing.questions.map((q) => Number.parseInt(q.number, 10)).filter(Number.isFinite);
    const gaps = numbers.some((n, i) => i > 0 && n <= numbers[i - 1]!);
    const label = `Exercises ${closing.code}`;
    drafts.push(
      base({
        key: closing.key,
        parentKey: closing.parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: label,
        number: closing.code,
        title: label,
        pageNumber: closing.firstPage,
        regions: regionsOf(closing.slices, geometry),
        text: label,
        confidenceParts: { pattern: 0.95, continuity: gaps ? 0.6 : 0.95 },
        evidence: [gaps ? `itens ${numbers[0]}…${numbers.at(-1)} fora de ordem: confira` : `${numbers.length} itens, de ${numbers[0]} a ${numbers.at(-1)}`],
        metadata: { exercise: closing.code },
      }),
    );
    for (const entry of closing.questions) {
      drafts.push(questionOf(closing, entry));
      drafts.push(...entry.figures);
    }
  }

  /** Tira o "N." do começo da primeira faixa do item: o número vai no rótulo, não no enunciado. */
  function withoutNumber(band: Band, label: string): Band {
    const ordered = [...band.spans].sort((a, b) => a.x0 - b.x0).filter((s) => s.text.trim() !== "");
    const lead = ordered[0];
    const mark = ordered[1];
    const bare = label.replace(/\.$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^\\s*${bare}\\.?[†‡∗*]?\\s*`);
    const spans = band.spans.map((s) => {
      if (s === lead) return { ...s, text: s.text.replace(pattern, "") };
      // A chamada de nota ("2.³ Determine"): o número miúdo colado ao rótulo sai com ele.
      if (s === mark && lead !== undefined && lead.text.trim().replace(pattern, "") === "" && s.size < 0.85 * lead.size && /^[\d†‡∗*]$/.test(s.text.trim())) return { ...s, text: "" };
      return s;
    });
    return { ...band, spans };
  }

  function questionOf(owner: Group, entry: Question): DraftItem {
    const bands = entry.bands.map((band, index) => (index === 0 ? withoutNumber(band, entry.label) : band));
    entry.bands.forEach((band, index) => bandPage.set(bands[index]!, entry.bandPages[index]!));
    const views = renderBands(bands);
    const empty = views.every((v) => v.plain.trim() === "");
    const text = renderText(views, false, true);
    const failed = !empty && views.some(failedOf2);
    const label = entry.label;
    // O rótulo sem ponto (Axler: "12") não sairia do enunciado na aprovação, que só reconhece "12." e "12)".
    const lead = /[.)]$/.test(label) ? label : `${label}.`;
    return base({
      key: entry.key,
      parentKey: owner.key,
      kind: "QUESTION",
      originalLabel: label,
      number: entry.number,
      pageNumber: entry.pageNumber,
      regions: regionsOf(entry.slices, geometry),
      text: `${lead} ${text.plain}`.trim(),
      latex: failed || empty ? null : `${lead} ${text.latex}`.trim(),
      needsMath: failed,
      confidenceParts: { pattern: 0.92, layout: failed ? 0.6 : empty ? 0.7 : 0.92, continuity: 0.95 },
      evidence: [
        entry.continued ? "item que atravessa a página" : `exercício "${label}" da seção ${owner.code}`,
        empty ? "só o número: o enunciado é a figura" : failed ? `visão: a camada não explica o item (${[...new Set(views.map((v) => v.reason).filter((r) => r))].join(", ") || "símbolo ilegível"})` : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        exercise: owner.code,
        visionPrompt: d.prompts.item,
        ...(d.digitalGuard ? { digitalGuard: 1 } : {}),
        ...(d.answerless === true ? { answerless: 1 } : {}),
        ...(failed ? { captureNeedsVision: 1 } : {}),
      },
    });
  }
  const failedOf2 = (view: Rendered): boolean => view.failed || hasUnreadable(view.plain);

  // ---- As páginas ----

  for (const page of pages) {
    const read = readAlglinPage(page, d);
    if (read.opening) openChapter(page, read.opening);
    if (chapter === null) continue;
    for (const band of read.bands) bandPage.set(band, page.pageNumber);
    columns.set(page.pageNumber, read.column);
    // As tabelas são figuras inteiras (a legenda e o quadro), na ordem do desenho entre os outros.
    const spots: { readonly spot: FigureSpot; readonly caption: FigureCaption | null; readonly table: boolean }[] = [
      ...read.figures.map((spot) => ({ spot, caption: null as FigureCaption | null, table: false })),
      ...read.tables.map((t) => ({ spot: { rect: t.rect, crop: t.rect, kind: "vector" as const }, caption: t.caption as FigureCaption | null, table: true })),
    ].sort((a, b) => a.spot.rect.y0 - b.spot.rect.y0 || a.spot.rect.x0 - b.spot.rect.x0);
    const usedCaptions = new Set<FigureCaption>(read.tables.map((t) => t.caption));
    let nextFigure = 0;
    const placeFiguresBefore = (y: number): void => {
      while (nextFigure < spots.length && spots[nextFigure]!.spot.rect.y0 <= y) {
        const { spot, caption: own, table } = spots[nextFigure++]!;
        const owner = mode === "exercises" && question !== null ? question : null;
        const caption = own ?? captionFor(spot, read.captions, usedCaptions);
        const draft = figureDraft({
          key: uniqueKey(`FIGURE:p${page.pageNumber}:${Math.round(spot.rect.y0)}`),
          parentKey: owner !== null ? owner.key : parentKey(),
          pageNumber: page.pageNumber,
          page,
          spot,
          bodyWidth: read.column.right - read.column.left,
          caption,
          evidence: table ? "tabela desenhada: a legenda e o quadro inteiros, como figura" : "desenho vetorial do PDF fora da linha de texto: figura (gráfico ou diagrama)",
        });
        if (owner !== null) owner.figures.push(draft);
        else figureDrafts.push({ draft, rect: spot.rect, page });
      }
    };
    // As equações em destaque que são imagem: cada uma é um item próprio, e o parágrafo que a atravessa continua depois dela.
    let nextEquation = 0;
    const placeEquationsBefore = (y: number): void => {
      while (nextEquation < read.equations.length && read.equations[nextEquation]!.rect.y0 <= y) {
        const { rect, label } = read.equations[nextEquation++]!;
        if (mode === "skip" || mode === "exercises") continue;
        flushBlock();
        const slices = new Map<number, Extent>();
        grow(slices, page.pageNumber, rect);
        const number = label === null ? null : label.replace(/[()]/g, "").trim();
        drafts.push(
          base({
            key: uniqueKey(number === null ? `EQUATION:p${page.pageNumber}:${Math.round(rect.y0)}` : `EQUATION:${number}`),
            parentKey: parentKey(),
            kind: "CONTENT",
            originalLabel: label,
            number,
            title: null,
            pageNumber: page.pageNumber,
            regions: regionsOf(slices, geometry),
            text: label ?? "",
            needsMath: true,
            confidenceParts: { pattern: 0.85, layout: 0.7, continuity: 0.9 },
            evidence: ["equação em destaque que o PDF traz como imagem: a visão lê o recorte", label === null ? "sem número impresso" : `equação ${label}`],
            metadata: { visionPrompt: d.prompts.equacao ?? d.prompts.teoria, theoryKind: "equation" },
          }),
        );
        contentCount++;
      }
    };

    const bands = read.bands;
    for (let index = 0; index < bands.length; index++) {
      const band = bands[index]!;
      placeFiguresBefore(band.y0);
      placeEquationsBefore(band.y0);
      const first = leftmost(band);
      if (!first) continue;
      const plain = plainOf(band.spans).trim();
      const event = d.classify({ band, plain, first, page, mode, section, chapter, group: group?.code ?? null, lastQuestion: question !== null && /^\d+$/.test(question.number) ? Number.parseInt(question.number, 10) : null, next: bands.slice(index + 1, index + 4) });

      if (event?.t === "skip") continue;
      if (event?.t === "end") {
        flushBlock();
        closeGroup();
        mode = "skip";
        continue;
      }
      if (event?.t === "section") {
        let rect: Rect = { x0: band.x0, y0: band.y0, x1: band.x1, y1: band.y1 };
        for (let k = 1; k <= (event.extraBands ?? 0) && index + 1 < bands.length; k++) {
          const next = bands[++index]!;
          rect = { x0: Math.min(rect.x0, next.x0), y0: rect.y0, x1: Math.max(rect.x1, next.x1), y1: next.y1 };
        }
        openSection(page, event, rect);
        // O capítulo só de exercícios: a seção abre o grupo dos exercícios dela.
        if (event.thenExercises !== undefined) openGroup(page, event.thenExercises, rect);
        continue;
      }
      if (event?.t === "exercises") {
        openGroup(page, event.group, band);
        continue;
      }
      if (mode === "skip") continue;

      if (mode === "exercises") {
        if (event?.t === "question") {
          if (group === null) openGroup(page, section?.number ?? chapter!.number, band);
          const key = uniqueKey(`QUESTION:${group!.code}:${event.number}`);
          question = { key, number: event.number, label: event.label, pageNumber: page.pageNumber, bands: [band], bandPages: [page.pageNumber], slices: new Map(), figures: [], continued: false };
          grow(question.slices, page.pageNumber, band);
          group!.questions.push(question);
          grow(group!.slices, page.pageNumber, band);
          continue;
        }
        if (event === null || event.t === "label") {
          if (question !== null && group !== null) {
            if (pageOfBand(question.bands.at(-1)!) !== page.pageNumber) question.continued = true;
            question.bands.push(band);
            question.bandPages.push(page.pageNumber);
            grow(question.slices, page.pageNumber, band);
            grow(group.slices, page.pageNumber, band);
          }
        }
        continue;
      }

      // A teoria. O texto miúdo e solto (nota de rodapé, legenda) não é teoria.
      if (band.size < 8.6 && !(band.x1 - band.x0 > 150)) continue;
      if (d.equationBands === true && event === null && isDisplayBand(band, read.column)) {
        bandPage.set(band, page.pageNumber);
        const view = viewOf(band);
        const number = read.numbers.find((n) => Math.abs(n.baseline - band.baseline) <= 5) ?? null;
        // A linha em destaque que mistura prosa e conta ("F = ma, onde ...") não cabe em `\[ \]`: a visão lê.
        const failed = failedOf2(view) || (number !== null && !view.onlyMath);
        if (failed || number !== null) {
          flushBlock();
          const slices = new Map<number, Extent>();
          grow(slices, page.pageNumber, number === null ? band : { x0: band.x0, y0: band.y0, x1: Math.max(band.x1, number.x1), y1: band.y1 });
          const label = number === null ? null : number.text.trim();
          const key = label === null ? null : label.replace(/[()]/g, "").trim();
          const bare = view.bare ?? (view.latex ?? view.plain).replace(/^\$|\$$/g, "");
          drafts.push(
            base({
              key: uniqueKey(key === null ? `EQUATION:p${page.pageNumber}:${Math.round(band.y0)}` : `EQUATION:${key}`),
              parentKey: parentKey(),
              kind: "CONTENT",
              originalLabel: label,
              number: key,
              pageNumber: page.pageNumber,
              regions: regionsOf(slices, geometry),
              text: failed ? (label ?? "") : view.plain,
              latex: failed ? null : `\\[ ${bare} \\]`,
              needsMath: failed,
              confidenceParts: { pattern: 0.85, layout: failed ? 0.6 : 0.9, continuity: 0.9 },
              evidence: [failed ? "equação em destaque que a geometria não leu: a visão lê o recorte" : "equação em destaque lida pela geometria dos glifos", label === null ? "sem número impresso" : `equação ${label}`],
              metadata: { visionPrompt: d.prompts.equacao ?? d.prompts.teoria, theoryKind: "equation" },
            }),
          );
          contentCount++;
          continue;
        }
      }
      if (event?.t === "label") {
        startBlock(event.label);
      } else {
        const previous = block?.bands.at(-1) ?? null;
        const display = isDisplayBand(band, read.column);
        const prevShort = previous !== null && previous.x1 < (d.columnRight?.(previous, page) ?? read.column.right) - 22;
        const prevDisplay = previous !== null && isDisplayBand(previous, columnOf(pageOfBand(previous)));
        const indented = band.x0 >= read.column.left + d.indent;
        const fresh = block === null || (!display && (prevDisplay ? indented : prevShort && (indented || band.x0 <= read.column.left + 3)));
        if (block === null) startBlock(null);
        else if (fresh) {
          // O exemplo do Meyer acaba depois do parágrafo "Solution": o parágrafo seguinte já não é dele.
          const holds = block.label !== null && d.spansParagraphs(block.label) && !(block.sawSolution && block.label.role === "example" && block.label.endY === undefined);
          if (!holds) startBlock(null);
        }
      }
      const current = block!;
      current.bands.push(band);
      current.bandPages.push(page.pageNumber);
      if (/^Solution\b/.test(plain)) current.sawSolution = true;
      // O fim do bloco rotulado: a marca desenhada no fim da linha, ou o que o dialeto diz.
      if (current.label !== null) {
        const mark = d.proofEndsAtMark === true && current.label.role === "proof" && read.marks.some((m) => m.y0 <= band.y1 + 2 && m.y1 >= band.y0 - 2 && m.x1 >= band.x1 - 10);
        const nextBand = bands[index + 1];
        const boxEnd = current.label.endY !== undefined && current.bandPages[0] === page.pageNumber && (band.y1 >= current.label.endY - 1 || (nextBand !== undefined ? nextBand.y0 >= current.label.endY - 1 : current.label.endY - band.y1 < 30));
        if (mark || boxEnd || (d.blockEnds?.({ label: current.label, bands: current.bands }, band, page, bands[index + 1]) ?? false)) flushBlock();
      }
    }
    placeFiguresBefore(Number.POSITIVE_INFINITY);
    placeEquationsBefore(Number.POSITIVE_INFINITY);
  }
  flushBlock();
  closeGroup();
  return placeFigures(drafts, figureDrafts);
}
