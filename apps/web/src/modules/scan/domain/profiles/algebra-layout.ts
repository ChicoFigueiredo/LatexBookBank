import type { Graphic, PageModel, TextSpan } from "../page";
import { composeMath, lastMathFailure, type MathBar, type MathBox, type MathSpan } from "../spatial-math";
import { median, type Extent } from "./ocr-kit";

/**
 * A página da *Álgebra* de Baldor (Nueva Imagen, PDF digital), lida dos trechos de texto: o que é cabeçalho,
 * o que é etiqueta de margem, o que é caixa de exercício, e como se refaz uma linha de conta a partir das
 * posições dos glifos.
 *
 * O PDF é digital: a prosa vem exata. O que muda de lugar é a conta — o expoente é um trecho menor acima da
 * linha de base, o índice um trecho menor abaixo, a fração são dois trechos pequenos com uma barra desenhada
 * entre eles (`RawPage.pieces`), e o operador é da fonte `Symbol`. Quem junta isso é `composeMath`; este
 * arquivo só decide **o quê** entra em cada faixa.
 */

/** A zona útil da página (pontos): o que está fora é marca de corte e sangria da gráfica. */
export const CONTENT_TOP = 38;
export const CONTENT_BOTTOM = 626;
export const CONTENT_LEFT = 20;
export const CONTENT_RIGHT = 436;

export interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Uma faixa: os trechos que se tocam na vertical (a linha, com o expoente e a fração dela). */
export interface Band extends Rect {
  readonly spans: readonly TextSpan[];
  /** A linha de base da conta: a do corpo principal. */
  readonly baseline: number;
  readonly size: number;
}

export interface BoxReading {
  readonly rect: Rect;
  /** O número do círculo da aba ("Ejercicio 17"), ou `null` (caixa que continua da página anterior). */
  readonly number: number | null;
}

export interface ChapterOpening {
  /** "XXXVII"; `null` no capítulo sem número ("Preliminares"). */
  readonly roman: string | null;
  readonly title: string;
  readonly rect: Rect;
}

export interface AlgebraPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** O número impresso da página (o cabeçalho), ou `null`. */
  readonly printed: number | null;
  /** O cabeçalho corrente: o capítulo em que a página está ("Capítulo XXXVII Progresiones"). */
  readonly running: { readonly roman: string; readonly title: string } | null;
  readonly opening: ChapterOpening | null;
  readonly boxes: readonly BoxReading[];
  /** Os trechos da teoria (fora de caixa, sem cabeçalho nem etiqueta). */
  readonly theory: readonly TextSpan[];
  /** O texto lateral (biografia, nota): corpo pequeno e prosa, em duas colunas, fora da teoria. */
  readonly aside: readonly TextSpan[];
  /** Os trechos de cada caixa, na ordem de `boxes`. */
  readonly boxSpans: readonly (readonly TextSpan[])[];
  /** Os números da margem (o número da seção): "47" ao lado do título. */
  readonly margin: readonly { readonly value: number; readonly baseline: number; readonly x0: number }[];
  /** As barras desenhadas (fração, teto de raiz). */
  readonly bars: readonly Graphic[];
  /** As figuras (imagem grande): o que está dentro delas não é texto do livro. */
  readonly figures: readonly Rect[];
}

const BOLD = /bold|black|medium/i;
export const isBold = (span: TextSpan): boolean => span.bold || /bold|black/i.test(span.fontName);
const isSymbolFont = (span: TextSpan): boolean => /symbol/i.test(span.fontName);

const ROMAN = /^[IVXLC]+$/;

const inside = (span: TextSpan, rect: Rect, slack = 0): boolean => {
  const cx = (span.x0 + span.x1) / 2;
  const cy = span.baseline - span.size * 0.3;
  return cx >= rect.x0 - slack && cx <= rect.x1 + slack && cy >= rect.y0 - slack && cy <= rect.y1 + slack;
};

/** O mesmo texto na mesma posição duas vezes (o sombreado do título): fica um só. */
export function dedupe(spans: readonly TextSpan[]): TextSpan[] {
  const kept: TextSpan[] = [];
  for (const span of spans) {
    if (span.text.trim() === "") continue;
    const twin = kept.find((other) => other.text === span.text && Math.abs(other.x0 - span.x0) < 1.5 && Math.abs(other.baseline - span.baseline) < 6);
    if (!twin) kept.push(span);
  }
  return kept;
}

const isThinBar = (g: Graphic): boolean => g.kind === "drawing" && g.y1 - g.y0 <= 1.6 && g.x1 - g.x0 >= 2.2 && g.x1 - g.x0 <= 150;

/** Um traço de menos do expoente ("a⁻³"): o PDF o desenha como traço, não como glifo. */
const isExponentMinus = (g: Graphic): boolean => isThinBar(g) && g.x1 - g.x0 <= 3.4;
/** A barra de fração, ou o traço de complemento: o traço fino que não é sinal de menos. */
export const isFractionBar = (g: Graphic): boolean => isThinBar(g) && !isExponentMinus(g);
/** O sinal de raiz: um desenho só, com o gancho e o teto; vermelho no livro, desenhado, sem glifo. */
const isRadicalSign = (g: Graphic, page: { width: number; height: number }): boolean =>
  g.kind === "drawing" && g.x1 - g.x0 >= 7 && g.x1 - g.x0 <= 130 && g.y1 - g.y0 >= 7.5 && g.y1 - g.y0 <= 40 && g.x0 > 20 && g.x1 < page.width - 15 && g.y0 > CONTENT_TOP && g.y1 < CONTENT_BOTTOM;

