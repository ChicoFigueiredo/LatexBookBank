import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { DocLine } from "../document";
import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { itemMath, bodySizeOf, letterDotToParen, marginOf, paragraphStart } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * O que os livros-texto de Álgebra Linear com respostas dos ímpares no fim (Anton e Rorres, Poole, Lay) têm em comum.
 *
 * Os três são PDF digital, mas a **conta não vem na camada de texto**: no Anton cada matriz e cada sistema é desenhado em
 * traços (550 desenhos por página, nenhum texto); no Poole a fonte de símbolos troca "=" por "5" e "+" por "1"; no Lay a fonte
 * `MT2*` entrega os pedaços da matriz em linhas soltas. Então a camada serve para a **prosa** e para a ordem das linhas, e a
 * visão lê o recorte de cada item que tem conta. O critério é por item (`alglinReasons`), o do livro de estatística
 * (`estat-layout.ts`) mais o que é próprio daqui:
 *
 *  1. a fonte de matemática do livro (`MT2MIT`, `MathematicalPi`, `WWDOC`);
 *  2. o operador que a camada perdeu ("x1  3x2  x1x3  2", dois espaços onde havia "+" e "=");
 *  3. a conta **desenhada**: traços (matrizes, sistemas, gráficos) na faixa do item, onde a camada não tem texto;
 *  4. o vazio: o número do exercício sem enunciado na linha, ou um vão de várias linhas entre duas linhas do item.
 *
 * **A região do item** que vai à visão não é a das linhas de texto: a matriz desenhada fica **abaixo** da última linha com
 * texto ("(d)" e, embaixo, a matriz), e o recorte pelas linhas a cortaria. `extendRegions` estende cada região até a
 * próxima linha da mesma coluna (que é de outro item) e junta os traços que caem nessa faixa.
 *
 * **A chave estável** é a do livro, e não a da página: `CHAPTER:1`, `SECTION:1.2`, `GROUP:1.2`, `QUESTION:1.2:5`,
 * `EXAMPLE:1.2:3` (ver `restampAlglin`). O código do grupo (`1.2`) é o que a resposta do fim do livro leva em `answerGroup`.
 */

/** A fonte de matemática de qualquer um dos três livros. */
export const ALGLIN_MATH_FONT = /(?:^|\+)(?:MT2\w*|R?MT(?:MI|SY|EX|-?Extra)|MT-?Extra|Symbol(?:MT)?|MathematicalPi\w*|Mathematica|CambriaMath|Euclid|WWDOC\d*|CM(?:SY|MI|EX)\w*)/i;

