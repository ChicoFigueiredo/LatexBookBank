import type { DraftItem } from "../capture-profile";
import type { DocLine } from "../document";
import type { PageModel } from "../page";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { cleanPage, TOP_FURNITURE } from "./book-larson-solucionario-v1";
import { centerX, centerY, figureDraft, figureSpots, type FigureSpot } from "./digital-figures";

/**
 * As figuras das resoluções do *Solucionario do Cálculo de Larson* (`book-larson-solucionario-v1`).
 *
 * O perfil do Solucionario **não** emite item `FIGURE`, de propósito: um item de figura vira máscara no
 * recorte que a visão lê (`figuresAround`, em `math-recognition.ts`), o recorte muda, e o cache da visão
 * — chaveado pelo conteúdo da imagem — perde as ~11 mil leituras do livro. Aqui a detecção é uma função à
 * parte: lê as mesmas páginas, não mexe nos itens da varredura, e diz de cada gráfico **de qual resolução
 * ele é** (pela posição na página) e **de qual parte** (a letra "(a)", "(b)" que o precede na coluna).
 *
 * O que é gráfico, medido nas páginas 3 a 152 (Capítulos P a 3):
 *
 * - o gráfico de uma resolução é um desenho de 60 a 120 pt de lado, com os rótulos dos eixos em corpo
 *   miúdo (6 a 7 pt) por perto; o `figureSpots` dos Tomos o acha, e os rótulos entram no recorte;
 * - a tabela de valores é uma grade com texto de corpo da prosa dentro, e o `figureSpots` a descarta
 *   como moldura: quem lê a tabela é a visão, e a imagem duplicaria o texto;
 * - a barra de fração, a raiz e o parêntese desenhados são menores que o mínimo.
 */

/** Menor que isto é ícone, barra de fração ou raiz desenhada — não um gráfico. */
const MIN_WIDTH = 30;
const MIN_HEIGHT = 24;
/**
 * A largura do texto do livro que o LaTeX do acervo imita: a figura sai com a fração `largura / isto` da
 * `\textwidth`. A coluna do Solucionario tem ~250 pt em corpo 9; o documento do acervo tem o texto maior e
 * mais largo, e 360 devolve ao gráfico de 79 pt cerca de 3,5 cm.
 */
export const SOLUCIONARIO_BODY_WIDTH = 360;
/** Até onde, em pontos, um gráfico fora de toda faixa ainda é da resolução mais próxima acima/abaixo dele. */
const NEAR = 36;
/** O quanto a linha da letra pode estar abaixo do topo do gráfico e ainda ser a dele (gráfico ao lado da letra). */
const LETTER_SLACK = 8;

/**
 * "(a)", "a)", e a letra cujos parênteses a camada de texto perdeu.
 *
 * A `Symbol` do PDF entrega "=" e "(" como o mesmo marcador de ilegível: "x = 4" chega como "x ? 4", e
 * sem exigir a abertura "(" (ou um marcador no lugar dela) toda equação "x = ..." virava a parte "(x)".
 */
const LETTER = new RegExp(`^(?:[(${UNREADABLE_SYMBOL}]\\s*([a-z])\\s*[)${UNREADABLE_SYMBOL}]|([a-z])\\))`);
/** O rótulo de ponto de um gráfico: "( , 0)", "(2, 3)". Célula de tabela não tem parêntese. */
const COORDINATE = /^\([^()]{0,10}\)$/;
/** A letra da parte, a partir da margem esquerda da coluna: o rotulo "(a)" nao vem no meio do texto. */
const LETTER_INDENT = 40;

export type OwnerHow = "region" | "near";

export interface ResolutionFigure {
  readonly pageNumber: number;
  /** `FIGURE:p<página>:<y>:<x>`, em pontos arredondados: estável entre varreduras do mesmo PDF. */
  readonly key: string;
  readonly spot: FigureSpot;
  /** A chave do item `RESOLUTION` a que o gráfico pertence; `null` quando nenhuma resolução o cobre. */
  readonly ownerKey: string | null;
  readonly how: OwnerHow | null;
  /** A letra da parte da resolução em que o gráfico está ("a", "b"), ou `null` se vem antes da primeira. */
  readonly letter: string | null;
  /** O item `FIGURE` no formato que o recorte e o resto do scan conhecem. */
  readonly draft: DraftItem;
}