/** A abertura de capítulo: "Capítulo" em 14,5, o número romano em 25 e o título em versal em 14. */
function findOpening(spans: readonly TextSpan[]): { opening: ChapterOpening; used: Set<TextSpan> } | null {
  const word = spans.find((s) => s.size >= 14 && s.size <= 15 && /^Cap[ií]tulo$/i.test(s.text.trim()));
  const used = new Set<TextSpan>();
  if (word) {
    used.add(word);
    const number = spans.find((s) => s.size >= 24 && ROMAN.test(s.text.trim()) && Math.abs(s.x0 - word.x1) < 40);
    if (!number) return null;
    used.add(number);
    const titles = spans.filter((s) => s.size >= 13.5 && s.size <= 14.4 && s.baseline > word.baseline && s.baseline < word.baseline + 70 && s.text.trim() !== "");
    for (const t of titles) used.add(t);
    const title = titles
      .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)
      .map((t) => t.text.trim())
      .join(" ");
    if (title === "") return null;
    const all = [word, number, ...titles];
    return {
      opening: {
        roman: number.text.trim(),
        title,
        rect: { x0: Math.min(...all.map((s) => s.x0)), y0: Math.min(...all.map((s) => s.baseline - s.size)), x1: Math.max(...all.map((s) => s.x1)), y1: Math.max(...all.map((s) => s.baseline + 4)) },
      },
      used,
    };
  }
  // "PRELIMINARES": o capítulo sem número, só o título em 14,5.
  const lone = spans.find((s) => s.size >= 14 && s.size <= 15 && /^[\p{Lu}\s]{6,}$/u.test(s.text.trim()) && s.baseline > CONTENT_TOP);
  if (lone) {
    used.add(lone);
    return {
      opening: { roman: null, title: lone.text.trim(), rect: { x0: lone.x0, y0: lone.baseline - lone.size, x1: lone.x1, y1: lone.baseline + 4 } },
      used,
    };
  }
  return null;
}

/** O cabeçalho corrente: "Capítulo XXXVII Progresiones" no alto, com o número da página na ponta. */
function readHeader(spans: readonly TextSpan[]): { printed: number | null; running: AlgebraPage["running"] } {
  const top = spans.filter((s) => s.baseline < CONTENT_TOP - 2 && s.baseline > 10);
  const number = top.find((s) => /^\d{1,3}$/.test(s.text.trim()) && /medium/i.test(s.fontName));
  const text = top
    .filter((s) => s !== number)
    .sort((a, b) => a.x0 - b.x0)
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const match = /^Cap[ií]tulo\s+([IVXLC]+)\s+(.+)$/.exec(text);
  return {
    printed: number ? Number.parseInt(number.text.trim(), 10) : null,
    running: match ? { roman: match[1]!, title: match[2]!.trim() } : null,
  };
}

/** A barra de fração que o livro desenha em dois pedaços (a parte em vermelho do resultado): uma só barra. */
function joinBars(pieces: readonly Graphic[]): Graphic[] {
  const thin = pieces.filter((g) => g.kind === "drawing" && g.y1 - g.y0 <= 1.6 && g.x1 - g.x0 > 3.4);
  const others = pieces.filter((g) => !thin.includes(g));
  const sorted = [...thin].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const out: Graphic[] = [];
  for (const g of sorted) {
    const last = out.at(-1);
    if (last && Math.abs(last.y0 - g.y0) <= 0.4 && g.x0 - last.x1 <= 1.2 && g.x0 >= last.x0) out[out.length - 1] = { ...last, x1: Math.max(last.x1, g.x1) };
    else out.push(g);
  }
  return [...others, ...out];
}

