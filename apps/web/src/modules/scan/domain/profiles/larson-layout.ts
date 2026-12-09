import type { Graphic, PageModel, TextSpan } from "../page";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { figureSpots, type FigureSpot } from "./digital-figures";
import { isBold, renderBand, type Band, type Rect, type Rendered } from "./algebra-layout";
import { bandCellReader, findTables, insideTables, tabularOf, type DigitalTable, type Tabular } from "./digital-tables";

/**
 * A página do *Cálculo* de Larson e Edwards (10ª ed., Cengage, em espanhol), lida do PDF digital.
 *
 * O PDF tem texto de verdade (TimesLTStd na prosa, Univers nos títulos), mas a matemática vem
 * em fontes à parte — `Times-Italic`/`Times-Roman` sem o sufixo LT, `Symbol`, `MathematicalPiLTStd`,
 * `EuclidSymbol`, `Grk2k` — e **a camada perde símbolos**: o "=" , o "−" e os parênteses dessas fontes
 * às vezes não chegam ao texto ("f(x) = 6x − x²" sai "f x 6x x2"). A prosa é exata; a conta não é, e o
 * perfil a marca para a visão quando enxerga um buraco (`holeIn`).
 *
 * Medidas (pontos, página de 596,6 × 765,8): o cabeçalho corrente fica acima de 50 e o crédito das fotos
 * abaixo de 722. A página ímpar (número impresso à direita) tem a coluna esquerda em x = 57 e a direita
 * em x = 321; a par, em 34 e 299.
 */

export const BODY_TOP = 50;
export const BODY_BOTTOM = 722;

/** Quantos pontos separam as duas colunas de exercício: a direita começa 264 pt depois da esquerda. */
export const COLUMN_STEP = 264;
const ODD_LEFT = 57;
const EVEN_LEFT = 34;

// ---------------------------------------------------------------------------------------------
// As fontes
// ---------------------------------------------------------------------------------------------

/** A letra grega que cada tecla da `Grk2k` desenha (a fonte põe o grego nas letras do alfabeto latino). */
const GREEK: Readonly<Record<string, string>> = {
  a: "α",
  b: "β",
  g: "γ",
  d: "δ",
  e: "ε",
  z: "ζ",
  h: "η",
  q: "θ",
  i: "ι",
  k: "κ",
  l: "λ",
  m: "μ",
  n: "ν",
  x: "ξ",
  p: "π",
  r: "ρ",
  s: "σ",
  t: "τ",
  u: "υ",
  f: "φ",
  c: "χ",
  y: "ψ",
  w: "ω",
  D: "Δ",
  G: "Γ",
  Q: "Θ",
  L: "Λ",
  X: "Ξ",
  P: "Π",
  S: "Σ",
  F: "Φ",
  Y: "Ψ",
  W: "Ω",
};

/**
 * Decide o texto de um trecho pela fonte (`decodeSpanText` do perfil). Nesta edição a `MathematicalPiLTStd`
 * traz o Unicode certo ("=", "+", "(", ")", "–"): o ASCII dela **não** é código de glifo, como era no
 * *Fundamentos*. O que ela entrega como caractere de controle (U+0006, U+000E) é símbolo que ninguém leu, e
 * vira o marcador de ilegível; o mesmo vale para a `EuclidSymbol`. A `Grk2k` é grego nas teclas latinas.
 */
export function decodeLarsonText(fontName: string, text: string): string | null {
  if (/MathematicalPi/i.test(fontName)) return [...text].map((char) => (char.charCodeAt(0) < 0x20 && char !== "\t" ? UNREADABLE_SYMBOL : char)).join("");
  if (/EuclidSymbol/i.test(fontName)) return [...text].map((char) => (/\s/.test(char) ? char : UNREADABLE_SYMBOL)).join("");
  if (/Grk2k/i.test(fontName)) return [...text].map((char) => GREEK[char] ?? char).join("");
  return null;
}

/** A prosa do livro: TimesLTStd em qualquer estilo. */
export const isProse = (span: TextSpan): boolean => /TimesLTStd/i.test(span.fontName);
/** As fontes em que o livro escreve a conta (e os rótulos das figuras). */
export const isMathFont = (span: TextSpan): boolean => /^(?:[A-Z]{6}\+)?(?:Times-(?:Italic|Roman|Bold|BoldItalic)|Symbol|MathematicalPi|EuclidSymbol|Grk2k|Melior|Helvetica)/i.test(span.fontName);
export const isUniversBold = (span: TextSpan): boolean => /Univers(?:LTStd)?-Bold$/i.test(span.fontName.replace(/^[A-Z]{6}\+/, ""));

