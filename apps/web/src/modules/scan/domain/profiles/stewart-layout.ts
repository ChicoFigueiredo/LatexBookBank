import type { Graphic, PageModel, TextSpan } from "../page";
import { captionFor, figureSpots, type FigureCaption, type FigureSpot } from "./digital-figures";
import { bandCellReader, findTables, insideTables, tabularOf, type DigitalTable, type Tabular } from "./digital-tables";
import { bandsOf, dedupe, isBold, mergeSystems, plainOf, renderBand, type Band, type BandLanguage, type Rect, type Rendered } from "./algebra-layout";

/**
 * A leitura de uma página do *Cálculo* de Stewart (7ª ed., Cengage), PDF digital de 595×794 pt.
 *
 * O livro, como o PDF o entrega (medido nos dois volumes):
 *
 *     Capítulo        título em 30 pt (UniversLTStd-Bold) e o número em 60 pt; o resto da página é o sumário do capítulo
 *     N.M Título      seção: "N.M" em Univers bold de 14 pt e o título em Univers condensado de 14 pt
 *     Subtítulo       subseção: Univers bold de 11 pt, sem número
 *     EXEMPLO k       rótulo em versal de 8,8 pt; a resolução vem em "SOLUÇÃO"
 *     Exercícios      Univers condensado de 14 pt, depois itens "k." em Univers bold de 8,5 pt, em duas colunas
 *     Revisão         "Verificação de Conceitos", "Teste – Verdadeiro ou Falso", "Exercícios" e "Problemas Quentes"
 *
 * A teoria é o corpo em Times de 10 pt, com a margem lateral (notas, "TEC") do lado de fora: à esquerda nas
 * páginas ímpares, à direita nas pares. O exercício é Times de 9 pt, sem margem, em duas colunas.
 */

/**
 * As palavras curtas do português que a conta não pode tomar por produto de variáveis ("lei", "ver", "uso", "dez"):
 * o vocabulário do `spatial-math.ts` já tem as mais comuns; estas são as do texto de cálculo.
 */
const SHORT_PORTUGUESE = [
  "lei", "ver", "ler", "fim", "uso", "via", "sem", "sob", "dar", "dão", "eis", "mim", "têm", "pôr", "uns", "fez", "faz", "vai", "vão", "diz", "teu", "tua", "meu", "seu", "sua", "nós", "vós",
  "dez", "mil", "cem", "dois", "três", "seis", "oito", "nove", "sete", "zero", "reta", "raio", "eixo", "ano", "dia", "mês", "hora", "sua", "ora", "ali", "aqui", "ela", "ele", "uma", "isto", "esse", "essa",
  "ao", "aos", "às", "num", "numa", "pelo", "pela", "qual", "quais", "onde", "tal", "dado", "dada", "então", "assim", "pois", "logo", "cada", "toda", "todo", "todos", "todas", "ser", "são", "foi", "era",
  "que", "com", "por", "para", "como", "mas", "nem", "mais", "menos", "pode", "deve", "tem", "há", "se", "me", "te", "lhe", "nos", "vos", "eu", "tu", "já", "só", "até", "após", "sob", "sobre", "entre", "desde",
  "Los", "Don", "Rua", "Sul", "Pico", "Sir", "Lei",
  // O verbo em itálico que abre o enunciado ("Use", "Se f for") não é produto de variáveis.
  "for", "use", "ou", "em", "um", "uns", "dos", "das",
];
export const PORTUGUESE: BandLanguage = { words: SHORT_PORTUGUESE.map((w) => w.toLowerCase()), linking: "" };

const UNIVERS_BOLD = /^UniversLTStd-B/;
const UNIVERS_CONDENSED = /^Univers-Conden/;

export type Mark =
  | { readonly kind: "chapter"; readonly number: number; readonly title: string; readonly rect: Rect }
  | { readonly kind: "section"; readonly number: string; readonly title: string; readonly rect: Rect }
  | { readonly kind: "exercises"; readonly rect: Rect; readonly number: string | null }
  | { readonly kind: "review"; readonly rect: Rect }
  | { readonly kind: "part"; readonly part: "VC" | "VF" | "RE" | "PQ"; readonly title: string; readonly rect: Rect }
  | { readonly kind: "principles"; readonly title: string; readonly rect: Rect }
  | { readonly kind: "subsection"; readonly title: string; readonly rect: Rect }
  | { readonly kind: "project"; readonly title: string; readonly rect: Rect }
  | { readonly kind: "example"; readonly number: number; readonly rect: Rect };

