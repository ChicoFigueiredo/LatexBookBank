import { detectFurniture, pageOffset, type Furniture } from "./furniture";
import type { Rect } from "./geometry";
import { columnOf, detectColumns, type Column } from "./layout";
import type { Graphic, PageModel, TextLine } from "./page";
import { readTableOfContents, type TableOfContents } from "./toc";
import { measureStyle, type PublicationStyle } from "./typography";

/**
 * O livro em ordem de leitura: página → coluna → altura (§10 do prompt 03).
 *
 * Cada par (página, coluna) é uma **vaga**, e as vagas formam uma lista única. Uma posição no
 * livro é (vaga, y): comparar duas posições é comparar esse par. É o que torna "atravessar a
 * coluna" e "atravessar a página" o mesmo caso — o elemento ocupa as vagas entre a âncora e o
 * próximo limite, sejam elas quantas forem.
 */

export interface Slot {
  readonly index: number;
  readonly pageNumber: number;
  readonly columnIndex: number;
  readonly columnCount: number;
  readonly column: Column;
  /** A mancha de conteúdo da página, sem a mobília. */
  readonly top: number;
  readonly bottom: number;
  /** As margens de conteúdo da página, para o alargamento de figura. */
  readonly pageLeft: number;
  readonly pageRight: number;
}

export interface DocLine extends TextLine {
  readonly slot: number;
  /** Posição na ordem de leitura do documento inteiro. */
  readonly order: number;
}

export interface DocGraphic extends Graphic {
  readonly pageNumber: number;
  readonly slot: number;
}

export interface Position {
  readonly slot: number;
  readonly y: number;
}

export interface ScanDocument {
  readonly pages: readonly PageModel[];
  readonly slots: readonly Slot[];
  /** Sem mobília e sem sumário, em ordem de leitura. */
  readonly lines: readonly DocLine[];
  readonly graphics: readonly DocGraphic[];
  readonly style: PublicationStyle;
  readonly furniture: Furniture;
  readonly toc: TableOfContents;
  /** PDF − impressa, medida pela mobília. O sumário pode refinar depois. */
  readonly pageOffset: number | null;
}

export interface AssembleOptions {
  /** Linhas que o perfil reconhece como âncora: protegidas da mobília. */
  readonly protect?: (line: TextLine, style: PublicationStyle) => boolean;
  /** Divisores de coluna sugeridos pelo perfil, a partir das linhas do documento. */
  readonly columnHints?: (lines: readonly TextLine[]) => readonly number[];
  /** O perfil sabe que o documento é de uma coluna: nenhuma página é dividida. */
  readonly singleColumn?: boolean;
  /**
   * Os divisores de coluna de uma página, quando quem monta sabe mais que a detecção: as âncoras
   * das respostas dizem onde cada coluna começa (D77). `null` deixa a detecção decidir.
   */
  readonly pageDividers?: (lines: readonly TextLine[], style: PublicationStyle) => readonly number[] | null;
  /**
   * Os cortes horizontais de uma página (a posição `y` de cada um), quando um título ou uma caixa de largura inteira separa
   * trechos de colunas diferentes: o título que atravessa a calha, o "Exemplo" cuja caixa abre em duas colunas por baixo de
   * um texto que também tem as suas. Cada faixa entre dois cortes ganha as próprias colunas (e as próprias vagas, em ordem), e
   * a leitura passa a ser faixa → coluna → altura. `null` ou vazio: a página é uma faixa só, como sempre foi.
   */
  readonly pageBands?: (lines: readonly TextLine[], page: PageModel) => readonly number[] | null;
}

/** As colunas entre os divisores dados, da margem esquerda à direita das linhas da página. */
function columnsAt(lines: readonly TextLine[], dividers: readonly number[]): Column[] {
  const left = Math.min(...lines.map((line) => line.x0));
  const right = Math.max(...lines.map((line) => line.x1));
  const edges = [left, ...[...dividers].filter((x) => x > left && x < right).sort((a, b) => a - b), right];
  return edges.slice(1).map((x1, index) => ({ x0: edges[index]!, x1 }));
}

