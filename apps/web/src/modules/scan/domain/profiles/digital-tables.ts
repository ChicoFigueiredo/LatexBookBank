import type { DraftItem } from "../capture-profile";
import type { Graphic, TextSpan } from "../page";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { bandsOf, joinText, type Band, type Rect, type Rendered } from "./algebra-layout";

/**
 * A tabela nos livros de PDF digital (Stewart, Larson, Guidorizzi): a grade de números que o exercício, o exemplo
 * ou a teoria traz no meio do texto, em `tabular` — e não como uma sequência de números colados no enunciado.
 *
 * A camada de texto entrega a tabela como trechos soltos: "t (min)", "5", "10", "15"… cada um na sua posição. Lidos
 * em fila, viram "$t$ (min) 5\,10\,15\,20" (o "5 10" parece milhar) e o enunciado perde a tabela. A grade, porém,
 * está desenhada: um retângulo de traços (`graphics`) com os fios verticais entre as colunas (`pieces`). Esse
 * desenho diz onde a tabela está, e a posição de cada trecho diz a que linha e a que coluna ele pertence.
 *
 * O que **não** é tabela, medido nos três livros: o gráfico (poucos rótulos, espalhados: a grade fica vazia), a
 * moldura de texto (uma coluna só) e o desenho sem texto dentro.
 *
 * Como ligar a um perfil (o que o Stewart faz, e o Larson e o Guidorizzi também):
 *
 * 1. na leitura da página, `findTables({ graphics, pieces, spans, … })`; os trechos de `tableSpans(table)` saem da
 *    lista que vira texto (senão o enunciado os leva de novo);
 * 2. `tabularOf(table, reader)` lê as células com o mesmo motor de conta do livro (`bandCellReader(render)`) e devolve
 *    o `tabular`, ou `null` quando alguma célula a geometria não explica — a tabela então fica como figura (o
 *    recorte da imagem), e a visão pode lê-la depois;
 * 3. a tabela entra no texto do item que a contém (`insertAt`: onde ela cai na ordem de leitura), ou vira um item
 *    `CONTENT` próprio na teoria (`tableContentDraft`), com chave de prefixo `TABLE:` para não deslocar a
 *    numeração dos itens que já existem.
 */

export interface DigitalTable {
  /** O desenho da grade. */
  readonly rect: Rect;
  /** Os trechos de cada célula: linha, coluna. */
  readonly rows: readonly (readonly (readonly TextSpan[])[])[];
  readonly columns: number;
  /** A tabela tem fios verticais entre as colunas (senão as colunas vieram do alinhamento do texto). */
  readonly ruled: boolean;
}

export interface FindTablesInput {
  readonly graphics: readonly Graphic[];
  /** Os traços como foram desenhados, sem a fusão: dão os fios entre as colunas. */
  readonly pieces?: readonly Graphic[] | undefined;
  /** Todos os trechos da página, sem filtro. */
  readonly spans: readonly TextSpan[];
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  /** O trecho que nunca é célula (o número do exercício, ao lado da tabela). */
  /** Sem fios verticais, o desenho de polígonos largos, sem nenhuma linha fina, não é tabela (o Larson tem figuras cotadas assim). */
  readonly shapesAreNotTables?: boolean;
  readonly ignore?: (span: TextSpan) => boolean;
  /** Acima disto, em pontos, nada é tabela (o cabeçalho corrente). */
  readonly top?: number;
}

const live = (spans: readonly TextSpan[]): TextSpan[] => spans.filter((s) => s.text.trim() !== "");
const midX = (r: Rect): number => (r.x0 + r.x1) / 2;
const midY = (r: Rect): number => (r.y0 + r.y1) / 2;
const inside = (r: Rect, s: Rect, slack: number): boolean => midX(s) >= r.x0 - slack && midX(s) <= r.x1 + slack && midY(s) >= r.y0 - slack && midY(s) <= r.y1 + slack;

/** Os fios verticais que cortam a grade de ponta a ponta, da esquerda para a direita. */
function dividersOf(rect: Rect, pieces: readonly Graphic[]): number[] {
  const height = rect.y1 - rect.y0;
  const xs = pieces
    .filter((g) => g.kind === "drawing" && g.x1 - g.x0 <= 1.8 && g.y1 - g.y0 >= height * 0.6 && g.x0 >= rect.x0 - 1.5 && g.x1 <= rect.x1 + 1.5 && g.y0 >= rect.y0 - 2 && g.y1 <= rect.y1 + 2)
    .map(midX)
    .filter((x) => x > rect.x0 + 3 && x < rect.x1 - 3)
    .sort((a, b) => a - b);
  const merged: number[] = [];
  for (const x of xs) if (merged.length === 0 || x - merged.at(-1)! > 3) merged.push(x);
  return merged;
}

