import { boxRect, fromNormalizedBox, type NormalizedBox, type Rect } from "@/shared/geometry/normalized-box";

import { intersectionOverUnion } from "../geometry";
import type { Graphic } from "../page";

/**
 * As caixas amarelas que um grupo de exercícios ocupa no PDF, lidas da **cor da página** que a varredura guardou
 * (`color-box`, `color-tab`), com a continuação que a captura não tomou.
 *
 * A caixa que passa de página continua no alto da seguinte, sem aba: foi o que a captura da *Aritmética* perdeu
 * em alguns grupos (o exercício 145 leu os itens 1 a 3 na p. 279, e os itens 4 a 20 estão na p. 280).
 */

export interface SheetBox extends Rect {
  /** A aba vermelha "Ejercicio" abre esta caixa: é o começo de um grupo, e não a continuação do anterior. */
  readonly tab: boolean;
}

export interface Sheet {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** De cima para baixo. Vazio quando a página não tem caixa (ou a análise de cor não rodou). */
  readonly boxes: readonly SheetBox[];
}

/** As caixas de uma página, a partir dos gráficos que a varredura guardou. */
export function sheetOf(page: { readonly pageNumber: number; readonly width: number; readonly height: number; readonly graphics: readonly Graphic[] }): Sheet {
  const tabs = page.graphics.filter((graphic) => graphic.kind === "color-tab");
  const boxes = page.graphics
    .filter((graphic) => graphic.kind === "color-box")
    .map((box) => ({
      x0: box.x0,
      y0: box.y0,
      x1: box.x1,
      y1: box.y1,
      tab: tabs.some((tab) => Math.abs(tab.y0 - box.y0) < page.height * 0.03 && (Math.abs(tab.x1 - box.x1) < page.width * 0.05 || Math.abs(tab.x0 - box.x0) < page.width * 0.05)),
    }))
    .sort((a, b) => a.y0 - b.y0);
  return { pageNumber: page.pageNumber, width: page.width, height: page.height, boxes };
}

export interface GroupBox {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** A caixa, em pontos da página. */
  readonly rect: Rect;
  readonly tab: boolean;
  /** De onde vem: a âncora que o grupo já tem no acervo, ou a continuação que a captura não tomou. */
  readonly origin: "anchor" | "continuation";
}

/** Abaixo desta fração do corpo da página a caixa "ainda está aberta" e pode continuar na página seguinte. */
const OPEN_AT_BOTTOM = 0.9;
/** A caixa de continuação começa no alto da página, abaixo do cabeçalho corrente. */
const CONTINUES_FROM_TOP = 0.2;
/** Quantas páginas de continuação se aceitam: uma caixa de 50 itens ocupa três, e mais que isso é engano. */
const MAX_CONTINUATIONS = 3;
/** A âncora e a caixa da cor são "a mesma" a partir desta sobreposição. */
const SAME_BOX = 0.6;

/**
 * As caixas do grupo: uma por âncora (a caixa da cor que ela cobre; sem caixa, a própria âncora) e a continuação
 * nas páginas seguintes, enquanto a caixa chegar ao pé da página e a seguinte abrir com uma caixa sem aba.
 */
export function groupBoxes(anchors: readonly { readonly pageNumber: number; readonly box: NormalizedBox }[], sheetOfPage: (pageNumber: number) => Sheet | null): GroupBox[] {
  const found: GroupBox[] = [];
  for (const anchor of [...anchors].sort((a, b) => a.pageNumber - b.pageNumber || a.box.y - b.box.y)) {
    const sheet = sheetOfPage(anchor.pageNumber);
    if (!sheet) continue;
    const wanted = boxRect(anchor.box);
    const asked = { x0: wanted.x0 * sheet.width, y0: wanted.y0 * sheet.height, x1: wanted.x1 * sheet.width, y1: wanted.y1 * sheet.height };
    const best = sheet.boxes
      .map((box) => ({ box, overlap: intersectionOverUnion(asked, box) }))
      .sort((a, b) => b.overlap - a.overlap)[0];
    const snapped = best && best.overlap >= SAME_BOX;
    const rect = snapped ? { x0: best.box.x0, y0: best.box.y0, x1: best.box.x1, y1: best.box.y1 } : fromNormalizedBox(anchor.box, sheet);
    // Duas âncoras da mesma caixa (ou uma repetida): uma caixa só.
    if (found.some((known) => known.pageNumber === sheet.pageNumber && intersectionOverUnion(known.rect, rect) >= SAME_BOX)) continue;
    found.push({ pageNumber: sheet.pageNumber, width: sheet.width, height: sheet.height, rect, tab: snapped ? best.box.tab : false, origin: "anchor" });
  }
  const last = found.at(-1);
  if (!last) return found;

  let current = last;
  for (let step = 0; step < MAX_CONTINUATIONS; step++) {
    if (current.rect.y1 < current.height * OPEN_AT_BOTTOM) break;
    const next = sheetOfPage(current.pageNumber + 1);
    const first = next?.boxes[0];
    if (!next || !first || first.tab || first.y0 > next.height * CONTINUES_FROM_TOP) break;
    // A página seguinte já é âncora do grupo: a captura a tomou.
    if (found.some((known) => known.pageNumber === next.pageNumber)) break;
    current = { pageNumber: next.pageNumber, width: next.width, height: next.height, rect: { x0: first.x0, y0: first.y0, x1: first.x1, y1: first.y1 }, tab: false, origin: "continuation" };
    found.push(current);
  }
  return found;
}