export interface Pt {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const pointsOf = (region: ProposedRegion, page: { width: number; height: number }): Pt => ({
  x0: region.box.x * page.width,
  y0: region.box.y * page.height,
  x1: (region.box.x + region.box.width) * page.width,
  y1: (region.box.y + region.box.height) * page.height,
});

/** O traço de uma conta desenhada: miúdo ou fino não é régua de página nem moldura. */
const isInk = (graphic: Graphic): boolean => graphic.kind === "drawing" && !(graphic.y1 - graphic.y0 < 1.2 && graphic.x1 - graphic.x0 > 60);

/** A linha de rodapé e de cabeçalho corrente: fica fora do que o item pode engolir. */
const inBody = (graphic: Pt, page: { height: number }, top: number, bottom: number): boolean => graphic.y0 >= top && graphic.y1 <= page.height - bottom;

/**
 * Separa cada página em faixas horizontais: o que vem **antes** da lista de exercícios (teoria e caixas, de largura inteira), a lista
 * (duas colunas) e o que vem **depois** (o título da seção seguinte). A detecção de colunas é por página, e a teoria de largura
 * inteira que atravessa a calha esconde as duas colunas da lista — o item 3 da coluna da direita entrava no meio do item 1.
 *
 * `bandOf` diz onde a lista de duas colunas começa e termina na página (`null` quando a página não tem lista). As três faixas
 * ficam com o mesmo número de página, na ordem de leitura.
 */
/**
 * Alinha as linhas da mesma fileira: "29." e "30." lado a lado têm o topo com décimos de ponto de diferença, e a leitura em ordem
 * de altura as trocava (o 30 antes do 29). A linha até 2,5 pt abaixo da primeira da fileira passa a ter o topo dela.
 */
export function alignRows(page: PageModel): PageModel {
  const sorted = [...page.lines].sort((a, b) => a.y0 - b.y0);
  const top = new Map<string, number>();
  let rowTop = Number.NEGATIVE_INFINITY;
  for (const line of sorted) {
    if (line.y0 - rowTop > 2.5) rowTop = line.y0;
    top.set(line.id, rowTop);
  }
  return { ...page, lines: page.lines.map((line) => (top.get(line.id) === line.y0 ? line : { ...line, y0: top.get(line.id)!, y1: line.y1 - (line.y0 - top.get(line.id)!) })) };
}

export function splitBands(rawPages: readonly PageModel[], bandOf: (page: PageModel) => { readonly top: number; readonly bottom: number } | null): PageModel[] {
  return rawPages.map(alignRows).flatMap((page) => {
    const band = bandOf(page);
    if (band === null) return [page];
    const { top, bottom } = band;
    // O cabeçalho e o rodapé correntes ficam com a faixa da lista: a mobília só se reconhece com o corpo da página por perto.
    const furniture = (y0: number, y1: number): boolean => y0 < 60 || y1 > page.height - 40;
    const part = (inBand: (y0: number, y1: number) => boolean): PageModel => ({
      ...page,
      lines: page.lines.filter((line) => inBand(line.y0, line.y1)),
      graphics: page.graphics.filter((graphic) => inBand(graphic.y0, graphic.y1)),
      ...(page.pieces ? { pieces: page.pieces.filter((piece) => inBand(piece.y0, piece.y1)) } : {}),
    });
    const before = part((y0, y1) => y0 < top && !furniture(y0, y1));
    const inside = part((y0, y1) => furniture(y0, y1) || (y0 >= top && y1 <= bottom + 6));
    const after = part((y0, y1) => !furniture(y0, y1) && y0 > bottom - 1 && !(y0 >= top && y1 <= bottom + 6));
    return [before, inside, after].filter((piece) => piece.lines.length > 0 || piece === inside);
  });
}


/**
 * Parte as linhas em que vários itens dividem a mesma fileira ("7. Exercício 1  8. Exercício 2  9. Exercício 3"): cada marcador de
 * item ("N." em um trecho só, depois de um vão de coluna) abre uma linha nova, e o que vem antes do primeiro marcador (o resto da
 * matriz do item anterior) fica numa linha própria. Os trechos de margem (`drop`, como "CAS") saem.
 */
export function splitItemMarkers(
  page: PageModel,
  options: { readonly isMarker: (span: TextSpan, line: TextLine) => boolean; readonly drop?: (span: TextSpan) => boolean; readonly minGap?: number },
): PageModel {
  const minGap = options.minGap ?? 8;
  const lines = page.lines.flatMap((line): TextLine[] => {
    const spans = line.spans.filter((span) => !(options.drop?.(span) ?? false));
    const cuts: number[] = [];
    spans.forEach((span, index) => {
      if (index === 0 || !options.isMarker(span, line)) return;
      if (span.x0 - spans[index - 1]!.x1 >= minGap) cuts.push(index);
    });
    if (cuts.length === 0 && spans.length === line.spans.length) return [line];
    const bounds = [0, ...cuts, spans.length];
    return bounds.slice(0, -1).flatMap((from, k) => {
      const part = spans.slice(from, bounds[k + 1]);
      return part.length === 0 ? [] : [lineOf(line, part, `${line.id}.${k}`)];
    });
  });
  return { ...page, lines };
}

export function lineOf(base: TextLine, spans: readonly TextSpan[], id: string): TextLine {
  let text = "";
  let previous: TextSpan | null = null;
  for (const span of spans) {
    text += previous !== null && span.x0 - previous.x1 > 1 ? ` ${span.text}` : span.text;
    previous = span;
  }
  const chars = spans.reduce((sum, span) => sum + Math.max(1, span.text.length), 0);
  const first = spans[0];
  // Sem trecho não há linha para medir: devolve-se vazia, na caixa da base, em vez de derrubar a varredura inteira.
  if (first === undefined) return { ...base, id, text: "", spans: [] };
  return {
    ...base,
    id,
    text,
    spans,
    x0: Math.min(...spans.map((span) => span.x0)),
    x1: Math.max(...spans.map((span) => span.x1)),
    y0: Math.min(...spans.map((span) => span.y0)),
    y1: Math.max(...spans.map((span) => span.y1)),
    size: spans.reduce((sum, span) => sum + span.size * Math.max(1, span.text.length), 0) / chars,
    fontName: first.fontName,
    bold: first.bold,
    italic: first.italic,
  };
}

export interface CellOptions {
  /** Quanto a matriz pode pender acima da linha do número do item. */
  readonly hang?: number;
  /** A linha que fecha todas as células da coluna abaixo dela (instrução de faixa, título de seção). */
  readonly isBoundary: (line: TextLine) => boolean;
  /** O rodapé corrente. */
  readonly bottomMargin: number;
}

/**
 * Reparte as linhas da lista de exercícios entre os itens **por geometria**. Quando três itens dividem a fileira e a matriz de um
 * deles pende acima e abaixo do número, a ordem de leitura mistura os pedaços; a célula do item vai do número (menos a pendência
 * da matriz) até o próximo número abaixo na mesma coluna, e da margem do número até o próximo número à direita na mesma fileira.
 * Cada questão da página fica com as linhas da sua célula e com uma região só, e é essa região que a visão lê.
 */
export function regroupCells(drafts: readonly DraftItem[], pages: readonly PageModel[], options: CellOptions): DraftItem[] {
  const hang = options.hang ?? 17;
  const byPage = mergedPages(pages);
  const questions = drafts.filter((draft) => draft.kind === "QUESTION" && draft.regions.length > 0 && draft.lines.length > 0);
  const markers = new Map<number, { draft: DraftItem; line: TextLine }[]>();
  for (const draft of questions) {
    const line = draft.lines[0]!;
    markers.set(line.pageNumber, [...(markers.get(line.pageNumber) ?? []), { draft, line }]);
  }
  const cells = new Map<string, { lines: TextLine[]; rect: Pt; pageNumber: number }>();
  for (const [pageNumber, list] of markers) {
    const page = byPage.get(pageNumber);
    if (!page) continue;
    const right = Math.min(...list.map((entry) => entry.line.x0).filter((x) => x > page.width * 0.45), page.width);
    const isRightColumn = (x: number): boolean => x >= right - 12;
    const bounds = list.map(({ draft, line }) => {
      const column = isRightColumn(line.x0);
      const colLeft = column ? right - 12 : 0;
      const colRight = column ? page.width : right - 12;
      const next = list.filter((other) => other.line.y0 - 3 > line.y0 && other.line.x0 >= colLeft && other.line.x0 < colRight).map((other) => other.line.y0 - hang);
      const wall = page.lines.filter((other) => options.isBoundary(other) && other.y0 > line.y0 + 6 && other.x0 >= colLeft - 2 && other.x0 < colRight).map((other) => other.y0 - 1);
      const sameRow = list.filter((other) => Math.abs(other.line.y0 - line.y0) < 8 && other.line.x0 > line.x0 + 20 && other.line.x0 < colRight).map((other) => other.line.x0 - 3);
      return {
        draft,
        line,
        x0: line.x0 - 4,
        x1: Math.min(colRight, ...sameRow),
        top: line.y0 - hang,
        bottom: Math.min(page.height - options.bottomMargin, ...next, ...wall),
      };
    });
    for (const cell of bounds) {
      const lines = page.lines
        .filter((other) => {
          const cx = (other.x0 + other.x1) / 2;
          if (cx < cell.x0 || cx >= cell.x1) return false;
          if (other.y0 >= cell.bottom || other.y0 < cell.top) return false;
          // Acima do número só entra o que é pedaço de matriz (curto, de símbolos): a última linha do item de cima fica com ele.
          if (other.y0 < cell.line.y0 - 4) return other.text.trim().length <= 8 || other.mathRatio > 0.5;
          return true;
        })
        .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      if (lines.length === 0) continue;
      const rect: Pt = { x0: Math.min(...lines.map((l) => l.x0)), y0: Math.min(...lines.map((l) => l.y0)), x1: Math.max(...lines.map((l) => l.x1)), y1: Math.max(...lines.map((l) => l.y1)) };
      cells.set(cell.draft.key, { lines, rect, pageNumber });
    }
  }
  return drafts.map((draft) => {
    const cell = cells.get(draft.key);
    if (!cell) return draft;
    const page = byPage.get(cell.pageNumber)!;
    const others = draft.regions.filter((region) => region.pageNumber !== cell.pageNumber);
    const template = draft.regions.find((region) => region.pageNumber === cell.pageNumber)!;
    const region: ProposedRegion = { ...template, box: toNormalizedBox({ x0: cell.rect.x0 - 3, y0: cell.rect.y0 - 2, x1: cell.rect.x1 + 3, y1: cell.rect.y1 + 2 }, page) };
    const text = cell.lines.map((line) => line.text).join("\n");
    const tail = (draft.lines as readonly DocLine[]).filter((line) => line.pageNumber !== cell.pageNumber);
    return { ...draft, regions: [region, ...others], text: [text, ...tail.map((line) => line.text)].join("\n"), lines: [...(cell.lines as unknown as DocLine[]), ...tail] };
  });
}

/** A página inteira: junta as faixas que `splitBands` separou, para quem mede a página (a região do item). */
export function mergedPages(pages: readonly PageModel[]): Map<number, PageModel> {
  const merged = new Map<number, PageModel>();
  for (const page of pages) {
    const known = merged.get(page.pageNumber);
    merged.set(page.pageNumber, known ? { ...known, lines: [...known.lines, ...page.lines], graphics: [...known.graphics, ...page.graphics] } : page);
  }
  return merged;
}

export interface ExtendOptions {
  /** Quanto do alto da página é cabeçalho corrente. */
  readonly topMargin: number;
  /** Quanto do pé da página é rodapé. */
  readonly bottomMargin: number;
}

/**
 * Estende a região de cada texto (questão, exemplo, teoria) até a próxima linha da mesma coluna, e junta os traços que caem na
 * faixa. Sem isto a matriz desenhada abaixo do "(d)" ficava fora do recorte que a visão lê.
 */
export function extendRegions(drafts: readonly DraftItem[], pages: readonly PageModel[], options: ExtendOptions): DraftItem[] {
  const byPage = mergedPages(pages);
  return drafts.map((draft) => {
    if (draft.kind !== "QUESTION" && draft.kind !== "EXAMPLE" && draft.kind !== "CONTENT" && draft.kind !== "NOTE") return draft;
    if (draft.regions.length === 0) return draft;
    const own = new Set((draft.lines as readonly DocLine[]).map((line) => line.id));
    const regions = draft.regions.map((region): ProposedRegion => {
      const page = byPage.get(region.pageNumber);
      if (!page) return region;
      const rect = pointsOf(region, page);
      // A próxima linha abaixo, na mesma coluna e que não é do item: o limite da faixa.
      let limit = page.height - options.bottomMargin;
      let limitLine: TextLine | null = null;
      for (const line of page.lines) {
        if (own.has(line.id) || line.y0 < rect.y1 - 1 || line.y0 >= limit) continue;
        const overlap = Math.min(line.x1, rect.x1) - Math.max(line.x0, rect.x0);
        if (overlap <= 0.2 * Math.min(line.x1 - line.x0, rect.x1 - rect.x0) && !(line.x0 >= rect.x0 - 2 && line.x0 < rect.x1)) continue;
        limit = Math.min(limit, line.y0 - 1);
        limitLine = line;
      }
      // O número do item de baixo fica no meio da matriz dele: o colchete alto que cruza essa linha é DELE, e o limite sobe até o topo
      // dele (senão as primeiras linhas da matriz de baixo entram no recorte deste item).
      if (limitLine !== null) {
        const crossing = limitLine;
        for (const graphic of page.graphics) {
          if (!isInk(graphic) || graphic.y1 - graphic.y0 < 18) continue;
          if (graphic.y0 >= crossing.y0 - 1 || graphic.y1 <= crossing.y0 + 1 || graphic.y0 < rect.y1 - 1) continue;
          if (graphic.x0 < crossing.x0 - 2 || graphic.x0 > crossing.x1 + 80) continue;
          limit = Math.min(limit, graphic.y0 - 1);
        }
      }
      // A direita: a próxima coluna começa na primeira linha que vem depois do texto e toca a faixa.
      let right = page.width - 20;
      for (const line of page.lines) {
        if (own.has(line.id) || line.x0 < rect.x1 + 3 || line.y1 < rect.y0 || line.y0 > limit) continue;
        right = Math.min(right, line.x0 - 2);
      }
      let { x0, y0, x1, y1 } = rect;
      for (const graphic of page.graphics) {
        if (!isInk(graphic) || !inBody(graphic, page, options.topMargin, options.bottomMargin)) continue;
        const cx = (graphic.x0 + graphic.x1) / 2;
        // O traço pertence ao item se cai na faixa (da primeira linha ao limite) e na coluna (do texto à calha).
        if (graphic.y1 < y0 - 2 || graphic.y0 > limit || cx < x0 - 6 || cx > right) continue;
        x0 = Math.min(x0, graphic.x0);
        x1 = Math.max(x1, Math.min(graphic.x1, right));
        y0 = Math.min(y0, graphic.y0);
        y1 = Math.max(y1, Math.min(graphic.y1, limit));
      }
      return { ...region, box: toNormalizedBox({ x0: x0 - 3, y0: y0 - 2, x1: x1 + 3, y1: y1 + 2 }, page) };
    });
    return { ...draft, regions };
  });
}

/**
 * A "figura" que é só conta desenhada (matriz, sistema, fração): o motor agrupa os traços das letras e dos colchetes numa figura
 * vetorial, e ela viraria uma imagem solta ao lado do texto que a visão já lê. Conta desenhada é feita de traços miúdos (os
 * algarismos) e de colchetes altos; o gráfico tem eixo, uma linha comprida e fina, e rótulos de texto que a figura absorve.
 */
export function isDrawnMath(figure: DraftItem, pages: ReadonlyMap<number, PageModel>): boolean {
  if (figure.kind !== "FIGURE" || figure.regions.length === 0) return false;
  const region = figure.regions[0]!;
  const page = pages.get(region.pageNumber);
  if (!page) return false;
  const rect = pointsOf(region, page);
  const inside = page.graphics.filter((graphic) => isInk(graphic) && graphic.x0 >= rect.x0 - 2 && graphic.x1 <= rect.x1 + 2 && graphic.y0 >= rect.y0 - 2 && graphic.y1 <= rect.y1 + 2);
  if (inside.length < 6) return false;
  const small = inside.filter((graphic) => graphic.x1 - graphic.x0 <= 14 && graphic.y1 - graphic.y0 <= 16).length;
  const axis = inside.some((graphic) => Math.max(graphic.x1 - graphic.x0, graphic.y1 - graphic.y0) >= 40 && Math.min(graphic.x1 - graphic.x0, graphic.y1 - graphic.y0) < 2.5);
  const labels = page.lines.filter((line) => line.x0 >= rect.x0 - 2 && line.x1 <= rect.x1 + 2 && line.y0 >= rect.y0 - 2 && line.y1 <= rect.y1 + 2).length;
  return !axis && labels === 0 && small / inside.length >= 0.7;
}

/** Tira do rascunho as figuras que são conta desenhada. */
export function withoutDrawnMath(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const map = mergedPages(pages);
  return drafts.filter((draft) => !isDrawnMath(draft, map));
}

/** A lista sem nenhum item (o título "Practice Problems" de uma seção sem problemas legíveis) não entra na proposta. */
export function withoutEmptyGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const parents = new Set(drafts.filter((draft) => draft.kind === "QUESTION").map((draft) => draft.parentKey));
  return drafts.filter((draft) => draft.kind !== "EXERCISE_GROUP" || parents.has(draft.key));
}

