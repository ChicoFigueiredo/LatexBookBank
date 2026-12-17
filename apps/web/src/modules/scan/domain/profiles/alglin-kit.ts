import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import { splitLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { blockRect, bodyLinesOf, dehyphenate, flowText } from "./estat-kit-morgado-ross";

/**
 * O que os dois livros de Álgebra Linear escaneados SEM camada de texto (Boldrini e Steinbruch) têm em comum.
 *
 * O PDF é só imagem. O app reconhece o texto com o `ocrmypdf` (ADR 0014) e a camada que sai serve à **estrutura**
 * (onde está o título, o número do exercício, o fim do parágrafo) e à **geometria** (o recorte de cada item). A
 * matemática dessa camada é ruído ("1 -1 / 0 4 / 5 3" no lugar de uma matriz), e por isso TODO item de texto vai à
 * visão: o `latex` do item nunca vem da camada, e a leitura da imagem é a única fonte.
 */

const TEXTUAL = new Set(["EXERCISE", "CONTENT", "EXAMPLE", "SUBSECTION", "QUESTION", "NOTE"]);

/**
 * Manda o item à visão, inteiro. O que não tem texto nenhum na camada (uma matriz solta, uma fórmula em destaque)
 * também vai: a região dele é o que a visão lê.
 */
export function withVisionAlways(draft: DraftItem, prompt: string): DraftItem {
  if (!TEXTUAL.has(draft.kind)) return draft;
  const text = dehyphenate(draft.text);
  return {
    ...draft,
    text,
    needsMath: true,
    latex: null,
    evidence: [...draft.evidence, "visão: o livro não tem camada de texto, a leitura da imagem é a fonte"],
    metadata: { ...draft.metadata, visionPrompt: prompt, visionReasons: ["sem camada de texto"] },
  };
}

/** O texto de um título, sem a quebra de linha e sem o lixo de pontuação que o OCR deixa nas pontas. */
export const titleOf = (text: string): string =>
  flowText(text)
    .replace(/^[\s—–\-_.:;|·*•]+|[\s—–\-_.:;|·*•]+$/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();

// ---------------------------------------------------------------------------------------------------------------
// As duas colunas de problemas do Steinbruch
// ---------------------------------------------------------------------------------------------------------------

/** O que `prepare` anota na linha que mudou de lugar: onde ela estava de fato na página, para o recorte. */
export interface Displaced {
  readonly orig: { readonly y0: number; readonly y1: number };
}
export const isDisplaced = (line: unknown): line is TextLine & Displaced => typeof line === "object" && line !== null && "orig" in line;

const PAIR_MARK = /^\d{1,2}\s*\)/;

/** `mark`: o marcador de problema de quem usa duas colunas (o padrão é o "7)" do Steinbruch, que também conserta o marcador perdido pelo OCR). */
export interface PairOptions {
  readonly mark?: RegExp;
}

const shifted = (line: TextLine, by: number): TextLine & Displaced => ({
  ...line,
  y0: line.y0 + by,
  y1: line.y1 + by,
  spans: line.spans.map((span) => ({ ...span, y0: span.y0 + by, y1: span.y1 + by, baseline: span.baseline + by })),
  orig: { y0: (line as Partial<Displaced>).orig?.y0 ?? line.y0, y1: (line as Partial<Displaced>).orig?.y1 ?? line.y1 },
});

/**
 * A lista de problemas do Steinbruch imprime os primeiros em DUAS COLUNAS ("1) …   2) …" na mesma altura, e as linhas de
 * continuação de cada um debaixo dele): a camada junta as duas colunas na mesma linha, e a leitura de cima para baixo
 * entrega o 1, o 2, a continuação do 1, a do 2… A banda é a sequência de linhas, a partir da que traz dois marcadores
 * ("1)" e "2)", o segundo à direita), até a primeira linha que atravessa a calha. Cada linha da banda é partida na
 * calha, e a coluna da direita desce a altura da banda, depois de toda a da esquerda; o resto da página desce junto.
 *
 * As linhas que mudam de lugar guardam a altura de verdade (`orig`), e `restoreRegions` devolve o recorte delas.
 */
export function splitPairBands(page: PageModel, options: PairOptions = {}): PageModel {
  const mark = options.mark ?? PAIR_MARK;
  // Com marcador próprio as duas colunas já vêm em linhas separadas (a camada do OCR parte no vão): a mesma altura, com 3 pt de folga, vale por uma só.
  const lines = [...page.lines].sort(options.mark === undefined ? (a, b) => a.y0 - b.y0 || a.x0 - b.x0 : (a, b) => (Math.abs(a.y0 - b.y0) < 3 ? a.x0 - b.x0 : a.y0 - b.y0));
  const out: TextLine[] = [];
  let shift = 0;
  let changed = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const pieces = mark.test(line.text.trim()) ? splitLine(line, (rest) => mark.test(rest.text.trim())) : [line];
    let right = pieces.length >= 2 ? pieces[1]! : null;
    if (right === null && options.mark !== undefined && mark.test(line.text.trim())) {
      // O marcador da direita abre a própria linha, ou vem no meio da linha da esquerda quando o OCR não parte no vão ("5-17." sozinho e, na linha de baixo, "… = 0, 5-18. …").
      for (const other of lines.slice(index + 1)) {
        if (Math.abs(other.y0 - line.y0) >= 3) continue;
        const piece = mark.test(other.text.trim()) ? other : (splitLine(other, (rest) => mark.test(rest.text.trim()))[1] ?? null);
        if (piece !== null && piece.x0 > line.x0 + page.width * 0.2) {
          right = piece;
          break;
        }
      }
    }
    if (right === null || right.x0 < page.width * 0.35 || right.x0 > page.width * 0.8) {
      out.push(shift === 0 ? line : shifted(line, shift));
      index++;
      continue;
    }
    // A calha: um pouco antes do marcador da direita. A banda vai até a primeira linha que a atravessa.
    const gutter = right.x0 - 5;
    const band: TextLine[] = [];
    let at = index;
    while (at < lines.length) {
      const candidate = lines[at]!;
      const crosses = candidate.spans.some((span) => span.x0 < gutter - 2 && span.x1 > gutter + 2);
      if (crosses) break;
      // Com marcador próprio (Hadley, "5-11." / "5-12." lado a lado, linha após linha), cada linha de marcadores abre a sua banda: a
      // coluna da direita desce só até o fim da linha de problemas, e a leitura segue 11, 12, 13, 14… na ordem do livro.
      if (options.mark !== undefined && at > index && candidate.x0 < gutter && mark.test(candidate.text.trim())) break;
      band.push(candidate);
      at++;
    }
    const top = Math.min(...band.map((entry) => entry.y0));
    const bottom = Math.max(...band.map((entry) => entry.y1));
    const height = bottom - top + 2;
    const left: TextLine[] = [];
    const rightLines: TextLine[] = [];
    band.forEach((entry, order) => {
      const split = splitSpans(entry, gutter, order);
      const parts = entry.spans.length === 0 ? [["left", entry] as const] : options.mark === undefined ? withMarkers(split) : split;
      for (const [side, part] of parts) (side === "left" ? left : rightLines).push(part);
    });
    for (const part of left) out.push(shifted(part, shift));
    for (const part of rightLines) out.push(shifted(part, shift + height));
    shift += height;
    changed = true;
    index = at;
  }
  return changed ? { ...page, lines: out } : page;
}