/** Lê uma página: separa o cabeçalho, as etiquetas de margem, as caixas e a teoria. */
export function readAlgebraPage(page: PageModel): AlgebraPage {
  const all = dedupe(page.lines.flatMap((line) => line.spans));
  const header = readHeader(all);
  const inArea = all.filter((s) => s.baseline >= CONTENT_TOP && s.baseline <= CONTENT_BOTTOM && s.x0 >= CONTENT_LEFT - 10 && s.x1 <= CONTENT_RIGHT + 10);

  const found = findOpening(inArea);
  const opening = found?.opening ?? null;
  const used = found?.used ?? new Set<TextSpan>();

  const colorBoxes = page.graphics.filter((g) => g.kind === "color-box");
  const tabs = page.graphics.filter((g) => g.kind === "color-tab");

  // As etiquetas da aba, em 12 pt: "Ejercicio" e "Ejemplos" (giradas — o leitor as vê na horizontal) e o número.
  const labels = inArea.filter((s) => s.size >= 11.5 && s.size <= 12.5 && isBold(s) && /^(Ejercicio|Ejemplos?)$/.test(s.text.trim()));
  const tabNumbers = inArea.filter((s) => s.size >= 11.5 && s.size <= 12.5 && isBold(s) && /^\d{1,3}$/.test(s.text.trim()));

  // Uma mancha creme grande (a ilustração) não é caixa de exercício: a caixa tem a aba, o número ou o item "k.".
  const MARKER = /^\d{1,3}\.$/;
  const realBoxes = colorBoxes.filter((box) => {
    const rect: Rect = { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
    return tabs.some((t) => Math.abs(t.y0 - box.y0) < 14) || inArea.some((s) => isBold(s) && s.size <= 9.6 && MARKER.test(s.text.trim()) && inside(s, rect, 2));
  });
  const boxes: BoxReading[] = realBoxes.map((box) => {
    const rect: Rect = { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
    const tab = tabs.find((t) => Math.abs(t.y0 - box.y0) < 14);
    const near = tabNumbers.filter((n) => n.baseline >= box.y0 - 10 && n.baseline <= box.y0 + 90 && (!tab || (n.x0 >= tab.x0 - 8 && n.x1 <= tab.x1 + 8)));
    const number = near.sort((a, b) => a.baseline - b.baseline)[0];
    return { rect, number: number ? Number.parseInt(number.text.trim(), 10) : null };
  });
  for (const n of tabNumbers) used.add(n);
  for (const l of labels) used.add(l);

  // O número da seção, na margem (esquerda nas páginas pares, direita nas ímpares), em negrito de 10 pt.
  const margin = inArea
    .filter((s) => isBold(s) && s.size >= 9.5 && s.size <= 10.5 && /^\d{1,3}$/.test(s.text.trim()) && (s.x1 <= 46 || s.x0 >= 408) && !used.has(s))
    .map((s) => ({ value: Number.parseInt(s.text.trim(), 10), baseline: s.baseline, x0: s.x0 }));
  for (const s of inArea) if (margin.some((m) => m.baseline === s.baseline && m.x0 === s.x0 && /^\d{1,3}$/.test(s.text.trim()))) used.add(s);

  const figures: Rect[] = page.graphics
    .filter((g) => g.kind === "image" && g.x1 - g.x0 > 60 && g.y1 - g.y0 > 40)
    .map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));

  const boxSpans: TextSpan[][] = boxes.map(() => []);
  const theory: TextSpan[] = [];
  for (const span of inArea) {
    if (used.has(span)) continue;
    const at = boxes.findIndex((b) => inside(span, b.rect, 2));
    if (at >= 0) {
      boxSpans[at]!.push(span);
      continue;
    }
    // Dentro da aba, mas fora da caixa (o "Ejercicio" girado): é etiqueta.
    if (tabs.some((t) => inside(span, t, 3) && isBold(span) && span.size >= 11.5)) continue;
    if (figures.some((f) => inside(span, f, 0))) continue;
    theory.push(span);
  }

  const wordsIn = (text: string): number => (text.match(/\p{L}{3,}/gu) ?? []).length;
  const asideBaselines = theory.filter((s) => s.size <= 8.6 && !s.italic && !isSymbolFont(s) && wordsIn(s.text) >= 2).map((s) => s.baseline);
  const isAside = (s: TextSpan): boolean => s.size <= 8.6 && asideBaselines.some((b) => Math.abs(b - s.baseline) < 1.2);

  return {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    printed: header.printed,
    running: header.running,
    opening,
    boxes,
    theory: theory.filter((s) => !isAside(s)),
    aside: theory.filter(isAside),
    boxSpans,
    margin,
    bars: joinBars((page.pieces ?? []).filter((g) => isThinBar(g) || isRadicalSign(g, page))),
    figures,
  };
}

/**
 * As faixas de um conjunto de trechos: a linha do corpo, com o expoente, o índice e as pontas da fração que
 * pertencem a ela.
 *
 * O corpo é o que tem o corpo do texto (93% do maior); cada trecho menor vai para a linha do corpo mais
 * próxima — e, se uma barra de fração o toca, para a linha da barra (a fração do fim de uma linha cai entre
 * ela e a seguinte, e só a barra diz de quem é). Trechos pequenos sem corpo por perto (a conta em destaque, toda
 * em corpo menor) formam a faixa deles, ligados pelas barras.
 */
