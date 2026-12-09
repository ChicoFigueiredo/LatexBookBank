import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, regroupCells, splitBands, splitItemMarkers, type AlglinSpec } from "./alglin-layout";

/**
 * `book-lay-alglin-v1` — *Linear Algebra and Its Applications* (Lay, Lay e McDonald, 5ª ed., Pearson), 576 páginas, PDF digital
 * (Georgia, ITC Franklin Gothic, Times e as fontes de matemática `MT2*`). O layout comum está em `alglin-layout.ts`.
 *
 *     N Título (Georgia 25 pt)       abertura do capítulo; o título segue na linha de baixo
 *     1.1 TÍTULO EM CAIXA ALTA       seção, Franklin de 16 pt
 *     EXAMPLE n texto                exemplo (Franklin de 11 pt), numerado dentro da seção
 *     1.1 EXERCISES                  lista da seção (Franklin de 16 pt), em duas colunas de Times de 9 pt; o item é "5." em negrito
 *     PRACTICE PROBLEMS              lista curta com solução logo depois ("N.MP")
 *     CHAPTER N SUPPLEMENTARY EXERCISES  lista de fim de capítulo ("N.S")
 *
 * A chave da questão é o código da lista mais o número: `QUESTION:1.1:5`. Em inglês as subquestões são "a." e "b." (`letterDotToParen`).
 * A fonte `MT2*` quebra a matriz em linhas soltas: a visão lê o recorte do item. As respostas dos ímpares (pp. 526–563) são outra
 * varredura (`book-lay-alglin-respostas-v1`, ADR 0017). Fora do escopo: a abertura, os apêndices, o glossário e o índice.
 */

const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const GROUP = /^(\d{1,2}\.\d{1,2})\s+EXERCISES$/;
const SUPPLEMENTARY = /^CHAPTER\s+(\d{1,2})\s+SUPPLEMENTARY EXERCISES$/;
const PRACTICE = /^PRACTICE PROBLEMS$/;
const SOLUTIONS = /^SOLUTIONS TO PRACTICE PROBLEMS$/;
const EXAMPLE = /^EXAMPLE\s+(\d{1,2})\b\s*(.*)$/;
const QUESTION = /^(\d{1,3})\.(?:\s+(\S.*)|\s*)$/;
const INSTRUCTION = /\bExercises?\s+\d{1,3}/;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/^[\s-▶]+/, "").trim();
const isFranklin = (line: TextLine): boolean => /Franklin/i.test(line.fontName);
/** "EXAMPLE n" abre a linha em Franklin de 11 pt, e o texto do exemplo segue na mesma linha em Times: a fonte da linha é a do primeiro trecho. */
const startsExample = (line: TextLine): boolean => {
  const first = line.spans[0];
  return first !== undefined && /Franklin/i.test(first.fontName) && first.size >= 10.5 && first.size <= 11.5 && EXAMPLE.test(textOf(line));
};

/** O primeiro trecho é o número do item ("5."), em negrito ou na fonte de matemática, em 9 pt. */
const startsItem = (line: TextLine): boolean => {
  const first = line.spans[0];
  return first !== undefined && first.size >= 8.5 && first.size <= 9.6 && /^\d{1,3}\.(?:\s|$)/.test(first.text);
};
const isInstruction = (line: TextLine): boolean => line.size >= 8.5 && line.size <= 9.6 && !startsItem(line) && /Times/i.test(line.fontName) && INSTRUCTION.test(textOf(line)) && /^(?:In|Solve|Consider|For|Use|Find|Determine|Mark|Let|Write|Compute|Exercises)\b/.test(textOf(line));

