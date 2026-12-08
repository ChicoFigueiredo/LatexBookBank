import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { applyVisionCriterion, marginOf, paragraphStart } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-gujarati-econometria-v1` — *Econometria Básica*, de Damodar N. Gujarati e Dawn C. Porter (5ª ed., AMGH/Bookman),
 * 918 páginas, PDF digital (InDesign; Times New Roman, Stone Sans, Bodoni e MathType).
 *
 * O livro, como o PDF o entrega:
 *
 *     Parte N              abertura de parte (24 pt): zona ignorada, junto com o prefácio e a introdução
 *     [título em 35 pt]    abertura de capítulo: o título em Bodoni de 35 pt (1 a 3 linhas); o número vem em "CapítuloN" (17 pt)
 *                          no alto da página ou, quando falta, da contagem
 *     N.M Título           seção, Bodoni bold de 15 pt; "Resumo e conclusões" é a última
 *     Título               subseção em Stone Sans semibold de 12 pt
 *     exeMPlo N.M          o exemplo em caixa (versalete); "Exemplo N" nos apêndices
 *     exeRCíCioS N.1. …    a lista abre com o primeiro exercício na mesma linha ("Exercícios 2.1. O que é…"); os outros vêm
 *                          como "2.2. …" e as letras "a.", "b." no corpo
 *     Exercícios aplicados bloco de problemas com dados (a numeração segue: "2.14 Com os dados da Tabela 2.7…")
 *     Tabela N.M           tabelas de dados longas, com moldura ou sem
 *
 * O livro **não tem** "Questões" e "Problemas" separados: são os "Exercícios" (teóricos) e os "Exercícios aplicados"
 * (com dados). Os apêndices A a C entram como capítulos "A", "B" e "C" (o C tem exercícios "C.1"); os apêndices D a F
 * (tabelas estatísticas, telas de resultado, dados na internet), as referências e o índice são zona ignorada.
 *
 * **A chave estável** da questão é capítulo + número: `QUESTION:2.14` (o exercício 14 do capítulo 2) e, no apêndice,
 * `QUESTION:C.8`; a subquestão acrescenta a letra depois da aprovação ("2.6-a", ADR 0012). O número impresso já
 * carrega o capítulo, e é único no livro. O rótulo na publicação é o impresso ("2.14.").
 *
 * O livro não traz respostas nem resoluções (as respostas ficam no manual do professor): nenhuma Resposta é gravada.
 *
 * **Visão:** ver `estat-layout.ts`. A camada de texto troca o símbolo da conta ("=" sai "D", "+" sai "C", β sai "Ø", "−"
 * sai "°") e deixa o índice e o expoente soltos, então toda linha com fonte de símbolos (MTSY, RMTMI), letra grega,
 * expoente ou índice vai à visão; a prosa pura fica na camada.
 */

const SECTION = /^(\d{1,2}[A-F]?\.\d{1,2})\s*(\S.*)$/;
const CHAPTER_NUMBER = /^Cap[ií]tulo\s*(\d{1,2})$/i;
const QUESTION_AT_GROUP = /^exerc[ií]cios?\s+([A-C]|\d{1,2})\.(\d{1,3})\.?\s+(\S.*)$/i;
const QUESTION = /^([A-C]|\d{1,2})\.(\d{1,3})\.?\s+(\S.*)$/;
const APPLIED = /^exerc[ií]cios\s+aplicados$/i;
const EXAMPLE = /^exemplo\s+(\d{1,2}(?:\.\d{1,3})?)\b\s*(.*)$/i;
const SUMMARY = /^resumo\s+e$/i;
const LEGEND = /^(?:fiGuRa|figura|tabela)\s+[A-C]?\d+(?:\.\d+)*\b/i;
const PART_LINE = /^Parte\s*(?:\d{1,2}|[IVX]+|Um|Dois|Tr[êe]s|Quatro)?$/i;

const BIG_TITLE = 30;
const FRONT_LABEL = "Prefácio, sumário e introdução";
const PART_LABEL = "Abertura de parte";
const BACK_LABEL = "Tabelas estatísticas, telas de resultado, referências e índices";

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/^[\s-]+/, "").trim();
const isSemibold = (line: TextLine): boolean => line.bold || /Semibold|Bold/i.test(line.fontName);
const isBodoni = (line: TextLine): boolean => /Bodoni/i.test(line.fontName);

/** O texto do título sem o número da nota de rodapé que o livro cola no fim ("…econômica10"): os trechos miúdos saem. */
function titleText(line: TextLine): string {
  const max = Math.max(...line.spans.map((span) => span.size));
  let out = "";
  let last: TextLine["spans"][number] | null = null;
  for (const span of line.spans) {
    if (span.size < 0.8 * max) continue;
    // O PDF não põe o espaço: ele é o vão entre um trecho e o seguinte.
    if (last !== null && span.x0 - last.x1 > 0.12 * span.size && !/\s$/.test(out) && !/^\s/.test(span.text)) out += " ";
    out += span.text;
    last = span;
  }
  return out
    .replace(/\s+/g, " ")
    .normalize("NFC")
    .replace(/Ø/g, "β")
    .replace(/æ/g, "σ")
    .replace(/Æ/g, "α")
    .replace(/¬/g, "χ")
    .replace(/^[\s\uE000-\uF8FF]+/, "")
    .trim();
}

const isPartPage = (page: PageModel): boolean => page.lines.some((line) => line.size >= 20 && line.size <= 28 && PART_LINE.test(textOf(line)) && /^Parte/i.test(textOf(line)));
const isAppendixOpener = (page: PageModel, letter: string): boolean =>
  page.lines.some((line) => line.size >= 15 && line.size < 20 && /^Ap[êe]ndice$/i.test(textOf(line))) && page.lines.some((line) => line.size >= 60 && textOf(line) === letter);

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  const parts = sorted.filter(isPartPage);
  const opener = sorted.find((page) => page.lines.some((line) => line.size >= BIG_TITLE && isBodoni(line) && !/^Parte/i.test(textOf(line)) && line.size < 60) && !isPartPage(page) && (parts[0] === undefined || page.pageNumber > parts[0].pageNumber));
  if (opener === undefined && parts.length === 0) return zones;
  const start = parts[0]?.pageNumber ?? opener?.pageNumber ?? first;
  if (start > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  for (const part of parts) {
    zones.push({ label: PART_LABEL, from: part.pageNumber, skip: true });
    zones.push({ label: "Texto", from: part.pageNumber + 1 });
  }
  if (parts.length === 0 && opener) zones.push({ label: "Texto", from: opener.pageNumber });
  const back = sorted.find((page) => page.pageNumber > start && isAppendixOpener(page, "D"));
  const backAlt = sorted.find((page) => page.pageNumber > start && page.lines.some((line) => /^Refer[êe]ncias bibliogr[áa]ficas$/i.test(textOf(line))));
  const from = back?.pageNumber ?? backAlt?.pageNumber;
  if (from !== undefined) zones.push({ label: BACK_LABEL, from, skip: true });
  return zones;
}

/** O número do capítulo: "CapítuloN" no alto da página de abertura; sem ele, o seguinte ao último. */
function chapterNumberOf(context: WalkContext): string {
  const near = context.doc.lines.filter((line) => line.pageNumber === context.line.pageNumber && line.size >= 14 && line.size <= 20);
  for (const line of near) {
    const found = CHAPTER_NUMBER.exec(textOf(line));
    if (found) return found[1]!;
  }
  const previous = context.lastSibling("CHAPTER");
  const last = previous?.number === null || previous === null ? 0 : Number.parseInt(previous.number, 10);
  return String(Number.isFinite(last) ? last + 1 : 1);
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = new Set(context.open.map((element) => element.kind));

  // Apêndice: a letra gigante (120 pt) vem numa linha só, acima do rótulo "Apêndice" e do título em Bodoni de 35 pt.
  if (line.size >= 60 && /^[A-F]$/.test(text) && isBodoni(line)) {
    const parts: string[] = [];
    let lines = 1;
    if (/^Ap[êe]ndice$/i.test(textOf(context.peek(1) ?? line))) lines++;
    for (let offset = lines; offset < lines + 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.size < BIG_TITLE || next.size >= 60 || !isBodoni(next)) break;
      parts.push(textOf(next));
    }
    lines += parts.length;
    return { kind: "CHAPTER", label: `Apêndice ${text}`, number: text, title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.9, typography: 0.95 }, evidence: ["abertura de apêndice: letra de 120 pt e título em Bodoni de 35 pt"] };
  }
  if (line.size >= BIG_TITLE && line.size < 60 && isBodoni(line) && !/^Parte/i.test(text)) {
    const parts = [text];
    let lines = 1;
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.slot !== line.slot || next.size < BIG_TITLE || next.size >= 60 || next.y0 - line.y0 > 130) break;
      parts.push(textOf(next));
      lines++;
    }
    const number = chapterNumberOf(context);
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title: parts.join(" "),
      extent: "heading",
      lines,
      confidence: { pattern: 0.9, typography: 0.95 },
      evidence: ["abertura de capítulo: título em Bodoni de 35 pt"],
    };
  }

  if (isBodoni(line) && isSemibold(line) && line.size >= 14) {
    const section = SECTION.exec(titleText(line));
    if (section) {
      // O título que não cabe numa linha continua na seguinte, também em Bodoni bold de 15 pt, sem número.
      const parts = [section[2]!];
      let lines = 1;
      for (let offset = 1; offset <= 2; offset++) {
        const next = context.peek(offset);
        if (!next || !isBodoni(next) || !isSemibold(next) || next.size < 14 || next.slot !== line.slot || next.y0 - line.y0 > 24 * offset || SECTION.test(titleText(next))) break;
        parts.push(titleText(next));
        lines++;
      }
      return { kind: "SECTION", label: section[1]!, number: section[1]!, title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ["seção \"N.M\" em Bodoni bold de 15 pt"] };
    }
  }
  if (isBodoni(line) && isSemibold(line) && line.size >= 12 && line.size < 14 && SUMMARY.test(text)) {
    const next = context.peek(1);
    const second = next !== undefined && /^conclus/i.test(textOf(next));
    return { kind: "SECTION", label: "Resumo e conclusões", number: null, title: "Resumo e conclusões", extent: "heading", lines: second ? 2 : 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ["resumo do capítulo"] };
  }

  const chapterAppendix = /^Ap[êe]ndice\s+(\d{1,2}[A-F])$/i.exec(text);
  if (chapterAppendix && isBodoni(line) && line.size >= 11 && line.size < 20) {
    const number = chapterAppendix[1]!.toUpperCase();
    return { kind: "SECTION", label: `Apêndice ${number}`, number, title: `Apêndice ${number}`, extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.85 }, evidence: ["apêndice do capítulo"] };
  }
  const appendixSection = /^(\d{1,2})[aA]\.(\d{1,2})\s*(\S.*)$/.exec(titleText(line));
  if (appendixSection && isSemibold(line) && line.size >= 13 && /StoneSans/i.test(line.fontName)) {
    const number = `${appendixSection[1]}A.${appendixSection[2]}`;
    const title = appendixSection[3]!.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
    return { kind: "SUBSECTION", label: number, number, title, extent: "heading", lines: 1, confidence: { pattern: 0.85, typography: 0.85 }, evidence: ['seção do apêndice do capítulo "NA.M"'] };
  }

  if (/^exerc[ií]cios$/i.test(text) && line.size >= 9.5 && !open.has("QUESTION")) {
    return { kind: "EXERCISE_GROUP", label: "Exercícios", number: null, title: "Exercícios", extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.8 }, evidence: ['rótulo "Exercícios" na lateral, antes do primeiro exercício'] };
  }

  if (isSemibold(line) && APPLIED.test(text)) {
    return { kind: "EXERCISE_GROUP", label: "Exercícios aplicados", number: null, title: "Exercícios aplicados", extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['bloco "Exercícios aplicados"'] };
  }

  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? null;
  const first = QUESTION_AT_GROUP.exec(text);
  if (first && chapter !== null && first[1] === chapter && (first[2] === "1" || open.has("QUESTION") || open.has("EXERCISE_GROUP"))) {
    return questionMatch(`${first[1]}.${first[2]}`, `${first[1]}.${first[2]}.`, "primeiro exercício da lista, na linha do título \"Exercícios\"", 0.92, true);
  }
  const question = QUESTION.exec(text);
  if (question && chapter !== null && question[1] === chapter && (open.has("QUESTION") || open.has("EXERCISE_GROUP")) && line.x0 <= marginOf(context) + 8) {
    const number = `${question[1]}.${question[2]}`;
    const previous = context.lastSibling("QUESTION");
    const last = previous?.number?.startsWith(`${chapter}.`) === true ? Number.parseInt(previous.number.slice(chapter.length + 1), 10) : null;
    const n = Number.parseInt(question[2]!, 10);
    if (last !== null && (n <= last || n > last + 4)) return null;
    return questionMatch(number, `${number}.`, "exercício numerado \"N.M\" na margem do texto", last === null ? 0.8 : 0.95, false);
  }

  const example = EXAMPLE.exec(text);
  if (example && isSemibold(line) && line.size >= 9.5 && line.size <= 11 && !open.has("QUESTION") && !open.has("EXERCISE_GROUP")) {
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${example[1]}`,
      number: example[1]!,
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.92, typography: 0.9 },
      evidence: ['rótulo "Exemplo N.M" em Stone Sans semibold'],
    };
  }

  if (isSemibold(line) && line.size >= 11.5 && line.size <= 12.5 && !/Bodoni/i.test(line.fontName) && text.length >= 3 && text.length <= 90 && !/[.;,]$/.test(text) && !open.has("QUESTION") && !open.has("EXERCISE_GROUP")) {
    const title = titleText(line).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
    return { kind: "SUBSECTION", label: null, number: null, title, extent: "heading", lines: 1, confidence: { pattern: 0.6, typography: 0.8 }, evidence: ["subtítulo em Stone Sans semibold de 12 pt"] };
  }

  if (LEGEND.test(text) && (isSemibold(line) || text.length <= 14) && !open.has("QUESTION") && !open.has("EXERCISE_GROUP")) {
    // Legenda de figura ou de tabela: abre o próprio trecho, para o texto do gráfico não grudar no parágrafo vizinho.
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["legenda de figura ou de tabela"], metadata: { legend: /^tabela/i.test(text) ? "tabela" : "figura" } };
  }

  return paragraphStart(context, ["SECTION", "SUBSECTION", "CHAPTER"], { lowerStart: true });
}

