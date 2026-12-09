import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, splitBands, type AlglinSpec } from "./alglin-layout";

/**
 * `book-anton-alglin-v1` — *Álgebra Linear com Aplicações*, de Howard Anton e Chris Rorres (10ª ed., Bookman), 785 páginas,
 * PDF digital (Acrobat Distiller; Akzidenz-Grotesk e Times). O layout comum está em `alglin-layout.ts`; aqui fica só o que é do livro.
 *
 *     CAPÍTULO N                 14 pt bold, no alto à direita; o título vem em 30 pt (1 a 2 linhas) e o sumário do capítulo em seguida
 *     N.M Título                 seção, Akzidenz regular de 16 pt
 *     E X E M P L O n título     exemplo (letras espaçadas), Akzidenz medium de 10 pt; a numeração recomeça em cada seção
 *     Conjunto de exercícios N.M lista da seção (13 pt), em duas colunas de 9 pt; o número do item é "5." (bold) ou "9. texto"
 *     Exercícios verdadeiro/falso  as afirmações (a), (b)... de uma seção: um item só, com as letras por subquestão
 *     Seção N.M Exercícios com tecnologia / Capítulo N Exercícios suplementares  listas de fim de seção e de capítulo
 *
 * **A chave** da questão é o código da lista mais o número: `QUESTION:1.2:5`. O código é "1.2" (lista da seção), "1.2VF"
 * (verdadeiro/falso), "1.2T" (tecnologia) e "1.S" (suplementares): é o que a resposta do fim do livro leva em `answerGroup`.
 *
 * O PDF não tem a conta na camada: cada matriz e cada sistema é um desenho. A visão lê o recorte do item, que a região estendida
 * leva até a próxima linha da coluna (`extendRegions`). As respostas dos ímpares (pp. 737–776) são outra varredura
 * (`book-anton-alglin-respostas-v1`, ADR 0017). Fora do escopo: as páginas de abertura, os apêndices e o índice.
 */

const CHAPTER = /^CAP[ÍI]TULO\s+(\d{1,2})$/;
const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const GROUP = /^Conjunto de exerc[ií]cios\s+(\d{1,2}\.\s?\d{1,2})$/;
const TECH = /^Se[cç][aã]o\s+(\d{1,2}\.\s?\d{1,2})\s+Exerc[ií]cios com tecnologia$/;
const SUPPLEMENTARY = /^Cap[ií]tulo\s+(\d{1,2})\s+Exerc[ií]cios suplementares$/;
const TRUE_FALSE = /^Exerc[ií]cios verdadeiro\/falso$/;
const EXAMPLE = /^E\s?X\s?E\s?M\s?P\s?L\s?O\s*(\d(?:\s?\d)?)\s*(.*)$/;
const QUESTION = /^(\d{1,3})\.(?:\s+(\S.*)|\s*)$/;
const SKIP_BOX = /^(?:Aptid[õo]es desenvolvidas|Revis[ãa]o de conceitos|Conceitos-chave)$/;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/^[\s-▶]+/, "").trim();
const isAkzidenz = (line: TextLine): boolean => /Akzidenz/i.test(line.fontName);

const FRONT_LABEL = "Abertura do livro";
const APPENDIX_LABEL = "Apêndices";
const ANSWERS_LABEL = "Respostas dos exercícios ímpares";
const INDEX_LABEL = "Índice remissivo";