// ---------------------------------------------------------------------------------------------
// A página
// ---------------------------------------------------------------------------------------------

export interface ChapterOpening {
  /** "P", "1", "10": o número grande. */
  readonly label: string;
  readonly title: string;
  readonly rect: Rect;
}

export interface SectionOpening {
  /** "P.3", "1.1". */
  readonly label: string;
  readonly title: string;
  readonly rect: Rect;
}

export type SetKind = "exercises" | "review" | "problems";

/** A tabela da página, com as células já lidas. */
export interface LarsonTable {
  readonly table: DigitalTable;
  readonly tabular: Tabular;
}

export interface LarsonPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** O número impresso ("47", "A8"), ou `null`. */
  readonly printed: string | null;
  /** O número impresso está à esquerda: página par, colunas em 34 e 299. */
  readonly even: boolean;
  /** O cabeçalho corrente, sem o número. */
  readonly running: string;
  readonly chapterOpening: ChapterOpening | null;
  readonly sectionOpening: SectionOpening | null;
  /** O cabeçalho "Ejercicios" (faixa vermelha) ou o do cabeçalho corrente "Ejercicios de repaso" / "Solución de problemas". */
  readonly setStart: { readonly kind: SetKind; readonly y: number } | null;
  /** A faixa "Proyectos" (Álgebra Lineal): fecha o conjunto de exercícios; o que vem depois é texto. */
  readonly projectsStart: number | null;
  /** Os trechos do corpo: fora o cabeçalho, o crédito e o número de rodapé. */
  readonly body: readonly TextSpan[];
  /** Imagens e desenhos grandes (gráficos de figura). */
  readonly figures: readonly Rect[];
  /** Os gráficos e diagramas da página, com os rótulos que os cercam: o que vira `FIGURE`. */
  readonly plots: readonly FigureSpot[];
  /** As tabelas lidas em `tabular`: o texto delas sai do enunciado e entra aqui. */
  readonly tables: readonly LarsonTable[];
  /** As barras de fração e traços finos desenhados. */
  readonly bars: readonly Graphic[];
  readonly leftX: number;
}

const rectOf = (spans: readonly TextSpan[]): Rect => ({
  x0: Math.min(...spans.map((s) => s.x0)),
  y0: Math.min(...spans.map((s) => s.y0)),
  x1: Math.max(...spans.map((s) => s.x1)),
  y1: Math.max(...spans.map((s) => s.y1)),
});

const textOf = (spans: readonly TextSpan[]): string => spans.map((s) => s.text.trim()).filter((t) => t !== "").join(" ").replace(/\s+/g, " ").trim();

const REVIEW_HEAD = /^Ejercicios de repaso$/i;
const PROBLEMS_HEAD = /^Soluci[oó]n de problemas$/i;

/**
 * Os números dos itens em grade vêm de um dígito por trecho ("1", "1", "."), em ordem trocada. Cola os trechos
 * em negrito que se tocam e formam "N." (ou "N.M" nas seções), e devolve a lista com o número já inteiro.
 */
export function glueNumbers(spans: readonly TextSpan[]): TextSpan[] {
  const candidate = (s: TextSpan) => isBold(s) && s.size >= 8.4 && s.size <= 10.2 && /^(?:\d{1,3}|\.)$/.test(s.text.trim());
  // As linhas de base de um mesmo número variam centésimos de ponto de um dígito ao outro, e a ordem (linha de base, x)
  // intercalaria dois números lado a lado ("23." e "24."): agrupa as linhas de base próximas e ordena cada grupo pelo x.
  const byBaseline = spans.filter(candidate).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const pool: TextSpan[] = [];
  for (let start = 0; start < byBaseline.length; ) {
    let end = start + 1;
    while (end < byBaseline.length && byBaseline[end]!.baseline - byBaseline[start]!.baseline < 1.5) end++;
    pool.push(...byBaseline.slice(start, end).sort((a, b) => a.x0 - b.x0));
    start = end;
  }
  const glued = new Map<TextSpan, TextSpan>();
  const drop = new Set<TextSpan>();
  let run: TextSpan[] = [];
  const flush = () => {
    const text = run.map((s) => s.text.trim()).join("");
    if (run.length > 1 && /^\d{1,3}\.$/.test(text)) {
      const first = run[0]!;
      glued.set(first, { ...first, text, x1: run.at(-1)!.x1 });
      for (const s of run) drop.add(s);
    }
    run = [];
  };
  for (const s of pool) {
    const prev = run.at(-1);
    if (prev && Math.abs(prev.baseline - s.baseline) < 1.5 && s.x0 - prev.x1 < 1.6 && s.x0 >= prev.x0) run.push(s);
    else {
      flush();
      run = [s];
    }
  }
  flush();
  return spans.flatMap((s) => (glued.has(s) ? [glued.get(s)!] : drop.has(s) ? [] : [s]));
}

