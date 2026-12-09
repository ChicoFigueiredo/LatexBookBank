import type { DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { cleanPage, TOP_FURNITURE } from "./book-halliday-resolucao-v1";
import { figureDraft, figureSpots, type FigureSpot } from "./digital-figures";
import { letterBefore, ownerRegion, type OwnerHow } from "./larson-solucionario-figures";

/**
 * As figuras das resoluções da *Resolução do Halliday e Resnick* (`book-halliday-resolucao-v1`).
 *
 * O mesmo caminho das figuras do Solucionario do Larson (`larson-solucionario-figures.ts`): o perfil da
 * Resolução **não** emite item `FIGURE`, porque um item de figura mascara o recorte da visão e o cache dela
 * (chaveado pelo conteúdo da imagem) se perderia. A detecção é uma função à parte, que lê as mesmas páginas e
 * diz de cada gráfico **de qual resolução ele é** e **de qual parte** ("(a)", "(b)").
 *
 * No PDF do Halliday o gráfico de uma resolução é um desenho de uns 60 a 250 pt de lado (circuito, diagrama de
 * forças, gráfico x–t); a barra de fração, a raiz e o parêntese desenhados são menores que o mínimo. A coluna é
 * uma só, de ~400 pt em corpo 10,5.
 */

/** Menor que isto é ícone, barra de fração ou raiz desenhada — não um gráfico. */
const MIN_WIDTH = 30;
const MIN_HEIGHT = 24;
/** A largura do texto do livro que o LaTeX do acervo imita: a figura sai com a fração `largura / isto` da `\textwidth`. */
export const HALLIDAY_BODY_WIDTH = 420;
/** O rótulo de ponto de um gráfico: "(2, 3)". Célula de tabela não tem parêntese. */
const COORDINATE = /^\([^()]{0,10}\)$/;

export interface HallidayFigure {
  readonly pageNumber: number;
  /** `FIGURE:p<página>:<y>:<x>`, em pontos arredondados: estável entre varreduras do mesmo PDF. */
  readonly key: string;
  readonly spot: FigureSpot;
  /** A chave do item `RESOLUTION` a que o gráfico pertence; `null` quando nenhuma resolução o cobre. */
  readonly ownerKey: string | null;
  readonly how: OwnerHow | null;
  /** A letra da parte da resolução em que o gráfico está, ou `null` se vem antes da primeira. */
  readonly letter: string | null;
  readonly draft: DraftItem;
}

interface Placed {
  readonly item: DraftItem;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function regionsOn(items: readonly DraftItem[], page: PageModel): Placed[] {
  const out: Placed[] = [];
  for (const item of items) {
    for (const region of item.regions) {
      if (region.pageNumber !== page.pageNumber) continue;
      out.push({
        item,
        x0: region.box.x * page.width,
        y0: region.box.y * page.height,
        x1: (region.box.x + region.box.width) * page.width,
        y1: (region.box.y + region.box.height) * page.height,
      });
    }
  }
  return out;
}

/** Os gráficos das páginas dadas, cada um com a resolução e a parte a que pertence. `items` são os `RESOLUTION` das mesmas páginas. */
export function hallidayFigures(pages: readonly PageModel[], items: readonly DraftItem[]): HallidayFigure[] {
  const figures: HallidayFigure[] = [];
  const resolutions = items.filter((item) => item.kind === "RESOLUTION");

  for (const source of pages) {
    const page = cleanPage(source);
    const spans = page.lines
      .flatMap((line) => line.spans)
      .filter((span) => /[\p{L}\p{N}]/u.test(span.text) && !COORDINATE.test(span.text.trim()));
    const spots = figureSpots({
      graphics: page.graphics,
      pieces: page.pieces,
      spans,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      maxWidth: page.width - 60,
      maxHeight: 560,
      labelReach: { x: 8, top: 8, bottom: 8 },
      top: TOP_FURNITURE - 4,
    });
    if (spots.length === 0) continue;

    const regions = regionsOn(resolutions, page);
    for (const spot of spots) {
      const key = `FIGURE:p${page.pageNumber}:${Math.round(spot.rect.y0)}:${Math.round(spot.rect.x0)}`;
      const owner = ownerRegion(spot, regions);
      const letter = owner ? letterBefore(owner.placed.item, spot, page.pageNumber, owner.placed) : null;
      const ownerKey = owner?.placed.item.key ?? null;
      figures.push({
        pageNumber: page.pageNumber,
        key,
        spot,
        ownerKey,
        how: owner?.how ?? null,
        letter,
        draft: figureDraft({
          key,
          parentKey: ownerKey,
          pageNumber: page.pageNumber,
          page: { width: page.width, height: page.height },
          spot,
          bodyWidth: HALLIDAY_BODY_WIDTH,
          caption: null,
          evidence:
            ownerKey === null
              ? "gráfico de resolução do Halliday, sem resolução que o cubra"
              : `gráfico da resolução ${ownerKey}${letter === null ? "" : `, parte (${letter})`}`,
        }),
      });
    }
  }
  return figures;
}
