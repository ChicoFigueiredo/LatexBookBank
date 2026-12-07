import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "./capture-profile";
import type { DocLine, ScanDocument } from "./document";
import type { Graphic, PageModel, TextLine } from "./page";
import type { ProposedRegion } from "./proposal";
import { composeMath, type MathBar, type MathBox, type MathSpan } from "./spatial-math";

/**
 * O texto de cada resolução do livro de resoluções, montado do que a página tem (ADR 0013).
 *
 * **O texto decodificado é a base.** A camada de texto do *Complemento* traz as letras, os números
 * e — pelo decodificador de fontes (`symbol-fonts.ts`) — os símbolos; o que ela não traz é a
 * estrutura: a fração é um numerador, um denominador e um traço desenhado; a raiz é um desenho; a
 * barra de complemento sobre a letra é um traço vetorial; a chave de sistema é um desenho. A
 * geometria (`spatial-math.ts`) devolve a estrutura. A visão só entra onde ela não explica — e lê o
 * recorte **daquela linha**, e não da resolução inteira.
 *
 * Três passos, todos por posição:
 *
 * 1. **Faixas.** As linhas que se tocam na vertical — a conta inteira, com a fração e o expoente —
 *    são uma faixa. O número da resolução ("83.") está na mesma faixa da primeira conta, e é a faixa,
 *    e não a linha, que diz de quem a conta é: a raiz alta de uma conta faz a linha dela começar
 *    *acima* da linha do número, e a leitura por linha dava a primeira conta da 83 à 82.
 * 2. **Dono.** Cada faixa é da resolução cujo número abriu a faixa anterior mais próxima; a figura,
 *    pela posição dela. O capítulo fecha a resolução.
 * 3. **Texto.** Cada faixa vira LaTeX pela geometria; a que não se explica leva um marcador, e a
 *    resolução guarda o recorte dela para a visão (`metadata.visionBoxes`).
 *
 * É determinístico e conservador: onde a leitura não tem certeza, devolve a faixa à visão em vez de
 * montar errado. Se o número de resoluções que acha não é o que o percurso achou, devolve os itens
 * como vieram.
 */

export interface LayoutRules {
  /** A linha é a do número da resolução ("83.", em negrito, na margem). */
  isNumber(line: TextLine): boolean;
  /** A linha é a de um capítulo — que fecha a resolução aberta. */
  isChapter(line: TextLine): boolean;
}

export interface LayoutContext {
  readonly doc: ScanDocument;
  /** O documento com as linhas que as figuras engoliram: a conta que o detector tomou por figura. */
  readonly full?: ScanDocument;
  readonly pages: readonly PageModel[];
}

/** O marcador de uma faixa entregue à visão, no modelo do texto: `` + índice + ``. */
export const VISION_OPEN = "";
export const VISION_CLOSE = "";
/** O marcador do lugar de uma figura, no modelo do texto: `` + chave + ``. */
export const FIGURE_OPEN = "";
export const FIGURE_CLOSE = "";

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Band {
  readonly page: number;
  readonly lines: DocLine[];
  rect: Rect;
  /** A linha do número, quando a faixa abre uma resolução. */
  number: DocLine | null;
  chapter: boolean;
  pieces: Graphic[];
}

const isRule = (piece: Rect): boolean => piece.y1 - piece.y0 <= 1.2 && piece.x1 - piece.x0 >= 2;
const isDot = (piece: Rect): boolean => piece.x1 - piece.x0 <= 3 && piece.y1 - piece.y0 <= 3;
const center = (rect: Rect): { x: number; y: number } => ({ x: (rect.x0 + rect.x1) / 2, y: (rect.y0 + rect.y1) / 2 });
const inside = (point: { x: number; y: number }, rect: Rect, slack = 0): boolean =>
  point.x >= rect.x0 - slack && point.x <= rect.x1 + slack && point.y >= rect.y0 - slack && point.y <= rect.y1 + slack;

/* ------------------------------------------------------------------------------------------------
 * Faixas
 * ---------------------------------------------------------------------------------------------- */