export function bandsOf(spans: readonly TextSpan[], pieces: readonly Graphic[]): Band[] {
  const bars = pieces.filter(isFractionBar);
  const list = spans.filter((s) => s.text.trim() !== "");
  if (list.length === 0) return [];
  const parent = list.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  // O corpo é o maior tamanho do texto corrente: o título em negrito maior (11, 12 pt) não faz do texto "pequeno".
  // Um operador `Symbol` solto (o ponto de multiplicação em 17 pt, o parêntese alto) também não define o corpo.
  const plainSizes = list.filter((s) => !(isBold(s) && s.size >= 10.9) && !(isSymbolFont(s) && s.text.trim().length <= 2)).map((s) => s.size);
  const body = Math.max(...(plainSizes.length > 0 ? plainSizes : list.map((s) => s.size)));
  const isMain = list.map((s) => s.size >= body * 0.93);
  const gapOf = (a: TextSpan, b: TextSpan): number => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const mains = list.map((_, i) => i).filter((i) => isMain[i]);

  // As linhas do corpo: a mesma linha de base, sem um vão de coluna no meio.
  for (const i of mains) {
    for (const j of mains) {
      if (j <= i) continue;
      const a = list[i]!;
      const b = list[j]!;
      if (Math.abs(a.baseline - b.baseline) < 3 && gapOf(a, b) < (a.size <= 8.6 ? 11.5 : 40)) union(i, j);
    }
  }

  // A fração de corpo igual (numerador e denominador do tamanho do texto): a barra liga o que está em cima e embaixo
  // dela, e o que está no eixo dela, ao lado, entra na mesma linha.
  for (const bar of bars) {
    const axis = bar.y0 + 2.6;
    const joined = mains.filter((m) => {
      const s = list[m]!;
      const over = s.x1 >= bar.x0 - 2 && s.x0 <= bar.x1 + 2 && s.baseline >= bar.y0 - 7 && s.baseline <= bar.y0 + 11.5;
      const aside = Math.abs(s.baseline - axis) <= 3 && Math.max(0, Math.max(s.x0, bar.x0) - Math.min(s.x1, bar.x1)) <= 12;
      return over || aside;
    });
    for (let k = 1; k < joined.length; k++) union(joined[0]!, joined[k]!);
  }

  const loose: number[] = [];
  list.forEach((s, i) => {
    if (isMain[i]) return;
    // A barra que o toca diz a linha: o eixo da fração fica ~2,6 pt acima da linha de base do corpo.
    const touching = bars.filter((bar) => s.x1 >= bar.x0 - 2 && s.x0 <= bar.x1 + 2 && Math.abs(bar.y0 - s.baseline) <= 11).sort((a, b) => Math.abs(a.y0 - s.baseline) - Math.abs(b.y0 - s.baseline));
    let target: number | null = null;
    if (touching.length > 0) {
      const axis = touching[0]!.y0 + 2.6;
      const near = mains.filter((m) => Math.abs(list[m]!.baseline - axis) <= 4.5).sort((a, b) => gapOf(list[a]!, s) - gapOf(list[b]!, s));
      target = near[0] ?? null;
    }
    if (target === null) {
      // O expoente fica ~0,4 do corpo acima da linha de base do dono; o índice, ~0,25 abaixo. Com as linhas coladas
      // (a coluna de equações), o dono é o corpo cuja linha de base explica essa diferença, não o mais próximo.
      const fit = (m: number): number => {
        const main = list[m]!;
        const up = Math.abs(main.baseline - (s.baseline + 0.4 * main.size));
        const down = Math.abs(main.baseline - (s.baseline - 0.25 * main.size)) + 1;
        return Math.min(up, down) + 0.1 * gapOf(main, s);
      };
      const near = mains.filter((m) => Math.abs(list[m]!.baseline - s.baseline) <= 9.5 && gapOf(list[m]!, s) <= 30).sort((a, b) => fit(a) - fit(b));
      target = near[0] ?? null;
    }
    if (target === null) loose.push(i);
    else union(i, target);
  });

  // O que ficou sem corpo por perto: a faixa de contas pequenas, unida pela sobreposição vertical e pelas barras.
  const order = loose.sort((a, b) => list[a]!.baseline - list[b]!.baseline);
  for (let p = 0; p < order.length; p++) {
    const a = list[order[p]!]!;
    for (let q = p + 1; q < order.length; q++) {
      const b = list[order[q]!]!;
      if (b.y0 > a.y1 + 1) break;
      if (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.6) union(order[p]!, order[q]!);
    }
  }
  for (const bar of bars) {
    const touched = loose.filter((i) => list[i]!.x1 >= bar.x0 - 2 && list[i]!.x0 <= bar.x1 + 2 && list[i]!.baseline >= bar.y0 - 12 && list[i]!.baseline - list[i]!.size * 0.8 <= bar.y1 + 12);
    for (let k = 1; k < touched.length; k++) union(touched[0]!, touched[k]!);
  }
  // A linha só de contas pequenas que a barra liga ao corpo ao lado ou abaixo.
  const groups = new Map<number, TextSpan[]>();
  list.forEach((s, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), s]);
  });
  return [...groups.values()]
    .map((members): Band => {
      const size = Math.max(...members.map((s) => s.size));
      const main = members.filter((s) => s.size >= size * 0.9);
      const baseline = median(main.map((s) => s.baseline));
      return {
        spans: [...members].sort((a, b) => a.x0 - b.x0),
        x0: Math.min(...members.map((s) => s.x0)),
        x1: Math.max(...members.map((s) => s.x1)),
        y0: Math.min(...members.map((s) => s.y0)),
        y1: Math.max(...members.map((s) => s.y1)),
        baseline,
        size,
      };
    })
    .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
}

/* ------------------------------------------------------------------------------------------------
 * O sistema de equações: a chave é uma pilha de glifos `Symbol` (⎧ ⎨ ⎩ ⎪), uma por linha de corpo
 * ---------------------------------------------------------------------------------------------- */

const BRACE_GLYPH = /^[⎧⎨⎩⎪]$/;
const isBrace = (s: TextSpan): boolean => isSymbolFont(s) && BRACE_GLYPH.test(s.text.trim());

function bandOfSpans(members: readonly TextSpan[]): Band {
  const size = Math.max(...members.map((s) => s.size));
  const main = members.filter((s) => s.size >= size * 0.9);
  return {
    spans: [...members].sort((a, b) => a.x0 - b.x0),
    x0: Math.min(...members.map((s) => s.x0)),
    x1: Math.max(...members.map((s) => s.x1)),
    y0: Math.min(...members.map((s) => s.y0)),
    y1: Math.max(...members.map((s) => s.y1)),
    baseline: median(main.map((s) => s.baseline)),
    size,
  };
}

/**
 * Junta, numa faixa só, a pilha da chave e as linhas à direita dela; a prosa que vem antes da chave ("…nos queda:")
 * continua na faixa dela. Só as chaves de glifos: o resto da geometria da faixa é decidido em `renderBand`.
 */