/** Uma linha do corpo: os trechos da mesma linha de base, sem vão de coluna no meio. */
export interface BodyLine {
  readonly spans: readonly TextSpan[];
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly baseline: number;
}

export function linesOf(spans: readonly TextSpan[]): BodyLine[] {
  const sorted = [...spans].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const lines: TextSpan[][] = [];
  for (const s of sorted) {
    const line = lines.find((l) => Math.abs(l[0]!.baseline - s.baseline) <= 2.2 && s.x0 - Math.max(...l.map((m) => m.x1)) < 30 && s.x0 >= Math.min(...l.map((m) => m.x0)) - 1);
    if (line) line.push(s);
    else lines.push([s]);
  }
  return lines.map((members) => {
    const ordered = members.sort((a, b) => a.x0 - b.x0);
    return {
      spans: ordered,
      text: ordered.map((s) => s.text).join("").replace(/\s+/g, " ").trim(),
      x0: Math.min(...ordered.map((s) => s.x0)),
      x1: Math.max(...ordered.map((s) => s.x1)),
      y0: Math.min(...ordered.map((s) => s.y0)),
      y1: Math.max(...ordered.map((s) => s.y1)),
      baseline: ordered[0]!.baseline,
    };
  });
}

export function readLarsonPage(page: PageModel): LarsonPage {
  const spans = glueNumbers(page.lines.flatMap((line) => line.spans).filter((s) => s.text.trim() !== ""));

  // O cabeçalho corrente: Univers em 9 a 9,5 pt acima de 50. O número impresso é o trecho em negrito 9,5.
  const head = spans.filter((s) => s.baseline < BODY_TOP && /Univers/i.test(s.fontName));
  const numberSpan = head.find((s) => s.size >= 9.4 && /^[A-Z]?\d{1,4}$/.test(s.text.trim()));
  const printed = numberSpan?.text.trim() ?? null;
  const even = numberSpan !== undefined && numberSpan.x0 < page.width / 2;
  const running = textOf(head.filter((s) => s !== numberSpan));

  // A abertura do capítulo: o número em 70 pt e o título em 28 pt.
  const big = spans.find((s) => s.size >= 60 && /^(?:P|\d{1,2})$/.test(s.text.trim()));
  const chapterTitle = spans.filter((s) => s.size >= 26 && s.size <= 37 && s.baseline < 400);
  const chapterOpening: ChapterOpening | null =
    big && chapterTitle.length > 0 ? { label: big.text.trim(), title: textOf(chapterTitle), rect: rectOf([big, ...chapterTitle]) } : null;

  // A abertura da seção: "1.1" em 21 pt e o título em 17 pt, em Univers negrito.
  // No capítulo P o número vem partido em dois trechos ("P" e ".1"): junta os de 21 pt da mesma linha.
  const label21 = spans.filter((s) => s.size >= 20 && s.size <= 22 && isBold(s)).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const firstBase = label21[0]?.baseline;
  const numParts = firstBase === undefined ? [] : label21.filter((s) => Math.abs(s.baseline - firstBase) < 2);
  const numLabel = numParts.map((s) => s.text.trim()).join("").replace(/\s+/g, "");
  const num = /^(?:P|\d{1,2})\.\d{1,2}$/.test(numLabel) ? numParts[0]! : null;
  const sectionTitle = num ? spans.filter((s) => s.size >= 16 && s.size <= 18 && Math.abs(s.baseline - num.baseline) < 30 && s.baseline >= num.baseline - 2) : [];
  const sectionOpening: SectionOpening | null =
    num && sectionTitle.length > 0 ? { label: numLabel, title: textOf(sectionTitle), rect: rectOf([...numParts, ...sectionTitle]) } : null;

  let setStart: LarsonPage["setStart"] = null;
  const projects = spans.find((s) => /Univers/i.test(s.fontName) && isBold(s) && s.size >= 17 && s.size <= 19 && s.baseline < 140 && /^Proyectos$/i.test(s.text.trim()));
  const projectsStart = projects ? projects.y0 - 6 : null;
  const banner = spans.find((s) => /BoldCn/i.test(s.fontName) && s.size >= 16 && /^(?:Ejercicios(?: de repaso)?|Soluci[oó]n de problemas)$/i.test(s.text.trim()));
  if (banner) {
    const said = banner.text.trim();
    setStart = { kind: /repaso/i.test(said) ? "review" : /^Soluci/i.test(said) ? "problems" : "exercises", y: banner.y0 - 6 };
  }
  else if (REVIEW_HEAD.test(running)) setStart = { kind: "review", y: BODY_TOP };
  else if (PROBLEMS_HEAD.test(running)) setStart = { kind: "problems", y: BODY_TOP };
  else {
    // A Álgebra Lineal: o "N Ejercicios de repaso" é uma faixa em Univers negrito de 18 pt (o cabeçalho corrente é "Capítulo N").
    const stripe = spans.find((s) => /Univers/i.test(s.fontName) && isBold(s) && s.size >= 17 && s.size <= 19 && s.baseline < 140 && /^Ejercicios de repaso$/i.test(s.text.trim()));
    if (stripe) setStart = { kind: "review", y: stripe.y0 - 6 };
  }

  // As tabelas desenhadas: a grade é o que diz a linha e a coluna de cada célula, e o texto delas não é do enunciado.
  const isNumber = (s: TextSpan): boolean => isBold(s) && /^\d{1,3}\.?$/.test(s.text.trim());
  const found = chapterOpening ? [] : findTables({
        shapesAreNotTables: true, graphics: page.graphics, pieces: page.pieces, spans, ignore: isNumber, top: BODY_TOP - 4 });
  const reader = bandCellReader((band) => renderLarsonBand(band, page.pieces ?? []), page.pieces ?? []);
  const readTables = found.map((table) => ({ table, tabular: tabularOf(table, reader) }));
  const body = spans.filter((s) => {
    // O número do exercício ("23.") que cai na caixa de uma grade desenhada continua sendo o número do exercício.
    if (!isNumber(s) && insideTables(s, found)) return false;
    if (s.baseline < BODY_TOP && /Univers/i.test(s.fontName)) return false;
    if (s.baseline < 40) return false;
    if (/Univers/i.test(s.fontName) && s.size <= 6.5) return false;
    if (s.baseline > BODY_BOTTOM + 4 && /Univers/i.test(s.fontName)) return false;
    // A faixa do cabeçalho da seção/capítulo (já lida): o número grande, o título e o rótulo do banner.
    if (chapterOpening && s.size >= 26) return false;
    if (big && s === big) return false;
    return true;
  });
  const figures: Rect[] = page.graphics
    .filter((g) => (g.kind === "image" || g.kind === "drawing") && g.x1 - g.x0 >= 28 && g.y1 - g.y0 >= 24 && g.y1 - g.y0 <= 560 && g.y0 >= BODY_TOP - 4)
    .map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));
  const bars = (page.pieces ?? page.graphics).filter((g) => g.kind === "drawing");
  const overlapsTable = (spot: FigureSpot): boolean =>
    found.some((t) => Math.min(spot.rect.x1, t.rect.x1) - Math.max(spot.rect.x0, t.rect.x0) > 0.5 * (spot.rect.x1 - spot.rect.x0) && Math.min(spot.rect.y1, t.rect.y1) - Math.max(spot.rect.y0, t.rect.y0) > 0.5 * (spot.rect.y1 - spot.rect.y0));
  const spots = figureSpots({
    graphics: page.graphics,
    pieces: page.pieces,
    spans,
    // Menor que isto é o ícone (a lupa do "¿CÓMO LO VE?", o [fx] da calculadora), e não gráfico.
    minWidth: 44,
    minHeight: 40,
    maxWidth: page.width - 60,
    maxHeight: 560,
    labelReach: { x: 8, top: 8, bottom: 8 },
    // O número do exercício, em negrito, ao lado do gráfico: é do item.
    ignore: (s) => isBold(s) && /^\d{1,3}\.?$/.test(s.text.trim()),
    top: BODY_TOP - 4,
  });
  // A tabela sem leitura vira figura (o recorte da imagem); a lida entra como `tabular`.
  const plots = [...spots.filter((spot) => !overlapsTable(spot)), ...readTables.filter((t) => t.tabular === null).map((t) => ({ rect: t.table.rect, crop: t.table.rect, kind: "vector" as const }))];
  return {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    printed,
    even,
    running,
    chapterOpening,
    sectionOpening,
    setStart,
    projectsStart,
    body,
    figures,
    plots,
    tables: readTables.flatMap((t) => (t.tabular === null ? [] : [{ table: t.table, tabular: t.tabular }])),
    bars,
    leftX: even ? EVEN_LEFT : ODD_LEFT,
  };
}