export function assembleDocument(pages: readonly PageModel[], options: AssembleOptions = {}): ScanDocument {
  const allLines = pages.flatMap((page) => page.lines);
  const style = measureStyle(allLines);
  const protect = options.protect;
  const furniture = detectFurniture(pages, {
    bodySize: style.bodySize,
    lineSpacing: style.lineSpacing,
    ...(protect ? { protect: (line: TextLine) => protect(line, style) } : {}),
  });
  const toc = readTableOfContents(pages);

  const content = (page: PageModel) =>
    page.lines.filter((line) => !furniture.lineIds.has(line.id) && !toc.pages.has(page.pageNumber));
  const hints = options.columnHints?.(pages.flatMap(content)) ?? [];

  const slots: Slot[] = [];
  const lines: Omit<DocLine, "order">[] = [];
  const graphics: DocGraphic[] = [];

  for (const page of pages) {
    const pageLines = content(page);
    const furnitureGraphics = furniture.graphics.get(page.pageNumber);
    const pageGraphics = toc.pages.has(page.pageNumber)
      ? []
      : page.graphics.filter((graphic, index) => !furnitureGraphics?.has(index) && !isColumnRule(graphic, page));

    const cuts = [...(options.pageBands?.(pageLines, page) ?? [])].sort((a, b) => a - b);
    // Uma faixa por intervalo entre cortes; o que cruza o corte pertence à faixa onde começa.
    const stripOf = (y0: number): number => cuts.filter((cut) => y0 >= cut).length;
    for (let strip = 0; strip <= cuts.length; strip++) {
      const stripLines = pageLines.filter((line) => stripOf(line.y0) === strip);
      const stripGraphics = pageGraphics.filter((graphic) => stripOf(graphic.y0) === strip);
      const extent: Rect[] = [...stripLines, ...stripGraphics];
      if (extent.length === 0) continue;

      const forced = options.pageDividers?.(stripLines, style) ?? null;
      const columns =
        forced !== null && forced.length > 0
          ? columnsAt(stripLines, forced)
          : options.singleColumn
            ? []
            : detectColumns(stripLines, { hints });
      const effective = columns.length > 0 ? columns : [bounds(extent)];
      const box = bounds(extent);
      const first = slots.length;

      effective.forEach((column, columnIndex) => {
        slots.push({
          index: first + columnIndex,
          pageNumber: page.pageNumber,
          columnIndex,
          columnCount: effective.length,
          column,
          top: box.y0,
          bottom: box.y1,
          pageLeft: box.x0,
          pageRight: box.x1,
        });
      });

      for (const line of stripLines) {
        lines.push({ ...line, slot: first + columnOf(line, effective) });
      }
      for (const graphic of stripGraphics) {
        graphics.push({ ...graphic, pageNumber: page.pageNumber, slot: first + columnOf(graphic, effective) });
      }
    }
  }

  const ordered = lines
    .sort((a, b) => a.slot - b.slot || a.y0 - b.y0 || a.x0 - b.x0)
    .map((line, order) => ({ ...line, order }));

  return {
    pages,
    slots,
    lines: ordered,
    graphics,
    style,
    furniture,
    toc,
    pageOffset: pageOffset(furniture.printedPages),
  };
}

/**
 * O fio vertical entre colunas é layout, não conteúdo: fino e comprido. Deixá-lo como desenho faz
 * a região de toda questão ao lado dele descer até o pé da página.
 */
function isColumnRule(graphic: Graphic, page: PageModel): boolean {
  return graphic.kind === "drawing" && graphic.x1 - graphic.x0 <= 2 && graphic.y1 - graphic.y0 >= page.height * 0.3;
}

function bounds(rects: readonly Rect[]): Rect {
  return {
    x0: Math.min(...rects.map((r) => r.x0)),
    y0: Math.min(...rects.map((r) => r.y0)),
    x1: Math.max(...rects.map((r) => r.x1)),
    y1: Math.max(...rects.map((r) => r.y1)),
  };
}

export const positionOf = (line: DocLine): Position => ({ slot: line.slot, y: line.y0 });