/** Por que o item precisa da visão — vazio quando é prosa que a camada traz inteira. */
export function alglinReasons(draft: DraftItem, pages: ReadonlyMap<number, PageModel>, body: number, mathFont: RegExp = ALGLIN_MATH_FONT): string[] {
  const reasons = new Set<string>(itemMath(draft.lines, body).reasons);
  const lines = draft.lines as readonly DocLine[];
  if (lines.some((line) => line.spans.some((span) => mathFont.test(span.fontName) || span.math))) reasons.add("fonte de matemática");
  // O operador que a camada perdeu: dois espaços (ou mais) entre pedaços de conta.
  if (lines.some((line) => /\S {2,}\S/.test(line.text) && /[\p{L}\d]\s{2,}[\p{L}\d]/u.test(line.text) && !/\p{L}{4,}\s{2,}\p{L}{4,}/u.test(line.text))) reasons.add("operador perdido");
  // O enunciado vazio: o número do item, sozinho na linha, e a conta desenhada embaixo.
  if (lines.length > 0 && lines.every((line) => /^\s*(?:\(?[a-z]\)|\d{1,3}\.)\s*$/.test(line.text.trim()))) reasons.add("rótulo sem texto");
  // O vão entre linhas do item: a conta desenhada ficou no meio.
  const sorted = [...lines].sort((a, b) => a.pageNumber - b.pageNumber || a.y0 - b.y0);
  const pitches: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    if (a.pageNumber === b.pageNumber && Math.abs(b.x0 - a.x0) < 60) pitches.push(b.y0 - a.y0);
  }
  const typical = pitches.length > 0 ? [...pitches].sort((a, b) => a - b)[Math.floor(pitches.length / 2)]! : 0;
  if (typical > 0 && pitches.some((pitch) => pitch > Math.max(2.2 * typical, typical + 18))) reasons.add("vão na camada (conta desenhada)");
  // Os traços na região do item (a região já estendida).
  for (const region of draft.regions) {
    const page = pages.get(region.pageNumber);
    if (!page) continue;
    const rect = pointsOf(region, page);
    const drawn = page.graphics.filter((graphic) => isInk(graphic) && graphic.x0 >= rect.x0 - 1 && graphic.x1 <= rect.x1 + 1 && graphic.y0 >= rect.y0 - 1 && graphic.y1 <= rect.y1 + 1);
    // Os traços das letras vêm às dezenas; um ou dois são o marcador (▶) ou a régua.
    if (drawn.length >= 4) reasons.add("conta desenhada na região");
  }
  return [...reasons];
}