function questionMatch(number: string, label: string, evidence: string, continuity: number, inline: boolean): AnchorMatch {
  return {
    kind: "QUESTION",
    label,
    number,
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.92, continuity, layout: 0.9 },
    evidence: [evidence],
    ...(inline ? { metadata: { listStart: 1 } } : {}),
  };
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE"],
  QUESTION: ["FIGURE"],
};

/**
 * "Exercícios 2.1. O que é…": a lista abre na linha do primeiro exercício, então o bloco "Exercícios" não tem linha própria.
 * O bloco nasce aqui: um `EXERCISE_GROUP` com a faixa de altura do rótulo, e as questões soltas no capítulo passam a ser filhas dele.
 */
function withGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  const grouped = new Set<string>();
  for (const draft of drafts) {
    const loose = draft.kind === "QUESTION" && draft.metadata["listStart"] === 1 && !grouped.has(draft.key);
    if (loose && draft.parentKey !== null) {
      const key = `GROUP:${draft.number}`;
      const region = draft.regions[0]!;
      out.push({
        ...draft,
        key,
        kind: "EXERCISE_GROUP",
        originalLabel: "Exercícios",
        number: null,
        title: "Exercícios",
        text: "Exercícios",
        latex: null,
        needsMath: false,
        regions: [{ ...region, box: { ...region.box, height: Math.min(region.box.height, 0.02) } }],
        confidenceParts: { pattern: 0.9, layout: 0.8 },
        evidence: ['bloco "Exercícios", aberto na linha do primeiro exercício'],
        metadata: {},
        lines: [],
      });
      grouped.add(draft.key);
      out.push({ ...draft, parentKey: key });
      continue;
    }
    out.push(draft);
  }
  return out;
}

