import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, regroupCells, splitBands, splitItemMarkers, type AlglinSpec } from "./alglin-layout";

/**
 * `book-poole-alglin-v1` — *Álgebra Linear: Uma Introdução Moderna* (Poole, 4ª ed., Cengage), 722 páginas, PDF digital (InDesign;
 * Minion, Impact e Helvetica Neue). O layout comum está em `alglin-layout.ts`; aqui fica só o que é do livro.
 *
 *     N + título em 48 pt        abertura do capítulo (o algarismo em 105 pt, o título em 48 pt, em 1 a 3 linhas)
 *     1.1  (Impact 19) + título  seção (as seções "N.0 Introdução" não têm lista e entram como teoria do capítulo)
 *     Exemplo 1.34               exemplo (Impact 13), numerado pelo capítulo e pela ordem
 *     Exercícios 1.4             lista da seção (Impact 17), em duas colunas de Minion 10,5; o item é "16. texto"
 *     Questões de Revisão        lista de fim de capítulo (código "N.RE")
 *
 * **A chave** da questão é o código da lista mais o número: `QUESTION:1.4:16`. As instruções de faixa ("Nos exercícios 7 e 8, …")
 * ficam em itálico e valem para os itens seguintes.
 *
 * A fonte de símbolos do PDF troca "=" por "5" e "+" por "1", e as matrizes saem em pedaços; a visão lê o recorte do item.
 * As respostas dos ímpares (pp. 682–715) são outra varredura (`book-poole-alglin-respostas-v1`, ADR 0017).
 */

const CHAPTER_TITLE_SIZE = 48;
const SECTION_NUMBER = /^(\d{1,2}\.\d{1,2})$/;
const GROUP = /^Exerc[ií]cios\s+(\d{1,2}\.\d{1,2})$/;
const REVIEW = /^Quest[õo]es de Revis[ãa]o$/;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,3})$/;
/** O número do item pode vir depois do resto de uma matriz do item anterior ("2d 2. P 5 …"): até quatro símbolos antes dele. */
const QUESTION = /^(?:\S{1,4}\s+)?(\d{1,3})\.(?:\s+(\S.*)|\s*)$/;
const INSTRUCTION = /^Nos exerc[ií]cios\s+(?:de\s+)?\d/i;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/^[\s-▶]+/, "").trim();
const isImpact = (line: TextLine): boolean => /Impact/i.test(line.fontName);
const isMinion = (line: TextLine): boolean => /Minion/i.test(line.fontName);
const isItem = (line: TextLine): boolean => isMinion(line) && line.size >= 10 && line.size <= 10.7;
/** A linha abre com o número do item: o primeiro trecho é "N." em Minion de 10,5 (a média da linha sobe quando a matriz traz fonte de símbolos). */
const startsItem = (line: TextLine): boolean => {
  const first = line.spans[0];
  return first !== undefined && /Minion/i.test(first.fontName) && first.size >= 10 && first.size <= 10.7 && !first.italic;
};