/** A tabela da página, com as células já lidas (`tabular`), ou `null` quando alguma célula a geometria não explica. */
export interface StewartTable {
  readonly table: DigitalTable;
  readonly tabular: Tabular;
}

export interface StewartPlot {
  readonly spot: FigureSpot;
  readonly caption: FigureCaption | null;
}

export interface StewartPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** Os trechos do corpo: sem cabeçalho, sem rótulo de figura, sem as marcas (que são títulos). */
  readonly spans: readonly TextSpan[];
  readonly marks: readonly Mark[];
  readonly bars: readonly Graphic[];
  readonly figures: readonly Rect[];
  /** Os gráficos, diagramas e tabelas desenhadas da página, com a legenda que o livro imprime embaixo. */
  readonly plots: readonly StewartPlot[];
  /** As tabelas lidas em `tabular`: o texto delas sai do enunciado e entra aqui. */
  readonly tables: readonly StewartTable[];
  /** Onde a teoria começa e termina na horizontal (o resto é margem lateral). */
  readonly body: { readonly left: number; readonly right: number };
  /** A página é a abertura de um capítulo (sumário e epígrafe: nada a capturar além do título). */
  readonly opening: boolean;
}

const rectOf = (spans: readonly TextSpan[]): Rect => ({
  x0: Math.min(...spans.map((s) => s.x0)),
  y0: Math.min(...spans.map((s) => s.y0)),
  x1: Math.max(...spans.map((s) => s.x1)),
  y1: Math.max(...spans.map((s) => s.y1)),
});

const sameRow = (a: TextSpan, b: TextSpan, tolerance = 3): boolean => Math.abs(a.baseline - b.baseline) <= tolerance;

export const HEADER_BASELINE = 42;
const FOOTER_BASELINE = 782;

/** O título de seção, de uma ou duas linhas: o texto das linhas seguintes do mesmo corpo e fonte. */
function titleRows(all: readonly TextSpan[], first: readonly TextSpan[], pattern: RegExp, size: number): { title: string; used: TextSpan[] } {
  const used = [...first];
  let tail = first;
  for (;;) {
    const rowBaseline = Math.max(...tail.map((s) => s.baseline));
    const next = all.filter((s) => !used.includes(s) && pattern.test(s.fontName) && Math.abs(s.size - size) < 0.6 && s.baseline > rowBaseline + 4 && s.baseline <= rowBaseline + 20);
    if (next.length === 0) break;
    const row = next.filter((s) => sameRow(s, next[0]!));
    used.push(...row);
    tail = row;
  }
  const rows = new Map<number, TextSpan[]>();
  for (const s of used) {
    const key = [...rows.keys()].find((k) => Math.abs(k - s.baseline) <= 3) ?? s.baseline;
    rows.set(key, [...(rows.get(key) ?? []), s]);
  }
  const title = [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, members]) => members.sort((a, b) => a.x0 - b.x0).map((s) => s.text.trim()).join(" "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return { title, used };
}

/** Os rótulos de página (os `TEC`, "FIGURA 3") e os números dos eixos: o que está na figura não é texto do livro. */
function isFigureText(span: TextSpan, figures: readonly Rect[]): boolean {
  if (span.size > 8.6) return false;
  // O número do exercício ("13.") ao lado do gráfico dele é do item, não da figura.
  if (UNIVERS_BOLD.test(span.fontName) && /^\d{1,3}(?:\.|\s*[–-]\s*\d{1,3})$/.test(span.text.trim())) return false;
  const cx = (span.x0 + span.x1) / 2;
  const cy = span.baseline - span.size * 0.3;
  return figures.some((f) => cx >= f.x0 - 14 && cx <= f.x1 + 14 && cy >= f.y0 - 12 && cy <= f.y1 + 14);
}