export interface AlglinPrompts {
  readonly item: string;
  readonly teoria: string;
  readonly exemplo: string;
}

/** Marca com `needsMath` e o prompt os itens que a camada não explica. */
export function visionPass(drafts: readonly DraftItem[], pages: readonly PageModel[], prompts: AlglinPrompts, mathFont: RegExp = ALGLIN_MATH_FONT, extraReasons?: (draft: DraftItem) => readonly string[]): DraftItem[] {
  const map = mergedPages(pages);
  const body = bodySizeOf(drafts.flatMap((draft) => draft.lines as readonly DocLine[]));
  return drafts.map((draft) => {
    if (draft.kind !== "QUESTION" && draft.kind !== "CONTENT" && draft.kind !== "EXAMPLE" && draft.kind !== "NOTE") return draft;
    const reasons = [...alglinReasons(draft, map, body, mathFont), ...(extraReasons?.(draft) ?? [])];
    const needsMath = draft.needsMath || reasons.length > 0;
    if (!needsMath) return draft;
    return {
      ...draft,
      needsMath: true,
      latex: null,
      evidence: [...draft.evidence, `visão: ${reasons.length > 0 ? reasons.join("; ") : "o motor achou matemática na linha"}`],
      metadata: { ...draft.metadata, captureNeedsVision: 1, visionPrompt: draft.kind === "QUESTION" ? prompts.item : draft.kind === "EXAMPLE" ? prompts.exemplo : prompts.teoria },
    };
  });
}