/** Sem fios: as colunas são os vãos entre trechos que nenhuma linha atravessa. */
function gutterBounds(rect: Rect, spans: readonly TextSpan[], size: number): number[] {
  const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
  const bounds: number[] = [];
  let reach = Number.NEGATIVE_INFINITY;
  for (const s of sorted) {
    if (reach !== Number.NEGATIVE_INFINITY && s.x0 - reach >= size * 0.8) bounds.push((s.x0 + reach) / 2);
    reach = Math.max(reach, s.x1);
  }
  return bounds.filter((x) => x > rect.x0 && x < rect.x1);
}

function toRows(spans: readonly TextSpan[], bounds: readonly number[], fractionBars: readonly Graphic[]): TextSpan[][][] | null {
  const cols = bounds.length + 1;
  const columnOf = (s: TextSpan): number => bounds.filter((b) => midX(s) > b).length;
  const size = Math.max(...spans.map((s) => s.size));
  // O numerador e o denominador de uma fração são da linha da barra, e não de duas linhas da tabela.
  const heightOf = (s: TextSpan): number => {
    const bar = fractionBars.find((b) => s.x0 >= b.x0 - 3 && s.x1 <= b.x1 + 3 && Math.abs(midY(s) - midY(b)) <= 13);
    return bar ? midY(bar) : midY(s);
  };
  // As linhas: os trechos na mesma altura (o expoente e o índice sobem ou descem uns pontos).
  const sorted = [...spans].sort((a, b) => heightOf(a) - heightOf(b) || a.x0 - b.x0);
  const clusters: TextSpan[][] = [];
  for (const s of sorted) {
    const last = clusters.at(-1);
    const centre = last ? last.reduce((sum, x) => sum + heightOf(x), 0) / last.length : 0;
    if (last && Math.abs(heightOf(s) - centre) < size * 0.55) last.push(s);
    else clusters.push([s]);
  }
  const filledColumns = (cluster: readonly TextSpan[]): Set<number> => new Set(cluster.map(columnOf));
  // O rótulo que ocupa duas linhas ("Batimentos" / "cardíacos"), centrado na linha dos valores: o pedaço que só tem a coluna do
  // rótulo e fica colado a uma linha cheia é dessa linha da tabela.
  const centreOf = (cluster: readonly TextSpan[]): number => cluster.reduce((sum, x) => sum + heightOf(x), 0) / cluster.length;
  for (let r = 0; r < clusters.length; r++) {
    const here = clusters[r]!;
    if (filledColumns(here).size > 1) continue;
    const near = [r - 1, r + 1]
      .filter((k) => k >= 0 && k < clusters.length && filledColumns(clusters[k]!).size > 1 && Math.abs(centreOf(clusters[k]!) - centreOf(here)) < size * 1.3)
      .sort((a, b) => Math.abs(centreOf(clusters[a]!) - centreOf(here)) - Math.abs(centreOf(clusters[b]!) - centreOf(here)))[0];
    if (near === undefined) continue;
    clusters[near] = [...clusters[near]!, ...here];
    clusters.splice(r, 1);
    r = -1;
  }
  if (clusters.length < 2) return null;
  return clusters.map((cluster) => {
    const row: TextSpan[][] = Array.from({ length: cols }, () => []);
    for (const s of cluster.sort((a, b) => a.x0 - b.x0)) row[columnOf(s)]!.push(s);
    return row;
  });
}