/**
 * Quem é de quem, por posição.
 *
 * Duas linhas são da mesma conta quando (a) se sobrepõem de verdade — o corpo menor de uma tem de
 * cobrir mais da metade da outra; (b) uma barra de fração as liga — a que tem texto logo acima, a
 * que tem texto logo abaixo, e a linha de base que fica entre as duas, que é a conta em que a
 * fração está; ou (c) uma chave ou raiz alta as cobre. A sobreposição pequena **não** une: o
 * denominador que desce sobre a linha de baixo (a 6,6 pt dela) fundia dois parágrafos.
 */
function bandsOfPage(page: number, lines: readonly DocLine[], pieces: readonly Graphic[], layout: LayoutRules): Band[] {
  const sorted = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const parent = sorted.map((_, index) => index);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const chapters = new Set(sorted.flatMap((line, index) => (layout.isChapter(line) ? [index] : [])));
  const union = (a: number, b: number) => {
    if (chapters.has(a) || chapters.has(b)) return;
    parent[find(a)] = find(b);
  };

  // (a) sobreposição de verdade
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]!;
      const b = sorted[j]!;
      if (b.y0 > a.y1) break;
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (overlap >= 0.6 * Math.min(a.y1 - a.y0, b.y1 - b.y0)) union(i, j);
    }
  }

  // (b) a barra de fração
  for (const bar of pieces.filter(isRule)) {
    const y = (bar.y0 + bar.y1) / 2;
    const upper: number[] = [];
    const lower: number[] = [];
    let numeratorBase = -Infinity;
    let denominatorBase = Infinity;
    sorted.forEach((line, index) => {
      for (const span of line.spans) {
        if (span.text.trim() === "") continue;
        const c = (span.x0 + span.x1) / 2;
        if (c < bar.x0 - 0.8 || c > bar.x1 + 0.8) continue;
        if (span.baseline <= y + 0.1 * span.size && span.baseline > y - 1.15 * span.size) {
          upper.push(index);
          numeratorBase = Math.max(numeratorBase, span.baseline);
        } else if (span.baseline > y + 0.6 * span.size && span.baseline < y + 1.9 * span.size) {
          lower.push(index);
          denominatorBase = Math.min(denominatorBase, span.baseline);
        }
      }
    });
    if (upper.length === 0 || lower.length === 0) continue;
    const members = new Set([...upper, ...lower]);
    sorted.forEach((line, index) => {
      if (line.spans.some((span) => span.text.trim() !== "" && span.baseline > numeratorBase + 0.5 && span.baseline < denominatorBase - 0.5)) members.add(index);
    });
    const [first, ...others] = [...members];
    for (const other of others) union(first!, other);
  }

  // (c) a chave ou a raiz alta cobre as linhas de base que estão no vão dela
  for (const piece of pieces) {
    const h = piece.y1 - piece.y0;
    const w = piece.x1 - piece.x0;
    // Só a chave: a elipse de um diagrama ao lado da conta não une as linhas que passam por ela.
    if (h < 14 || isRule(piece) || w > 12 || h / w < 1.8) continue;
    const members: number[] = [];
    sorted.forEach((line, index) => {
      if (line.spans.some((span) => span.text.trim() !== "" && span.baseline >= piece.y0 + 3 && span.baseline <= piece.y1 + 1)) members.push(index);
    });
    const [first, ...others] = members;
    if (first === undefined) continue;
    for (const other of others) union(first, other);
  }

  const groups = new Map<number, DocLine[]>();
  sorted.forEach((line, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), line]));
  return [...groups.values()]
    .map((group): Band => {
      const ordered = [...group].sort((a, b) => a.order - b.order);
      return {
        page,
        lines: ordered,
        rect: {
          x0: Math.min(...group.map((l) => l.x0)),
          y0: Math.min(...group.map((l) => l.y0)),
          x1: Math.max(...group.map((l) => l.x1)),
          y1: Math.max(...group.map((l) => l.y1)),
        },
        number: ordered.find((line) => layout.isNumber(line)) ?? null,
        chapter: ordered.some((line) => layout.isChapter(line)),
        pieces: [],
      };
    })
    .sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
}

/* ------------------------------------------------------------------------------------------------
 * Uma faixa em LaTeX
 * ---------------------------------------------------------------------------------------------- */

const LABEL = /^\(?([a-z])\)\s*/;

interface Rendered {
  readonly latex: string;
  readonly plain: string;
  /** A geometria não se explicou: o recorte vai à visão. */
  readonly failed: boolean;
}

