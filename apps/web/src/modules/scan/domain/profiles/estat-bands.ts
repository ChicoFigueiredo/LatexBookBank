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
/** O espaço, acima do título de uma seção, maior que o de uma linha de texto ao lado da outra (12 a 14 pt). */
const HEADING_GAP = 20;

const shiftLine = (line: TextLine, dx: number): TextLine => ({
  ...line,
  x0: line.x0 + dx,
  x1: line.x1 + dx,
  spans: line.spans.map((span) => ({ ...span, x0: span.x0 + dx, x1: span.x1 + dx })),
});

const shiftGraphic = (graphic: Graphic, dx: number): Graphic => ({ ...graphic, x0: graphic.x0 + dx, x1: graphic.x1 + dx });

/**
 * O inverso: a página que começa em duas colunas (o fim da lista de exercícios que vinha da página anterior) e termina em
 * largura inteira (a seção seguinte). O motor a lê como uma coluna só e funde, linha a linha, o exercício 5 da esquerda com o
 * 7 da direita (o 6 some, e o 7 engole o texto dos dois). A faixa de baixo vai toda para a "coluna da direita", depois da faixa
 * da direita de cima.
 */
function splitTopBands(page: PageModel): PageModel {
  const cuts = [...new Set(page.lines.map((line) => line.y0))].sort((a, b) => b - a);
  for (const cut of cuts) {
    const above = page.lines.filter((line) => line.y0 < cut);
    if (above.length < MIN_LINES_BELOW) continue;
    const top = Math.min(...above.map((line) => line.y0));
    if (cut - top < MIN_HEIGHT_BELOW) continue;
    const columns = detectColumns(above);
    if (columns.length !== 2) continue;
    const divider = columns[1]!.x0;
    if (above.some((line) => line.x0 < divider - HANG && line.x1 > divider + 8)) continue;
    const below = page.lines.filter((line) => line.y0 >= cut);
    // Embaixo tem de haver o que atravessa a calha (senão a página já era de duas colunas inteiras, e o motor a lê).
    if (!below.some((line) => line.x0 < divider - HANG && line.x1 > divider + 8)) continue;
    if (detectColumns(below).length >= 2) continue;
    const right = above.filter((line) => centerX(line) >= divider);
    if (right.length < MIN_LINES_PER_SIDE || above.length - right.length < MIN_LINES_PER_SIDE) continue;
    // O título da seção que abre embaixo cabe numa coluna só (não atravessa a calha): sobe o corte até ele, que é a primeira linha da
    // coluna da esquerda depois do fim da coluna da direita, separada da anterior por mais que o espaço de uma linha.
    const rightBottom = Math.max(...right.map((line) => line.y1));
    const left = above.filter((line) => centerX(line) < divider).sort((a, b) => a.y0 - b.y0);
    let from = cut;
    for (let k = 1; k < left.length; k++) {
      if (left[k]!.y0 >= rightBottom - 2 && left[k]!.y0 - left[k - 1]!.y1 >= HEADING_GAP) {
        from = left[k]!.y0;
        break;
      }
    }
    // A coluna da direita vai uma largura de página adiante, e a faixa de baixo duas: o motor vê três colunas e as lê nessa ordem
    // (esquerda de cima, direita de cima, faixa de baixo). Uma largura só poria a faixa de baixo (que começa à esquerda) antes da
    // coluna da direita. `unshiftRegions` desfaz qualquer número inteiro de larguras.
    const rightSet = new Set<TextLine>(right);
    const dxOf = (item: { readonly y0: number; readonly x0: number; readonly x1: number; readonly y1: number }) => (item.y0 >= from ? 2 * page.width : centerX(item) >= divider ? page.width : 0);
    return {
      ...page,
      lines: page.lines.map((line) => (line.y0 >= from ? shiftLine(line, 2 * page.width) : rightSet.has(line) ? shiftLine(line, page.width) : line)),
      graphics: page.graphics.map((graphic) => (dxOf(graphic) > 0 ? shiftGraphic(graphic, dxOf(graphic)) : graphic)),
      ...(page.pieces ? { pieces: page.pieces.map((piece) => (dxOf(piece) > 0 ? shiftGraphic(piece, dxOf(piece)) : piece)) } : {}),
    };
  }
  return page;
}

/** O título que abre uma faixa de largura de página mas está só na coluna da esquerda: "Bibliografia", "Exercícios suplementares", "N.M Seção". */
const BAND_HEADING = /^(?:Bibliografia|Exerc[ií]cios\s+(?:Se[çc][ãa]o|suplementares)|\d{1,2}\.\d{1,2}\s+\S)/i;

/**
 * A página de duas colunas em que um título de faixa aparece no meio, na coluna da esquerda: o fim da lista de exercícios da
 * página anterior termina na coluna da direita, ACIMA dele (a coluna da direita, em cima, vem antes do título). O motor lê a
 * esquerda inteira e depois a direita: o título e a bibliografia vinham antes do fim da lista, que o último exercício engolia
 * (o exercício 89 do capítulo 3 sumia dentro do 92, e a "Bibliografia" entrava no enunciado do último exercício do capítulo).
 * Leitura certa: esquerda de cima, direita de cima, esquerda de baixo, direita de baixo.
 */
function splitHeadingBands(page: PageModel): PageModel {
  const columns = detectColumns(page.lines);
  if (columns.length !== 2) return page;
  const divider = columns[1]!.x0;
  // Os títulos que têm texto da coluna da direita acima deles (o do topo da página abre a página, e não há o que ler antes): cada um
  // abre uma faixa nova; no máximo três, que é o que a detecção de colunas do motor separa.
  const headings = page.lines
    .filter((line) => centerX(line) < divider && /^Frutiger/.test((line.spans[0]?.fontName ?? "").replace(/^[A-Z]{6}\+/, "")) && line.size >= 11.5 && BAND_HEADING.test(line.text.trim()))
    .sort((a, b) => a.y0 - b.y0)
    .filter((candidate) => page.lines.some((line) => centerX(line) >= divider && line.y0 < candidate.y0 - 2))
    .slice(0, 3);
  if (headings.length === 0) return page;
  const dxOf = (item: { readonly y0: number; readonly x0: number; readonly x1: number; readonly y1: number }) => {
    const band = headings.filter((heading) => item.y0 >= heading.y0 - 2).length;
    return (2 * band + (centerX(item) >= divider ? 1 : 0)) * page.width;
  };
  return {
    ...page,
    lines: page.lines.map((line) => (dxOf(line) > 0 ? shiftLine(line, dxOf(line)) : line)),
    graphics: page.graphics.map((graphic) => (dxOf(graphic) > 0 ? shiftGraphic(graphic, dxOf(graphic)) : graphic)),
    ...(page.pieces ? { pieces: page.pieces.map((piece) => (dxOf(piece) > 0 ? shiftGraphic(piece, dxOf(piece)) : piece)) } : {}),
  };
}

export function splitBands(page: PageModel): PageModel {
  if (page.scanned || page.lines.length < MIN_LINES_BELOW * 1.5) return page;
  // A detecção do motor tolera 5% de linhas atravessando a calha: a página de duas colunas que termina com o começo de uma seção
  // (poucas linhas de largura inteira) sai "de duas colunas", e a seção nova acaba lida antes da coluna da direita.
  const topSplit = splitTopBands(page);
  if (topSplit !== page) return topSplit;
  if (detectColumns(page.lines).length >= 2) return splitHeadingBands(page);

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