/** O rótulo "exeRCíCioS 2.1." sai do texto: o número está no item, e o enunciado começa depois dele. */
function withoutLabel(drafts: readonly DraftItem[]): DraftItem[] {
  return drafts.map((draft) => {
    if (draft.kind !== "QUESTION" || draft.needsMath) return draft;
    const text = draft.text.replace(/^exerc[ií]cios?\s+/i, "");
    return text === draft.text ? draft : { ...draft, text, latex: escapeLatexText(text) };
  });
}

/**
 * O exemplo em caixa tem legenda lateral e a tabela do exemplo dentro, então a camada mistura as colunas: vai à visão.
 * A legenda de figura é só o texto do gráfico (eixos, números): a figura já é um item FIGURE, e o texto sai.
 * A segunda linha do título "Resumo e conclusões" fica na lateral e a camada a põe no meio do texto: sai.
 */
function forExamples(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  for (const draft of drafts) {
    if (draft.kind === "CONTENT" && draft.metadata["legend"] === "figura") continue;
    let current = draft;
    if (current.kind === "CONTENT" && /(^|\n)conclus[õo]es(\n|$)/.test(current.text.split("\n").slice(0, 3).join("\n"))) {
      const text = current.text.replace(/(^|\n)conclus[õo]es(?=\n)/, "$1").replace(/^\n/, "");
      current = { ...current, text, latex: current.latex === null ? null : escapeLatexText(text) };
    }
    if (current.kind === "EXAMPLE" && !current.needsMath) {
      current = { ...current, needsMath: true, latex: null, evidence: [...current.evidence, "visão: exemplo em caixa com legenda lateral e tabela"], metadata: { ...current.metadata, visionPrompt: "estat-pg-exemplo" } };
    }
    out.push(current);
  }
  return out;
}

