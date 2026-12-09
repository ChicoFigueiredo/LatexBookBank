import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, lineOf, splitBands, splitItemMarkers, type AlglinSpec } from "./alglin-layout";

/**
 * `book-edo-nagle-v1` — *Equações Diferenciais*, de R. Kent Nagle, Edward B. Saff e Arthur D. Snider (Pearson, 8ª ed. americana, edição
 * brasileira), 583 páginas de 583×781 pt, PDF digital de InDesign (Times New Roman na prosa, Futura nos títulos). O layout comum está
 * em `alglin-layout.ts`; aqui fica só o que é do livro.
 *
 *     N (57,6 pt) + título 32,4 pt    abertura do capítulo (Futura Condensed; o título em 1 a 3 linhas)
 *     N.M Título                      seção, Futura-Book de 18 pt
 *     Futura 15 pt                    subtítulo dentro da seção (sem número)
 *     Exemplo N                       exemplo (negrito de 10 pt, numerado dentro da seção); "Solução" abre a resolução; "♦" fecha
 *     Definição/Teorema/Lema N.       caixa na margem (negrito de 8 pt): teoria
 *     Exercícios                      lista da seção (Futura 15 pt), em duas colunas de 9 pt; o item é "N." em negrito
 *     Problemas de revisão            lista de fim de capítulo (código "N.RE")
 *     Exercícios de dissertação técnica   lista de fim de capítulo (código "N.DT")
 *     Resumo do capítulo              texto de fim de capítulo (seção "N.R")
 *
 * **A chave** da questão é o código da lista mais o número: `QUESTION:1.2:13`. As instruções de faixa ("Nos problemas 1–12, …")
 * valem para os itens seguintes e são itens à parte. As respostas dos ímpares (PDF págs. 556–581) são outra varredura
 * (`book-edo-nagle-respostas-v1`, ADR 0017).
 *
 * A camada de texto perde o "=" e os sinais da conta (fontes Times-Italic, Times-Roman, Symbol, WWDOC), e as potências saem em corpo de
 * 7 pt: o item com fonte de matemática ou com expoente vai à visão; a prosa pura vem da camada.
 */

const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const EXAMPLE = /^Exemplo\s+(\d{1,3})$/;
const LABELLED = /^(?:Defini[çc][ãa]o|Teorema|Lema|Corol[áa]rio|Proposi[çc][ãa]o)\s+\d{1,3}\./;
const QUESTION = /^(\d{1,3})\.(?:\s+(\S.*)|\s*)$/;
const INSTRUCTION = /^(?:Nos|Para os|Em) [Pp]roblemas\s+\d/;
const GROUP_TITLES = /^(?:Exerc[ií]cios|Problemas de revis[ãa]o|Exerc[ií]cios de disserta[çc][ãa]o t[ée]cnica)$/;
/** A Times de símbolos (itálico, romana, negrito itálico), a WWDOC, a Symbol e a Optr: a conta; a prosa é TimesNewRomanPS. */
const MATH_FONT = /(?:^|\+)(?:Times-(?:Roman|Italic|BoldItalic)|WWDOC\w*|Optr|Symbol|MathematicalPi\w*)$/i;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").replace(/^[\s▶]+/, "").trim();
const isFutura = (line: TextLine): boolean => /Futura/i.test(line.fontName);
const near = (value: number, target: number, tolerance: number): boolean => Math.abs(value - target) <= tolerance;
const BOLD = /(?:BoldMT|Times-Bold)$/;
const isBoldTimes = (line: TextLine): boolean => BOLD.test(line.spans.find((span) => span.text.trim() !== "")?.fontName ?? "");

const isOpenerNumber = (line: TextLine): boolean => line.size >= 55 && /^\d{1,2}$/.test(textOf(line));
const isOpenerTitle = (line: TextLine): boolean => near(line.size, 32.4, 1.5) && /Futura/i.test(line.fontName);
const isSectionLine = (line: TextLine): boolean => isFutura(line) && near(line.size, 18, 0.8) && SECTION.test(textOf(line));
const isGroupTitle = (line: TextLine): boolean => isFutura(line) && near(line.size, 15, 0.7) && GROUP_TITLES.test(textOf(line));
const isSummary = (line: TextLine): boolean => isFutura(line) && line.size >= 15.5 && line.size <= 18.5 && /^Resumo do cap[ií]tulo$/.test(textOf(line));
const isItemNumber = (line: TextLine): boolean => {
  const first = line.spans.find((span) => span.text.trim() !== "");
  return first !== undefined && BOLD.test(first.fontName) && first.size >= 8.4 && first.size <= 9.6 && /^\d{1,3}\.$/.test(first.text.trim());
};

