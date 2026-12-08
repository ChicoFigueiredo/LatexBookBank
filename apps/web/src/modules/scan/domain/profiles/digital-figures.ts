import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import type { FigureKind } from "../figures";
import type { DraftItem } from "../capture-profile";
import type { Graphic, TextSpan } from "../page";
import type { Rect } from "./algebra-layout";

/**
 * A figura nos livros de PDF digital (Stewart e Larson): gráfico, diagrama e tabela desenhada que o
 * exercício, o exemplo ou a teoria trazem ao lado do texto (ADR 0005, D58).
 *
 * A camada de texto do PDF entrega o gráfico como um **retângulo fundido** de traços (`graphics`) com os
 * rótulos de eixo como texto de verdade por cima. A figura é o retângulo mais os rótulos que o cercam — é
 * isso que o recorte leva — e o que está dentro dela nunca é texto do enunciado.
 *
 * O que **não** é figura, medido nos dois livros:
 *
 * - a moldura em volta de texto (o quadro de teoria do Stewart, a caixa "¿CÓMO LO VE?" do Larson, a faixa do
 *   título da seção): tem texto de corpo dentro. O gráfico só tem rótulo, em corpo menor que o da prosa;
 * - a chave de função por partes, que o Larson desenha como traço de 36×47 pt com as linhas da função em
 *   corpo de prosa ao lado: o mesmo critério a pega.
 *
 * Dentro de uma moldura grande ainda pode haver gráfico (o item 79 do Larson mora na caixa bege): ele só
 * existe nos traços soltos (`pieces`), e é daí que sai, agrupado.
 */

/** O corpo a partir do qual um trecho é prosa, e não rótulo de gráfico (o rótulo do Stewart tem 8 a 8,5 pt). */
export const BODY_TEXT_SIZE = 8.8;

export interface FigureSpot {
  /** O que o desenho ocupa. */
  readonly rect: Rect;
  /** O que vai para o arquivo: o desenho e os rótulos que o cercam. */
  readonly crop: Rect;
  readonly kind: FigureKind;
}

export interface FigureSpotInput {
  readonly graphics: readonly Graphic[];
  /** Os traços como foram desenhados, sem a fusão — para achar o gráfico dentro de uma moldura. */
  readonly pieces?: readonly Graphic[] | undefined;
  /** Todos os trechos da página, sem filtro. */
  readonly spans: readonly TextSpan[];
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** Onde os rótulos podem estar em volta do desenho: dentro dele, mais esta folga em cada lado. */
  readonly labelReach: { readonly x: number; readonly top: number; readonly bottom: number };
  /** O trecho que é do enunciado mesmo estando ao lado do gráfico (o número do exercício): nem prosa da moldura, nem rótulo. */
  readonly ignore?: (span: TextSpan) => boolean;
  /** Acima disto, em pontos, nada é figura (o cabeçalho corrente). */
  readonly top?: number;
}

const width = (rect: Rect): number => rect.x1 - rect.x0;
const height = (rect: Rect): number => rect.y1 - rect.y0;
const centerX = (rect: Rect): number => (rect.x0 + rect.x1) / 2;
const centerY = (rect: Rect): number => (rect.y0 + rect.y1) / 2;
const area = (rect: Rect): number => Math.max(0, width(rect)) * Math.max(0, height(rect));

const merge = (a: Rect, b: Rect): Rect => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

function gap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const dy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
  return Math.hypot(dx, dy);
}

const hasInk = (span: TextSpan): boolean => span.text.trim() !== "";
const isInside = (span: TextSpan, rect: Rect): boolean => centerX(span) >= rect.x0 && centerX(span) <= rect.x1 && centerY(span) >= rect.y0 && centerY(span) <= rect.y1;

/** O trecho é prosa do livro, e não rótulo de desenho? */
const isProse = (span: TextSpan): boolean => hasInk(span) && span.size >= BODY_TEXT_SIZE;

/** Agrupa traços que se tocam ou quase: o gráfico solto de uma moldura. */
function clusters(pieces: readonly Rect[], reach: number): Rect[] {
  const groups: Rect[] = [];
  for (const piece of pieces) {
    const touched = groups.filter((group) => gap(group, piece) <= reach);
    if (touched.length === 0) {
      groups.push({ ...piece });
      continue;
    }
    let joined = touched.reduce((acc, group) => merge(acc, group), piece as Rect);
    for (const group of touched) groups.splice(groups.indexOf(group), 1);
    // Um traço pode ligar dois grupos que não se conheciam: o laço refaz a junção até estabilizar.
    for (let again = true; again; ) {
      again = false;
      const more = groups.filter((group) => gap(group, joined) <= reach);
      for (const group of more) {
        joined = merge(joined, group);
        groups.splice(groups.indexOf(group), 1);
        again = true;
      }
    }
    groups.push(joined);
  }
  return groups;
}

