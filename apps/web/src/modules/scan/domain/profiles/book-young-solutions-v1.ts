import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { assembleDocument, positionOf, type DocLine, type Position } from "../document";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { segmentsBetween, segmentsOfLines } from "../regions";
import { stripAccents } from "../text";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-young-solutions-v1` — o *Student Solutions Manual* de *University Physics with Modern Physics*
 * (Young e Freedman, 13ª ed.; Calibre 1919, 1.401 páginas): o livro de resoluções (ADR 0013) do livro de
 * Young e Freedman (Calibre 1918).
 *
 * **A chave de casamento** é a do livro de Young e Freedman (`book-young-fisica-v1`): o capítulo é o grupo, e o
 * número corre de 1 a N dentro do capítulo, sem recomeçar entre exercícios, problemas e problemas desafio (o
 * "2.15" é o item 15 do capítulo 2 nos dois livros):
 *
 *     key                        "RESOLUTION:2:15"   `<capítulo>:<número>` (a do livro: `QUESTION:2:15`)
 *     metadata.resolutionGroup   "2"                 o capítulo (o rótulo do grupo de exercícios do livro)
 *     number                     "15"                o número dentro do capítulo
 *     originalLabel              "2.15."             o rótulo impresso
 *
 * A aprovação (`resolution-approval-plan.ts`, chave de dois níveis) procura a questão de número 15 dentro do
 * grupo "2" do livro resolvido — as três listas do capítulo levam o mesmo "2" — e entende o rótulo "2.15" da
 * questão como o número 15. As partes "(a)", "(b)" ficam no texto da resolução e a aprovação as reparte pelas
 * subquestões.
 *
 * Medido no PDF real:
 *
 * 1. **Uma coluna por página**, 3.788 resoluções nos capítulos 1 a 44, sem salto. A página 1 é só marca d'água.
 * 2. **O número abre a linha, em negrito** ("2.13. IDENTIFY: …"), na margem; a página de abertura de capítulo
 *    (título em corpo 13,5 e o número do capítulo em corpo 70) tem a margem mais à direita.
 * 3. **A camada de texto perde a matemática**: o ponto decimal ("22 53 N" por 22,53 N), o "=" e o "−" (a `Symbol`),
 *    a seta do vetor (`MTExtra`), e empilha os parênteses grandes em linhas soltas. Toda resolução com número vai
 *    à visão (`needsMath`), e só a que não tem dígito nem símbolo leva o texto da camada.
 * 4. **Marca d'água** ("https://www.jamarana.com", "https://t.me/universitarios", corpo 36, na diagonal) cruza
 *    o texto de toda página e se cola às linhas; e a mobília: cabeçalho corrente ("2-4 Chapter 2" ou
 *    "Motion Along a Straight Line 2-5"), o aviso de copyright e o número da página ("2-5"). Saem antes de montar.
 */

/** O número do exercício: "2.13." — capítulo, ponto, número, ponto. */
const NUMBER = /^(\d{1,2})\.(\d{1,3})\.(?!\d)\s*/;
/** A linha que abre uma etapa ou uma parte: "SET UP:", "(b)". */
const LETTER_ROW = /^(?:\(?[a-z]\)|(?:IDENTIFY|SET UP|EXECUTE|EVALUATE):)/;

const WATERMARK = /jamarana|t\.me\/universitarios/i;
/** A marca d'água é corpo 36 e o número de capítulo, 70; o texto do livro nunca passa de 14. */
const WATERMARK_SIZE = 20;
/** O cabeçalho corrente: a faixa de cima da página (corpo 9,5, y ≈ 60). */
export const TOP_FURNITURE = 70;
/** O rodapé: copyright e número da página (y ≥ 727). */
const BOTTOM_FURNITURE = 720;
const COPYRIGHT = /^(©\s*Copyright|No portion of this material)/i;
const PAGE_NUMBER = /^\d{1,2}-\d{1,3}$/;
const RUNNING_HEAD = /(^|\s)\d{1,2}-\d{1,3}$|^\d{1,2}-\d{1,3}\s|^Chapter \d{1,2}$/;

const fold = (line: TextLine): string => stripAccents(line.text).replace(/\s+/g, " ").trim();

/* ------------------------------------------------------------------------------------------------
 * A página limpa
 * ---------------------------------------------------------------------------------------------- */

function joinSpans(spans: readonly TextSpan[]): string {
  let text = "";
  let previous: TextSpan | null = null;
  for (const span of spans) {
    if (previous && span.text.trim() !== "") {
      const gap = span.x0 - previous.x1;
      if (gap > span.size * 0.12 && !text.endsWith(" ")) text += " ";
    }
    text += span.text.replace(/\s+/g, " ");
    previous = span;
  }
  return text;
}

const isWatermark = (span: TextSpan): boolean => span.size >= WATERMARK_SIZE || WATERMARK.test(span.text);

/** Tira a marca d'água da linha; o que sobra se parte onde há um vão maior que o de uma linha. */
function withoutWatermark(line: TextLine): TextLine[] {
  if (!line.spans.some(isWatermark)) return [line];
  const spans = line.spans.filter((span) => !isWatermark(span) && span.text.trim() !== "").sort((a, b) => a.x0 - b.x0);
  const runs: TextSpan[][] = [];
  for (const span of spans) {
    const run = runs.at(-1);
    const previous = run?.at(-1);
    if (run && previous && span.x0 - previous.x1 <= span.size * 2.5) run.push(span);
    else runs.push([span]);
  }
  return runs.map((run, index) => ({
    ...line,
    id: `${line.id}.${index}`,
    spans: run,
    text: joinSpans(run),
    x0: Math.min(...run.map((span) => span.x0)),
    x1: Math.max(...run.map((span) => span.x1)),
    y0: Math.min(...run.map((span) => span.y0)),
    y1: Math.max(...run.map((span) => span.y1)),
    bold: run.every((span) => span.bold),
  }));
}

/** Cabeçalho corrente, copyright e número da página: mobília que o livro repete e que nunca é solução. */
function isFurniture(line: TextLine): boolean {
  const text = line.text.replace(/\s+/g, " ").trim();
  if (text === "") return true;
  if (WATERMARK.test(text)) return true;
  if (line.y0 >= BOTTOM_FURNITURE - 12 && (COPYRIGHT.test(text) || PAGE_NUMBER.test(text))) return true;
  if (line.y0 < TOP_FURNITURE && RUNNING_HEAD.test(text)) return true;
  return false;
}

/** A página sem a marca d'água e sem a mobília: o que o perfil e a detecção das figuras leem. */
export function cleanPage(page: PageModel): PageModel {
  const lines = page.lines.flatMap(withoutWatermark).filter((line) => !isFurniture(line));
  return { ...page, lines };
}

/* ------------------------------------------------------------------------------------------------
 * Títulos e números
 * ---------------------------------------------------------------------------------------------- */

/** O título de capítulo da página de abertura: negrito em corpo grande ("UNITS, PHYSICAL QUANTITIES AND VECTORS"). */
function isChapterTitle(line: TextLine): boolean {
  const first = line.spans[0];
  return !!first && first.bold && first.size >= 12 && first.size < WATERMARK_SIZE && line.y0 < 300 && NUMBER.exec(line.text.trim()) === null;
}

/** O número do exercício: o primeiro trecho da linha, em negrito, "2.13." — `{ chapter, number }`. */
export function numberOf(line: TextLine): { readonly chapter: number; readonly number: number } | null {
  const first = line.spans[0];
  if (!first || !first.bold || first.size > 12) return null;
  const match = NUMBER.exec(line.text.normalize("NFC").trim());
  return match ? { chapter: Number.parseInt(match[1]!, 10), number: Number.parseInt(match[2]!, 10) } : null;
}

/* ------------------------------------------------------------------------------------------------
 * O item
 * ---------------------------------------------------------------------------------------------- */

/** Até onde acima do número a conta que ele abre ainda é dele (a camada a dá uns pontos acima). */
const NUMBER_LEAD = 6;
/** O corpo da prosa do livro é 9,5; o expoente e o índice são 7,1: a visão os lê. */
const BODY_SIZE = 9.5;
/** Quanto o número pode pular e ainda ser a sequência (um marcador que a camada não leu). */
const MAX_JUMP = 4;

interface RawItem {
  readonly chapter: number;
  readonly number: number;
  readonly lines: DocLine[];
  readonly start: Position;
  readonly continuity: number;
}

/** Uma faixa de texto: as linhas que se sobrepõem na vertical, na ordem do x. */
function rowsOf(lines: readonly DocLine[]): { text: string; y0: number; slot: number }[] {
  const sorted = [...lines].sort((a, b) => a.slot - b.slot || a.y0 - b.y0 || a.x0 - b.x0);
  const rows: { members: DocLine[]; y0: number; y1: number; slot: number }[] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    const overlap = row ? Math.min(row.y1, line.y1) - Math.max(row.y0, line.y0) : 0;
    const smaller = row ? Math.min(row.y1 - row.y0, line.y1 - line.y0) : 0;
    if (row && row.slot === line.slot && overlap >= 0.4 * smaller) {
      row.members.push(line);
      row.y0 = Math.min(row.y0, line.y0);
      row.y1 = Math.max(row.y1, line.y1);
    } else rows.push({ members: [line], y0: line.y0, y1: line.y1, slot: line.slot });
  }
  return rows.map((row) => ({
    text: [...row.members]
      .sort((a, b) => a.x0 - b.x0)
      .map((member) => member.text.trim())
      .join(" ")
      .replace(/\s+/g, " ")
      .trim(),
    y0: row.y0,
    slot: row.slot,
  }));
}

/** O próximo título ou número depois de uma posição, na ordem das vagas. */
function nextEvent(events: readonly Position[], from: Position): Position | null {
  let best: Position | null = null;
  for (const event of events) {
    const after = event.slot > from.slot || (event.slot === from.slot && event.y > from.y + 0.5);
    if (!after) continue;
    if (best === null || event.slot < best.slot || (event.slot === best.slot && event.y < best.y)) best = event;
  }
  return best;
}

/** A conta que a camada dá até `NUMBER_LEAD` pontos acima do número e à direita dele é da resolução dele. */
function leadOf(ordered: readonly DocLine[], number: DocLine): number[] {
  return ordered
    .filter((line) => line.slot === number.slot && line !== number && line.y0 >= number.y0 - NUMBER_LEAD && line.y0 < number.y0 && line.x0 >= number.x1 - 1)
    .map((line) => line.y0);
}

function buildItems(source: readonly PageModel[]): readonly DraftItem[] {
  const pages = source.map(cleanPage);
  const doc = assembleDocument(pages, {
    singleColumn: true,
    protect: (line) => numberOf(line) !== null || isChapterTitle(line),
  });
  const ordered = doc.lines;

  // 1. Cada linha é da resolução aberta, ou de um título de capítulo (que a fecha).
  const raws: RawItem[] = [];
  const events: Position[] = [];
  let current: RawItem | null = null;
  let lastChapter = 0;
  let last = 0;
  for (const line of ordered) {
    if (isChapterTitle(line)) {
      current = null;
      events.push(positionOf(line));
      continue;
    }
    const marker = numberOf(line);
    if (marker !== null) {
      const next = marker.chapter === lastChapter + 1 && marker.number <= MAX_JUMP;
      const same = marker.chapter === lastChapter && marker.number > last && marker.number <= last + 40;
      const first = lastChapter === 0 && marker.number <= MAX_JUMP;
      if (next || same || first) {
        current = {
          chapter: marker.chapter,
          number: marker.number,
          lines: [line],
          start: { slot: line.slot, y: Math.min(line.y0, ...leadOf(ordered, line)) },
          continuity: (same && marker.number === last + 1) || (next && marker.number === 1) || (first && marker.number === 1) ? 0.95 : 0.6,
        };
        raws.push(current);
        events.push(current.start);
        lastChapter = marker.chapter;
        last = marker.number;
        continue;
      }
    }
    if (current) current.lines.push(line);
  }

  // 2. Cada item vira uma resolução.
  const items: DraftItem[] = [];
  const used = new Set<string>();
  const bySlot = new Map<number, DocLine[]>();
  for (const line of doc.lines) bySlot.set(line.slot, [...(bySlot.get(line.slot) ?? []), line]);
  const pageSize = new Map(doc.pages.map((page) => [page.pageNumber, page]));

  for (const raw of raws) {
    const stop = nextEvent(events, raw.start);
    const own = new Set(raw.lines.map((line) => line.id));
    const between = segmentsBetween(doc, raw.start, stop, bySlot, own);
    const segments = between.length > 0 ? between : segmentsOfLines(doc, raw.lines, bySlot);
    const rows = rowsOf(raw.lines);

    // O texto da camada: sem o número, as linhas coladas em prosa, a letra de cada parte numa linha.
    const paragraphs: string[] = [];
    rows.forEach((row, index) => {
      const piece = (index === 0 ? row.text.replace(NUMBER, "") : row.text).trim();
      if (piece === "") return;
      if (paragraphs.length === 0 || LETTER_ROW.test(piece)) paragraphs.push(piece);
      else paragraphs[paragraphs.length - 1] += ` ${piece}`;
    });
    const text = paragraphs.join("\n");

    const hasDigit = /\d/.test(text);
    const symbolFont = raw.lines.some((line) => line.spans.some((span) => /symbol|mtextra|mt-?extra|mathematicalpi/i.test(span.fontName)));
    const small = raw.lines.some((line) => line.spans.some((span) => span.size < BODY_SIZE * 0.85 && /[0-9A-Za-z]/.test(span.text)));
    const picture = segments.some((segment) =>
      doc.graphics.some(
        (graphic) =>
          graphic.pageNumber === segment.pageNumber &&
          (graphic.y0 + graphic.y1) / 2 >= segment.rect.y0 - 1 &&
          (graphic.y0 + graphic.y1) / 2 <= segment.rect.y1 + 1 &&
          (graphic.x0 + graphic.x1) / 2 >= segment.rect.x0 &&
          (graphic.x0 + graphic.x1) / 2 <= segment.rect.x1,
      ),
    );
    // A camada perde o ponto decimal: todo número vai à visão. Só prosa sem dígito nem símbolo fica com a camada.
    const needsMath = hasDigit || symbolFont || small || picture;
    if (segments.length === 0 && text === "") continue;

    const regions: ProposedRegion[] = segments.flatMap((segment, index) => {
      const page = pageSize.get(segment.pageNumber);
      if (!page) return [];
      return [
        {
          pageNumber: segment.pageNumber,
          box: {
            x: Math.max(0, segment.rect.x0 / page.width),
            y: Math.max(0, segment.rect.y0 / page.height),
            width: Math.min(1, (segment.rect.x1 - segment.rect.x0) / page.width),
            height: Math.min(1, (segment.rect.y1 - segment.rect.y0) / page.height),
          },
          role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const),
        },
      ];
    });

    const printed = `${raw.chapter}.${raw.number}`;
    const baseKey = `RESOLUTION:${raw.chapter}:${raw.number}`;
    let key = baseKey;
    for (let n = 2; used.has(key); n++) key = `${baseKey}#${n}`;
    used.add(key);

    items.push({
      key,
      parentKey: null,
      kind: "RESOLUTION",
      originalLabel: `${printed}.`,
      number: String(raw.number),
      title: null,
      pageNumber: raw.lines[0]!.pageNumber,
      printedPage: null,
      regions,
      text,
      latex: needsMath ? null : paragraphs.map((p) => escapeLatexText(p)).join("\n\n"),
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.92, typography: 0.9, continuity: raw.continuity },
      evidence: [
        `capítulo ${raw.chapter}, exercício ${printed}`,
        needsMath
          ? picture
            ? "a resolução tem gráfico ou desenho"
            : "a camada de texto perdeu o ponto decimal e os símbolos"
          : "resolução em prosa, lida da camada de texto",
      ],
      metadata: { resolutionGroup: String(raw.chapter), chapter: String(raw.chapter), printed, ...(needsMath ? { visionPrompt: "young-solutions-resolucao" } : {}) },
      lines: raw.lines,
    });
  }
  return items;
}