export interface BraceStack {
  /** A coluna da chave. */
  readonly x: number;
  /** O alcance vertical do que a chave abraça: da primeira linha (menos o numerador) à última (mais o denominador). */
  readonly top: number;
  readonly bottom: number;
  /** A coluna da chave seguinte que divide a mesma altura, ou infinito: o limite à direita do que esta abraça. */
  readonly limit: number;
}

/** As pilhas de glifos de chave (duas ou mais) entre os trechos. */
export function braceStacks(spans: readonly TextSpan[]): BraceStack[] {
  const glyphs = spans.filter(isBrace).sort((a, b) => a.x0 - b.x0 || a.baseline - b.baseline);
  const stacks: TextSpan[][] = [];
  for (const g of glyphs) {
    const stack = stacks.find((st) => Math.abs(st[0]!.x0 - g.x0) < 2 && g.baseline > st.at(-1)!.baseline && g.baseline - st.at(-1)!.baseline <= 14);
    if (stack) stack.push(g);
    else stacks.push([g]);
  }
  const real = stacks.filter((st) => st.length >= 2);
  return real.map((st) => {
    const x = st[0]!.x0;
    const top = st[0]!.baseline - 8;
    const bottom = st.at(-1)!.baseline + 9;
    const limit = Math.min(Infinity, ...real.filter((o) => o !== st && o[0]!.x0 > x + 2 && o[0]!.baseline - 8 < bottom && o.at(-1)!.baseline + 9 > top).map((o) => o[0]!.x0));
    return { x, top, bottom, limit };
  });
}

export function mergeSystems(bands: readonly Band[]): Band[] {
  const real = braceStacks(bands.flatMap((b) => b.spans));
  if (real.length === 0) return [...bands];
  const taken = new Set<TextSpan>();
  const systems: Band[] = [];
  for (const st of real) {
    const X = st.x;
    const top = st.top;
    const bottom = st.bottom;
    const next = st.limit;
    const members = bands
      .flatMap((b) => b.spans)
      .filter((sp) => !taken.has(sp) && sp.baseline >= top && sp.baseline <= bottom && sp.x0 >= X - 1 && sp.x0 < next - 1);
    for (const m of members) taken.add(m);
    systems.push(bandOfSpans(members));
  }
  const rest: Band[] = [];
  for (const b of bands) {
    const left = b.spans.filter((sp) => !taken.has(sp));
    if (left.length === b.spans.length) rest.push(b);
    else if (left.length > 0) rest.push(bandOfSpans(left));
  }
  return [...rest, ...systems].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
}

function renderSystem(band: Band, pieces: readonly Graphic[]): Rendered {
  const rows = bandsOf(band.spans.filter((s) => !isBrace(s)), pieces);
  const views = rows.map((row) => renderBand(row, pieces));
  const plain = views.map((v) => v.plain).join(" ");
  const bad = views.find((v) => v.failed || !v.onlyMath || v.bare === undefined);
  if (rows.length < 2 || bad) return { plain, latex: null, onlyMath: false, failed: true, reason: `sistema:${bad?.reason ?? (rows.length < 2 ? "uma linha" : "prosa")}`, result: false };
  const bare = `\\begin{cases} ${views.map((v) => v.bare).join(" \\\\ ")} \\end{cases}`;
  return { plain, latex: `$${bare}$`, onlyMath: true, bare, failed: false, result: false };
}

export const barsWithin = (bars: readonly Graphic[], rect: Rect): Graphic[] =>
  bars.filter((b) => b.y0 >= rect.y0 - 1 && b.y1 <= rect.y1 + 1 && b.x1 >= rect.x0 - 2 && b.x0 <= rect.x1 + 2);

export const extentOf = (rect: Rect): Extent => ({ x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 });

/* ------------------------------------------------------------------------------------------------
 * A faixa vira texto
 * ---------------------------------------------------------------------------------------------- */

/** As palavras curtas do espanhol que a conta não confunde com produto de variáveis. */
const SPANISH_WORDS = [
  "el", "la", "lo", "los", "las", "un", "una", "uno", "unos", "unas", "de", "del", "al", "en", "es", "se", "su", "sus", "si", "no", "ni", "ya",
  "con", "por", "que", "para", "como", "mas", "son", "fue", "era", "ser", "hay", "dos", "sin", "sea", "les", "le", "me", "mi", "te", "tu", "nos",
  "ha", "han", "va", "da", "dan", "ver", "vez", "tal", "muy", "dado", "dada",
  "ese", "esa", "eso", "par", "mis", "tan", "así", "aun", "aún", "hoy", "mil", "cual", "tres", "seis", "diez", "uno", "cada", "toda", "todo", "más", "cuando", "esta", "este", "estos", "estas", "sobre", "entre", "hasta", "desde", "pero", "sino", "según", "ahora", "luego", "donde", "dónde", "cómo", "qué", "quién", "cuál", "impar", "años", "año", "día", "días", "hora", "horas", "mes", "meses", "peso", "pies", "dar", "dió", "dio",
];

/** Os trechos inteiros, como vieram: nesta fonte a prosa e a conta se misturam, e quem as separa é o vocabulário. */
const wholeSpans = (spans: readonly TextSpan[]): MathSpan[] =>
  spans.filter((s) => s.text.trim() !== "").map((s) => ({ text: s.text.replace(/[\u0000-\u001f]/g, ""), x0: s.x0, x1: s.x1, baseline: s.baseline, size: s.size, prose: false }));

