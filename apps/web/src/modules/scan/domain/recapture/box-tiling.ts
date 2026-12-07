/**
 * Como a caixa de exercícios é partida em pedaços que a visão lê bem: faixas de cima para baixo e, dentro de
 * cada faixa, uma coluna por vez.
 *
 * A caixa da *Aritmética* tem itens lado a lado (três colunas de frações, com o "R." em vermelho), numerados de
 * cima para baixo **em cada coluna**. Lida inteira, a caixa saía com a numeração deslocada; lida por coluna, cada
 * pedaço traz uns 6 itens em sequência. A imagem que o modelo vê é quadrada (ele achata o que não é), e o pedaço
 * estreito vira o centro de um quadrado: a ampliação é a da coluna, e não a da caixa.
 *
 * Tudo aqui é aritmética sobre uma grade de tinta (`InkGrid`, a caixa renderizada a poucos dpi): sem PDF e sem rede.
 */

import type { TilePlanned } from "./group-reading";
import { parseTileReading } from "./tile-reading";

export interface InkGrid {
  readonly width: number;
  readonly height: number;
  /** 1 onde há tinta, linha a linha. */
  readonly ink: Uint8Array;
}

/** Abaixo desta luminância (0 a 255) o pixel é tinta: o amarelo do papel e o vermelho do "R." claro ficam acima. */
const INK_LUMINANCE = 130;

/** A grade de tinta de uma imagem RGBA (o transparente conta como papel). */
export function inkGridOf(rgba: ArrayLike<number>, width: number, height: number): InkGrid {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const at = i * 4;
    const alpha = (rgba[at + 3] ?? 255) / 255;
    const luminance = 255 - alpha * (255 - (0.3 * (rgba[at] ?? 255) + 0.59 * (rgba[at + 1] ?? 255) + 0.11 * (rgba[at + 2] ?? 255)));
    ink[i] = luminance < INK_LUMINANCE ? 1 : 0;
  }
  return { width, height, ink };
}

/**
 * Quantos pixels vermelhos (o "R." das respostas impressas do livro) o recorte tem. O livro imprime toda resposta em
 * vermelho: o pedaço sem nenhum não tem resposta, e o "R." que a visão leu nele é invenção.
 */
export function redPixelsOf(rgba: ArrayLike<number>, width: number, height: number): number {
  let count = 0;
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4] ?? 0;
    const g = rgba[i * 4 + 1] ?? 0;
    const b = rgba[i * 4 + 2] ?? 0;
    if (r > 150 && g < 100 && b < 100 && r - g > 80) count++;
  }
  return count;
}

/** Abaixo disto o pedaço não tem tinta vermelha: sem resposta impressa. */
export const MIN_RED_PIXELS = 25;

/** Um pedaço da caixa, em frações dela (0 a 1). */
export interface Tile {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** `header`: a faixa de cima, com a instrução, lida na largura toda. */
  readonly role: "header" | "body";
}

export interface TilingOptions {
  /** O tamanho da caixa em pontos: é neles que as tolerâncias fazem sentido. */
  readonly widthPt: number;
  readonly heightPt: number;
  /** A aba "Ejercicio" (vertical, na margem esquerda) abre a caixa: a faixa dela não é coluna de itens. */
  readonly tab: boolean;
}

/** Altura máxima de uma faixa: um pedaço quase quadrado de uma coluna, uns 5 ou 6 itens de fração por coluna. */
export const MAX_BAND_PT = 480;
/** O vão que separa duas corridas de linhas; o corte escolhe o maior vão da faixa (entre dois itens), e não o primeiro. */
const ROW_GAP_PT = 4;
/** O vão que separa duas colunas, em fração da largura: o entre o número, a fração e o "R." fica abaixo. */
const COLUMN_GAP = 0.07;
/** A coluna mais estreita que vale a pena ler sozinha, em fração da largura. */
const MIN_COLUMN = 0.14;
/** Fração das linhas com tinta em que uma coluna ainda conta como vão (a instrução de cima o atravessa). */
const GAP_TOLERANCE = 0.08;
/** Fração das linhas de uma faixa com tinta nos vãos de coluna a partir da qual a faixa atravessa as colunas. */
const SPAN_ROWS = 0.12;
/** A instrução do exercício ocupa, no máximo, esta fração da altura da caixa. */
const HEADER_MAX = 0.2;
/** Fração do vão que a linha de texto cobre de tinta. */
const CROSSING_COVER = 0.25;
/** Margem do pedaço, em pontos: o que cobre o traço que passa da borda. */
const PAD_PT = 5;
/** A faixa da aba, em fração da largura. */
const TAB_ZONE = 0.04;