export const bookYoungSolutionsV1: CaptureProfile = {
  id: "book-young-solutions-v1",
  version: 1,
  label: "Solutions Manual de Young e Freedman (University Physics, 13ª ed.)",
  documentKind: "BOOK",
  description:
    "O Student Solutions Manual de University Physics with Modern Physics (Young e Freedman, 13ª ed.): o livro de resoluções dos exercícios, problemas e problemas desafio dos capítulos 1 a 44. Cada resolução leva o rótulo impresso \"capítulo.número\" (2.15); a aprovação escreve a solução na questão de mesmo rótulo do livro de Young e Freedman.",
  kinds: ["RESOLUTION"],
  singleColumn: true,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let direitos = 0;
    let numeros = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = fold(line);
        if (COPYRIGHT.test(text) && /Pearson/i.test(text)) direitos++;
        if (numberOf(line) !== null) numeros++;
      }
    }
    // O aviso de copyright da Pearson em toda página e os números "c.n." em negrito são o sinal do manual.
    const sinais = Math.min(direitos, paginas) * 1.5 + Math.min(numeros, paginas * 4) / 2;
    return {
      score: direitos === 0 ? 0 : Math.min(1, sinais / (paginas * 3)),
      evidence: `${direitos} páginas com o aviso de copyright do manual e ${numeros} números "capítulo.número" em negrito em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o manual de soluções de Young e Freedman: uma lista de resoluções, cada uma com o número impresso capítulo.número.",
    ),
};