/** A língua do livro para a leitura da conta: as palavras curtas que não são variável e as letras de ligação. */
export interface BandLanguage {
  readonly words: readonly string[];
  readonly linking: string;
}
const SPANISH: BandLanguage = { words: SPANISH_WORDS, linking: "yu" };

export interface Rendered {
  /** O texto exato da camada, sem o LaTeX. */
  readonly plain: string;
  /** A faixa em LaTeX (`$…$` na conta), ou `null` quando a geometria não a explica. */
  readonly latex: string | null;
  /** Só há conta, sem uma palavra de prosa: `latex` já vem entre `$ $`, e `bare` é a conta pura (para `\[ \]`). */
  readonly onlyMath: boolean;
  readonly bare?: string | undefined;
  readonly failed: boolean;
  /** O motivo da falha de `composeMath`. */
  readonly reason?: string;
  /** A faixa traz o "R." de resultado, tirado do texto. */
  readonly result: boolean;
}

/**
 * O texto simples dos trechos: na ordem de leitura, com espaço onde há vão. O expoente, o índice e as pontas
 * da fração ficam na linha do corpo mais próximo — em ordem de x, como o olho lê.
 */
export function plainOf(spans: readonly TextSpan[]): string {
  const live = spans.filter((s) => s.text.trim() !== "");
  if (live.length === 0) return "";
  const top = Math.max(...live.map((s) => s.size));
  const main = live.filter((s) => s.size >= top * 0.85);
  const rows: { baseline: number; members: TextSpan[] }[] = [];
  for (const s of [...main].sort((a, b) => a.baseline - b.baseline)) {
    const row = rows.find((r) => Math.abs(r.baseline - s.baseline) < 3);
    if (row) row.members.push(s);
    else rows.push({ baseline: s.baseline, members: [s] });
  }
  for (const s of live) {
    if (main.includes(s)) continue;
    const row = [...rows].sort((a, b) => Math.abs(a.baseline - s.baseline) - Math.abs(b.baseline - s.baseline))[0]!;
    row.members.push(s);
  }
  return rows
    .map((row) => {
      let text = "";
      let last: TextSpan | null = null;
      for (const s of row.members.sort((a, b) => a.x0 - b.x0)) {
        const gap = last ? s.x0 - last.x1 : 0;
        const piece = s.text.replace(/\s+/g, " ");
        text += last && gap > 0.12 * s.size && !text.endsWith(" ") && !piece.startsWith(" ") ? ` ${piece}` : piece;
        last = s;
      }
      return text.trim();
    })
    .join(" ");
}

/** O texto sem estrutura de conta: todos os trechos no corpo do texto, sem itálico, `Symbol` nem desenho por perto. */
function isProseOnly(spans: readonly TextSpan[], near: readonly Graphic[]): boolean {
  if (near.length > 0 || spans.length === 0) return false;
  const body = Math.max(...spans.map((s) => s.size));
  const words = (spans.map((s) => s.text).join(" ").match(/\p{L}{3,}/gu) ?? []).length;
  return words >= 2 && spans.every((s) => s.size >= body * 0.93 && !isSymbolFont(s) && !(s.italic && s.text.trim().length <= 3));
}