const kindOfGraphics = (rect: Rect, graphics: readonly Graphic[]): FigureKind => {
  const inside = graphics.filter((g) => overlapArea(g, rect) > 0.5 * area(g));
  const image = inside.some((g) => g.kind === "image");
  const drawing = inside.some((g) => g.kind === "drawing");
  return image && drawing ? "mixed" : image ? "raster" : "vector";
};

/**
 * Os desenhos da página que são figura, com a caixa do recorte.
 *
 * Ordenados de cima para baixo e da esquerda para a direita.
 */
export function figureSpots(input: FigureSpotInput): FigureSpot[] {
  const top = input.top ?? 0;
  const sized = (rect: Rect): boolean =>
    width(rect) >= input.minWidth && height(rect) >= input.minHeight && width(rect) <= input.maxWidth && height(rect) <= input.maxHeight && rect.y0 >= top;

  const candidates = input.graphics.filter((g) => (g.kind === "drawing" || g.kind === "image") && sized(g));
  const leaves: Rect[] = [];

  for (const candidate of candidates) {
    const prose = input.spans.filter((span) => isProse(span) && isInside(span, candidate) && !(input.ignore?.(span) ?? false));
    if (prose.length === 0) {
      leaves.push(candidate);
      continue;
    }
    // Moldura em volta de texto. Só uma moldura grande pode guardar um gráfico, e ele está nos traços soltos.
    if (width(candidate) < 120 || height(candidate) < 90 || input.pieces === undefined) continue;
    const inner = input.pieces.filter(
      (piece) =>
        piece.kind === "drawing" &&
        centerX(piece) >= candidate.x0 &&
        centerX(piece) <= candidate.x1 &&
        centerY(piece) >= candidate.y0 &&
        centerY(piece) <= candidate.y1 &&
        // A borda da moldura e os fios que a cruzam não são o gráfico.
        width(piece) < width(candidate) * 0.7 &&
        height(piece) < height(candidate) * 0.7 &&
        // E o traço que é a letra ou o sinal da conta, sobre a linha de texto, também não.
        !prose.some((span) => overlapArea(span, piece) > 0.3 * area(piece)),
    );
    for (const group of clusters(inner, 10)) {
      if (width(group) < input.minWidth || height(group) < input.minHeight) continue;
      // O grupo não pode comer a prosa da caixa: um gráfico é um bloco, e a prosa está em volta dele.
      const eaten = prose.filter((span) => overlapArea(span, group) > 0.5 * area(span));
      if (eaten.length > 0) continue;
      leaves.push(group);
    }
  }

  // A mesma figura vem duas vezes quando há imagem e traço no mesmo lugar: fica a maior.
  const unique: Rect[] = [];
  for (const leaf of [...leaves].sort((a, b) => area(b) - area(a))) {
    if (unique.some((kept) => overlapArea(kept, leaf) > 0.6 * area(leaf))) continue;
    unique.push(leaf);
  }

  const spots = unique.map((rect): FigureSpot => {
    const reach = { x0: rect.x0 - input.labelReach.x, x1: rect.x1 + input.labelReach.x, y0: rect.y0 - input.labelReach.top, y1: rect.y1 + input.labelReach.bottom };
    let crop: Rect = rect;
    for (const span of input.spans) {
      if (!hasInk(span) || span.size >= BODY_TEXT_SIZE || (input.ignore?.(span) ?? false)) continue;
      if (centerX(span) < reach.x0 || centerX(span) > reach.x1 || centerY(span) < reach.y0 || centerY(span) > reach.y1) continue;
      crop = merge(crop, span);
    }
    return { rect, crop, kind: kindOfGraphics(rect, input.graphics) };
  });

  return spots.sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
}

/** O rótulo da figura impresso embaixo dela: "FIGURA 3", "Figura 1.2". */
export interface FigureCaption {
  readonly label: string;
  readonly text: string | null;
  readonly rect: Rect;
}