export const bookGujaratiEconometriaV1: CaptureProfile = {
  id: "book-gujarati-econometria-v1",
  version: 1,
  label: "Gujarati — Econometria Básica",
  documentKind: "BOOK",
  description:
    'A Econometria Básica de Gujarati e Porter, PDF digital: capítulos com o título em 35 pt, seções "N.M", exemplos em caixa, listas "Exercícios" e "Exercícios aplicados" com numeração "N.M" (letras "a.", "b." no corpo). A prosa vem da camada; a conta (símbolo trocado, índice solto) vai à visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (line.size >= BIG_TITLE && isBodoni(line)) titulos++;
        else if (isBodoni(line) && line.size >= 14 && SECTION.test(titleText(line))) secoes++;
        else if (QUESTION_AT_GROUP.test(text) || APPLIED.test(text)) listas++;
      }
    }
    return {
      score: Math.min(1, (titulos * 3 + secoes * 2 + listas * 3) / (paginas * 1.5)),
      evidence: `${titulos} títulos em Bodoni de 35 pt, ${secoes} seções "N.M" e ${listas} listas de exercícios em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const text = textOf(line);
    return (line.size >= BIG_TITLE && isBodoni(line)) || (isBodoni(line) && line.size >= 14 && SECTION.test(titleText(line))) || QUESTION_AT_GROUP.test(text) || APPLIED.test(text);
  },
  zones: zonesOf,

  refineDrafts(drafts) {
    return forExamples(applyVisionCriterion(withoutLabel(withGroups(drafts)), { item: "estat-pg-item", teoria: "estat-pg-texto", exemplo: "estat-pg-exemplo" }));
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Econometria Básica de Gujarati e Porter: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo (EXAMPLE), bloco de exercícios (EXERCISE_GROUP) e exercício "N.M." (QUESTION).',
    ),
};