export interface Run {
  readonly from: number;
  readonly to: number;
}

/** As corridas de linhas com tinta (em linhas da grade), separadas por vãos de pelo menos `minGap` linhas. */
function inkRuns(rows: readonly boolean[], minGap: number): Run[] {
  const runs: { from: number; to: number }[] = [];
  let gap = 0;
  for (const [y, inked] of rows.entries()) {
    if (inked) {
      const last = runs.at(-1);
      if (last && gap < minGap) last.to = y + 1;
      else runs.push({ from: y, to: y + 1 });
      gap = 0;
    } else gap++;
  }
  return runs;
}


/**
 * Junta corridas vizinhas em faixas de até `maxBand` linhas. Quando a próxima não cabe, corta no maior vão do último
 * terço da faixa (o mais provável de ser entre dois itens); a corrida mais alta que a faixa é partida em pedaços iguais.
 */
export function packRuns(runs: readonly Run[], maxBand: number): Run[] {
  const bands: Run[] = [];
  let parts: Run[] = [];
  const flush = (list: readonly Run[]): void => {
    if (list.length > 0) bands.push({ from: list[0]!.from, to: list.at(-1)!.to });
  };
  const add = (run: Run): void => {
    if (run.to - run.from > maxBand) {
      // Uma corrida mais alta que a faixa (texto sem vão, desenho): fecha a que estava aberta e parte esta em pedaços iguais.
      flush(parts);
      parts = [];
      const pieces = Math.ceil((run.to - run.from) / maxBand);
      const at = (i: number): number => run.from + Math.round(((run.to - run.from) * i) / pieces);
      for (let i = 0; i < pieces - 1; i++) bands.push({ from: at(i), to: at(i + 1) });
      parts.push({ from: at(pieces - 1), to: run.to });
      return;
    }
    if (parts.length === 0 || run.to - parts[0]!.from <= maxBand) {
      parts.push(run);
      return;
    }
    const from = parts[0]!.from;
    const startOfLast = from + (parts.at(-1)!.to - from) * 0.65;
    let cutAt = -1;
    let widest = -1;
    for (let i = 1; i < parts.length; i++) {
      const gapSize = parts[i]!.from - parts[i - 1]!.to;
      if (parts[i]!.from >= startOfLast && gapSize >= widest) {
        widest = gapSize;
        cutAt = i;
      }
    }
    if (cutAt > 0) {
      const rest = parts.slice(cutAt);
      flush(parts.slice(0, cutAt));
      parts = rest;
      add(run);
      return;
    }
    flush(parts);
    parts = [run];
  };
  for (const run of runs) add(run);
  flush(parts);
  return bands;
}

/** Os vãos entre colunas, em colunas da grade, `[de, até)`. */
function columnGaps(ink: InkGrid, rowsOfInk: readonly boolean[], tabCols: number): Run[] {
  const { width } = ink;
  const total = rowsOfInk.filter(Boolean).length;
  if (total === 0) return [];
  const inked = new Array<boolean>(width).fill(false);
  for (let x = tabCols; x < width; x++) {
    let count = 0;
    for (let y = 0; y < ink.height; y++) if (rowsOfInk[y] && ink.ink[y * width + x]) count++;
    inked[x] = count / total > GAP_TOLERANCE;
  }
  const firstInk = inked.indexOf(true, tabCols);
  const lastInk = inked.lastIndexOf(true);
  if (firstInk < 0 || lastInk <= firstInk) return [];
  const gaps: Run[] = [];
  let start = -1;
  for (let x = firstInk; x <= lastInk; x++) {
    if (!inked[x] && start < 0) start = x;
    if (inked[x] && start >= 0) {
      if ((x - start) / width >= COLUMN_GAP) gaps.push({ from: start, to: x });
      start = -1;
    }
  }
  return gaps;
}

/**
 * Os pedaços da caixa, na ordem de leitura. Uma caixa sem vão de coluna é lida em faixas na largura toda; uma
 * caixa com colunas, em faixas de uma coluna cada. A primeira faixa, se a instrução atravessa as colunas, é lida
 * inteira (a frase cortada ao meio não serve a ninguém).
 */