/** A legenda mais próxima abaixo do desenho, sem que ele a atravesse. Cada legenda serve a uma figura só. */
export function captionFor(spot: FigureSpot, captions: readonly FigureCaption[], used: Set<FigureCaption>): FigureCaption | null {
  const near = captions
    .filter((caption) => !used.has(caption) && caption.rect.y0 >= spot.rect.y1 - 14 && caption.rect.y0 - spot.rect.y1 <= 40)
    .map((caption) => ({ caption, dx: Math.max(0, Math.max(spot.rect.x0, caption.rect.x0) - Math.min(spot.rect.x1, caption.rect.x1)) }))
    .filter((entry) => entry.dx <= 20)
    .sort((a, b) => a.dx - b.dx || a.caption.rect.y0 - b.caption.rect.y0)[0];
  if (!near) return null;
  used.add(near.caption);
  return near.caption;
}

const PAD = 3;

/** O item `FIGURE` do rascunho, no formato que o recorte e a aprovação já conhecem. */
export function figureDraft(input: {
  readonly key: string;
  readonly parentKey: string | null;
  readonly pageNumber: number;
  readonly page: { readonly width: number; readonly height: number };
  readonly spot: FigureSpot;
  /** A largura que o corpo do texto tem no livro: a figura sai com a mesma proporção dela. */
  readonly bodyWidth: number;
  readonly caption: FigureCaption | null;
  readonly evidence: string;
}): DraftItem {
  const { spot, caption } = input;
  const padded: Rect = { x0: spot.crop.x0 - PAD, y0: spot.crop.y0 - PAD, x1: spot.crop.x1 + PAD, y1: spot.crop.y1 + PAD };
  return {
    key: input.key,
    parentKey: input.parentKey,
    kind: "FIGURE",
    originalLabel: caption?.label ?? null,
    number: null,
    title: caption?.text ?? null,
    pageNumber: input.pageNumber,
    printedPage: null,
    regions: [{ pageNumber: input.pageNumber, box: toNormalizedBox(padded, input.page), role: "ILLUSTRATION" as const }],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: { layout: 0.85, pattern: 0.75 },
    evidence: [input.evidence, caption === null ? "sem legenda impressa" : `legenda "${caption.label}"`],
    metadata: {
      figureKind: spot.kind,
      widthFraction: Math.min(1, Math.round((width(padded) / input.bodyWidth) * 100) / 100),
    },
    lines: [],
  };
}

/**
 * A mesma figura vira um item só: onde ela cai na ordem do livro.
 *
 * Os parágrafos de teoria fecham depois do fim deles, e a figura nasce quando a página é lida; para a
 * aprovação pôr a figura no lugar certo do corpo, ela vai logo depois do trecho que a precede **na página** —
 * o último do mesmo pai cujo recorte começa acima dela. Sem trecho acima, vai antes do primeiro da página.
 */
export function placeFigures(drafts: readonly DraftItem[], figures: readonly { readonly draft: DraftItem; readonly rect: Rect; readonly page: { readonly width: number; readonly height: number } }[]): DraftItem[] {
  const out = [...drafts];
  const placed: DraftItem[] = [];
  for (const { draft, rect, page } of [...figures].sort((a, b) => a.draft.pageNumber - b.draft.pageNumber || a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0)) {
    const sameParent = out.filter((item) => item.parentKey === draft.parentKey && (item.kind === "CONTENT" || item.kind === "EXAMPLE") && item !== draft);
    const startsAbove = (item: DraftItem): number | null => {
      const region = item.regions.find((r) => r.pageNumber === draft.pageNumber);
      return region ? region.box.y * page.height : null;
    };
    const before = sameParent
      .map((item) => ({ item, y: startsAbove(item) }))
      .filter((entry): entry is { item: DraftItem; y: number } => entry.y !== null && entry.y <= rect.y0 + 2)
      .sort((a, b) => b.y - a.y)[0];
    const index = before
      ? out.indexOf(before.item) + 1
      : (() => {
          const first = sameParent.find((item) => startsAbove(item) !== null);
          return first ? out.indexOf(first) : out.length;
        })();
    // Figura nova depois de figura que já foi posta no mesmo ponto: mantém a ordem da página.
    let at = index;
    while (placed.includes(out[at] as DraftItem)) at++;
    out.splice(at, 0, draft);
    placed.push(draft);
  }
  return out;
}

export { centerX, centerY };