const plainOf = (band: Band): string =>
  band.lines
    .map((line) => (line === band.number ? line.text.replace(/^\s*\d{1,4}\s?\.\s*/, "") : line.text))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** O traço de uma equação que a leitura sabe ler: barra, raiz, círculo ou chave. */
function classify(band: Band, spans: readonly MathSpan[]): { bars: MathBar[]; boxes: MathBox[]; unexplained: boolean } {
  const bars: MathBar[] = [];
  const boxes: MathBox[] = [];
  let unexplained = false;
  for (const piece of band.pieces) {
    const w = piece.x1 - piece.x0;
    const h = piece.y1 - piece.y0;
    if (isDot(piece)) continue;
    if (isRule(piece)) {
      bars.push({ x0: piece.x0, x1: piece.x1, y: (piece.y0 + piece.y1) / 2 });
      continue;
    }
    const glyphsIn = (rect: Rect) =>
      spans.filter((span) => {
        const mid = span.baseline - 0.3 * span.size;
        return span.x1 > rect.x0 && span.x0 < rect.x1 && mid >= rect.y0 && mid <= rect.y1;
      });
    // A barra inclinada do "∄": o livro desenha o ∃ na fonte e a barra à parte, sobre ele.
    if (w <= 8 && h >= 5 && h <= 14 && spans.some((span) => span.text.includes("∄") && span.x1 >= piece.x0 - 1 && span.x0 <= piece.x1 + 1 && Math.abs(span.baseline - piece.y1) <= 4)) continue;
    if (w >= 1.5 && w <= 12 && h >= 14 && h / w >= 1.8) {
      boxes.push({ kind: "brace", x0: piece.x0, x1: piece.x1, y0: piece.y0, y1: piece.y1 });
      continue;
    }
    if (Math.abs(w - h) <= 2 && h >= 8 && h <= 18 && glyphsIn(piece).length > 0) {
      boxes.push({ kind: "circle", x0: piece.x0, x1: piece.x1, y0: piece.y0, y1: piece.y1 });
      continue;
    }
    if (h >= 7 && h <= 42 && w >= 7) {
      const hook = 0.42 * h;
      const content = glyphsIn({ x0: piece.x0 + hook - 0.5, x1: piece.x1 + 0.8, y0: piece.y0, y1: piece.y1 + 3 });
      if (content.length > 0) {
        boxes.push({ kind: "radical", x0: piece.x0, x1: piece.x1, y0: piece.y0, y1: piece.y1 });
        continue;
      }
    }
    unexplained = true;
  }
  return { bars, boxes, unexplained };
}

/**
 * O trecho do número da resolução, na linha que o tem: "48.", "1000.", ou o algarismo e o ponto em
 * trechos separados ("32" e "."). O algarismo sem ponto só conta se o ponto vem logo depois.
 */
const isNumberPart = (line: DocLine, index: number): boolean => {
  const text = line.spans[index]?.text.trim() ?? "";
  if (/^\d{1,4}\.$/.test(text)) return true;
  if (index === 0) return /^\d{1,4}$/.test(text) && line.spans[1]?.text.trim() === ".";
  return index === 1 && text === "." && /^\d{1,4}$/.test(line.spans[0]?.text.trim() ?? "");
};

/** Os trechos da faixa, sem o número da resolução e sem o rótulo de letra ("a)") do começo. */
function spansOf(band: Band): { spans: MathSpan[]; label: string | null } {
  const spans: MathSpan[] = [];
  for (const line of band.lines) {
    line.spans.forEach((span, index) => {
      if (span.text.trim() === "") return;
      // O número da resolução é do nó, e não do texto dela.
      if (band.number === line && index <= 1 && isNumberPart(line, index)) return;
      spans.push({ text: span.text, x0: span.x0, x1: span.x1, baseline: span.baseline, size: span.size, prose: false });
    });
  }
  spans.sort((a, b) => a.x0 - b.x0);
  const first = spans[0];
  const found = first ? LABEL.exec(first.text) : null;
  if (!first || !found) return { spans, label: null };
  // O rótulo é texto de lista: sai do trecho, e o resto do trecho perde a largura proporcional.
  const chars = [...first.text];
  const cut = found[0].length;
  const width = (first.x1 - first.x0) * (cut / Math.max(1, chars.length));
  const rest = first.text.slice(cut);
  const others = spans.slice(1);
  return {
    spans: rest.trim() === "" ? others : [{ ...first, text: rest, x0: first.x0 + width }, ...others],
    label: `${found[1]})`,
  };
}