export function planTiles(grid: InkGrid, options: TilingOptions): Tile[] {
  const { width, height } = grid;
  const scale = grid.height / options.heightPt;
  const tabCols = options.tab ? Math.round(width * TAB_ZONE) : 0;
  const rowHasInk: boolean[] = [];
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = tabCols; x < width; x++) count += grid.ink[y * width + x]!;
    rowHasInk.push(count >= 2);
  }
  const runs = inkRuns(rowHasInk, Math.max(1, Math.round(ROW_GAP_PT * scale)));
  if (runs.length === 0) return [];

  const gaps = columnGaps(grid, rowHasInk, tabCols);
  // As colunas, entre os vãos; a estreita demais se junta à vizinha.
  let cuts = gaps.map((gap) => Math.round((gap.from + gap.to) / 2));
  const edges = (): number[] => [0, ...cuts, width];
  for (let changed = true; changed; ) {
    changed = false;
    const e = edges();
    for (let i = 0; i < e.length - 1; i++) {
      if ((e[i + 1]! - e[i]!) / width < MIN_COLUMN && cuts.length > 0) {
        // Remove o corte do lado mais próximo.
        const drop = i === 0 ? 0 : i === e.length - 2 ? cuts.length - 1 : (e[i]! - e[i - 1]! <= e[i + 2]! - e[i + 1]! ? i - 1 : i);
        cuts = cuts.filter((_, index) => index !== drop);
        changed = true;
        break;
      }
    }
  }
  const columns = cuts.length;
  // Os vãos dos cortes que sobraram: é neles que a tinta diz "esta linha atravessa as colunas".
  const kept = gaps.filter((gap) => cuts.includes(Math.round((gap.from + gap.to) / 2)));
  const zone = kept.flatMap((gap) => Array.from({ length: gap.to - gap.from }, (_, i) => gap.from + i));
  /** A linha tem tinta em boa parte de **algum** vão de coluna: o texto que a atravessa (a instrução cobre um vão só). */
  const crossesAt = (y: number): boolean =>
    kept.some((gap) => {
      let inked = 0;
      for (let x = gap.from; x < gap.to; x++) inked += grid.ink[y * width + x]!;
      return inked >= (gap.to - gap.from) * CROSSING_COVER;
    });

  /** A faixa tem linhas inteiras de tinta nos vãos de coluna (a instrução, ou um item que atravessa a caixa). */
  const spans = (from: number, to: number): boolean => {
    if (columns === 0 || zone.length === 0) return false;
    let crossing = 0;
    for (let y = from; y < to; y++) {
      // O ruído do papel pinta uns poucos pontos; a linha de texto, um quarto do vão ou mais.
      if (crossesAt(y)) crossing++;
    }
    return crossing / Math.max(1, to - from) > SPAN_ROWS;
  };

  const maxBand = Math.max(1, Math.round(MAX_BAND_PT * scale));
  let header: Run | null = null;
  let queue = [...runs];
  if (columns > 0 && zone.length > 0) {
    // A instrução do exercício atravessa as colunas: são as primeiras linhas da caixa com tinta no vão inteiro. Ela é
    // lida sozinha, na largura toda — cortada pelas colunas, a frase não serve a ninguém.
    const top = runs[0]!.from;
    const limit = Math.min(height, top + Math.round(height * HEADER_MAX));
    let last = -1;
    for (let y = top; y < limit; y++) {
      if (crossesAt(y)) last = y;
    }
    if (last >= 0) {
      const cutAt = last + 1 + Math.round(2 * scale);
      const rest = runs.flatMap((run) => (run.to <= cutAt ? [] : [{ from: Math.max(run.from, cutAt), to: run.to }]));
      if (rest.length > 0) {
        header = { from: top, to: cutAt };
        queue = rest;
      }
    }
  }
  const pad = PAD_PT * scale;
  const toTile = (from: number, to: number, x0: number, x1: number, role: Tile["role"]): Tile => ({
    x0: Math.max(0, (x0 - (x0 > 0 ? pad : 0)) / width),
    x1: Math.min(1, (x1 + (x1 < width ? pad : 0)) / width),
    y0: Math.max(0, (from - pad) / height),
    y1: Math.min(1, (to + pad) / height),
    role,
  });
  const inkIn = (t: Tile): number => {
    let count = 0;
    const [ya, yb, xa, xb] = [Math.floor(t.y0 * height), Math.ceil(t.y1 * height), Math.floor(t.x0 * width), Math.ceil(t.x1 * width)];
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) count += grid.ink[y * width + x] ?? 0;
    return count;
  };

  const tiles: Tile[] = [];
  if (header) tiles.push(toTile(header.from, header.to, 0, width, "header"));
  const e = edges();

  // As seções: corridas seguidas que atravessam as colunas (texto corrido) ou que não atravessam (as colunas de itens).
  const sections: { readonly runs: Run[]; readonly across: boolean }[] = [];
  for (const run of queue) {
    const across = columns === 0 || spans(run.from, run.to);
    const last = sections.at(-1);
    if (last && last.across === across) last.runs.push(run);
    else sections.push({ runs: [run], across });
  }
  for (const section of sections) {
    if (section.across) {
      for (const band of packRuns(section.runs, maxBand)) tiles.push(toTile(band.from, band.to, 0, width, "body"));
      continue;
    }
    // Cada coluna é faixada pelas linhas dela: as colunas são escalonadas, e o vão que separa dois itens de uma
    // não é o de outra — o corte tem de cair no vão da própria coluna.
    const from = section.runs[0]!.from;
    const to = section.runs.at(-1)!.to;
    for (let i = 0; i < e.length - 1; i++) {
      const rows: boolean[] = [];
      for (let y = from; y < to; y++) {
        let count = 0;
        for (let x = Math.max(e[i]!, tabCols); x < e[i + 1]!; x++) count += grid.ink[y * width + x]!;
        rows.push(count >= 2);
      }
      const own = inkRuns(rows, Math.max(1, Math.round(ROW_GAP_PT * scale))).map((run) => ({ from: run.from + from, to: run.to + from }));
      for (const band of packRuns(own, maxBand)) tiles.push(toTile(band.from, band.to, e[i]!, e[i + 1]!, "body"));
    }
  }
  // Pedaço sem tinta (a coluna vazia de uma linha curta) não vai à visão.
  return tiles.filter((tile) => inkIn(tile) >= 6);
}