const isMarkerPiece = (span: TextSpan): boolean => BOLD.test(span.fontName) && span.size >= 8.4 && span.size <= 9.6 && /^(?:\d{1,3}|\d{1,3}\.|\.)$/.test(span.text.trim());

/**
 * O número do item sai da camada em pedaços ("1" + "." e, nas listas de fim de capítulo, "1" + "1" + "." + "1" + "2" + "."): junta o que é
 * número em negrito de 9 pt e cola, sem vão, no ponto que o fecha, para o item achar o seu "N.".
 */
export function withWholeMarkers(page: PageModel): PageModel {
  let changed = false;
  const lines = page.lines.map((line): TextLine => {
    const spans: TextSpan[] = [];
    for (let at = 0; at < line.spans.length; at++) {
      const span = line.spans[at]!;
      if (!isMarkerPiece(span)) {
        spans.push(span);
        continue;
      }
      let end = at;
      let text = span.text.trim();
      while (end + 1 < line.spans.length && isMarkerPiece(line.spans[end + 1]!) && line.spans[end + 1]!.x0 - line.spans[end]!.x1 <= 1.5 && !text.endsWith(".")) {
        end++;
        text += line.spans[end]!.text.trim();
      }
      if (end > at && /^\d{1,3}\.$/.test(text)) {
        spans.push({ ...span, text, x1: line.spans[end]!.x1 });
        changed = true;
        at = end;
      } else {
        spans.push(span);
      }
    }
    return spans.length === line.spans.length && !changed ? line : lineOf(line, spans, line.id);
  });
  return changed ? { ...page, lines } : page;
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find((page) => page.lines.some(isOpenerNumber));
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: "Abertura do livro e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const big = (page: PageModel, pattern: RegExp): boolean => page.lines.some((line) => isOpenerTitle(line) && pattern.test(textOf(line)));
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const appendix = sorted.find((page) => after(page) && big(page, /^Ap[êe]ndices$/));
  const answers = sorted.find((page) => after(page) && big(page, /^Respostas dos exerc[ií]cios$/));
  if (appendix) zones.push({ label: "Apêndices", from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: "Respostas dos exercícios de número ímpar", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  return zones;
}

const seenNumbers = new WeakMap<object, Set<number>>();
const sectionNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";
const chapterNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

/**
 * A lista de exercícios de duas colunas: do título "Exercícios" (ou do alto da página) até a última linha de 9 pt antes do próximo título
 * grande. A página precisa de dois números de item na margem de uma das colunas.
 */
function listBand(page: PageModel): { top: number; bottom: number } | null {
  const numbered = page.lines.filter((line) => line.y0 > 60 && isItemNumber(line) && (line.x0 <= 80 || (line.x0 >= 290 && line.x0 <= 340)));
  const heading = page.lines.find((line) => isGroupTitle(line));
  if (numbered.length < (heading !== undefined ? 1 : 3)) return null;
  const top = heading !== undefined ? heading.y0 - 1 : 60;
  // O que vem depois da lista: o título da seção seguinte (18 pt) ou o resumo do capítulo.
  const wall = page.lines.filter((line) => line.y0 > top + 8 && (isSectionLine(line) || isSummary(line) || isOpenerNumber(line))).map((line) => line.y0 - 1);
  const limit = Math.min(page.height - 40, ...wall);
  const body = page.lines.filter((line) => line.y0 > top + 8 && line.y1 <= limit && line.size <= 9.6 && line.size >= 5.5 && !/^[†*]/.test(textOf(line)));
  return { top, bottom: Math.max(...(body.length > 0 ? body : numbered).map((line) => line.y1)) + 1 };
}

function questionMatch(context: WalkContext, n: number, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const top = seen.size === 0 ? 0 : Math.max(...seen);
  if (seen.has(n) || n < 1 || (seen.size === 0 ? n > 2 : n > top + 5 || n < top - 5)) return null;
  seen.add(n);
  return { kind: "QUESTION", label: `${n}.`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, continuity: n === top + 1 ? 0.95 : 0.8, layout: 0.9 }, evidence: [evidence] };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (isOpenerNumber(line)) {
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !isOpenerTitle(next)) break;
      parts.push(textOf(next));
      lines = offset + 1;
    }
    return { kind: "CHAPTER", label: `Capítulo ${text}`, number: text, title: parts.join(" ").replace(/\s+/g, " "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.95 }, evidence: ["abertura do capítulo: algarismo em 57,6 pt e título em 32,4 pt"] };
  }

  if (isSectionLine(line) && open.includes("CHAPTER")) {
    const section = SECTION.exec(text)!;
    const parts = [section[2]!];
    let lines = 1;
    const next = context.peek(1);
    // O título que não coube numa linha continua na seguinte, na mesma fonte e corpo.
    if (next && next.pageNumber === line.pageNumber && isFutura(next) && near(next.size, 18, 0.8) && !SECTION.test(textOf(next)) && next.y0 - line.y0 < 30) {
      parts.push(textOf(next));
      lines++;
    }
    return { kind: "SECTION", label: section[1]!, number: section[1]!, title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ['seção "N.M" em Futura de 18 pt'] };
  }

  if (isSummary(line) && open.includes("CHAPTER")) {
    return { kind: "SECTION", label: "Resumo do capítulo", number: `${chapterNumberOf(context)}.R`, title: "Resumo do capítulo", extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ["resumo do fim do capítulo"], closes: ["EXERCISE_GROUP", "QUESTION", "SUBSECTION", "SECTION"] };
  }

  if (isGroupTitle(line) && open.includes("CHAPTER")) {
    let code: string;
    let title: string;
    if (/^Problemas de revis/.test(text)) {
      code = `${chapterNumberOf(context)}.RE`;
      title = "Problemas de revisão";
    } else if (/disserta/.test(text)) {
      code = `${chapterNumberOf(context)}.DT`;
      title = "Exercícios de dissertação técnica";
    } else {
      code = sectionNumberOf(context);
      title = `Exercícios ${code}`;
    }
    return { kind: "EXERCISE_GROUP", label: code, number: code, title, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`lista "${text}"`], closes: ["EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "QUESTION"] };
  }

  // Subtítulo sem número (Futura de 15 pt) dentro da seção.
  if (isFutura(line) && near(line.size, 15, 0.6) && !GROUP_TITLES.test(text) && open.includes("SECTION") && /^[\p{Lu}]/u.test(text) && text.length >= 6 && !/^\(/.test(text) && line.x0 < 560) {
    const previous = context.doc.lines[line.order - 1];
    if (!(previous !== undefined && previous.pageNumber === line.pageNumber && isFutura(previous) && near(previous.size, 15, 0.6) && line.y0 - previous.y0 < 22)) {
      return { kind: "SUBSECTION", label: null, number: null, title: text, extent: "heading", lines: 1, confidence: { pattern: 0.8, typography: 0.85 }, evidence: ["subtítulo em Futura de 15 pt"], closes: ["EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "QUESTION"] };
    }
  }

  if (isBoldTimes(line) && near(line.size, 10, 0.6)) {
    const example = EXAMPLE.exec(text);
    if (example && (open.includes("SECTION") || open.includes("CHAPTER"))) {
      return { kind: "EXAMPLE", label: `Exemplo ${example[1]}`, number: example[1]!, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "Exemplo N" em negrito'], closes: ["QUESTION", "EXERCISE_GROUP"] };
    }
  }

  // A caixa da margem (definição, teorema, lema): teoria.
  if (isBoldTimes(line) && line.size >= 7.6 && line.size <= 8.8 && LABELLED.test(text) && (open.includes("SECTION") || open.includes("CHAPTER"))) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.85 }, evidence: ["caixa da margem: definição, teorema ou lema"], closes: ["QUESTION"] };
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (group !== undefined && line.size >= 8.4 && line.size <= 9.6) {
    if (INSTRUCTION.test(text) && !isItemNumber(line)) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de exercícios"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
    }
    if (isItemNumber(line)) {
      const question = QUESTION.exec(text);
      if (question) return questionMatch(context, Number.parseInt(question[1]!, 10), 'item "N." em negrito na margem da coluna');
    }
  }

  // O texto corrido: parágrafo novo abre com recuo (x ≈ margem + 14), ou depois do "♦" que fecha o exemplo.
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && line.size >= 9.6 && line.size <= 10.6 && /TimesNewRomanPSMT$/.test(line.fontName)) {
    const previous = context.doc.lines[line.order - 1];
    const afterDiamond = previous !== undefined && previous.pageNumber === line.pageNumber && /♦\s*$/.test(previous.text);
    const indent = line.x0 - context.columnLeft;
    const indented = indent >= 9 && indent <= 20;
    if (afterDiamond || (indented && !open.includes("EXAMPLE"))) {
      if (/^[\p{Lu}\d(“"]/u.test(text) && text.length >= 12) {
        return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["recuo ou fim de exemplo: abre um parágrafo de teoria"], closes: ["EXAMPLE"] };
      }
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

const spec: AlglinSpec = {
  id: "book-edo-nagle-v1",
  version: 1,
  label: "Nagle, Saff e Snider — Equações Diferenciais",
  description:
    'Equações Diferenciais (Nagle, Saff e Snider, edição brasileira), PDF digital: capítulos com o algarismo grande, seções "N.M" em Futura, exemplos "Exemplo N", definições e teoremas na margem e listas "Exercícios" em duas colunas com itens "N." em negrito. A camada perde o "=" e os sinais: a visão lê o recorte do item.',
  prompts: { item: "nagreg-item", teoria: "nagreg-texto", exemplo: "nagreg-exemplo" },
  mathFont: MATH_FONT,
  bookPrompt: 'O documento é o Equações Diferenciais de Nagle, Saff e Snider: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo (EXAMPLE), lista "Exercícios" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  extend: { topMargin: 70, bottomMargin: 45 },
  contains: CONTAINS,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (isOpenerNumber(line)) aberturas++;
        else if (isSectionLine(line)) secoes++;
        else if (isGroupTitle(line)) listas++;
      }
    }
    return { score: Math.min(1, (aberturas * 4 + secoes * 3 + listas * 3) / (paginas * 0.8)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${listas} listas "Exercícios" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    return isOpenerNumber(line) || isOpenerTitle(line) || isSectionLine(line) || isGroupTitle(line) || isSummary(line) || (isItemNumber(line) && /^\d{1,3}\.$/.test(textOf(line))) || (isBoldTimes(line) && EXAMPLE.test(textOf(line)));
  },
  zones: zonesOf,
  // Os dois itens de uma fileira ("19. … 20. …") dividem a linha do PDF: o marcador "N." depois de um vão de coluna abre a linha dele.
  prepare: (pages) =>
    splitBands(pages.map(withWholeMarkers), listBand).map((page) =>
      listBand(page) === null ? page : splitItemMarkers(page, { isMarker: (span) => /^\d{1,3}\.$/.test(span.text.trim()) && BOLD.test(span.fontName) && span.size >= 8.4 && span.size <= 9.6 && ((span.x0 >= 280 && span.x0 <= 345) || span.x0 <= 80), minGap: 3 }),
    ),
  tidy(drafts) {
    // A potência fica em corpo de 7 pt e a camada a perde como um algarismo solto: o item com expoente, índice ou fração vai à visão.
    return drafts.map((draft) => {
      if (draft.kind !== "QUESTION" && draft.kind !== "EXAMPLE" && draft.kind !== "CONTENT") return draft;
      const small = draft.lines.some((line) => Math.max(...line.spans.map((span) => span.size)) >= 8.8 && line.spans.some((span) => span.size <= 7.6 && span.text.trim() !== "" && !/^[†*]+$/.test(span.text.trim())));
      return small ? { ...draft, needsMath: true } : draft;
    });
  },
};

export const bookEdoNagleV1 = alglinProfile(spec);