// ---------------------------------------------------------------------------------------------
// A conta que a camada deixou furada
// ---------------------------------------------------------------------------------------------

/**
 * A faixa tem um **buraco**: a camada perdeu um símbolo da conta. Dois sinais, os dois medidos na página
 * 47 do vol. 1: (1) dois trechos seguidos na mesma linha de base com um vão maior que 4 pt onde nenhum
 * trecho cobre — o "=" ou o "−" que não veio; (2) um espaço entre duas letras ou dígitos dentro de um trecho
 * de fonte de conta ("f x": o parêntese de abertura virou espaço).
 */
export function holeIn(band: Band): boolean {
  const main = band.spans.filter((s) => s.size >= band.size * 0.9 && s.text !== "").sort((a, b) => a.x0 - b.x0);
  for (let i = 1; i < main.length; i++) {
    const a = main[i - 1]!;
    const b = main[i]!;
    if (Math.abs(a.baseline - b.baseline) > 2.5) continue;
    const gap = b.x0 - a.x1;
    if (gap > 4.2 && !(/^\s*$/.test(a.text) && gap < 6) && b.x0 - band.x0 < 520) {
      // O vão de uma coluna a outra, ou da legenda ao lado, não é símbolo perdido: só vale se um dos lados é conta.
      if (isMathFont(a) || isMathFont(b) || /[\d)]$/.test(a.text.trim())) return true;
    }
  }
  return band.spans.some((s) => isMathFont(s) && /(?<=[\p{L}\d]) (?=[\p{L}\d])/u.test(s.text.trim()) && !/^[\d\s.,]+$/.test(s.text) && s.text.trim().length <= 12);
}

