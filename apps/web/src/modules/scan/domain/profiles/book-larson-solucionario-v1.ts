import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { assembleDocument, positionOf, type DocLine, type Position } from "../document";
import { detectColumns } from "../layout";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { segmentsBetween, segmentsOfLines, type Segment } from "../regions";
import { stripAccents } from "../text";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-solucionario-v1` — o *Solucionario* do *Cálculo* de Larson e Edwards, 10ª ed.
 * (`LarCalc10_ISM_FULL.pdf`, 1.609 páginas, Tomos I e II juntos): o livro de resoluções (ADR 0013) dos
 * dois Tomos do livro em espanhol.
 *
 * **A chave de casamento** é de dois níveis, como a do Solucionario de Baldor, e o grupo é a seção:
 *
 *     metadata.resolutionGroup  "2.4", "P.1"   o capítulo.seção dos exercícios ("2.4 Ejercicios")
 *                               "2.R"          os "Ejercicios de repaso" do capítulo 2
 *                               "2.SP"         a "Solución de problemas" do capítulo 2
 *     number                    "37"           o número do exercício dentro do grupo
 *     letra da subquestão       "(a)", "(b)"   fica no texto da resolução; a aprovação a reparte
 *
 * Não há "Ejercicio N" aqui: a numeração recomeça em 1 a cada seção, e o Solucionario repete a do
 * livro (P.1 tem os exercícios 1 a 62, e a resolução 49 da seção 2.4 é a questão 49 da seção 2.4).
 * Cada resolução leva o grupo em `metadata` e o número em `number`; a aprovação
 * (`resolution-approval-plan.ts`) procura a questão "37" dentro do grupo "2.4" do livro resolvido.
 *
 * Medido no PDF real (o texto do enunciado das questões vem do Tomo; o livro de resoluções só traz a
 * solução):
 *
 * 1. **Duas colunas por página**, e o Solucionario é o *Instructor's Solution Manual* em inglês: o
 *    título é "Section 2.4 The Chain Rule", mesmo sendo o Solucionario dos Tomos em espanhol.
 * 2. **O número do exercício é um trecho em negrito** ("49."), na margem da coluna. Às vezes está
 *    sozinho numa linha, ao lado da primeira conta, que a camada de texto dá uns pontos acima dele.
 * 3. **A camada de texto perde os símbolos.** "=", "−", "+", "(" e ")" vêm da fonte `Symbol` como
 *    caracteres de controle (U+0002 a U+0007), que mudam de página para página: sem decodificação
 *    segura, toda solução com símbolo vai à visão (`needsMath`), e só a que é prosa pura (e a que não
 *    tem desenho) leva o texto da camada.
 * 4. **Marca d'água** ("https://www.jamarana.com", "https://t.me/universitarios", corpo 36, na
 *    diagonal) cruza o texto de toda página e se cola às linhas; sai antes de montar o documento.
 */

const CHAPTER_HEAD = /^CHAPTER([P\d]{1,2})$/;
const SECTION_HEAD = /^Section\s+([P\d]{1,2})\.(\d{1,2})\s+\S/;
const REVIEW_HEAD = /^Review Exercises for Chapter\s+([P\d]{1,2})$/;
const PROBLEMS_HEAD = /^Problem Solving for Chapter\s+([P\d]{1,2})$/;
/** O número do exercício: um trecho em negrito, "49." ou "49". */
const NUMBER_SPAN = /^(\d{1,3})\.$/;
const LABEL = /^\d{1,3}\.\s*/;
const LETTER_ROW = /^\(?[a-z]\)/;
const LEADERS = /\.{4,}/;

const WATERMARK = /jamarana|t\.me\/universitarios/i;
/** A marca d'água é corpo 36; o texto do livro nunca passa de 18. */
const WATERMARK_SIZE = 20;
/** O cabeçalho corrente e o rodapé: a faixa de cima e a de baixo da página (corpo 9). */
export const TOP_FURNITURE = 52;
const BOTTOM_FURNITURE = 738;

const fold = (line: TextLine): string => stripAccents(line.text).replace(/\s+/g, " ").trim();

/* ------------------------------------------------------------------------------------------------
 * A página limpa
 * ---------------------------------------------------------------------------------------------- */

/** O texto de uma linha a partir dos trechos que sobraram: o mesmo critério de espaço do `makeLine`. */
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

/**
 * Tira a marca d'água da linha. O trecho dela, de 424 pt, colava o fim de uma coluna ao começo da
 * outra (o "49." da coluna da direita ficava no meio de uma linha da esquerda); sem ele, o que sobra
 * se parte onde há um vão maior que o de uma linha (dois corpos e meio).
 */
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

/** A página sem a marca d'água e sem o cabeçalho e o rodapé: o que o perfil e a detecção das figuras leem. */
export function cleanPage(page: PageModel): PageModel {
  const lines = page.lines
    .flatMap(withoutWatermark)
    .filter((line) => line.y0 >= TOP_FURNITURE && line.y0 <= BOTTOM_FURNITURE);
  return { ...page, lines };
}

/* ------------------------------------------------------------------------------------------------
 * Títulos e números
 * ---------------------------------------------------------------------------------------------- */

type Heading =
  | { readonly type: "chapter"; readonly chapter: string }
  | { readonly type: "group"; readonly chapter: string; readonly group: string; readonly title: string };

/** O título de capítulo, seção, revisão ou "problem solving": negrito e corpo grande. */
function headingOf(line: TextLine): Heading | null {
  const first = line.spans[0];
  if (!first || !first.bold || first.size < 12 || LEADERS.test(line.text)) return null;
  const text = fold(line);
  const chapter = CHAPTER_HEAD.exec(text.replace(/\s+/g, ""));
  if (chapter) return { type: "chapter", chapter: chapter[1]! };
  const section = SECTION_HEAD.exec(text);
  if (section) return { type: "group", chapter: section[1]!, group: `${section[1]}.${section[2]}`, title: text };
  const review = REVIEW_HEAD.exec(text);
  if (review) return { type: "group", chapter: review[1]!, group: `${review[1]}.R`, title: text };
  const problems = PROBLEMS_HEAD.exec(text);
  if (problems) return { type: "group", chapter: problems[1]!, group: `${problems[1]}.SP`, title: text };
  return null;
}

/** O número do exercício: o primeiro trecho da linha, em negrito, só dígitos e o ponto. */
export function numberOf(line: TextLine): number | null {
  const first = line.spans[0];
  if (!first || !first.bold || first.size > 12) return null;
  const match = NUMBER_SPAN.exec(first.text.trim());
  return match ? Number.parseInt(match[1]!, 10) : null;
}

/** Os divisores de coluna de uma página: onde começam os números e os títulos, e o que a detecção achou. */
const CLUSTER = 12;
function dividers(lines: readonly TextLine[]): readonly number[] {
  const starts = lines
    .filter((line) => numberOf(line) !== null || headingOf(line) !== null)
    .map((line) => line.x0)
    .sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of starts) {
    const group = groups.at(-1);
    if (group && x - group[group.length - 1]! <= CLUSTER) group.push(x);
    else groups.push([x]);
  }
  const all = groups.map((group) => group[0]! - 3).slice(1);
  for (const column of detectColumns(lines).slice(1)) {
    if (!all.some((x) => Math.abs(x - column.x0) < 20)) all.push(column.x0);
  }
  return all.sort((a, b) => a - b);
}

/* ------------------------------------------------------------------------------------------------
 * O item
 * ---------------------------------------------------------------------------------------------- */

/** Até onde acima do número a conta que ele abre ainda é dele (a camada a dá uns pontos acima). */
const NUMBER_LEAD = 6;

interface RawItem {
  readonly group: string;
  readonly chapter: string;
  readonly number: number;
  readonly lines: DocLine[];
  readonly start: Position;
  readonly continuity: number;
}

/**
 * Põe a conta da primeira linha **depois** do número que a abre: a camada de texto a dá um ou dois
 * pontos acima do número, e na ordem de leitura ela cairia na resolução anterior.
 */
function numberFirst(lines: readonly DocLine[]): DocLine[] {
  const out = [...lines];
  for (let i = 1; i < out.length; i++) {
    const line = out[i]!;
    if (numberOf(line) === null) continue;
    let j = i;
    while (
      j > 0 &&
      out[j - 1]!.slot === line.slot &&
      numberOf(out[j - 1]!) === null &&
      headingOf(out[j - 1]!) === null &&
      out[j - 1]!.y0 >= line.y0 - NUMBER_LEAD &&
      out[j - 1]!.x0 >= line.x1 - 1
    ) {
      j--;
    }
    if (j < i) {
      const moved = out.splice(j, i - j);
      out.splice(j + 1, 0, ...moved);
    }
  }
  return out;
}

/** Uma faixa de texto: as linhas que se sobrepõem na vertical, na ordem do x. */
function rowsOf(lines: readonly DocLine[]): { text: string; x0: number; y0: number; y1: number; slot: number }[] {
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
  return rows.map((row) => {
    const members = [...row.members].sort((a, b) => a.x0 - b.x0);
    return {
      text: members.map((member) => member.text.trim()).join(" ").replace(/\s+/g, " ").trim(),
      x0: Math.min(...members.map((member) => member.x0)),
      y0: row.y0,
      y1: row.y1,
      slot: row.slot,
    };
  });
}

/** Um desenho ou imagem na região: gráfico, tabela desenhada, fração — a camada de texto não os lê. */
const hasGraphic = (segment: Segment, doc: ReturnType<typeof assembleDocument>): boolean =>
  doc.graphics.some(
    (graphic) =>
      graphic.pageNumber === segment.pageNumber &&
      (graphic.y0 + graphic.y1) / 2 >= segment.rect.y0 - 1 &&
      (graphic.y0 + graphic.y1) / 2 <= segment.rect.y1 + 1 &&
      (graphic.x0 + graphic.x1) / 2 >= segment.rect.x0 &&
      (graphic.x0 + graphic.x1) / 2 <= segment.rect.x1,
  );

/** O corpo da prosa do livro (Times 9 pt): o expoente e o índice são menores, e a visão os lê. */
const BODY_SIZE = 9;

/** O texto da camada tem símbolo que ela não leu: o controle da `Symbol`, ou o marcador do decodificador. */
const unreadable = (text: string): boolean => /[\u0000-\u0008\u000e-\u001f]/.test(text);

function buildItems(source: readonly PageModel[]): readonly DraftItem[] {
  const pages = source.map(cleanPage);
  const doc = assembleDocument(pages, {
    protect: (line) => numberOf(line) !== null || headingOf(line) !== null,
    pageDividers: (lines) => dividers(lines),
  });
  const ordered = numberFirst(doc.lines);
  // A margem esquerda de cada coluna: o x do número de exercício mais à esquerda dela.
  const margins = new Map<number, number>();
  for (const line of doc.lines) {
    if (numberOf(line) !== null) margins.set(line.slot, Math.min(margins.get(line.slot) ?? Infinity, line.spans[0]!.x0));
  }

  // 1. Cada linha é do item aberto, ou de um título (que o fecha).
  //
  // O título vale daí para baixo, mas a página mistura: com o título de uma seção no pé da coluna da
  // esquerda, a coluna da direita, acima dele, ainda é da seção anterior (os últimos exercícios dela),
  // e só abaixo dele vem a seção nova em duas colunas. O dono de uma linha é o último título que não
  // está **abaixo** dela numa coluna vizinha da mesma página.
  interface Seen {
    readonly group: string | null;
    readonly chapter: string;
    readonly pageNumber: number;
    readonly slot: number;
    readonly y: number;
  }
  const seen: Seen[] = [];
  const governing = (line: DocLine): Seen | null => {
    for (let i = seen.length - 1; i >= 0; i--) {
      const heading = seen[i]!;
      const above = heading.pageNumber === line.pageNumber && heading.slot !== line.slot && line.y0 < heading.y - 4;
      if (!above) return heading;
    }
    return null;
  };

  const raws: RawItem[] = [];
  const events: Position[] = [];
  const lastIn = new Map<string, number>();
  let current: RawItem | null = null;
  for (const line of ordered) {
    const heading = headingOf(line);
    if (heading !== null) {
      current = null;
      events.push(positionOf(line));
      seen.push({
        group: heading.type === "group" ? heading.group : null,
        chapter: heading.chapter,
        pageNumber: line.pageNumber,
        slot: line.slot,
        y: line.y0,
      });
      continue;
    }

    const owner = governing(line);
    if (owner === null || owner.group === null) continue;
    const number = numberOf(line);
    // O número fica na margem da coluna; "2." dentro do texto, mais à direita, não abre nada.
    const atMargin = number !== null && line.spans[0]!.x0 <= (margins.get(line.slot) ?? Infinity) + 14;
    if (number !== null && atMargin) {
      const before = lastIn.get(owner.group) ?? 0;
      current = {
        group: owner.group,
        chapter: owner.chapter,
        number,
        lines: [line],
        start: { slot: line.slot, y: Math.min(line.y0, ...lead(ordered, line)) },
        continuity: number === before + 1 ? 0.95 : 0.6,
      };
      raws.push(current);
      events.push(current.start);
      lastIn.set(owner.group, number);
      continue;
    }
    if (current && current.group === owner.group) current.lines.push(line);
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
    // Uma linha só, colada na seguinte, não abre faixa: o recorte é o da própria linha.
    const segments = between.length > 0 ? between : segmentsOfLines(doc, raw.lines, bySlot);
    const rows = rowsOf(raw.lines);

    // O texto: sem o número, as linhas coladas em prosa, a letra de cada parte numa linha.
    const paragraphs: string[] = [];
    rows.forEach((row, index) => {
      const piece = (index === 0 ? row.text.replace(LABEL, "") : row.text).trim();
      if (piece === "") return;
      if (paragraphs.length === 0 || LETTER_ROW.test(piece)) paragraphs.push(piece);
      else paragraphs[paragraphs.length - 1] += ` ${piece}`;
    });
    const text = paragraphs.join("\n");

    const small = raw.lines.some((line) => line.spans.some((span) => span.size < BODY_SIZE * 0.85 && /[0-9A-Za-z]/.test(span.text)));
    const symbolFont = raw.lines.some((line) => line.spans.some((span) => /symbol/i.test(span.fontName)));
    const picture = segments.some((segment) => hasGraphic(segment, doc));
    const garbled = unreadable(text);
    const needsMath = picture || garbled || symbolFont || small;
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

    const baseKey = `RESOLUTION:${raw.group}:${raw.number}`;
    let key = baseKey;
    for (let n = 2; used.has(key); n++) key = `${baseKey}#${n}`;
    used.add(key);

    items.push({
      key,
      parentKey: null,
      kind: "RESOLUTION",
      originalLabel: `${raw.number}.`,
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
        `${labelOf(raw.group)}, exercício ${raw.number}`,
        ...(needsMath
          ? [picture ? "a solução tem gráfico ou desenho" : symbolFont || garbled ? "a camada de texto perdeu os símbolos" : "a solução tem expoente ou índice"]
          : ["solução em prosa, lida da camada de texto"]),
      ],
      metadata: { resolutionGroup: raw.group, chapter: raw.chapter },
      lines: raw.lines,
    });
  }
  return items;
}