/** Parte a linha na calha, em até duas; os pedaços ficam com o id da linha e um sufixo. */
function splitSpans(line: TextLine, gutter: number, order: number): ReadonlyArray<readonly ["left" | "right", TextLine]> {
  const sides = (side: "left" | "right") => line.spans.filter((span) => (side === "left" ? span.x0 < gutter : span.x0 >= gutter));
  const result: Array<readonly ["left" | "right", TextLine]> = [];
  for (const side of ["left", "right"] as const) {
    const spans = sides(side);
    if (spans.length === 0) continue;
    const box = {
      x0: Math.min(...spans.map((span) => span.x0)),
      y0: Math.min(...spans.map((span) => span.y0)),
      x1: Math.max(...spans.map((span) => span.x1)),
      y1: Math.max(...spans.map((span) => span.y1)),
    };
    const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
    const text = sorted.reduce((acc, span, i) => {
      const previous = sorted[i - 1];
      const gap = previous ? span.x0 - previous.x1 : 0;
      return acc + (previous && gap > span.size * 0.12 && !acc.endsWith(" ") ? " " : "") + span.text.replace(/\s+/g, " ");
    }, "");
    result.push([side, { ...line, ...box, id: `${line.id}~${side[0]}${order}`, spans: sorted, text: text.normalize("NFC") }]);
  }
  return result;
}

/**
 * O OCR perde o marcador de um dos dois problemas da linha ("4" sem o parêntese, "ND" no lugar do "7)"). A linha que abre uma
 * linha de problemas tem os dois marcadores, consecutivos: um sabe do outro.
 */