/**
 * As chaves do livro. O `number` do capítulo é "1", o da seção "1.2", o do grupo é o código da lista ("1.2", "1.RE") e o da
 * questão é o número impresso; o exemplo de numeração por seção ganha a seção na chave.
 */
/** As questões de uma lista na ordem do número impresso: a leitura em grade (três por fileira) as entrega fora de ordem ("12" antes de "10"). */
export function questionsInOrder(drafts: readonly DraftItem[]): DraftItem[] {
  const slots = new Map<string | null, number[]>();
  drafts.forEach((draft, index) => {
    if (draft.kind === "QUESTION") slots.set(draft.parentKey, [...(slots.get(draft.parentKey) ?? []), index]);
  });
  const result = [...drafts];
  for (const indices of slots.values()) {
    const sorted = indices.map((index) => drafts[index]!).sort((a, b) => Number.parseInt(a.number ?? "0", 10) - Number.parseInt(b.number ?? "0", 10));
    indices.forEach((index, k) => (result[index] = sorted[k]!));
  }
  return result;
}

export function restampAlglin(rawDrafts: readonly DraftItem[]): DraftItem[] {
  const drafts = questionsInOrder(rawDrafts);
  const rekey = new Map<string, string>();
  const used = new Set<string>();
  const unique = (base: string): string => {
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    return key;
  };
  let chapter = "0";
  let section = "0";
  const ordinals = new Map<string, number>();
  const nextOrdinal = (scope: string): number => {
    const value = (ordinals.get(scope) ?? 0) + 1;
    ordinals.set(scope, value);
    return value;
  };
  const groupCode = new Map<string, string>();
  const keyed = drafts.map((draft): DraftItem => {
    const number = draft.number ?? "";
    const kind = draft.kind;
    let key: string;
    if (kind === "CHAPTER") {
      chapter = number;
      section = number;
      key = `CHAPTER:${number}`;
    } else if (kind === "SECTION") {
      if (number !== "") section = number;
      key = number === "" ? `SECTION:${chapter}:${nextOrdinal(`SECTION:${chapter}`)}` : `SECTION:${number}`;
    } else if (kind === "SUBSECTION") {
      const scope = `SUBSECTION:${section}`;
      key = `${scope}:${nextOrdinal(scope)}`;
    } else if (kind === "EXERCISE_GROUP") {
      groupCode.set(draft.key, number);
      key = `GROUP:${number === "" ? `${chapter}:${nextOrdinal(`GROUP:${chapter}`)}` : number}`;
    } else if (kind === "QUESTION") {
      const code = (draft.parentKey !== null ? groupCode.get(draft.parentKey) : undefined) ?? "?";
      key = `QUESTION:${code}:${number}`;
    } else if (kind === "EXAMPLE") {
      key = number.includes(".") ? `EXAMPLE:${number}` : `EXAMPLE:${section}:${number}`;
    } else {
      const scope = `${kind}:${section}`;
      key = `${scope}:${nextOrdinal(scope)}`;
    }
    const next = unique(key);
    rekey.set(draft.key, next);
    return { ...draft, key: next };
  });
  return keyed.map((draft) => ({ ...draft, parentKey: draft.parentKey === null ? null : (rekey.get(draft.parentKey) ?? draft.parentKey) }));
}