export function readStewartPage(page: PageModel): StewartPage {
  // A nota de rodapé ("1. As Homework Hints estão disponíveis em…", "É necessário usar uma calculadora gráfica…") fica
  // abaixo do corpo, em 8 pt: não é do exercício de cima.
  // O ícone do livro (CAS, Tabela de Integrais) sai da camada de texto como ";MM" colado ao que vem depois.
  const all = dedupe(page.lines.flatMap((line) => line.spans))
    .filter((s) => s.baseline >= HEADER_BASELINE && s.baseline <= FOOTER_BASELINE && !(s.baseline >= 756 && s.size <= 8.6))
    .map((s) => (s.text.includes(";MM") ? { ...s, text: s.text.replace(/;MM/g, "; ") } : s));

  // As figuras: desenhos de verdade (o gráfico), não o filete da borda do quadro.
  const figures: Rect[] = page.graphics
    .filter((g) => (g.kind === "drawing" || g.kind === "image") && g.x1 - g.x0 >= 40 && g.y1 - g.y0 >= 40 && g.x1 - g.x0 < page.width - 100)
    .map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));

  const marks: Mark[] = [];
  const used = new Set<TextSpan>();

  // O capítulo: o título em 30 pt e o número em 60 pt.
  const bigTitle = all.filter((s) => UNIVERS_BOLD.test(s.fontName) && s.size >= 28 && s.size <= 32 && s.x0 > 150);
  const bigNumber = all.find((s) => UNIVERS_BOLD.test(s.fontName) && s.size >= 55 && /^\d{1,2}$/.test(s.text.trim()));
  let opening = false;
  if (bigTitle.length > 0 && bigNumber) {
    opening = true;
    const rows = [...bigTitle].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    const title = rows.map((s) => s.text.trim()).join(" ").replace(/\s+/g, " ");
    marks.push({ kind: "chapter", number: Number.parseInt(bigNumber.text.trim(), 10), title, rect: rectOf([...rows, bigNumber]) });
    for (const s of [...rows, bigNumber]) used.add(s);
  }

  // A seção: "N.M" bold de 14 pt e o título em condensado de 14 pt, na mesma linha.
  for (const number of all.filter((s) => UNIVERS_BOLD.test(s.fontName) && s.size >= 13.5 && s.size <= 14.5 && /^\d{1,2}\.\d{1,2}$/.test(s.text.trim()))) {
    const first = all.filter((s) => UNIVERS_CONDENSED.test(s.fontName) && Math.abs(s.size - 14) < 0.6 && sameRow(s, number) && s.x0 >= number.x1 - 2);
    if (first.length === 0) continue;
    const { title, used: spans } = titleRows(all, first, UNIVERS_CONDENSED, 14);
    // "1.2 Exercícios": o bloco de exercícios da seção 1.2 leva o mesmo número do título dela.
    if (/^Exerc[ií]cios$/.test(title)) marks.push({ kind: "exercises", number: number.text.trim(), rect: rectOf([number, ...spans]) });
    else marks.push({ kind: "section", number: number.text.trim(), title, rect: rectOf([number, ...spans]) });
    used.add(number);
    for (const s of spans) used.add(s);
  }

  // "Exercícios" e "Revisão" em condensado de 14 pt (o número do capítulo, em bold, vem antes de "Revisão").
  for (const s of all.filter((x) => UNIVERS_CONDENSED.test(x.fontName) && Math.abs(x.size - 14) < 0.6 && !used.has(x))) {
    const text = s.text.trim();
    if (/^Exerc[ií]cios$/.test(text)) {
      marks.push({ kind: "exercises", number: null, rect: rectOf([s]) });
      used.add(s);
    } else if (/^Revis[ãa]o$/.test(text)) {
      const chapter = all.find((x) => UNIVERS_BOLD.test(x.fontName) && Math.abs(x.size - 14) < 0.6 && /^\d{1,2}$/.test(x.text.trim()) && sameRow(x, s) && x.x1 <= s.x0 + 2);
      marks.push({ kind: "review", rect: rectOf(chapter ? [chapter, s] : [s]) });
      used.add(s);
      if (chapter) used.add(chapter);
    }
  }

  // As partes da revisão e os blocos de 11 pt e 18 pt (Univers bold).
  const heads = all.filter((s) => UNIVERS_BOLD.test(s.fontName) && ((s.size >= 10.8 && s.size <= 11.2) || (s.size >= 17.5 && s.size <= 18.5)) && !used.has(s));
  const handled = new Set<TextSpan>();
  for (const s of heads) {
    if (handled.has(s)) continue;
    // Os trechos de 11 pt da mesma linha são um título só ("O Número" + "e" itálico + "Expresso Como um Limite").
    const row = heads.filter((x) => !handled.has(x) && sameRow(x, s) && Math.abs(x.size - s.size) < 0.6).sort((a, b) => a.x0 - b.x0);
    const text = row.map((x) => x.text.trim()).join(" ").replace(/\s+/g, " ").trim();
    for (const x of row) handled.add(x);
    const rect = rectOf(row);
    if (s.size > 17) {
      if (/^Problemas Quentes$/i.test(text)) marks.push({ kind: "part", part: "PQ", title: text, rect });
      else if (/^Princ[ií]pios da Resolu[çc][ãa]o de Problemas$/i.test(text)) marks.push({ kind: "principles", title: text, rect });
      else continue;
    } else if (/^Verifica[çc][ãa]o de Conceitos$/i.test(text)) marks.push({ kind: "part", part: "VC", title: "Verificação de Conceitos", rect });
    else if (/^(?:Teste|Quiz)[s]?\s*[–-]?\s*Verdadeiro/i.test(text)) marks.push({ kind: "part", part: "VF", title: "Testes Verdadeiro-Falso", rect });
    else if (/^Exerc[ií]cios$/i.test(text)) marks.push({ kind: "part", part: "RE", title: "Exercícios", rect });
    else if (/^PROBLEMAS QUENTES$/.test(text)) marks.push({ kind: "part", part: "PQ", title: "Problemas Quentes", rect });
    else if (/^PROJETO\b/.test(text)) marks.push({ kind: "project", title: text, rect });
    else if (text.length >= 4 && /\p{Ll}/u.test(text) && row[0]!.x0 < 200) marks.push({ kind: "subsection", title: text, rect });
    else continue;
    for (const x of row) used.add(x);
  }

  // O rótulo do exemplo.
  for (const s of all.filter((x) => UNIVERS_BOLD.test(x.fontName) && x.size >= 8.4 && x.size <= 9.2 && !used.has(x))) {
    const m = /^EXEMPLO\s+(\d{1,2})$/.exec(s.text.trim());
    if (!m) continue;
    marks.push({ kind: "example", number: Number.parseInt(m[1]!, 10), rect: rectOf([s]) });
    used.add(s);
  }

  marks.sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);

  // A margem da teoria: as linhas longas de 10 pt dizem onde o corpo está (à direita nas páginas ímpares).
  const longLines = page.lines.filter((l) => l.size >= 9.8 && l.size <= 10.2 && l.x1 - l.x0 > 150 && l.y0 > HEADER_BASELINE);
  const left = longLines.length > 0 ? Math.min(...longLines.map((l) => l.x0)) : page.pageNumber % 2 === 1 ? 184 : 43;
  const right = longLines.length > 0 ? Math.max(...longLines.map((l) => l.x1)) : page.pageNumber % 2 === 1 ? 553 : 411;

  // O rótulo "FIGURA n" e a legenda abaixo dele; os números dos eixos dentro do desenho.
  const captions = all.filter((s) => /^FIGURA\s+\d+/.test(s.text.trim()) && s.size <= 9.2);
  const dropped = new Set<TextSpan>(captions);
  for (const cap of captions) {
    for (const s of all) {
      if (s.size <= 9.2 && s.baseline > cap.baseline && s.baseline <= cap.baseline + 36 && s.x1 >= cap.x0 - 110 && s.x0 <= cap.x1 + 140 && !UNIVERS_BOLD.test(s.fontName)) dropped.add(s);
    }
  }
  // Os delimitadores grandes (o parêntese, a chave e o módulo em 14 a 43 pt) são da fonte de símbolos: ficam de fora do
  // corpo da linha, como o `Symbol` do Baldor, ou o texto de 9 pt deixaria de ser "o corpo" e a conta se desfaria.
  const BIG_DELIMITER = /^(?:MathematicalPi|Beacon|TECHMath|Rads|Universal|MATH)/;
  // As tabelas desenhadas: o texto delas é a grade, e não parte do enunciado (lidas juntas, "5 10 15 20" vira "5\,10\,15\,20").
  const isNumber = (s: TextSpan): boolean => UNIVERS_BOLD.test(s.fontName) && /^\d{1,3}(?:\.|\s*[–-]\s*\d{1,3})$/.test(s.text.trim());
  const found = opening ? [] : findTables({ graphics: page.graphics, pieces: page.pieces, spans: all.filter((s) => !used.has(s)), ignore: isNumber, top: HEADER_BASELINE });
  const reader = bandCellReader((band) => renderStewart(band, page.pieces ?? []), page.pieces ?? []);
  const readTables = found.map((table) => ({ table, tabular: tabularOf(table, reader) }));
  const spans = all
    .filter((s) => !used.has(s) && !dropped.has(s) && !isFigureText(s, figures) && !insideTables(s, found))
    .map((s) => (s.size >= 12.5 && s.text.trim().length <= 3 && BIG_DELIMITER.test(s.fontName) ? { ...s, fontName: "Symbol-Stewart" } : s));

  // Os desenhos que viram figura: o gráfico traz os rótulos de eixo (8 pt) em volta; a moldura de teoria, não.
  const readTableSpots = readTables.filter((t) => t.tabular === null).map((t) => ({ rect: t.table.rect, crop: t.table.rect, kind: "vector" as const }));
  const overlapsTable = (spot: FigureSpot): boolean =>
    found.some((t) => Math.min(spot.rect.x1, t.rect.x1) - Math.max(spot.rect.x0, t.rect.x0) > 0.5 * (spot.rect.x1 - spot.rect.x0) && Math.min(spot.rect.y1, t.rect.y1) - Math.max(spot.rect.y0, t.rect.y0) > 0.5 * (spot.rect.y1 - spot.rect.y0));
  const spots = opening
    ? []
    : figureSpots({
        graphics: page.graphics,
        pieces: page.pieces,
        spans: all,
        minWidth: 40,
        minHeight: 40,
        maxWidth: page.width - 100,
        maxHeight: 500,
        labelReach: { x: 14, top: 12, bottom: 14 },
        ignore: isNumber,
        top: HEADER_BASELINE,
      });
  // A legenda: "FIGURA 3" em Univers de 8,5 pt e, logo abaixo, o texto em Times de 9 pt.
  const legends: FigureCaption[] = captions.map((cap) => {
    const rest = all
      .filter((s) => dropped.has(s) && s !== cap && s.baseline > cap.baseline && s.baseline <= cap.baseline + 36 && s.x1 >= cap.x0 - 110 && s.x0 <= cap.x1 + 140)
      .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    const text = rest.map((s) => s.text.trim()).filter((t) => t !== "").join(" ").replace(/\s+/g, " ").trim();
    return {
      label: /^FIGURA\s+(\d+)/.exec(cap.text.trim()) ? `Figura ${/^FIGURA\s+(\d+)/.exec(cap.text.trim())![1]}` : cap.text.trim(),
      text: text === "" || /[-�]/u.test(text) ? null : text,
      rect: rectOf([cap, ...rest]),
    };
  });
  const usedLegends = new Set<FigureCaption>();
  // A tabela sem leitura vira figura (o recorte da imagem), que a visão pode ler depois; a lida entra como `tabular`.
  const plots = [...spots.filter((spot) => !overlapsTable(spot)), ...readTableSpots].map((spot) => ({ spot, caption: captionFor(spot, legends, usedLegends) }));

  return {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    spans: opening ? [] : spans,
    marks,
    bars: page.pieces ?? [],
    figures,
    plots,
    tables: readTables.flatMap((t) => (t.tabular === null ? [] : [{ table: t.table, tabular: t.tabular }])),
    body: { left, right },
    opening,
  };
}