function withMarkers(parts: ReadonlyArray<readonly ["left" | "right", TextLine]>): ReadonlyArray<readonly ["left" | "right", TextLine]> {
  const left = parts.find(([side]) => side === "left")?.[1];
  const right = parts.find(([side]) => side === "right")?.[1];
  if (!left || !right) return parts;
  const mark = (text: string) => /^(\d{1,2})\s*\)/.exec(text.trim());
  const withText = (line: TextLine, text: string): TextLine => ({ ...line, text });
  const lm = mark(left.text);
  const rm = mark(right.text);
  if (lm && !rm) {
    const n = Number(lm[1]) + 1;
    return [["left", left], ["right", withText(right, `${n}) ${right.text.trim().replace(/^\d{1,2}\s+/, "")}`)]];
  }
  if (rm && !lm) {
    const n = Number(rm[1]) - 1;
    if (n >= 1) return [["left", withText(left, `${n}) ${left.text.trim()}`)], ["right", right]];
  }
  return parts;
}

/** Devolve ao recorte o lugar de verdade das linhas que `splitPairBands` moveu. */
export function restoreRegions(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  return drafts.map((draft) => {
    if (!draft.lines.some((line) => isDisplaced(line))) return draft;
    const regions: ProposedRegion[] = draft.regions.map((region) => {
      const page = byNumber.get(region.pageNumber);
      const here = draft.lines.filter((line) => line.pageNumber === region.pageNumber);
      if (!page || here.length === 0) return region;
      const box = {
        x0: Math.min(...here.map((line) => line.x0)),
        x1: Math.max(...here.map((line) => line.x1)),
        y0: Math.min(...here.map((line) => (isDisplaced(line) ? line.orig.y0 : line.y0))),
        y1: Math.max(...here.map((line) => (isDisplaced(line) ? line.orig.y1 : line.y1))),
      };
      return { ...region, box: toNormalizedBox({ x0: box.x0 - 2, x1: box.x1 + 2, y0: box.y0 - 2, y1: box.y1 + 2 }, page) };
    });
    return { ...draft, regions };
  });
}

const STRETCHED = new Set(["EXERCISE", "EXAMPLE", "CONTENT"]);
const MAX_STRETCH = 0.25;
const FOOT_LIMIT = 0.93;

/**
 * O OCR perde linhas de matemática (uma lista "a) {(1,2)} b) {(3,4)}" some inteira), e o recorte feito das linhas que
 * sobraram sai curto: a visão lê só metade do problema. O recorte de um item de texto desce até o topo do próximo item
 * que começa abaixo dele (e se sobrepõe na horizontal: a coluna ao lado não conta); o último da página desce até a última
 * linha do corpo mais uma folga. Nunca mais do que `MAX_STRETCH` da altura da página.
 */
export function stretchRegions(drafts: readonly DraftItem[], pages: readonly PageModel[], kinds: ReadonlySet<string> = STRETCHED, onlyLast = false, foot = FOOT_LIMIT): DraftItem[] {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const all = drafts.flatMap((draft) => draft.regions.map((region) => ({ draft, region })));
  return drafts.map((draft) => {
    if (!kinds.has(draft.kind)) return draft;
    const regions = draft.regions.map((region): ProposedRegion => {
      const { x, y, width, height } = region.box;
      const bottom = y + height;
      const below = all
        .filter((other) => other.draft !== draft && other.region.pageNumber === region.pageNumber)
        .map((other) => other.region.box)
        .filter((box) => box.y > y + 0.004 && box.x < x + width - 0.02 && box.x + box.width > x + 0.02)
        .map((box) => box.y);
      // `onlyLast`: só o último item da página desce (o OCR perdeu a linha de baixo); os outros ficam como a captura os deu.
      if (onlyLast && below.length > 0) return region;
      let limit: number;
      if (below.length > 0) limit = Math.min(...below) - 0.002;
      else {
        const page = byNumber.get(region.pageNumber);
        const body = page ? bodyLinesOf(page) : [];
        const last = body.length === 0 || !page ? bottom : Math.max(...body.map((line) => line.y1)) / page.height;
        limit = Math.min(foot, last + 0.05);
      }
      const next = Math.min(limit, bottom + MAX_STRETCH);
      return next > bottom ? { ...region, box: { ...region.box, height: next - y } } : region;
    });
    return { ...draft, regions };
  });
}