/** As tabelas da página: o desenho com texto dentro que cabe numa grade quase cheia. */
export function findTables(input: FindTablesInput): DigitalTable[] {
  const minWidth = input.minWidth ?? 50;
  const minHeight = input.minHeight ?? 16;
  const maxWidth = input.maxWidth ?? 520;
  const maxHeight = input.maxHeight ?? 340;
  const top = input.top ?? 0;
  const out: DigitalTable[] = [];
  for (const g of input.graphics) {
    const rect: Rect = { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 };
    const w = rect.x1 - rect.x0;
    const h = rect.y1 - rect.y0;
    if (g.kind !== "drawing" || w < minWidth || h < minHeight || w > maxWidth || h > maxHeight || midY(rect) <= top) continue;
    const spans = live(input.spans).filter((s) => inside(rect, s, 1.5) && !(input.ignore?.(s) ?? false));
    if (spans.length < 4) continue;
    // O gráfico tem as marcas curtas dos eixos ("tiques"): a tabela, só fios compridos.
    const ticks = (input.pieces ?? []).filter((g) => {
      const long = Math.max(g.x1 - g.x0, g.y1 - g.y0);
      return g.kind === "drawing" && g.x0 >= rect.x0 - 1 && g.x1 <= rect.x1 + 1 && g.y0 >= rect.y0 - 1 && g.y1 <= rect.y1 + 1 && Math.min(g.x1 - g.x0, g.y1 - g.y0) <= 1.8 && long > 1.5 && long <= 8;
    }).length;
    if (ticks >= 3) continue;
    const dividers = dividersOf(rect, input.pieces ?? []);
    // Sem fios verticais, a grade se apoia nas linhas horizontais: o desenho cujas peças são só polígonos largos, sem nenhuma linha
    // fina (a figura com as medidas escritas ao redor, a peça cotada), não é tabela. Sem peças na página não há como saber.
    if (dividers.length === 0 && input.shapesAreNotTables === true) {
      const pieces = (input.pieces ?? []).filter((g) => g.kind === "drawing" && g.x0 >= rect.x0 - 1 && g.x1 <= rect.x1 + 1 && g.y0 >= rect.y0 - 1 && g.y1 <= rect.y1 + 1);
      if (pieces.length > 0 && !pieces.some((g) => Math.min(g.x1 - g.x0, g.y1 - g.y0) <= 1.8 && Math.max(g.x1 - g.x0, g.y1 - g.y0) >= 12)) continue;
    }
    const size = Math.max(...spans.map((s) => s.size));
    const bounds = dividers.length > 0 ? dividers : gutterBounds(rect, spans, size);
    if (bounds.length < 1) continue;
    const bars = (input.pieces ?? []).filter((g) => g.kind === "drawing" && g.y1 - g.y0 <= 1.8 && g.x1 - g.x0 >= 4 && g.x0 >= rect.x0 - 1 && g.x1 <= rect.x1 + 1 && g.y0 >= rect.y0 - 1 && g.y1 <= rect.y1 + 1);
    const rows = toRows(spans, bounds, bars);
    if (!rows) continue;
    const columns = bounds.length + 1;
    const filled = rows.flat().filter((cell) => cell.length > 0).length;
    // Uma linha com uma célula só, que atravessa as colunas, é o título da tabela: conta como cheia.
    const spanning = rows.filter((row) => row.filter((cell) => cell.length > 0).length === 1 && columns > 1 && isSpanning(row, bounds)).length;
    const occupancy = (filled + spanning * (columns - 1)) / (rows.length * columns);
    if (occupancy < (dividers.length > 0 ? 0.7 : 0.85)) continue;
    // Uma só linha de números não é grade: precisa de duas linhas e duas colunas.
    if (rows.length < 2 || columns < 2) continue;
    out.push({ rect, rows, columns, ruled: dividers.length > 0 });
  }
  // A grade dentro de outra (o quadro de teoria que contém uma tabela): fica a de dentro, que tem o texto.
  return out.filter((t) => !out.some((o) => o !== t && o.rect.x0 >= t.rect.x0 - 1 && o.rect.x1 <= t.rect.x1 + 1 && o.rect.y0 >= t.rect.y0 - 1 && o.rect.y1 <= t.rect.y1 + 1 && area(o.rect) < area(t.rect)));
}

const area = (r: Rect): number => (r.x1 - r.x0) * (r.y1 - r.y0);

function isSpanning(row: readonly (readonly TextSpan[])[], bounds: readonly number[]): boolean {
  const cell = row.find((c) => c.length > 0);
  if (!cell) return false;
  const x0 = Math.min(...cell.map((s) => s.x0));
  const x1 = Math.max(...cell.map((s) => s.x1));
  return bounds.some((b) => x0 < b - 2 && x1 > b + 2);
}

/** Todos os trechos da tabela: saem do texto do enunciado, que a tabela já levou. */
export function tableSpans(table: DigitalTable): TextSpan[] {
  return table.rows.flat(2);
}

/** Os trechos que estão dentro de alguma das tabelas. */
export function insideTables(span: TextSpan, tables: readonly DigitalTable[]): boolean {
  return tables.some((t) => inside(t.rect, span, 1.5));
}

export interface CellReading {
  readonly latex: string | null;
  readonly plain: string;
}
export type CellReader = (spans: readonly TextSpan[]) => CellReading;

const UNREADABLE = /[-\u{F0000}-\u{10FFFF}�]/u;