interface Placed {
  readonly item: DraftItem;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** As faixas das resoluções na página, em pontos. */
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

const areaOf = (r: Placed): number => (r.x1 - r.x0) * (r.y1 - r.y0);

/**
 * A resolução de um gráfico: a faixa que contém o centro dele (a menor, se há mais de uma) ou, na falta,
 * a mais próxima na vertical que cobre a coluna dele, até `NEAR` pontos.
 */
export function ownerRegion(spot: FigureSpot, regions: readonly Placed[]): { placed: Placed; how: OwnerHow } | null {
  const cx = centerX(spot.rect);
  const cy = centerY(spot.rect);
  const inside = regions
    .filter((r) => cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1)
    .sort((a, b) => areaOf(a) - areaOf(b))[0];
  if (inside) return { placed: inside, how: "region" };
  let best: { placed: Placed; gap: number } | null = null;
  for (const r of regions) {
    if (cx < r.x0 - 4 || cx > r.x1 + 4) continue;
    const gap = cy < r.y0 ? r.y0 - cy : cy - r.y1;
    if (gap <= NEAR && (best === null || gap < best.gap)) best = { placed: r, gap };
  }
  return best ? { placed: best.placed, how: "near" } : null;
}

/** Uma linha de letra da resolução: "(a)" no começo de uma linha, na margem da coluna. */
interface LetterRow {
  readonly letter: string;
  readonly pageNumber: number;
  readonly slot: number;
  readonly y: number;
  readonly cx: number;
}

/**
 * As letras das partes da resolução, na ordem de leitura. Só vale a sequência do alfabeto: a primeira é
 * "a" e cada uma é a seguinte (ou a depois da seguinte, se uma não foi lida). É o que separa o rótulo
 * "(b)" de uma variável "(x)" que calhou no começo da linha.
 */
export function letterRows(item: DraftItem): LetterRow[] {
  const lines = item.lines as readonly DocLine[];
  const margin = new Map<string, number>();
  for (const line of lines) {
    const key = `${line.pageNumber}:${line.slot}`;
    margin.set(key, Math.min(margin.get(key) ?? Infinity, line.x0));
  }
  const rows: LetterRow[] = [];
  let previous = 96; // o código de "a" menos um: a primeira letra válida é "a"
  for (const line of lines) {
    // "2. (a)": o número do exercício e a primeira letra podem vir na mesma linha.
    const match = LETTER.exec(line.text.trim().replace(/^\d{1,3}\.\s*/, ""));
    const letter = match?.[1] ?? match?.[2];
    if (!letter || line.x0 > (margin.get(`${line.pageNumber}:${line.slot}`) ?? 0) + LETTER_INDENT) continue;
    const code = letter.charCodeAt(0);
    if (code - previous < 0 || code - previous > 2) continue;
    previous = code;
    rows.push({ letter, pageNumber: line.pageNumber, slot: line.slot, y: line.y0, cx: centerX(line) });
  }
  return rows;
}

/**
 * A letra da parte em que o gráfico está: a última linha de letra da resolução antes dele na ordem de
 * leitura, nas páginas e colunas anteriores ou na coluna dele, até a altura do topo do gráfico.
 */
export function letterBefore(item: DraftItem, spot: FigureSpot, pageNumber: number, region: Placed): string | null {
  let last: LetterRow | null = null;
  for (const row of letterRows(item)) {
    const before =
      row.pageNumber < pageNumber ||
      (row.pageNumber === pageNumber && (row.cx < region.x0 - 2 || (row.cx <= region.x1 + 2 && row.y <= spot.rect.y0 + LETTER_SLACK)));
    if (before) last = row;
  }
  return last?.letter ?? null;
}

/**
 * Os gráficos das páginas dadas, cada um com a resolução e a parte a que pertence.
 *
 * `items` são os `RESOLUTION` que o perfil montou **das mesmas páginas** (`buildItems`): é deles que vêm
 * as faixas (regiões) e as linhas de texto. Um gráfico que nenhuma faixa cobre sai com `ownerKey: null`.
 */
export function resolutionFigures(pages: readonly PageModel[], items: readonly DraftItem[]): ResolutionFigure[] {
  const figures: ResolutionFigure[] = [];
  const resolutions = items.filter((item) => item.kind === "RESOLUTION");

  for (const source of pages) {
    const page = cleanPage(source);
    // Os parênteses grandes das coordenadas "(5/2, 0)" são da `Symbol` em corpo 11 e não têm letra nem dígito:
    // contados como prosa, faziam do gráfico uma "moldura de texto" e ele sumia.
    // E o rótulo de ponto com fração, "( , 0)" (o numerador e o denominador saem em outro trecho miúdo).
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
      // O número do exercício, em negrito, ao lado do gráfico, é do enunciado.
      ignore: (span) => span.bold && /^\d{1,3}\.?$/.test(span.text.trim()),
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
          bodyWidth: SOLUCIONARIO_BODY_WIDTH,
          caption: null,
          evidence:
            ownerKey === null
              ? "gráfico de resolução do Solucionario, sem resolução que o cubra"
              : `gráfico da resolução ${ownerKey}${letter === null ? "" : `, parte (${letter})`}`,
        }),
      });
    }
  }
  return figures;
}
