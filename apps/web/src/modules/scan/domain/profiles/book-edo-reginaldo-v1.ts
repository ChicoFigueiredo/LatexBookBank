import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, lineOf, type AlglinSpec } from "./alglin-layout";
import { composeAccents } from "./elon-layout";

/**
 * `book-edo-reginaldo-v1` — *Introdução às Equações Diferenciais Ordinárias*, de Reginaldo J. Santos (UFMG, versão de 23 de junho de
 * 2005), 629 páginas de 595×453 pt, PDF de LaTeX (Helvetica na prosa, Computer Modern na conta). Uma coluna só.
 *
 *     Capítulo N + título 22,6 pt     abertura (Helvetica-Bold 15,7 pt; o título pode trazer o "ª" de "1ª Ordem" em linha à parte)
 *     N.M Título                      seção, Helvetica-Bold de 15,7 pt
 *     N.M.K Título                    subseção, Helvetica-Bold de 13,1 pt
 *     Exemplo N.K.                    exemplo, rótulo em negrito no começo do parágrafo; a numeração é do capítulo
 *     Teorema/Definição/Proposição N.K, Atenção:     bloco rotulado em negrito: teoria
 *     Exercícios (respostas na página P)   lista da seção (13,1 pt); cada item é "S.n." em negrito (S é o número da seção dentro do
 *                                     capítulo: na seção 1.2 os itens são 2.1, 2.2…), com as partes (a), (b) recuadas
 *     N.M Respostas dos Exercícios    fim do capítulo: a resolução de cada exercício, passo a passo (outro perfil, ADR 0017)
 *
 * **A chave** da questão é a lista mais o número dentro dela: `QUESTION:1.2:3` é o item impresso "2.3." da seção 1.2.
 *
 * O PDF traz os acentos soltos ("equac" + "¸ ˜" + "oes"): `prepare` os compõe (o mesmo conserto dos livros de Elon) e tira o "ª"
 * solto. A conta é de Computer Modern em pedaços (frações, somatórios) que a camada não explica: o item com fonte de matemática vai à
 * visão; a prosa pura vem da camada.
 */

const HELV_BOLD = /Helvetica-Bold/i;
const CHAPTER = /^Cap[ií]tulo\s+(\d{1,2})$/;
const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const SUBSECTION = /^(\d{1,2}\.\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const GROUP = /^Exerc[ií]cios\s*\(respostas/;
const ANSWERS = /^\d{1,2}\.\d{1,2}\s+Respostas dos Exerc[ií]cios$/;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,3})\.(?:\s|$)/;
const LABELLED = /^(?:Teorema|Defini[çc][ãa]o|Proposi[çc][ãa]o|Corol[áa]rio|Lema|Aten[çc][ãa]o)\b/;
const QUESTION = /^(\d{1,2})\.(\d{1,3})\.(?:\s|$)/;
/** A Computer Modern da conta (e a MSAM/MSBM dos símbolos), o Type3 dos sinais de integral e o itálico do desenho. */
const MATH_FONT = /(?:^|\+)(?:CM\w*|MSAM\w*|MSBM\w*|Type3|Helvetica-Oblique)$/i;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();
const firstSpan = (line: TextLine): TextSpan | undefined => line.spans.find((span) => span.text.trim() !== "");
const isBold = (line: TextLine): boolean => HELV_BOLD.test(firstSpan(line)?.fontName ?? "");
const near = (value: number, target: number, tolerance: number): boolean => Math.abs(value - target) <= tolerance;
const isChapterLine = (line: TextLine): boolean => isBold(line) && near(line.size, 15.7, 0.8) && CHAPTER.test(textOf(line));
const isTitleLine = (line: TextLine): boolean => isBold(line) && near(line.size, 22.6, 1.2);

/** O "ª" que o PDF solta em outra linha ("1" + "a" + "."), de 7 a 9 pt, acima do número que o recebe. */
const isOrdinal = (line: TextLine): boolean => line.size <= 9.5 && /^[ao]\s*\.?\s*$/.test(line.text.trim()) && /Helvetica/i.test(line.fontName);

/** O "ª" na mesma linha do número ("1" + "a" + "." em corpo menor): sai, e o número leva o "ª". */
function withoutInlineOrdinals(spans: readonly TextSpan[]): TextSpan[] {
  const big = Math.max(...spans.map((span) => span.size));
  const out: TextSpan[] = [];
  for (const span of spans) {
    const small = span.size < 0.85 * big && /Helvetica/i.test(span.fontName) && /^\s*[ao.]?\s*$/.test(span.text);
    if (!small) {
      out.push(span);
      continue;
    }
    const previous = out.at(-1);
    if (/^\s*[ao]\s*$/.test(span.text) && previous !== undefined && /\d\s*$/.test(previous.text)) out[out.length - 1] = { ...previous, text: `${previous.text.trimEnd()}ª` };
  }
  return out;
}

/**
 * A página com os acentos compostos e sem o "ª" solto: o "ª" volta ao número que o precede ("1ª Ordem"), e o texto da linha
 * é refeito dos trechos compostos.
 */