/**
 * O leitor de célula com o motor de conta do livro: a célula é uma ou mais faixas, e cada faixa o `render` do perfil
 * (`renderStewart`, `renderBand` com o idioma do livro). Faixa que a geometria não explica, ou texto com símbolo sem
 * LaTeX, faz a célula inteira ficar sem leitura. `bars` são os traços da página (a barra de fração dentro da célula).
 */
export function bandCellReader(render: (band: Band) => Rendered, bars: readonly Graphic[] = []): CellReader {
  return (spans) => {
    const bands = bandsOf(spans, bars).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    const views = bands.map(render);
    const plain = joinText(views.map((v) => v.plain));
    if (views.some((v) => v.failed || v.latex === null) || UNREADABLE.test(plain)) return { latex: null, plain };
    return { latex: joinText(views.map((v) => v.latex ?? v.plain)), plain };
  };
}

export interface Tabular {
  readonly latex: string;
  /** O texto exato das células, na ordem de leitura: o que a camada de texto traz. */
  readonly plain: string;
}

/** A tabela em `tabular` — ou `null`, quando alguma célula não tem leitura. */
export function tabularOf(table: DigitalTable, read: CellReader): Tabular | null {
  const lines: string[] = [];
  const plains: string[] = [];
  for (const row of table.rows) {
    const cells = row.map((spans) => (spans.length === 0 ? { latex: "", plain: "" } : read(spans)));
    if (cells.some((cell) => cell.latex === null)) return null;
    const filled = cells.filter((cell) => cell.plain !== "");
    plains.push(filled.map((cell) => cell.plain).join(" "));
    if (filled.length === 1 && table.columns > 1 && spanningRow(table, row)) {
      lines.push(`\\multicolumn{${table.columns}}{|c|}{${filled[0]!.latex}} \\\\`);
    } else {
      lines.push(`${cells.map((cell) => cell.latex ?? "").join(" & ")} \\\\`);
    }
  }
  const latex = [
    "\\begin{center}",
    `\\begin{tabular}{|${Array.from({ length: table.columns }, () => "c").join("|")}|}`,
    "\\hline",
    ...lines.flatMap((line) => [line, "\\hline"]),
    "\\end{tabular}",
    "\\end{center}",
  ].join("\n");
  return { latex, plain: plains.join(" ") };
}

function spanningRow(table: DigitalTable, row: readonly (readonly TextSpan[])[]): boolean {
  const cell = row.find((c) => c.length > 0);
  if (!cell) return false;
  const x0 = Math.min(...cell.map((s) => s.x0));
  const x1 = Math.max(...cell.map((s) => s.x1));
  const width = (table.rect.x1 - table.rect.x0) / table.columns;
  return x1 - x0 > width * 1.15;
}

/**
 * Onde a tabela entra na lista de faixas de um item, na ordem de leitura: antes da primeira faixa que começa abaixo
 * dela na mesma coluna (`columnOf` diz a coluna de cada faixa). `bands` já vêm em ordem de leitura.
 */
export function insertAt(bands: readonly { readonly rect: Rect; readonly column: number }[], table: Rect, column: number): number {
  const at = bands.findIndex((b) => b.column > column || (b.column === column && midY(b.rect) > midY(table)));
  return at < 0 ? bands.length : at;
}

const PAD = 3;

/** A tabela como item `CONTENT` do corpo (a teoria): o `tabular` no lugar em que a página o imprime. */
export function tableContentDraft(input: {
  readonly key: string;
  readonly parentKey: string | null;
  readonly pageNumber: number;
  readonly page: { readonly width: number; readonly height: number };
  readonly table: DigitalTable;
  readonly tabular: Tabular;
  readonly evidence: string;
}): DraftItem {
  const r = input.table.rect;
  const padded: Rect = { x0: r.x0 - PAD, y0: r.y0 - PAD, x1: r.x1 + PAD, y1: r.y1 + PAD };
  return {
    key: input.key,
    parentKey: input.parentKey,
    kind: "CONTENT",
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: input.pageNumber,
    printedPage: null,
    regions: [{ pageNumber: input.pageNumber, box: toNormalizedBox(padded, input.page), role: "CONTINUATION" as const }],
    text: input.tabular.plain,
    latex: input.tabular.latex,
    needsMath: false,
    confidence: 0,
    confidenceParts: { layout: 0.9, pattern: 0.85 },
    evidence: [input.evidence, "tabela desenhada: células lidas da camada de texto, linhas e colunas pela posição"],
    metadata: { digitalTable: 1 },
    lines: [],
  };
}