/** Fração e chave no texto corrido ficam pequenas em `$ $`: o corpo de tela as devolve ao tamanho. */
function displayStyle(latex: string): string {
  const parts = latex.split(/(?<!\\)\$/);
  if (parts.length < 3) return latex;
  return parts
    .map((part, index) => (index % 2 === 1 && /\\(?:frac|sqrt|begin\{cases\})/.test(part) ? `\\displaystyle ${part}` : part))
    .map((part, index) => (index % 2 === 1 ? `$${part}$` : part))
    .join("");
}

function renderBand(band: Band): Rendered {
  const plain = plainOf(band);
  const { spans, label } = spansOf(band);
  const prefix = label === null ? "" : `${label} `;
  if (spans.length === 0) return { latex: prefix.trim(), plain, failed: false };

  const found = classify(band, spans);
  // Os glifos ilegíveis em fila (a chave desenhada com peças) são um só marcador no texto de reserva.
  const fallback = { latex: `${prefix}${escapeLatexText(plain.replace(LABEL, "").replace(/\uF8FF[\uF8FF\s]*\uF8FF/g, "\uF8FF"))}`.trim(), plain, failed: true };
  if (found.unexplained) return fallback;
  const composed = composeMath(spans, found.bars, { boxes: found.boxes, lexicon: true });
  if (composed === null) return fallback;
  const body = composed.onlyMath ? displayStyle(`$${composed.latex}$`) : displayStyle(composed.latex);
  return { latex: `${prefix}${body}`.trim(), plain, failed: false };
}

/* ------------------------------------------------------------------------------------------------
 * Parágrafos
 * ---------------------------------------------------------------------------------------------- */

interface Block {
  readonly page: number;
  readonly y0: number;
  readonly band?: Band;
  readonly figure?: DraftItem;
}

/** Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha. */
function joinLatex(parts: readonly string[]): string {
  let text = "";
  for (const piece of parts.map((p) => p.trim()).filter((p) => p !== "")) {
    if (/[A-Za-zÀ-ú]-$/.test(text) && /^\p{Ll}/u.test(piece)) text = text.slice(0, -1) + piece;
    else text = text === "" ? piece : `${text} ${piece}`;
  }
  return text;
}

/* ------------------------------------------------------------------------------------------------
 * A página inteira
 * ---------------------------------------------------------------------------------------------- */

const pointsOf = (draft: DraftItem, pages: ReadonlyMap<number, PageModel>): { page: number; rect: Rect } | null => {
  const region = draft.regions[0];
  const page = region ? pages.get(region.pageNumber) : undefined;
  if (!region || !page) return null;
  return {
    page: region.pageNumber,
    rect: {
      x0: region.box.x * page.width,
      y0: region.box.y * page.height,
      x1: (region.box.x + region.box.width) * page.width,
      y1: (region.box.y + region.box.height) * page.height,
    },
  };
};

/**
 * O desenho que é parte da conta — a chave, o teto da raiz, a cadeia de raízes, a barra de fração —
 * e que o detector de figuras agrupou como se fosse uma, engolindo como "rótulos" as linhas da conta
 * (a p. 14 do vol. 1 tem quatro). Todo traço dele se explica como peça de equação; a reta numérica
 * tem ponto e ponta de seta (2 a 8 pt nos dois lados) e o diagrama tem elipse, e nenhum se explica.
 */