/** As faixas de um conjunto de trechos, com a barra de fração e o sistema de chaves. */
export function stewartBands(spans: readonly TextSpan[], bars: readonly Graphic[]): Band[] {
  return mergeSystems(bandsOf(spans, bars));
}

const count = (text: string, char: string): number => text.split(char).length - 1;

/**
 * Renderiza a faixa. A frase que abre um parêntese numa linha e o fecha na seguinte ("(P é medido em megawatts" / "e
 * em dias)") deixaria a conta desbalanceada, e o motor a recusa; aqui a faixa ganha o parêntese que falta, o motor lê, e o
 * parêntese emprestado sai do resultado.
 */
export function renderStewart(band: Band, bars: readonly Graphic[], broken: readonly string[] = []): Rendered {
  const first = renderBand(band, bars, broken, PORTUGUESE);
  if (!first.failed || first.reason !== "parentese") return first;
  const text = plainOf(band.spans);
  const open = count(text, "(") - count(text, ")");
  if (open === 0) return first;
  const live = band.spans.filter((s) => s.text.trim() !== "");
  const main = live.filter((s) => s.size >= band.size * 0.9);
  const reference = main.at(-1) ?? live.at(-1);
  if (!reference) return first;
  // A palavra hifenizada no fim da faixa ("ho-"): o parêntese emprestado entra antes do hífen, e o hífen volta no fim.
  const lastLive = live.at(-1);
  const hyphenated = lastLive !== undefined && /\p{L}-$/u.test(lastLive.text) ? "-" : "";
  const base = hyphenated === "" ? band.spans : band.spans.map((s) => (s === lastLive ? { ...s, text: s.text.slice(0, -1) } : s));
  const make = (text: string, x0: number): TextSpan => ({ ...reference, text, x0, x1: x0 + 3, y0: reference.y0, y1: reference.y1, math: false, italic: false });
  const lend =
    open > 0
      ? [...base, ...Array.from({ length: open }, (_, k) => make(")", band.x1 + 1 + 3 * k))]
      : [...Array.from({ length: -open }, (_, k) => make("(", band.x0 - 4 * (k + 1))), ...base];
  const again = renderBand({ ...band, spans: lend, x0: open > 0 ? band.x0 : band.x0 - 4 * -open, x1: open > 0 ? band.x1 + 3 * open + 1 : band.x1 }, bars, broken, PORTUGUESE);
  if (again.failed || again.latex === null) return first;
  // O parêntese emprestado é o último ")" (ou o primeiro "(") do resultado.
  let latex = again.latex;
  for (let k = 0; k < Math.abs(open); k++) {
    const at = open > 0 ? latex.lastIndexOf(")") : latex.indexOf("(");
    if (at < 0) return first;
    latex = latex.slice(0, at) + latex.slice(at + 1);
  }
  return { ...again, plain: first.plain, latex: latex + hyphenated, onlyMath: false, bare: undefined };
}