/** O lado maior do pedaço que vai à visão, em pixels. */
const TILE_SIDE_PX = 1100;

/** A resolução em que um pedaço de `widthPt` x `heightPt` vai à visão: uns 1100 pixels no lado maior. */
export const tileDpi = (widthPt: number, heightPt: number): number =>
  Math.min(300, Math.max(100, Math.round(TILE_SIDE_PX / (Math.max(widthPt, heightPt) / 72))));

/**
 * A coluna que a visão leu sem nenhum item numerado (só os "R. 72" das respostas, que o vão largo separou do item) é
 * unida à coluna da esquerda, na mesma faixa: a leitura dela é refeita com as duas. Uma passada só.
 */
export function joinSilentTiles(
  tiles: readonly TilePlanned[],
  textOf: (tile: TilePlanned) => string | null,
  page: { readonly width: number; readonly height: number },
): { readonly tiles: TilePlanned[]; readonly changed: boolean } {
  const hasItems = (tile: TilePlanned): boolean => parseTileReading(textOf(tile) ?? "").pieces.length > 0;
  const silent = (tile: TilePlanned): boolean => tile.role === "body" && (textOf(tile) ?? "").trim() !== "" && !hasItems(tile);
  const out: TilePlanned[] = [];
  let changed = false;
  for (const tile of tiles) {
    const left = out.at(-1);
    const sameBand = left && Math.abs(left.box.y - tile.box.y) < 0.012 && Math.abs(left.box.y + left.box.height - tile.box.y - tile.box.height) < 0.012;
    if (left && sameBand && left.role === "body" && silent(tile) && hasItems(left) && left.box.x + left.box.width >= tile.box.x - 0.01 && left.box.x < tile.box.x) {
      const width = tile.box.x + tile.box.width - left.box.x;
      const top = Math.min(left.box.y, tile.box.y);
      const bottom = Math.max(left.box.y + left.box.height, tile.box.y + tile.box.height);
      out[out.length - 1] = { role: "body", box: { x: left.box.x, y: top, width, height: bottom - top }, dpi: tileDpi(width * page.width, (bottom - top) * page.height) };
      changed = true;
    } else out.push(tile);
  }
  return { tiles: out, changed };
}
