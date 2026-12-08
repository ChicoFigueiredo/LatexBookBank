import { centerX } from "../geometry";
import { detectColumns } from "../layout";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";

/**
 * A página que começa em uma coluna (a teoria, o exemplo) e termina em duas (a lista de exercícios) — `Exercícios Seção 3.3`
 * no meio da página, nos dois livros. A detecção de colunas é por página e exige quase nada atravessando a calha, e o texto
 * de largura inteira de cima a reprova: a página sai de uma coluna só, e a lista de baixo é lida por faixas de y, com o
 * exercício 5 da esquerda misturado ao 9 da direita.
 *
 * Aqui a página é cortada em faixa de cima e faixa de baixo. O corte é o primeiro y a partir do qual o que resta já se divide em
 * duas colunas pela mesma detecção do motor (a primeira linha depois da última que atravessa a calha). A coluna da direita da
 * faixa de baixo é posta, só para a leitura, uma largura de página à direita (como em `reorderContinuedColumn`): o motor a vê
 * como segunda coluna e a lê depois da esquerda, que por sua vez já vem depois da faixa de cima. `unshiftRegions` desfaz o
 * deslocamento nos recortes dos itens. A página que o motor já divide, ou que não se divide em nenhum corte, sai como entrou.
 */

const MIN_LINES_BELOW = 12;
const MIN_LINES_PER_SIDE = 5;
const MIN_HEIGHT_BELOW = 120;
/** O número do exercício pendurado à esquerda do texto da coluna ("14." a 16 pt do texto): não é linha que atravessa a calha. */
const HANG = 20;

const shiftLine = (line: TextLine, dx: number): TextLine => ({
  ...line,
  x0: line.x0 + dx,
  x1: line.x1 + dx,
  spans: line.spans.map((span) => ({ ...span, x0: span.x0 + dx, x1: span.x1 + dx })),
});

const shiftGraphic = (graphic: Graphic, dx: number): Graphic => ({ ...graphic, x0: graphic.x0 + dx, x1: graphic.x1 + dx });

export function splitBands(page: PageModel): PageModel {
  if (page.scanned || page.lines.length < MIN_LINES_BELOW * 1.5) return page;
  if (detectColumns(page.lines).length >= 2) return page;

  const cuts = [...new Set(page.lines.map((line) => line.y0))].sort((a, b) => a - b);
  for (const cut of cuts) {
    const below = page.lines.filter((line) => line.y0 >= cut);
    if (below.length < MIN_LINES_BELOW) break;
    const bottom = Math.max(...below.map((line) => line.y1));
    if (bottom - cut < MIN_HEIGHT_BELOW) break;
    const columns = detectColumns(below);
    if (columns.length !== 2) continue;
    const divider = columns[1]!.x0;
    // A faixa de baixo é de duas colunas inteiras: nenhuma linha atravessa a calha (a detecção do motor tolera 5%, e a tolerância
    // deixaria uma linha larga da faixa de cima caindo no meio da lista).
    if (below.some((line) => line.x0 < divider - HANG && line.x1 > divider + 8)) continue;
    const right = below.filter((line) => centerX(line) >= divider);
    if (right.length < MIN_LINES_PER_SIDE || below.length - right.length < MIN_LINES_PER_SIDE) continue;
    const rightSet = new Set<TextLine>(right);
    const dx = page.width;
    return {
      ...page,
      lines: page.lines.map((line) => (rightSet.has(line) ? shiftLine(line, dx) : line)),
      graphics: page.graphics.map((graphic) => (graphic.y0 >= cut && centerX(graphic) >= divider ? shiftGraphic(graphic, dx) : graphic)),
      ...(page.pieces ? { pieces: page.pieces.map((piece) => (piece.y0 >= cut && centerX(piece) >= divider ? shiftGraphic(piece, dx) : piece)) } : {}),
    };
  }
  return page;
}

/** Desfaz o deslocamento nos recortes: um recorte que começa além da página volta as páginas inteiras que o deslocamento somou. */
export function unshiftRegions<T extends { readonly regions: readonly ProposedRegion[] }>(draft: T): T {
  if (!draft.regions.some((region) => region.box.x >= 1)) return draft;
  return { ...draft, regions: draft.regions.map((region) => (region.box.x >= 1 ? { ...region, box: { ...region.box, x: region.box.x - Math.floor(region.box.x) } } : region)) };
}