/** O rótulo "a." / "(a)" do enunciado em "a)", que o divisor de subquestões conhece (só no texto da camada e na leitura). */
export const lettersOf = letterDotToParen;

export interface AlglinSpec {
  readonly id: string;
  readonly version: number;
  readonly label: string;
  readonly description: string;
  readonly prompts: AlglinPrompts;
  readonly bookPrompt: string;
  readonly extend: ExtendOptions;
  readonly contains: Readonly<Record<string, readonly ScanKind[]>>;
  readonly singleColumn?: boolean;
  /** A fonte de matemática do livro, quando não é a de `ALGLIN_MATH_FONT` (a Times de símbolos do Nagle, a Computer Modern do Reginaldo). */
  readonly mathFont?: RegExp;
  readonly score: CaptureProfile["score"];
  readonly classify: (context: WalkContext) => AnchorMatch | null;
  readonly isProtected: (line: TextLine) => boolean;
  readonly zones: (pages: readonly PageModel[]) => readonly DocumentZone[];
  /** Os ajustes do livro antes do critério de visão (tirar a abertura do capítulo, o rótulo do enunciado…). */
  readonly tidy?: (drafts: readonly DraftItem[], pages: readonly PageModel[]) => readonly DraftItem[];
  readonly prepare?: (pages: readonly PageModel[]) => readonly PageModel[];
  /** Motivos de visão próprios do livro (a fonte de matemática dele, o ">" no lugar da barra), somados aos comuns. */
  readonly reasons?: (draft: DraftItem) => readonly string[];
  /** O último ajuste, depois das chaves do livro (o prompt do item com o rótulo impresso, por exemplo). */
  readonly finish?: (drafts: readonly DraftItem[]) => readonly DraftItem[];
}