/** O que `renderBand` leu da faixa, com o buraco da camada tratado como falha. */
export function renderLarsonBand(band: Band, bars: readonly Graphic[], broken: readonly string[] = []): Rendered {
  const view = renderBand(band, bars, broken);
  const hasMath = band.spans.some(isMathFont);
  if (!view.failed && hasMath && holeIn(band)) {
    return { ...view, latex: null, bare: undefined, failed: true, reason: "buraco na camada (símbolo da conta que o PDF não deu)" };
  }
  return view.latex === null || view.latex === undefined ? view : { ...view, latex: plainWords(view.latex) };
}

/** As funções que ficam em modo matemático: "sen", "lím", "log" não são palavra de prosa. */
const MATH_WORDS = new Set(["sen", "cos", "tan", "cot", "sec", "csc", "log", "ln", "lím", "lim", "max", "min", "sup", "inf", "exp", "arc", "det", "dim", "mod", "senh", "cosh", "tanh"]);

/**
 * A palavra em itálico que a camada entrega na fonte da conta ("el $eje$ y", "con el $fin$ de") é prosa: sai do `$…$`.
 * Só a palavra inteira de três letras ou mais, sem as funções da conta; "$f(x)$", "$x$" e "$[a, b]$" ficam.
 */
export function plainWords(latex: string): string {
  return latex.replace(/\$([A-Za-zÁ-úñ]{3,})([.,;:]?)\$/g, (whole, word: string, punctuation: string) =>
    MATH_WORDS.has(word.toLowerCase()) ? whole : `${word}${punctuation}`,
  );
}

/** Marcador de ilegível no texto da faixa: o símbolo que ninguém leu. */
export const hasUnreadable = (text: string): boolean => /[-�]/u.test(text);

export { isBold };