export function composePage(page: PageModel): PageModel {
  const ordinals = page.lines.filter(isOrdinal);
  const hosts = page.lines.filter((line) => !isOrdinal(line));
  const ordinalAt = new Map<string, number[]>();
  for (const ordinal of ordinals) {
    const host = hosts.find((line) => line.y0 < ordinal.y1 + 14 && line.y1 > ordinal.y0 - 14 && line.x1 >= ordinal.x0 - 6 && line.x0 <= ordinal.x0 && /\d/.test(line.text));
    if (host) ordinalAt.set(host.id, [...(ordinalAt.get(host.id) ?? []), ordinal.x0]);
  }
  const lines = hosts.flatMap((line): TextLine[] => {
    let spans = composeAccents(withoutInlineOrdinals(line.spans)).filter((span) => span.text !== "");
    // A linha que só tinha acento solto ou "ª" some inteira da composição: sem trecho não há linha (e `lineOf` precisa de um).
    if (spans.length === 0) return [];
    const marks = ordinalAt.get(line.id);
    if (marks) {
      spans = spans.map((span) => {
        const at = marks.find((x) => Math.abs(span.x1 - x) <= 4 || (span.x0 < x && span.x1 > x - 1 && span.x1 - x < 14));
        return at !== undefined && /\d\s*$/.test(span.text) ? { ...span, text: `${span.text.trimEnd()}ª ` } : span;
      });
      // A marca cai no meio de um trecho ("1" + "ª Ordem"): o número do host recebe o "ª" no fim do trecho que o termina.
      if (!spans.some((span) => span.text.includes("ª"))) {
        const last = [...spans].reverse().find((span) => /\d\s*$/.test(span.text));
        if (last) spans = spans.map((span) => (span === last ? { ...span, text: `${span.text.trimEnd()}ª ` } : span));
      }
    }
    return [lineOf(line, spans, line.id)];
  });
  return { ...page, lines };
}

const composed = (pages: readonly PageModel[]): PageModel[] => pages.map(composePage);

export function zonesOf(rawPages: readonly PageModel[]): DocumentZone[] {
  const pages = composed(rawPages).sort((a, b) => a.pageNumber - b.pageNumber);
  const first = pages.find((page) => page.lines.some(isChapterLine));
  if (!first) return [];
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first.pageNumber > start) zones.push({ label: "Abertura do livro e sumário", from: start, skip: true });
  zones.push({ label: "Texto", from: first.pageNumber });
  let inAnswers = false;
  for (const page of pages) {
    if (page.pageNumber <= first.pageNumber) continue;
    const answers = page.lines.find((line) => isBold(line) && near(line.size, 15.7, 0.8) && ANSWERS.test(textOf(line)));
    const opener = page.lines.some(isChapterLine);
    const tail = page.lines.some((line) => isBold(line) && near(line.size, 22.6, 1.2) && /^Bibliografia$/.test(textOf(line)));
    if (answers && !inAnswers) {
      zones.push({ label: "Respostas dos exercícios", from: page.pageNumber, skip: true, answersTo: "QUESTION" });
      inAnswers = true;
    } else if (opener && inAnswers) {
      zones.push({ label: "Texto", from: page.pageNumber });
      inAnswers = false;
    } else if (tail) {
      zones.push({ label: "Bibliografia e índice", from: page.pageNumber, skip: true });
      break;
    }
  }
  return zones;
}

const sectionOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";

/** Os números que cada lista já abriu: a sequência 1, 2, 3… dentro dela. */
const seenNumbers = new WeakMap<object, Set<number>>();