/** O perfil do livro a partir da especificação: o que é comum fica aqui, o que é do livro vem na especificação. */
export function alglinProfile(spec: AlglinSpec): CaptureProfile {
  return {
    id: spec.id,
    version: spec.version,
    label: spec.label,
    documentKind: "BOOK",
    description: spec.description,
    kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
    settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },
    ...(spec.singleColumn === true ? { singleColumn: true } : {}),
    score: spec.score,
    classifyLine: spec.classify,
    canContain: (parent, child) => (spec.contains[parent ?? "ROOT"] ?? []).includes(child),
    isProtected: (line) => spec.isProtected(line),
    zones: spec.zones,
    ...(spec.prepare ? { prepare: spec.prepare } : {}),
    refineDrafts(drafts, context) {
      const tidy = withoutEmptyGroups(withoutDrawnMath(spec.tidy ? spec.tidy(drafts, context.pages) : drafts, context.pages));
      const extended = extendRegions(tidy, context.pages, spec.extend);
      const seen = visionPass(extended, context.pages, spec.prompts, spec.mathFont, spec.reasons);
      const keyed = restampAlglin(seen);
      return spec.finish ? spec.finish(keyed) : keyed;
    },
    buildSemanticPrompt: (input) => semanticPrompt(input, spec.bookPrompt),
  };
}

export { marginOf, paragraphStart };