/** Escapa o texto corrido para o LaTeX. */
export function escapeTex(text: string): string {
  return text.replace(/[\\{}$&%#_^~]/g, (ch) => (ch === "\\" ? "\\textbackslash{}" : ch === "^" ? "\\textasciicircum{}" : ch === "~" ? "\\textasciitilde{}" : `\\${ch}`));
}

/** Renderiza uma faixa: com o "R." fora, a conta pela geometria (`composeMath`) e o texto exato. */
export function renderBand(band: Band, pieces: readonly Graphic[], broken: readonly string[] = [], language: BandLanguage = SPANISH): Rendered {
  if (band.spans.some(isBrace)) return renderSystem(band, pieces);
  const mark = band.spans.find((s) => isBold(s) && s.text.trim() === "R.");
  let spans = band.spans.filter((s) => s !== mark);
  // O hífen de fim de linha ("cla-" / "ridad") não é menos: sai da conta e volta no fim do texto.
  let hyphen = "";
  const lastSpan = [...spans].sort((a, b) => b.x1 - a.x1)[0];
  if (lastSpan && /\p{L}-$/u.test(lastSpan.text.trimEnd()) && !isSymbolFont(lastSpan)) {
    const width = (lastSpan.x1 - lastSpan.x0) / (lastSpan.text.length || 1);
    spans = spans.map((s) => (s === lastSpan ? { ...s, text: s.text.trimEnd().slice(0, -1), x1: s.x1 - width } : s));
    hyphen = "-";
    const half = /(\p{L}{2,})-?$/u.exec(lastSpan.text.trimEnd())?.[1];
    if (half) broken = [...broken, half.toLowerCase()];
  }
  // A ligadura "fi"/"fl" que a camada de texto parte em duas palavras ("Simplifi car", "fi gura"): o espaço sobra.
  spans = spans.map((x) => {
    const fixed = x.text.replace(/(?<=\p{L}f[il]|(?:^|\s)f[il])[ \u00a0](?=\p{Ll})/gu, "");
    return fixed === x.text ? x : { ...x, text: fixed };
  });
  const plainRaw = plainOf(spans);
  if (spans.length === 0) return { plain: "R.", latex: "R.", onlyMath: false, failed: false, result: true };
  // Um expoente solto (o "2" do parêntese alto): sem a base por perto, não é conta, e a visão lê o recorte.
  if (band.size < 7.2 && plainRaw.replace(/\s/g, "").length <= 4) {
    return { plain: plainRaw, latex: null, onlyMath: false, failed: true, reason: "expoente solto", result: mark !== undefined };
  }
  // O sinal de "idem" (”): é uma palavra do enunciado, que a conta não sabe ler.
  const DITTO = /^[”“"]+$/;
  let hasDitto = false;
  spans = spans.map((s) => {
    if (!DITTO.test(s.text.trim())) return s;
    hasDitto = true;
    return { ...s, text: "ditto" };
  });
  const unditto = (text: string): string => (hasDitto ? text.replace(/ditto/g, "”") : text);
  // As peças desenhadas da faixa: barras de fração, sinais de raiz e os traços de menos dos expoentes.
  const near = barsWithin(pieces, { x0: band.x0 - 3, x1: band.x1 + 3, y0: band.y0 - 3, y1: band.y1 + 3 });
  const signs: MathBox[] = near
    // O sinal de raiz é estreito (o gancho e o traço), mesmo sob uma conta longa: o retângulo de destaque do resultado não é raiz.
    .filter((g) => !isThinBar(g) && g.x1 - g.x0 <= 36 && g.y1 - g.y0 >= 6 && g.y1 - g.y0 <= 40)
    .map((g) => ({ kind: "radical" as const, x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1 }));
  // O teto da raiz é desenhado também como traço fino, logo acima do sinal: é do sinal, não barra de fração.
  const roofs = (g: Graphic): boolean => signs.some((sign) => g.y0 >= sign.y0 - 3 && g.y0 <= sign.y0 + 1 && g.x0 >= sign.x0 - 2 && g.x1 <= sign.x1 + 2);
  const smalls = band.spans.filter((x) => x.size < 0.93 * band.size);
  const minuses: MathSpan[] = [];
  const mathBars: MathBar[] = [];
  for (const g of near.filter(isThinBar)) {
    if (roofs(g)) continue;
    // Numerador e denominador do expoente fracionário ("x^{−2/3}") têm a barra do mesmo tamanho do menos:
    // o que a distingue é haver texto acima e abaixo dela.
    const overlapping = band.spans.filter((x) => x.x1 >= g.x0 - 0.5 && x.x0 <= g.x1 + 0.5);
    const stacked = overlapping.some((x) => x.baseline <= g.y0 - 0.5 && x.baseline >= g.y0 - 7) && overlapping.some((x) => x.baseline >= g.y0 + 3 && x.baseline <= g.y0 + 9);
    // A fração do livro é centrada: numerador e denominador no meio da barra. A linha da soma armada tem as
    // parcelas alinhadas à esquerda ou por colunas, e a leitura dela como fração seria um conteúdo inventado.
    if (!isExponentMinus(g) && g.x1 - g.x0 >= 12) {
      const centre = (g.x0 + g.x1) / 2;
      const mid = (list: readonly TextSpan[]): number => (Math.min(...list.map((x) => x.x0)) + Math.max(...list.map((x) => x.x1))) / 2;
      const body = band.size * 0.93;
      const above = overlapping.filter((x) => x.size >= body && x.baseline <= g.y0 - 0.5 && x.baseline >= g.y0 - 7);
      const below = overlapping.filter((x) => x.size >= body && x.baseline >= g.y0 + 2 && x.baseline <= g.y0 + 11.5);
      if (above.length > 0 && below.length > 0 && (Math.abs(mid(above) - centre) > 5 || Math.abs(mid(below) - centre) > 5)) continue;
    }
    if (isExponentMinus(g) && !stacked) {
      const size = smalls.length > 0 ? median(smalls.map((x) => x.size)) : band.size * 0.6;
      minuses.push({ text: "−", x0: g.x0, x1: g.x1, baseline: g.y0 + 0.26 * size, size, prose: false });
    } else mathBars.push({ x0: g.x0, x1: g.x1, y: (g.y0 + g.y1) / 2 });
  }
  const composed = composeMath([...wholeSpans(spans), ...minuses], mathBars, { boxes: signs, lexicon: true, words: [...language.words, ...broken], linking: language.linking, broken });
  // O traço que não é fração nem raiz (a linha da soma armada, a chave da divisão): a leitura em `\overline` seria falsa.
  if (composed && composed.latex.includes("\\overline")) {
    return { plain: unditto(plainRaw) + hyphen, latex: null, onlyMath: false, failed: true, reason: "overline", result: mark !== undefined };
  }
  const tail = hyphen + (mark ? " R." : "");
  // A frase com símbolos que a conta não lê ("[ ], { } y el vínculo ———", "(365-275 a. C.)"), mas sem estrutura de
  // equação (itálico, `Symbol`, expoente, fração): o texto da camada é exato, e vale como está.
  if (!composed && isProseOnly(spans, near)) {
    const text = unditto(plainRaw) + tail;
    return { plain: text, latex: escapeTex(text), onlyMath: false, failed: false, result: mark !== undefined };
  }
  if (!composed) return { plain: unditto(plainRaw) + tail, latex: null, onlyMath: false, failed: true, reason: lastMathFailure() ?? "composeMath", result: mark !== undefined };
  const bare = composed.latex.trim();
  // Parêntese aberto e nunca fechado na conta: um pedaço da fórmula ficou em outra faixa (cor, tamanho), e o que
  // sobra é falso. O parêntese que só fecha ("1)" da lista) é de outra frase e não conta.
  if (hasOpenParen(bare) || suspiciousScripts(bare)) {
    return { plain: unditto(plainRaw) + tail, latex: null, onlyMath: false, failed: true, reason: "parentese", result: mark !== undefined };
  }
  return {
    plain: unditto(composed.plain.replace(/\s+/g, " ").trim()) + tail,
    latex: leadersToTex(unditto(composed.onlyMath ? `$${bare}$` : bare)) + tail,
    bare: composed.onlyMath ? bare : undefined,
    onlyMath: composed.onlyMath,
    failed: false,
    result: mark !== undefined,
  };
}

/**
 * Índice e expoente que a geometria não sustenta: expoente e índice juntos na mesma base ("x^{−2}_{−1}"), índice
 * que começa por sinal de menos ("12_{−1}") ou sem base ("− _{2}13x"). É o expoente fracionário (a fração de
 * numerais miúdos) que a conta leu como índice: a visão lê o recorte, e a camada não inventa.
 */
function suspiciousScripts(math: string): boolean {
  // Expoente ou índice que sobrou só com o sinal ("e^{- }"): a fração miúda do expoente perdeu os numerais.
  if (/[\^_]\{\s*[-−+]?\s*\}/.test(math)) return true;
  // Dois expoentes (ou índices) seguidos na mesma base ("e^{x}^{3}"): o TeX pára com "Double superscript".
  if (/\^\{[^{}]*\}\s*\^|_\{[^{}]*\}\s*_/.test(math)) return true;
  return /\^\{[^{}]*\}_\{|_\{[^{}]*\}\^\{|_\{\s*-|\{-\s*-|(?<![\p{L}\d)\]}])_\{|\\sqrt\[(?:\p{L}\d|\d\p{L})[^\]]*\]/u.test(math);
}

/** Há um "(" sem o ")" correspondente na conta (sem contar o que está dentro de `\\left`/`\\right` ou de chaves de texto). */
function hasOpenParen(math: string): boolean {
  let depth = 0;
  for (const ch of math) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
  }
  return depth > 0;
}

/** A linha de pontos que liga o termo ao resultado (". . . . . ."): fica fora da conta, como `\ldots` no texto. */
const LEADER = /(?:\s*\.){4,}\s*/;
export function leadersToTex(latex: string): string {
  if (!LEADER.test(latex)) return latex;
  const parts = latex.split(/(?<!\\)\$/);
  const out: string[] = [];
  parts.forEach((part, i) => {
    const pieces = part.split(new RegExp(LEADER.source));
    if (i % 2 === 0) {
      out.push(pieces.join(" \\ldots{} "));
      return;
    }
    const tokens: string[] = [];
    pieces.forEach((piece, k) => {
      if (k > 0) tokens.push(" \\ldots{} ");
      if (piece.trim() !== "") tokens.push(`$${piece.trim()}$`);
    });
    out.push(tokens.join(""));
  });
  return out.join("");
}

/** A metade da palavra hifenizada que abre a faixa ("mos nosotros"): a primeira palavra, se a anterior terminou em hífen. */
export function firstWordOf(band: Band): string[] {
  const first = [...band.spans].sort((a, b) => a.x0 - b.x0)[0];
  const word = first ? /^\s*(\p{L}{2,})/u.exec(first.text)?.[1] : undefined;
  return word ? [word.toLowerCase()] : [];
}

/**
 * A palavra partida no fim da linha: a faixa seguinte abre com a outra metade ("cos" de "cardía-" / "cos"), que também é
 * texto e não o nome da função. Relê a faixa de baixo sabendo disso e fica com a releitura quando ela explica o que a
 * primeira não explicava (ou quando a primeira também falhou).
 */
export function rereadAfterHyphen<E extends { readonly band: Band; readonly view: Rendered }>(
  entries: E[],
  reread: (band: Band, broken: string[]) => Rendered,
): void {
  for (let k = 1; k < entries.length; k++) {
    if (!entries[k - 1]!.view.plain.endsWith("-")) continue;
    const again = reread(entries[k]!.band, firstWordOf(entries[k]!.band));
    if (!again.failed || entries[k]!.view.failed) entries[k] = { ...entries[k]!, view: again };
  }
}

/** Junta pedaços de texto de um parágrafo, desfazendo a hifenização de fim de linha. */
export function joinText(pieces: readonly string[]): string {
  let text = "";
  for (const piece of pieces.map((p) => p.trim()).filter((p) => p !== "")) {
    // A palavra que a matemática da linha de baixo leva pela metade ("possibilida-" + "$des.$"): o resto da palavra volta
    // para o texto, e o que sobra continua em matemática.
    const split = /[\p{L}]-$/u.test(text) ? /^\$(\p{Ll}{2,})(.*)$/su.exec(piece) : null;
    if (split) {
      const rest = split[2] ?? "";
      text = text.slice(0, -1) + split[1] + (rest.startsWith("$") ? rest.slice(1) : `$${rest}`);
    }
    else if (/[\p{L}]-$/u.test(text) && /^\p{Ll}/u.test(piece)) text = text.slice(0, -1) + piece;
    else text = text === "" ? piece : `${text} ${piece}`;
  }
  return text;
}

export { BOLD };