const isOpener = (page: PageModel): boolean => page.lines.some((line) => line.size >= 100 && /^\d{1,2}$/.test(textOf(line)));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find(isOpener);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: "Abertura do livro", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const big = (page: PageModel, pattern: RegExp, size: number): boolean => page.lines.some((line) => line.size >= size && pattern.test(textOf(line)));
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const appendix = sorted.find((page) => after(page) && big(page, /^Ap[êe]ndice\s+A$/, 40));
  const answers = sorted.find((page) => after(page) && big(page, /^Respostas a Exerc[ií]cios$/, 28));
  const index = sorted.find((page) => after(page) && big(page, /^[ÍI]ndice Remissivo$/, 28));
  if (appendix) zones.push({ label: "Apêndices", from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: "Respostas dos exercícios ímpares", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (index) zones.push({ label: "Índice remissivo", from: index.pageNumber, skip: true });
  return zones;
}

const lastCode = new WeakMap<object, string>();
const seenNumbers = new WeakMap<object, Set<number>>();

/** A lista de duas colunas: do título "Exercícios N.M" (ou do alto) até o último item; a página precisa de três números de item na margem das colunas. */
function listBand(page: PageModel): { top: number; bottom: number } | null {
  const body = page.lines.filter((line) => line.y0 > 60 && startsItem(line) && (line.x0 <= 60 || (line.x0 >= 296 && line.x0 <= 322)));
  const numbered = body.filter((line) => /^\d{1,3}\.(?:\s|$)/.test(textOf(line)));
  if (numbered.length < 3) return null;
  const heading = page.lines.find((line) => isImpact(line) && line.size >= 11 && line.size <= 18 && (GROUP.test(textOf(line)) || REVIEW.test(textOf(line))));
  const all = page.lines.filter((line) => line.y0 > 60 && line.y1 < page.height - 50 && (isMinion(line) || /WWDOC|Math|Times/i.test(line.fontName)));
  return { top: heading !== undefined ? heading.y0 - 1 : 60, bottom: Math.max(...(all.length > 0 ? all : body).map((line) => line.y1)) + 1 };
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

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (line.size >= 100 && /^\d{1,2}$/.test(text)) {
    // O algarismo fica numa coluna e o título (48 pt) em outra: o título é procurado adiante na página, sem consumir as linhas.
    const parts: string[] = [];
    const lines = 1;
    for (let offset = 1; offset <= 14; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber) break;
      if (Math.abs(next.size - CHAPTER_TITLE_SIZE) <= 2) parts.push(textOf(next));
    }
    return { kind: "CHAPTER", label: `Capítulo ${text}`, number: text, title: parts.join(" ").replace(/\s+/g, " "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.95 }, evidence: ["abertura do capítulo: algarismo em 105 pt e título em 48 pt"] };
  }

  if (isImpact(line) && line.size >= 18 && line.size <= 20 && SECTION_NUMBER.test(text) && open.includes("CHAPTER")) {
    const next = context.peek(1);
    const title = next && next.pageNumber === line.pageNumber && isImpact(next) && next.size >= 16 && next.size <= 18 ? textOf(next) : "";
    return { kind: "SECTION", label: text, number: text, title, extent: "heading", lines: title === "" ? 1 : 2, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ['seção "N.M" em Impact de 19 pt'] };
  }

  if (isImpact(line) && line.size >= 11 && line.size <= 18) {
    const group = GROUP.exec(text);
    if (group) {
      lastCode.set(context.doc, group[1]!);
      return groupMatch(group[1]!, `Exercícios ${group[1]}`, 'lista "Exercícios N.M"');
    }
    if (REVIEW.test(text) && open.includes("CHAPTER")) {
      const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";
      return { ...groupMatch(`${chapter}.RE`, "Questões de Revisão", 'lista "Questões de Revisão" do capítulo'), closes: ["EXERCISE_GROUP", "QUESTION", "SECTION"] };
    }
  }

  if (isImpact(line) && line.size >= 12 && line.size <= 14 && EXAMPLE.test(text)) {
    const number = EXAMPLE.exec(text)![1]!;
    return { kind: "EXAMPLE", label: `Exemplo ${number}`, number, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "Exemplo N.M" em Impact'], closes: ["QUESTION", "EXERCISE_GROUP"] };
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (group !== undefined && isMinion(line) && line.italic && INSTRUCTION.test(text) && line.size >= 10 && line.size <= 10.7) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de exercícios"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
  }
  if (group !== undefined && startsItem(line)) {
    const question = QUESTION.exec(text);
    if (question) return questionMatch(context, Number.parseInt(question[1]!, 10), 'item numerado "N." na margem da coluna');
  }

  // O texto corrido do corpo (x ≥ 200, Minion de 10,5): um parágrafo novo abre com recuo ou depois de um vão.
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && !open.includes("EXAMPLE") && isItem(line) && line.x0 >= 200) {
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
  id: "book-poole-alglin-v1",
  version: 1,
  label: "Poole — Álgebra Linear: Uma Introdução Moderna",
  description:
    'Álgebra Linear: Uma Introdução Moderna (Poole, Cengage), PDF digital: capítulos com o algarismo em 105 pt, seções "N.M" em Impact, exemplos "Exemplo N.M" e listas "Exercícios N.M" em duas colunas. A fonte de símbolos troca "=" por "5": a visão lê o recorte do item.',
  prompts: { item: "alglin-tx-item", teoria: "alglin-tx-texto", exemplo: "alglin-tx-exemplo" },
  bookPrompt: 'O documento é o Álgebra Linear de Poole: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo (EXAMPLE), lista "Exercícios N.M" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  extend: { topMargin: 56, bottomMargin: 40 },
  contains: CONTAINS,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (line.size >= 100 && /^\d{1,2}$/.test(text)) aberturas++;
        else if (isImpact(line) && SECTION_NUMBER.test(text) && line.size >= 18) secoes++;
        else if (isImpact(line) && GROUP.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (aberturas * 3 + secoes * 2 + listas * 3) / (paginas * 1.5)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${listas} listas "Exercícios N.M" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    const text = textOf(line);
    if (startsItem(line) && /^\d{1,3}\.$/.test(text)) return true;
    // O título do capítulo (48 pt) é a única linha dele na página: sem isto a mobília o leva embora.
    if (Math.abs(line.size - CHAPTER_TITLE_SIZE) <= 2 && !/^\d{1,2}$/.test(text)) return true;
    return (line.size >= 100 && /^\d{1,2}$/.test(text)) || (isImpact(line) && (GROUP.test(text) || REVIEW.test(text) || EXAMPLE.test(text) || (line.size >= 18 && SECTION_NUMBER.test(text))));
  },
  zones: zonesOf,
  // A lista tem até três itens por fileira: cada número abre a sua linha, e os pedaços de matriz voltam ao item por geometria (`tidy`).
  prepare: (pages) =>
    splitBands(pages, listBand).map((page) =>
      listBand(page) === null
        ? page
        : splitItemMarkers(page, {
            isMarker: (span) => /^\d{1,3}\.$/.test(span.text) && /Minion/i.test(span.fontName) && span.size >= 10 && span.size <= 10.7,
            drop: (span) => /Tekton/i.test(span.fontName),
            minGap: 3,
          }),
    ),
  tidy: (drafts, pages) => regroupCells(drafts, pages, { isBoundary: (line) => (isMinion(line) && line.italic && INSTRUCTION.test(textOf(line))) || (isImpact(line) && line.size >= 11), bottomMargin: 50 }),
};

export const bookPooleAlglinV1 = alglinProfile(spec);