const isOpener = (page: PageModel): boolean => page.lines.some((line) => /Georgia/i.test(line.fontName) && line.size >= 24 && line.x0 < 60 && /^\d{1,2}\s+\S/.test(textOf(line)));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find(isOpener);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: "Abertura do livro", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const header = (page: PageModel, pattern: RegExp): boolean => page.lines.some((line) => line.y0 < 70 && line.size <= 10 && pattern.test(textOf(line).replace(/^A?\d+\s+|\s+A?\d+$/g, "")));
  const appendix = sorted.find((page) => after(page) && header(page, /^APPENDIX\s+A\b/));
  const answers = sorted.find((page) => after(page) && header(page, /^Answers to Odd-Numbered Exercises$/));
  const index = sorted.find((page) => after(page) && answers !== undefined && page.pageNumber > answers.pageNumber && header(page, /^Index$/));
  if (appendix) zones.push({ label: "Apêndices e glossário", from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: "Respostas dos exercícios ímpares", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (index) zones.push({ label: "Índice remissivo", from: index.pageNumber, skip: true });
  return zones;
}

const seenNumbers = new WeakMap<object, Set<number>>();

/** A lista de duas colunas: do título "N.M EXERCISES" (ou do alto) até a última linha de 9 pt; a teoria de 10 pt que vem depois fica fora. */
function listBand(page: PageModel): { top: number; bottom: number } | null {
  const numbered = page.lines.filter((line) => line.y0 > 55 && startsItem(line));
  if (numbered.length < 3) return null;
  const heading = page.lines.find((line) => isFranklin(line) && line.size >= 15 && (GROUP.test(textOf(line)) || SUPPLEMENTARY.test(textOf(line))));
  const body = page.lines.filter((line) => line.y0 > 55 && line.y1 < page.height - 40 && line.size >= 7.5 && line.size <= 9.6);
  const lastBody = Math.max(...body.map((line) => line.y1));
  // O que vem depois da lista (a teoria da seção seguinte) começa com um título de Franklin de 16 pt: a faixa acaba antes dele.
  const next = page.lines.filter((line) => isFranklin(line) && line.size >= 15 && line !== heading && (heading === undefined || line.y0 > heading.y0)).map((line) => line.y0);
  return { top: heading !== undefined ? heading.y0 - 1 : 55, bottom: Math.min(lastBody + 1, ...next.map((y) => y - 1)) };
}

function groupMatch(code: string, title: string, evidence: string): AnchorMatch {
  return { kind: "EXERCISE_GROUP", label: code, number: code, title, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [evidence] };
}

function questionMatch(context: WalkContext, n: number, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const top = seen.size === 0 ? 0 : Math.max(...seen);
  if (seen.has(n) || n < 1 || (seen.size === 0 ? n !== 1 : n > top + 4 || n < top - 4)) return null;
  seen.add(n);
  return { kind: "QUESTION", label: `${n}.`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, continuity: n === top + 1 ? 0.95 : 0.8, layout: 0.9 }, evidence: [evidence] };
}