/** O y das linhas que ficam acima do número e que a ordem de leitura trouxe para depois dele. */
function lead(ordered: readonly DocLine[], number: DocLine): number[] {
  return ordered
    .filter((line) => line.slot === number.slot && line !== number && line.y0 >= number.y0 - NUMBER_LEAD && line.y0 < number.y0 && line.x0 >= number.x1 - 1)
    .map((line) => line.y0);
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

/** O nome do grupo para a evidência: "seção 2.4", "revisão do capítulo 2", "problemas do capítulo 2". */
function labelOf(group: string): string {
  if (group.endsWith(".R")) return `revisão do capítulo ${group.slice(0, -2)}`;
  if (group.endsWith(".SP")) return `problemas do capítulo ${group.slice(0, -3)}`;
  return `seção ${group}`;
}

/**
 * O decodificador do gancho `decodeSpanText`: o controle que a `Symbol` entrega no lugar de "=", "−",
 * "(" vira o marcador de ilegível — que liga `needsMath` e manda o trecho à visão. Fonte que não é a
 * `Symbol` segue o caminho de sempre.
 */
function decodeSymbol(fontName: string, text: string): string | null {
  if (!/symbol/i.test(fontName)) return null;
  return text.replace(/[\u0000-\u001f]/g, UNREADABLE_SYMBOL);
}

export const bookLarsonSolucionarioV1: CaptureProfile = {
  id: "book-larson-solucionario-v1",
  version: 1,
  label: "Solucionario do Cálculo de Larson (10ª ed.)",
  documentKind: "BOOK",
  description:
    "O Solucionario do Cálculo de Larson e Edwards, 10ª ed. (Tomos I e II): o livro de resoluções dos exercícios das seções, das revisões e dos problemas de cada capítulo. Cada resolução leva o grupo (seção \"2.4\", revisão \"2.R\", problemas \"2.SP\") e o número do exercício; a aprovação escreve a solução na questão de mesmo número do grupo do Tomo.",
  kinds: ["RESOLUTION"],
  singleColumn: false,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },
  decodeSpanText: decodeSymbol,

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let titulos = 0;
    let numeros = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = fold(line);
        if (line.y0 < TOP_FURNITURE && /^(Section [P\d]+\.\d+ .+|Review Exercises for Chapter [P\d]+|Problem Solving for Chapter [P\d]+|\d+ Chapter [P\d]+ .+)\s?\d*$/.test(text)) cabecalhos++;
        if (headingOf(line) !== null) titulos++;
        if (numberOf(line) !== null) numeros++;
      }
    }
    const sinais = Math.min(cabecalhos, paginas) * 2 + Math.min(titulos, paginas) + Math.min(numeros, paginas * 4) / 4;
    return {
      score: Math.min(1, sinais / (paginas * 3)),
      evidence: `${cabecalhos} páginas com o cabeçalho do Solucionario, ${titulos} títulos de seção ou capítulo e ${numeros} números de exercício em negrito em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o Solucionario do Cálculo de Larson: uma lista de resoluções, cada uma com o número do exercício, agrupadas por seção.",
    ),
};