/**
 * O acabamento do LaTeX que o perfil monta, antes de ele ir para o item.
 *
 * - Dois trechos de matemática colados ("$a$$b$") o pdflatex lê como `$$` (matemática de exibição), e um trecho vazio
 *   ("$ $") não diz nada: o vazio sai, e os vizinhos ganham um espaço entre si.
 * - Os apóstrofos da derivada ("f ' ' '") o TeX só junta quando colados: com espaço, o segundo vira "Double superscript".
 *
 * Texto com número ímpar de cifrões fica como está: não é matemática bem formada, e quem decide o que fazer com ele é a
 * trava do livro digital.
 */
export function tidyLatex(latex: string): string {
  const parts = latex.split(/(?<!\\)\$/);
  if (parts.length % 2 === 0) return latex;
  const out: string[] = [];
  for (let k = 0; k < parts.length; k += 2) {
    // A conta em destaque (`\\[ … \\]`) fica no "texto" entre os cifrões: os apóstrofos dela se juntam do mesmo jeito.
    const text = parts[k]!.replace(/\\\[[\s\S]*?\\\]/g, (display) => display.replace(/'(?:\s+')+/g, (run) => run.replace(/\s+/g, "")).replace(/'\s+\^/g, "'^"));
    const math = parts[k + 1];
    out.push(text);
    if (math === undefined) break;
    if (math.trim() === "") {
      if (!/\s$/.test(text)) out.push(" ");
      continue;
    }
    const joined = math.replace(/'(?:\s+')+/g, (run) => run.replace(/\s+/g, "")).replace(/'\s+\^/g, "'^");
    out.push(`$${joined}$`);
    // Duas matemáticas coladas: um espaço entre elas.
    if (parts[k + 2] === "" && parts[k + 3] !== undefined) out.push(" ");
  }
  return out.join("");
}

export { isBold, plainOf };