const sectionNumber = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (/Georgia/i.test(line.fontName) && line.size >= 24 && line.x0 < 60) {
    const chapter = /^(\d{1,2})\s+(\S.*)$/.exec(text);
    if (chapter) {
      const parts = [chapter[2]!];
      let lines = 1;
      for (let offset = 1; offset <= 2; offset++) {
        const next = context.peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || next.size < 24 || !/Georgia/i.test(next.fontName)) break;
        parts.push(textOf(next));
        lines++;
      }
      return { kind: "CHAPTER", label: `Chapter ${chapter[1]}`, number: chapter[1]!, title: parts.join(" ").replace(/\s+/g, " "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.95 }, evidence: ["abertura do capítulo em Georgia de 25 pt"] };
    }
  }

  if (isFranklin(line) && line.size >= 15 && line.size <= 17) {
    const group = GROUP.exec(text);
    if (group) return groupMatch(group[1]!, `Exercises ${group[1]}`, 'lista "N.M EXERCISES"');
    const supplementary = SUPPLEMENTARY.exec(text);
    if (supplementary) return { ...groupMatch(`${supplementary[1]}.S`, "Supplementary Exercises", 'lista "SUPPLEMENTARY EXERCISES" do capítulo'), closes: ["EXERCISE_GROUP", "QUESTION", "SECTION"] };
    const section = SECTION.exec(text);
    if (section && open.includes("CHAPTER")) {
      const parts = [section[2]!];
      let lines = 1;
      const next = context.peek(1);
      if (next && next.pageNumber === line.pageNumber && isFranklin(next) && next.size >= 15 && next.size <= 17 && !SECTION.test(textOf(next)) && next.y0 - line.y0 < 24) {
        parts.push(textOf(next));
        lines++;
      }
      return { kind: "SECTION", label: section[1]!, number: section[1]!, title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ['seção "N.M" em Franklin de 16 pt'] };
    }
  }

  if (isFranklin(line) && line.size >= 9.5 && line.size <= 10.6) {
    if (PRACTICE.test(text)) {
      const section = sectionNumber(context);
      return { ...groupMatch(`${section}P`, "Practice Problems", 'lista "PRACTICE PROBLEMS" da seção'), closes: ["EXERCISE_GROUP", "QUESTION"] };
    }
    if (SOLUTIONS.test(text)) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["soluções dos problemas práticos, fora do escopo"], metadata: { dropped: 1 }, closes: ["EXERCISE_GROUP", "QUESTION", "EXAMPLE"] };
    }
  }

  const example = EXAMPLE.exec(text);
  if (example && startsExample(line)) {
    const section = sectionNumber(context);
    return { kind: "EXAMPLE", label: `Example ${example[1]}`, number: `${section}.${example[1]}`, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "EXAMPLE n" em Franklin'], closes: ["QUESTION", "EXERCISE_GROUP"] };
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (group !== undefined && isInstruction(line)) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de exercícios"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
  }
  if (group !== undefined && startsItem(line)) {
    const number = QUESTION.exec(text) ?? /^(\d{1,3})\./.exec(text);
    if (number) return questionMatch(context, Number.parseInt(number[1]!, 10), 'item numerado "N." na margem da coluna');
  }

  // O texto corrido da seção: Times de 10 pt a partir de x = 174; um parágrafo novo abre depois de um vão ou com recuo.
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && !open.includes("EXAMPLE") && line.size >= 9.8 && line.size <= 10.4 && /Times/i.test(line.fontName) && line.x0 >= 165) {
    const previous = context.doc.lines[line.order - 1];
    const samePage = previous !== undefined && previous.pageNumber === line.pageNumber;
    const starts = !samePage || line.y0 - previous.y0 > 17 || (previous.x0 < line.x0 - 8 && line.x0 - previous.x0 < 22);
    if (starts && /^[\p{Lu}\d(“"]/u.test(text) && text.length >= 12) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["recuo ou vão antes da linha: abre um parágrafo de teoria"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE", "EXAMPLE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

const spec: AlglinSpec = {
  id: "book-lay-alglin-v1",
  version: 1,
  label: "Lay — Linear Algebra and Its Applications",
  description:
    'Linear Algebra and Its Applications (Lay, Pearson), PDF digital em inglês: capítulos em Georgia de 25 pt, seções "N.M TÍTULO" e listas "N.M EXERCISES" em Franklin, exemplos "EXAMPLE n". A fonte MT2 quebra a matriz em linhas soltas: a visão lê o recorte do item.',
  prompts: { item: "alglin-tx-item-en", teoria: "alglin-tx-texto-en", exemplo: "alglin-tx-exemplo-en" },
  bookPrompt: 'The document is Lay\'s Linear Algebra and Its Applications: chapter (CHAPTER), section "N.M" (SECTION), example (EXAMPLE), list "N.M EXERCISES" (EXERCISE_GROUP) and exercise "N." (QUESTION).',
  extend: { topMargin: 50, bottomMargin: 35 },
  contains: CONTAINS,
  singleColumn: false,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (/Georgia/i.test(line.fontName) && line.size >= 24 && /^\d{1,2}\s+\S/.test(text)) aberturas++;
        else if (isFranklin(line) && line.size >= 15 && SECTION.test(text)) secoes++;
        if (isFranklin(line) && GROUP.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (aberturas * 3 + secoes * 2 + listas * 3) / (paginas * 1.5)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${listas} listas "N.M EXERCISES" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    const text = textOf(line);
    if (startsItem(line) && /^\d{1,3}\.$/.test(text)) return true;
    return isFranklin(line) && (GROUP.test(text) || SUPPLEMENTARY.test(text) || PRACTICE.test(text) || SOLUTIONS.test(text) || (line.size >= 15 && SECTION.test(text)) || startsExample(line));
  },
  zones: zonesOf,
  prepare: (pages) =>
    splitBands(pages, listBand).map((page) =>
      listBand(page) === null
        ? page
        : splitItemMarkers(page, {
            isMarker: (span) => span.size >= 8.5 && span.size <= 9.6 && /^\d{1,3}\.$/.test(span.text.trim()),
            minGap: 3,
          }),
    ),
  tidy: (drafts, pages) =>
    regroupCells(
      drafts.filter((draft) => draft.metadata["dropped"] !== 1),
      pages,
      { isBoundary: (line) => isInstruction(line) || (isFranklin(line) && line.size >= 9.5), bottomMargin: 38 },
    ),
};

export const bookLayAlglinV1 = alglinProfile(spec);