function isEquationDrawing(draft: DraftItem, rect: Rect, pieces: readonly Graphic[], lines: readonly DocLine[]): boolean {
  if (draft.kind !== "FIGURE" || draft.metadata["figureKind"] !== "vector") return false;
  const inRect = pieces.filter((piece) => inside(center(piece), rect, 1));
  if (inRect.length === 0) return false;
  const page = draft.regions[0]?.pageNumber;
  const covered = (piece: Graphic): boolean =>
    lines.some(
      (line) =>
        line.pageNumber === page &&
        line.x1 >= piece.x0 &&
        line.x0 <= piece.x1 &&
        line.y1 >= piece.y0 - 2 &&
        line.y0 <= piece.y1 + 2 &&
        line.spans.some((span) => span.text.trim() !== "" && span.x1 > piece.x0 && span.x0 < piece.x1 && span.baseline >= piece.y1 - 4.5 && span.baseline <= piece.y1 + 1.5),
    );
  return inRect.every((piece) => {
    const w = piece.x1 - piece.x0;
    const h = piece.y1 - piece.y0;
    if (isDot(piece) || isRule(piece)) return true;
    if (w >= 1.5 && w <= 12 && h >= 14 && h / w >= 1.8) return true;
    // Raiz ou círculo: um desenho com texto dentro.
    return h >= 7 && h <= 42 && w >= 7 && covered(piece);
  }) && !inRect.some((piece) => {
    const w = piece.x1 - piece.x0;
    const h = piece.y1 - piece.y0;
    return w >= 2 && w <= 8 && h >= 2 && h <= 8 && !isDot(piece);
  });
}

/** O rótulo de uma reta numérica ("x", "– 3", "1 4", "I ∩ II", "– + – +"): é da figura. */
const isFigureLabel = (band: Band): boolean =>
  band.number === null &&
  !band.chapter &&
  band.lines.every((line) => line.text.trim().length <= 14) &&
  band.lines.every((line) => /^[xyIV\d +\-−–/.,∩()]*$/.test(line.text.trim()));