const BAND_X = 0.03;
const BAND_W = 0.94;
const BODY_TOP = 0.085;

/**
 * O OCR do Boldrini lê o número do exercício ("2.", "3.") como uma linha solta na margem, e o texto como outras linhas: o
 * recorte feito das linhas do exercício sai com a largura do número. Aqui o recorte do exercício é a FAIXA da página, de ponta a
 * ponta, que vai do número até o próximo âncora (outro exercício, título, exemplo…) ou o fim do corpo; se a faixa chega ao fim
 * da página, ela continua no alto da seguinte, até o primeiro âncora de lá.
 *
 * Os números que o OCR não leu (de 6 a 10, faltam 7, 8 e 9) são recuperados quando o respiro entre os parágrafos da faixa
 * mostra onde um exercício acaba e outro começa: com `k` números perdidos, as `k` maiores folgas viram as divisas.
 *
 * `anchors` são todos os itens da varredura (inclusive os das respostas, que o perfil descarta): o topo deles fecha a faixa.
 */
export function bandExercises(anchors: readonly DraftItem[], drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const pageOf = new Map(pages.map((page) => [page.pageNumber, page]));
  const tops = new Map<number, number[]>();
  for (const item of anchors) {
    if (item.kind === "CONTENT" || item.kind === "FIGURE") continue;
    const first = item.regions[0];
    if (first) tops.set(first.pageNumber, [...(tops.get(first.pageNumber) ?? []), first.box.y]);
  }
  const bodyEnd = (pageNumber: number): number => {
    const page = pageOf.get(pageNumber);
    const body = page ? bodyLinesOf(page) : [];
    return body.length === 0 || !page ? 0.93 : Math.min(0.95, Math.max(...body.map((line) => line.y1)) / page.height + 0.015);
  };
  const nextTop = (pageNumber: number, y: number): number | undefined => {
    const below = (tops.get(pageNumber) ?? []).filter((top) => top > y + 0.004);
    return below.length === 0 ? undefined : Math.min(...below);
  };
  const band = (pageNumber: number, from: number, to: number, role: "PRIMARY" | "CONTINUATION"): ProposedRegion => ({
    pageNumber,
    box: { x: BAND_X, y: Math.max(0, from), width: BAND_W, height: Math.max(0.01, to - Math.max(0, from)) },
    role,
  });
  /** As linhas da faixa agrupadas em fileiras, para achar o respiro entre parágrafos. */
  const rowsBetween = (pageNumber: number, from: number, to: number) => {
    const page = pageOf.get(pageNumber);
    if (!page) return [];
    const rows: { y0: number; y1: number }[] = [];
    for (const line of bodyLinesOf(page)) {
      const y0 = line.y0 / page.height;
      const y1 = line.y1 / page.height;
      if (y0 < from + 0.012 || y0 > to - 0.004) continue;
      const last = rows[rows.length - 1];
      if (last && y0 - last.y0 < 0.006) last.y1 = Math.max(last.y1, y1);
      else rows.push({ y0, y1 });
    }
    return rows;
  };

  const out: DraftItem[] = [];
  const done = new Set<string>();
  for (const draft of drafts) {
    if (draft.kind !== "EXERCISE" || draft.parentKey === null || draft.regions.length === 0 || done.has(draft.key)) {
      if (!done.has(draft.key)) out.push(draft);
      continue;
    }
    const mates = drafts.filter((other) => other.kind === "EXERCISE" && other.parentKey === draft.parentKey && other.regions.length > 0);
    const index = mates.indexOf(draft);
    const next = mates[index + 1];
    const first = draft.regions[0]!;
    const start = first.box.y - 0.006;
    const following = nextTop(first.pageNumber, first.box.y);
    const end = following !== undefined ? following - 0.002 : bodyEnd(first.pageNumber);
    const number = Number.parseInt(draft.number ?? "", 10);
    const nextNumber = next?.number ? Number.parseInt(next.number, 10) : Number.NaN;
    const missing = Number.isFinite(number) && Number.isFinite(nextNumber) && next?.regions[0]?.pageNumber === first.pageNumber ? nextNumber - number - 1 : 0;

    // Divisas dos números perdidos: as maiores folgas entre fileiras.
    const cuts: number[] = [];
    if (missing > 0 && missing <= 6) {
      const rows = rowsBetween(first.pageNumber, start, end);
      const heights = rows.map((row) => row.y1 - row.y0).sort((a, b) => a - b);
      const median = heights.length === 0 ? 0.01 : heights[Math.floor(heights.length / 2)]!;
      const gaps = rows.slice(1).map((row, at) => ({ at: row.y0, gap: row.y0 - rows[at]!.y1 })).filter((entry) => entry.gap >= median * 0.7);
      if (gaps.length >= missing) cuts.push(...gaps.sort((a, b) => b.gap - a.gap).slice(0, missing).map((entry) => entry.at - 0.004).sort((a, b) => a - b));
    }
    const edges = [start, ...cuts, end];
    const regionsOf = (pieceStart: number, pieceEnd: number, pageNumber: number, last: boolean): ProposedRegion[] => {
      const regions = [band(pageNumber, pieceStart, pieceEnd, "PRIMARY")];
      if (!last || following !== undefined) return regions;
      // O exercício chega ao fim da página: continua no alto da seguinte, até o primeiro âncora de lá.
      for (let q = pageNumber + 1; q <= pageNumber + 2 && pageOf.has(q); q++) {
        const top = Math.min(...(tops.get(q) ?? [Number.POSITIVE_INFINITY]));
        const limit = Number.isFinite(top) ? top - 0.002 : bodyEnd(q);
        if (limit - BODY_TOP > 0.04) regions.push(band(q, BODY_TOP, limit, "CONTINUATION"));
        if (Number.isFinite(top)) break;
      }
      return regions;
    };
    out.push({ ...draft, regions: regionsOf(edges[0]!, edges[1]!, first.pageNumber, cuts.length === 0) });
    done.add(draft.key);
    cuts.forEach((cut, at) => {
      const num = number + at + 1;
      const group = draft.key.split(":")[1] ?? "";
      const key = `QUESTION:${group}:${num}`;
      const last = at === cuts.length - 1;
      out.push({
        ...draft,
        key,
        number: String(num),
        originalLabel: `${num}.`,
        text: "",
        lines: [],
        regions: regionsOf(cut, edges[at + 2]!, first.pageNumber, last),
        confidence: 0.5,
        evidence: ["o número não foi lido pelo OCR: separado do anterior pelo respiro entre os parágrafos"],
        metadata: { ...draft.metadata, numberInferred: 1 },
      });
      done.add(key);
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// As respostas: uma página por bloco
// ---------------------------------------------------------------------------------------------------------------

/**
 * As páginas das respostas: a que traz o título de um bloco (`isHeading`) e as seguintes, até o título de outra coisa
 * (`isCloser`: o capítulo, a seção, o item do apêndice). Uma resposta pode continuar na página de baixo, sem título; a
 * página que traz o fechamento só entra quando tem resposta acima dele (o título depois da terceira linha).
 */
export function answerPagesOf(
  pages: readonly PageModel[],
  isHeading: (line: TextLine) => boolean,
  isCloser: (line: TextLine) => boolean,
): ReadonlySet<number> {
  const inside = new Set<number>();
  let open = false;
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    const heading = lines.findIndex((line) => isHeading(line));
    if (!open && heading < 0) continue;
    const closer = lines.findIndex((line, index) => index > heading && !isHeading(line) && isCloser(line));
    if (!open) {
      open = true;
      inside.add(page.pageNumber);
      if (closer >= 0) open = false;
      continue;
    }
    // Já aberta: o novo título de respostas na página continua aberto; o fechamento perto do alto não deixa resposta nenhuma.
    if (closer >= 0 && (heading < 0 || closer < heading)) {
      if (closer > 2) inside.add(page.pageNumber);
      open = heading >= 0;
      if (heading >= 0) inside.add(page.pageNumber);
      continue;
    }
    inside.add(page.pageNumber);
  }
  return inside;
}

/** O item de uma página de respostas, lida inteira pela visão. */
export function answerBlockItem(page: PageModel, prompt: string): DraftItem | null {
  const lines = bodyLinesOf(page);
  if (lines.length === 0) return null;
  return {
    key: `ANSWERS:${page.pageNumber}`,
    parentKey: null,
    kind: "ANSWER",
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: page.pageNumber,
    printedPage: null,
    regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(blockRect(lines), page), role: "PRIMARY" }],
    text: lines.map((line) => line.text.trim()).join("\n"),
    latex: null,
    needsMath: true,
    confidence: 0,
    confidenceParts: { pattern: 0.85, layout: 0.7 },
    evidence: [`respostas da p. ${page.pageNumber}: a visão lê a página inteira e a aprovação a reparte por bloco, número e letra`],
    metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: prompt, captureNeedsVision: 1 },
    lines: [],
  };
}