const isOpener = (page: PageModel): boolean => page.lines.some((line) => line.size >= 13.5 && line.bold && isAkzidenz(line) && CHAPTER.test(textOf(line)));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find(isOpener);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const appendix = sorted.find((page) => after(page) && page.lines.some((line) => /^AP[ÊE]NDICE\s+A\b/.test(textOf(line)) && line.size <= 10));
  const answers = sorted.find((page) => after(page) && page.lines.some((line) => line.size >= 14 && /^RESPOSTAS DOS EXERC[ÍI]CIOS$/.test(textOf(line))));
  const index = sorted.find((page) => after(page) && page.lines.some((line) => line.size >= 14 && /^[ÍI]NDICE$/.test(textOf(line))));
  if (appendix) zones.push({ label: APPENDIX_LABEL, from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (index) zones.push({ label: INDEX_LABEL, from: index.pageNumber, skip: true });
  return zones;
}

/** O código da última lista "Conjunto de exercícios" que a varredura abriu: o verdadeiro/falso é o da lista de cima, mesmo quando o título da seção seguinte já passou na ordem de leitura. */
const lastCode = new WeakMap<object, string>();
/**
 * Onde a lista de exercícios de duas colunas está na página: da linha "Conjunto de exercícios" (ou do alto da página, quando a lista
 * vem da página anterior) até a última linha de 9 pt. A página precisa de pelo menos três números de item "N." em Times de 9 pt: a
 * nota de margem também é de 9 pt e não faz lista.
 */
function listBand(page: PageModel): { top: number; bottom: number } | null {
  const body = page.lines.filter((line) => line.y0 > 60 && line.size >= 8.5 && line.size <= 9.6 && /Times/.test(line.fontName));
  if (body.filter((line) => /^\d{1,3}\.(?:\s|$)/.test(line.text.trim())).length < 3) return null;
  const heading = page.lines.find((line) => isAkzidenz(line) && line.size >= 9.5 && line.size <= 14 && (GROUP.test(textOf(line)) || TECH.test(textOf(line)) || SUPPLEMENTARY.test(textOf(line))));
  return { top: heading !== undefined ? heading.y0 - 1 : 60, bottom: Math.max(...body.map((line) => line.y1)) + 1 };
}

const sectionOf = (context: WalkContext): string => lastCode.get(context.doc) ?? [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";

function groupMatch(code: string, label: string, title: string, evidence: string): AnchorMatch {
  return { kind: "EXERCISE_GROUP", label: code, number: code, title, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [evidence] };
}

/** Os números que cada lista já abriu: a numeração do livro não é de coluna em coluna (o 2 vem ao lado do 1, e o 3 embaixo). */
const seenNumbers = new WeakMap<object, Set<number>>();

function questionMatch(context: WalkContext, n: number, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const top = seen.size === 0 ? 0 : Math.max(...seen);
  // O número é novo na lista e fica a poucos passos do maior que já apareceu; o que sai disso é um número solto no texto do item.
  if (seen.has(n) || n < 1 || (seen.size === 0 ? n !== 1 : n > top + 4 || n < top - 4)) return null;
  seen.add(n);
  return {
    kind: "QUESTION",
    label: `${n}.`,
    number: String(n),
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.9, continuity: n === top + 1 ? 0.95 : 0.8, layout: 0.9 },
    evidence: [evidence],
  };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (line.size >= 13.5 && line.bold && isAkzidenz(line)) {
    const chapter = CHAPTER.exec(text);
    if (chapter) {
      const parts: string[] = [];
      let lines = 1;
      for (let offset = 1; offset <= 3; offset++) {
        const next = context.peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || next.size < 26 || next.size > 34) break;
        parts.push(textOf(next));
        lines++;
      }
      return { kind: "CHAPTER", label: `Capítulo ${chapter[1]}`, number: chapter[1]!, title: parts.join(" ").replace(/\s+/g, " "), extent: "heading", lines, confidence: { pattern: 0.97, typography: 0.95 }, evidence: ['abertura "CAPÍTULO N" com o título em 30 pt'] };
    }
  }

  if (isAkzidenz(line) && line.size >= 15 && line.size <= 17.5) {
    const section = SECTION.exec(text);
    if (section && open.includes("CHAPTER")) {
      const parts = [section[2]!];
      let lines = 1;
      for (let offset = 1; offset <= 2; offset++) {
        const next = context.peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || !isAkzidenz(next) || next.size < 15 || next.size > 17.5 || SECTION.test(textOf(next))) break;
        parts.push(textOf(next));
        lines++;
      }
      return { kind: "SECTION", label: section[1]!, number: section[1]!, title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ['seção "N.M" em Akzidenz de 16 pt'] };
    }
  }

  if (isAkzidenz(line) && line.size >= 9.5 && line.size <= 14) {
    const group = GROUP.exec(text);
    if (group) {
      const code = group[1]!.replace(/\s+/g, "");
      lastCode.set(context.doc, code);
      return groupMatch(code, `Exercícios ${code}`, `Exercícios ${code}`, 'lista "Conjunto de exercícios N.M"');
    }
    const tech = TECH.exec(text);
    if (tech) return groupMatch(`${tech[1]!.replace(/\s+/g, "")}T`, `${tech[1]!.replace(/\s+/g, "")}T`, "Exercícios com tecnologia", 'lista "Exercícios com tecnologia" da seção');
    const supplementary = SUPPLEMENTARY.exec(text);
    if (supplementary) return groupMatch(`${supplementary[1]}.S`, `${supplementary[1]}.S`, "Exercícios suplementares", 'lista "Exercícios suplementares" do capítulo');
  }

  if (isAkzidenz(line) && line.size >= 9.5 && line.size <= 11 && TRUE_FALSE.test(text) && open.includes("CHAPTER")) {
    const section = sectionOf(context);
    return { ...groupMatch(`${section}VF`, `${section}VF`, "Exercícios verdadeiro/falso", 'lista "Exercícios verdadeiro/falso"'), closes: ["EXERCISE_GROUP", "QUESTION"], metadata: { trueFalse: 1 } };
  }

  const example = EXAMPLE.exec(text);
  if (example && isAkzidenz(line) && line.size >= 9.5 && line.size <= 11) {
    const parts = example[2]!.trim() === "" ? [] : [example[2]!.trim()];
    let lines = 1;
    const next = context.peek(1);
    // O título do exemplo que não coube na linha continua na seguinte, na mesma fonte.
    if (next && isAkzidenz(next) && next.size >= 9.5 && next.size <= 11 && next.pageNumber === line.pageNumber && !EXAMPLE.test(textOf(next)) && next.y0 - line.y0 < 16 && /^[\p{Ll}]/u.test(textOf(next))) {
      parts.push(textOf(next));
      lines++;
    }
    const exampleNumber = example[1]!.replace(/\s+/g, "");
    return { kind: "EXAMPLE", label: `Exemplo ${exampleNumber}`, number: exampleNumber, title: parts.join(" ") || null, extent: "until-boundary", lines, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "E X E M P L O n"'], closes: ["QUESTION", "EXERCISE_GROUP"] };
  }

  // A caixa que abre a lista (Aptidões) e a que a antecede (Revisão de conceitos) não são exercício nem teoria do livro.
  if (isAkzidenz(line) && line.size >= 9.5 && line.size <= 11 && SKIP_BOX.test(text)) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["caixa do livro, fora do escopo"], metadata: { dropped: 1 }, closes: ["QUESTION"] };
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  // A instrução de faixa ("Nos Exercícios 5–8, resolva…") vale para os itens que vêm depois: não é texto do item que a antecede.
  if (group !== undefined && line.size >= 8.5 && line.size <= 9.6 && /^Nos [Ee]xerc[ií]cios\s+\d{1,3}\s*[–-]\s*\d{1,3}/.test(text)) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de exercícios"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
  }
  // O verdadeiro/falso é um item só: a instrução "Nas partes (a)–(i)…" abre a questão 1, e as letras são as subquestões.
  if (group?.metadata["trueFalse"] === 1 && !open.includes("QUESTION") && context.lastSibling("QUESTION") === null && line.size >= 8.5 && line.size <= 9.6) {
    return questionMatch(context, 1, "afirmações (a), (b)… do verdadeiro/falso: um item só");
  }

  if (group !== undefined && group.metadata["trueFalse"] !== 1 && line.size >= 8.5 && line.size <= 9.6) {
    const question = QUESTION.exec(text);
    if (question) return questionMatch(context, Number.parseInt(question[1]!, 10), 'item numerado "N." na margem da coluna');
  }

  // O texto corrido: um parágrafo novo abre depois de um vão maior que a entrelinha (a conta em destaque é desenhada, e o vão a leva).
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && !open.includes("EXAMPLE") && line.size >= 9.6 && line.size <= 10.6 && isAkzidenz(line) === false) {
    const previous = context.doc.lines[line.order - 1];
    const sameColumn = previous !== undefined && previous.pageNumber === line.pageNumber && Math.abs(previous.x0 - line.x0) < 30;
    const starts = previous === undefined || previous.pageNumber !== line.pageNumber || !sameColumn || line.y0 - previous.y0 > 17 || previous.size < 9.4;
    if (starts && /^[\p{Lu}\d(“"]/u.test(text) && text.length >= 12) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["vão antes da linha: abre um parágrafo de teoria"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

const spec: AlglinSpec = {
  id: "book-anton-alglin-v1",
  version: 1,
  label: "Anton e Rorres — Álgebra Linear com Aplicações",
  description:
    'Álgebra Linear com Aplicações (Anton e Rorres, Bookman), PDF digital: capítulos "CAPÍTULO N", seções "N.M", exemplos "E X E M P L O n", listas "Conjunto de exercícios N.M" em duas colunas. A conta (matrizes e sistemas) é desenhada, sem texto: a visão lê o recorte do item.',
  prompts: { item: "alglin-tx-item", teoria: "alglin-tx-texto", exemplo: "alglin-tx-exemplo" },
  bookPrompt: 'O documento é o Álgebra Linear com Aplicações de Anton e Rorres: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo (EXAMPLE), lista "Conjunto de exercícios N.M" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
  extend: { topMargin: 56, bottomMargin: 30 },
  contains: CONTAINS,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (line.size >= 13.5 && line.bold && CHAPTER.test(text)) aberturas++;
        else if (isAkzidenz(line) && line.size >= 15 && SECTION.test(text)) secoes++;
        else if (GROUP.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (aberturas * 3 + secoes * 2 + listas * 3) / (paginas * 1.5)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${listas} listas "Conjunto de exercícios" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    const text = textOf(line);
    // O número do item ("30.") fica ao lado de uma matriz desenhada, e a figura o engoliria.
    if (line.size >= 8.5 && line.size <= 9.6 && /^\d{1,3}\.$/.test(text)) return true;
    return (line.size >= 13.5 && line.bold && CHAPTER.test(text)) || (isAkzidenz(line) && (GROUP.test(text) || TECH.test(text) || SUPPLEMENTARY.test(text) || TRUE_FALSE.test(text) || EXAMPLE.test(text) || (line.size >= 15 && SECTION.test(text))));
  },
  zones: zonesOf,
  // A lista de exercícios é de duas colunas (9 pt, Times); a teoria e as caixas acima dela têm a largura inteira.
  prepare: (pages) => splitBands(pages, listBand),
  tidy(drafts) {
    return drafts.filter((draft) => draft.metadata["dropped"] !== 1);
  },
};

export const bookAntonAlglinV1 = alglinProfile(spec);