export function layoutResolutions(
  drafts: readonly DraftItem[],
  context: LayoutContext,
  layout: LayoutRules,
): readonly DraftItem[] {
  const resolutions = drafts.filter((draft) => draft.kind === "RESOLUTION");
  if (resolutions.length === 0) return drafts;

  const pageModels = new Map(context.pages.map((page) => [page.pageNumber, page]));
  const figures = drafts
    .filter((draft) => draft.kind === "FIGURE")
    .flatMap((draft) => {
      const at = pointsOf(draft, pageModels);
      return at ? [{ draft, page: at.page, rect: { ...at.rect } }] : [];
    });
  const dropped = new Set<string>();
  const lineSource = (context.full ?? context.doc).lines;
  const equationDrawings = new Set(
    figures
      .filter((f) => isEquationDrawing(f.draft, f.rect, pageModels.get(f.page)?.pieces ?? [], lineSource))
      .map((f) => f.draft.key),
  );

  // 1. As faixas de cada página: com as linhas que a figura-que-é-conta engoliu, e sem as que são
  // rótulo de figura de verdade (o recorte da figura as leva).
  const realRects = figures.filter((f) => !equationDrawings.has(f.draft.key));
  const linesByPage = new Map<number, DocLine[]>();
  for (const line of lineSource) {
    if (!layout.isNumber(line) && !layout.isChapter(line) && realRects.some((f) => f.page === line.pageNumber && inside(center(line), f.rect))) continue;
    const list = linesByPage.get(line.pageNumber) ?? [];
    list.push(line);
    linesByPage.set(line.pageNumber, list);
  }
  const bandsByPage = new Map<number, Band[]>();
  for (const [page, lines] of linesByPage) {
    const model = pageModels.get(page);
    const pieces = model?.pieces ?? [];
    const bands = bandsOfPage(page, lines, pieces, layout);
    // Cada desenho pequeno é da faixa que o toca — menos os da figura de verdade.
    const realFigures = figures.filter((f) => f.page === page && !equationDrawings.has(f.draft.key));
    // O rótulo curto colado numa figura é dela: a faixa sai do texto e o recorte da figura o cobre.
    for (const f of realFigures) {
      for (let k = bands.length - 1; k >= 0; k--) {
        const band = bands[k]!;
        const r = band.rect;
        const near =
          inside(center(r), { x0: f.rect.x0 - 24, x1: f.rect.x1 + 24, y0: f.rect.y0 - 18, y1: f.rect.y1 + 22 }) && isFigureLabel(band);
        if (!near) continue;
        f.rect = { x0: Math.min(f.rect.x0, r.x0), y0: Math.min(f.rect.y0, r.y0), x1: Math.max(f.rect.x1, r.x1), y1: Math.max(f.rect.y1, r.y1) };
        bands.splice(k, 1);
      }
    }
    for (const piece of pieces) {
      if (isDot(piece)) continue;
      const c = center(piece);
      if (realFigures.some((f) => inside(c, f.rect, 1))) continue;
      let best: Band | null = null;
      let distance = Infinity;
      for (const band of bands) {
        const grown = { x0: band.rect.x0 - 6, x1: band.rect.x1 + 6, y0: band.rect.y0 - 5, y1: band.rect.y1 + 5 };
        if (!inside(c, grown)) continue;
        const d = Math.abs(c.y - (band.rect.y0 + band.rect.y1) / 2);
        if (d < distance) {
          distance = d;
          best = band;
        }
      }
      if (best) best.pieces.push(piece);
    }
    // As figuras que a absorção fez sobrepor são uma só.
    for (let a = 0; a < realFigures.length; a++) {
      const keep = realFigures[a]!;
      if (dropped.has(keep.draft.key)) continue;
      for (let b = a + 1; b < realFigures.length; b++) {
        const other = realFigures[b]!;
        if (dropped.has(other.draft.key)) continue;
        const w = Math.min(keep.rect.x1, other.rect.x1) - Math.max(keep.rect.x0, other.rect.x0);
        const h = Math.min(keep.rect.y1, other.rect.y1) - Math.max(keep.rect.y0, other.rect.y0);
        if (w <= 0 || h <= 0) continue;
        const smaller = Math.min((keep.rect.x1 - keep.rect.x0) * (keep.rect.y1 - keep.rect.y0), (other.rect.x1 - other.rect.x0) * (other.rect.y1 - other.rect.y0));
        if ((w * h) / smaller < 0.5) continue;
        keep.rect = { x0: Math.min(keep.rect.x0, other.rect.x0), y0: Math.min(keep.rect.y0, other.rect.y0), x1: Math.max(keep.rect.x1, other.rect.x1), y1: Math.max(keep.rect.y1, other.rect.y1) };
        dropped.add(other.draft.key);
      }
    }
    for (const band of bands) {
      for (const piece of band.pieces) {
        band.rect = {
          x0: Math.min(band.rect.x0, piece.x0),
          y0: Math.min(band.rect.y0, piece.y0),
          x1: Math.max(band.rect.x1, piece.x1),
          y1: Math.max(band.rect.y1, piece.y1),
        };
      }
    }
    bandsByPage.set(page, bands);
  }

  // A margem direita do texto: onde a linha de prosa cheia acaba. A conta que a alcança sem ser
  // prosa não conta, e a página sem linha cheia não junta linha nenhuma.
  const proseEdge = new Map<number, number>();
  for (const [page, bands] of bandsByPage) {
    const edges = bands
      .filter((band) => band.pieces.length === 0 && band.lines.every((line) => line.mathRatio < 0.2) && band.rect.x1 - band.rect.x0 > 150)
      .map((band) => band.rect.x1);
    if (edges.length > 0) proseEdge.set(page, Math.max(...edges));
  }

  const numbered = [...bandsByPage.values()].flat().filter((band) => band.number !== null).length;
  if (numbered !== resolutions.length) return drafts;

  // 2. O dono de cada faixa e de cada figura.
  const owned = new Map<string, Block[]>();
  const ownerOfFigure = new Map<string, string>();
  const keys = resolutions.map((draft) => draft.key);
  let next = 0;
  let current: string | null = null;
  for (const page of [...new Set([...bandsByPage.keys(), ...figures.map((f) => f.page)])].sort((a, b) => a - b)) {
    const blocks: Block[] = [
      ...(bandsByPage.get(page) ?? []).map((band): Block => ({ page, y0: band.rect.y0, band })),
      ...figures
        .filter((f) => f.page === page && !equationDrawings.has(f.draft.key) && !dropped.has(f.draft.key))
        .map((f): Block => ({ page, y0: f.rect.y0, figure: f.draft })),
    ].sort((a, b) => a.y0 - b.y0 || (a.band ? -1 : 1));
    for (const block of blocks) {
      if (block.band) {
        if (block.band.chapter) {
          current = null;
          continue;
        }
        if (block.band.number !== null) current = keys[next++] ?? null;
        if (current !== null) owned.set(current, [...(owned.get(current) ?? []), block]);
      } else if (block.figure && current !== null) {
        owned.set(current, [...(owned.get(current) ?? []), block]);
        ownerOfFigure.set(block.figure.key, current);
      }
    }
  }
  if (next !== resolutions.length) return drafts;

  // 3. O texto de cada resolução.
  const refined = new Map<string, DraftItem>();
  const ownerOfLine = new Map<string, string>();
  for (const draft of resolutions) {
    const blocks = owned.get(draft.key) ?? [];
    const bands = blocks.flatMap((block) => (block.band ? [block.band] : []));
    for (const band of bands) for (const line of band.lines) ownerOfLine.set(line.id, draft.key);

    // O desenho que é peça da conta não é figura: a faixa o leva (e, se a faixa vai à visão, o recorte
    // dela). Deixá-lo como filho era o recorte truncado de chave no fim da resolução.
    for (const f of figures) if (equationDrawings.has(f.draft.key)) dropped.add(f.draft.key);

    const rendered = new Map<Band, Rendered>(bands.map((band) => [band, renderBand(band)]));
    const failed = bands.filter((band) => rendered.get(band)!.failed);

    // Parágrafos: a linha cheia que continua na seguinte é a mesma frase; o resto, linha própria.
    const visionBoxes: string[] = [];
    const visionFallbacks: string[] = [];
    const visionTexts: string[] = [];
    const figureKeys: string[] = [];
    let template = "";
    const pieces: string[] = [];
    const fallbackPieces: string[] = [];

    const marker = (band: Band): string => {
      const r = rendered.get(band)!;
      if (!r.failed) return r.latex;
      const model = pageModels.get(band.page)!;
      const labelEnd = band.number ? Math.max(...band.number.spans.filter((_, i) => isNumberPart(band.number!, i)).map((s) => s.x1), band.rect.x0) : band.rect.x0;
      const crop: Rect = {
        x0: Math.max(0, (band.number ? labelEnd + 1 : band.rect.x0) - 2),
        y0: Math.max(0, band.rect.y0 - 1.5),
        x1: Math.min(model.width, band.rect.x1 + 2),
        y1: Math.min(model.height, band.rect.y1 + 1.5),
      };
      const box = toNormalizedBox(crop, model);
      visionBoxes.push(`${band.page}|${box.x}|${box.y}|${box.width}|${box.height}`);
      visionFallbacks.push(r.latex);
      visionTexts.push(r.plain);
      return `${VISION_OPEN}${visionBoxes.length - 1}${VISION_CLOSE}`;
    };

    let paragraph: { parts: string[]; fallback: string[]; last: Band | null } = { parts: [], fallback: [], last: null };
    const close = () => {
      if (paragraph.parts.length > 0) {
        pieces.push(joinLatex(paragraph.parts));
        fallbackPieces.push(joinLatex(paragraph.fallback));
      }
      paragraph = { parts: [], fallback: [], last: null };
    };
    for (const block of blocks) {
      if (block.figure) {
        close();
        figureKeys.push(block.figure.key);
        pieces.push(`${FIGURE_OPEN}${block.figure.key}${FIGURE_CLOSE}`);
        fallbackPieces.push("");
        continue;
      }
      const band = block.band!;
      const r = rendered.get(band)!;
      const previous = paragraph.last;
      const edge = proseEdge.get(band.page) ?? Infinity;
      const continues =
        previous !== null &&
        !r.failed &&
        !rendered.get(previous)!.failed &&
        previous.rect.x1 >= edge - 12 &&
        Math.abs(previous.rect.x0 - band.rect.x0) <= 4.5 &&
        !LABEL.test(plainOf(band).replace(/^\d{1,4}\s?\.\s*/, "")) &&
        r.latex !== "" &&
        !/^\\\[/.test(r.latex);
      if (!continues) close();
      paragraph.parts.push(marker(band));
      paragraph.fallback.push(r.latex);
      paragraph.last = band;
    }
    close();
    template = pieces.filter((piece) => piece !== "").join("\n\n");
    const latex = fallbackPieces.filter((piece) => piece !== "").join("\n\n");

    // O texto da camada, como o percurso o dava: a linha do número primeiro.
    const lines = bands.flatMap((band) => band.lines);
    const numberLine = bands.find((band) => band.number !== null)?.number ?? null;
    const ordered = numberLine ? [numberLine, ...lines.filter((line) => line !== numberLine)] : lines;
    const text = ordered.map((line) => line.text).join("\n");

    // As regiões: uma por página, da primeira faixa ao fim do último bloco (figura incluída).
    const regions: ProposedRegion[] = [];
    const pagesOfBlocks = [...new Set(blocks.map((block) => block.page))].sort((a, b) => a - b);
    for (const page of pagesOfBlocks) {
      const model = pageModels.get(page);
      if (!model) continue;
      const rects = blocks
        .filter((block) => block.page === page)
        .map((block) => (block.band ? block.band.rect : figures.find((f) => f.draft === block.figure)!.rect));
      const column = context.doc.slots.find((slot) => slot.pageNumber === page)?.column;
      const rect: Rect = {
        x0: Math.max(0, Math.min(...rects.map((r) => r.x0), column?.x0 ?? Infinity) - 1),
        y0: Math.max(0, Math.min(...rects.map((r) => r.y0)) - 2),
        x1: Math.min(model.width, Math.max(...rects.map((r) => r.x1), column?.x1 ?? 0) + 1),
        y1: Math.min(model.height, Math.max(...rects.map((r) => r.y1)) + 2),
      };
      regions.push({ pageNumber: page, box: toNormalizedBox(rect, model), role: regions.length === 0 ? "PRIMARY" : "CONTINUATION" });
    }

    const hasVision = visionBoxes.length > 0;
    const metadata: Record<string, string | number | readonly string[]> = { ...draft.metadata, composed: 1 };
    if (hasVision || figureKeys.length > 0) metadata["latexTemplate"] = template;
    if (hasVision) {
      metadata["visionBoxes"] = visionBoxes;
      metadata["visionFallbacks"] = visionFallbacks;
      metadata["visionTexts"] = visionTexts;
    }
    if (figureKeys.length > 0) metadata["figureSlots"] = figureKeys;

    refined.set(draft.key, {
      ...draft,
      pageNumber: bands[0]?.page ?? draft.pageNumber,
      regions: regions.length > 0 ? regions : draft.regions,
      text: text !== "" ? text : draft.text,
      latex,
      needsMath: hasVision,
      evidence: [
        ...draft.evidence,
        `texto montado da geometria da página: ${bands.length} faixas${hasVision ? `, ${failed.length} à visão` : ""}`,
      ],
      metadata,
      lines: ordered,
    });
  }

  // 4. Os filhos mudam de dono pela posição; a figura que a conta engoliu sai.
  const figureByKey = new Map(figures.map((f) => [f.draft.key, f]));
  const withRegion = (draft: DraftItem): DraftItem => {
    const f = figureByKey.get(draft.key);
    const model = f ? pageModels.get(f.page) : undefined;
    const region = draft.regions[0];
    if (!f || !model || !region) return draft;
    return { ...draft, regions: [{ ...region, box: toNormalizedBox(f.rect, model) }, ...draft.regions.slice(1)] };
  };
  const childrenOf = new Map<string, DraftItem[]>();
  const rest: DraftItem[] = [];
  for (const draft of drafts) {
    if (draft.kind === "RESOLUTION") continue;
    if (dropped.has(draft.key)) continue;
    let owner: string | null = null;
    if (draft.kind === "FIGURE") owner = ownerOfFigure.get(draft.key) ?? null;
    else if (draft.kind === "ITEM") {
      const anchor = draft.lines[0];
      owner = anchor ? (ownerOfLine.get(anchor.id) ?? null) : null;
    }
    const parentIsResolution = draft.parentKey !== null && keys.includes(draft.parentKey);
    if ((draft.kind === "FIGURE" || draft.kind === "ITEM") && (owner !== null || parentIsResolution)) {
      const key = owner ?? draft.parentKey!;
      childrenOf.set(key, [...(childrenOf.get(key) ?? []), { ...withRegion(draft), parentKey: key }]);
    } else rest.push(draft);
  }

  const out: DraftItem[] = [];
  for (const draft of drafts) {
    if (draft.kind === "RESOLUTION") {
      out.push(refined.get(draft.key) ?? draft);
      out.push(...(childrenOf.get(draft.key) ?? []));
    } else if (rest.includes(draft)) out.push(draft.kind === "FIGURE" ? withRegion(draft) : draft);
  }
  return out;
}