function questionMatch(context: WalkContext, section: number, n: number, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  // O primeiro número do rótulo é o da seção dentro do capítulo: "2.3." na seção 1.2.
  if (Number.parseInt((group.number ?? "0.0").split(".")[1] ?? "0", 10) !== section) return null;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const top = seen.size === 0 ? 0 : Math.max(...seen);
  if (seen.has(n) || n < 1 || n > top + 6) return null;
  seen.add(n);
  return { kind: "QUESTION", label: `${section}.${n}.`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.92, continuity: n === top + 1 ? 0.95 : 0.8, layout: 0.9 }, evidence: [evidence] };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (isChapterLine(line)) {
    const chapter = CHAPTER.exec(text)!;
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 6; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber) break;
      if (isTitleLine(next)) {
        parts.push(textOf(next));
        lines = offset + 1;
      } else if (!isOrdinal(next) && next.size < 18) break;
    }
    return { kind: "CHAPTER", label: `Capítulo ${chapter[1]}`, number: chapter[1]!, title: parts.join(" ").replace(/(\d)\s+(Ordem|ordem)/, "$1ª $2"), extent: "heading", lines, confidence: { pattern: 0.97, typography: 0.95 }, evidence: ['abertura "Capítulo N" com o título em 22,6 pt'] };
  }

  if (isBold(line) && near(line.size, 15.7, 0.8)) {
    const section = SECTION.exec(text);
    if (section && open.includes("CHAPTER")) {
      const title = section[2]!;
      return { kind: "SECTION", label: section[1]!, number: section[1]!, title: title.replace(/(\d)\s*(Ordem|ordem)/, "$1ª $2"), extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ['seção "N.M" em Helvetica-Bold de 15,7 pt'] };
    }
  }

  if (isBold(line) && near(line.size, 13.1, 0.7)) {
    if (GROUP.test(text) && open.includes("SECTION")) {
      const code = sectionOf(context);
      return { kind: "EXERCISE_GROUP", label: code, number: code, title: `Exercícios ${code}`, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['lista "Exercícios (respostas na página P)"'] };
    }
    const sub = SUBSECTION.exec(text);
    if (sub && open.includes("SECTION")) {
      return { kind: "SUBSECTION", label: sub[1]!, number: sub[1]!, title: sub[2]!.replace(/(\d)\s*(Ordem|ordem)/, "$1ª $2"), extent: "heading", lines: 1, confidence: { pattern: 0.93, typography: 0.9 }, evidence: ['subseção "N.M.K" em Helvetica-Bold de 13,1 pt'] };
    }
  }

  if (isBold(line) && near(line.size, 10.9, 0.6) && line.x0 < 70) {
    const example = EXAMPLE.exec(text);
    if (example && (open.includes("SECTION") || open.includes("CHAPTER"))) {
      return { kind: "EXAMPLE", label: `Exemplo ${example[1]}`, number: example[1]!, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "Exemplo N.K." em negrito'], closes: ["QUESTION", "EXERCISE_GROUP"] };
    }
    if (LABELLED.test(text) && (open.includes("SECTION") || open.includes("CHAPTER"))) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.85 }, evidence: ["bloco rotulado em negrito (teorema, definição, atenção)"], closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
    }
    const question = QUESTION.exec(text);
    if (question && open.includes("EXERCISE_GROUP") && line.x0 >= 58) {
      return questionMatch(context, Number.parseInt(question[1]!, 10), Number.parseInt(question[2]!, 10), 'item "S.n." em negrito na margem');
    }
  }

  // A prosa corrida: o parágrafo novo abre com recuo (x ≈ 75, contra 57 da margem).
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && near(line.size, 10.9, 0.6) && !isBold(line) && near(line.x0, 75, 3.5)) {
    const previous = context.doc.lines[line.order - 1];
    if (previous !== undefined && previous.pageNumber === line.pageNumber && near(previous.x0, 75, 3.5) && previous.y0 > line.y0 - 12) return null;
    if (/^[\p{Lu}\d(“"]/u.test(text) && text.length >= 12 && !MATH_FONT.test(line.fontName)) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["recuo de parágrafo: abre um trecho de teoria"], closes: ["EXAMPLE"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

const spec: AlglinSpec = {
  id: "book-edo-reginaldo-v1",
  version: 1,
  label: "Reginaldo J. Santos — Introdução às Equações Diferenciais Ordinárias",
  description:
    'Introdução às Equações Diferenciais Ordinárias (Reginaldo J. Santos, UFMG, 2005), PDF de LaTeX: capítulos "Capítulo N", seções "N.M", subseções "N.M.K", exemplos "Exemplo N.K.", listas "Exercícios (respostas na página P)" com itens "S.n." e as resoluções no fim de cada capítulo (outro perfil). A conta é Computer Modern em pedaços: a visão lê o recorte do item.',
  prompts: { item: "nagreg-item", teoria: "nagreg-texto", exemplo: "nagreg-exemplo" },
  mathFont: MATH_FONT,
  bookPrompt: 'O documento é o Introdução às Equações Diferenciais Ordinárias de Reginaldo J. Santos: capítulo (CHAPTER), seção "N.M" (SECTION), subseção "N.M.K" (SUBSECTION), exemplo (EXAMPLE), lista "Exercícios" (EXERCISE_GROUP) e exercício "S.n." (QUESTION).',
  extend: { topMargin: 40, bottomMargin: 30 },
  contains: CONTAINS,
  singleColumn: true,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let listas = 0;
    for (const page of composed(sample)) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (isChapterLine(line)) aberturas++;
        else if (isBold(line) && near(line.size, 15.7, 0.8) && SECTION.test(text)) secoes++;
        else if (isBold(line) && near(line.size, 13.1, 0.7) && GROUP.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (aberturas * 4 + secoes * 3 + listas * 4) / (paginas * 0.6)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${listas} listas "Exercícios (respostas…)" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    const text = textOf(line);
    if (!isBold(line)) return false;
    return isChapterLine(line) || isTitleLine(line) || (near(line.size, 15.7, 0.8) && SECTION.test(text)) || (near(line.size, 13.1, 0.7) && (GROUP.test(text) || SUBSECTION.test(text))) || (near(line.size, 10.9, 0.6) && (EXAMPLE.test(text) || QUESTION.test(text)));
  },
  zones: zonesOf,
  prepare: composed,
};

export const bookEdoReginaldoV1 = alglinProfile(spec);
