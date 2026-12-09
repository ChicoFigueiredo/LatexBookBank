import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildAlglinItems, ENGLISH, rectOf, type AlglinContext, type AlglinDialect, type AlglinEvent, type AlglinLabel, type AlglinOpening } from "./alglin-teo-kit";
import { plainOf } from "./algebra-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-alglin-friedberg-v1` — *Linear Algebra*, 4ª ed., de Friedberg, Insel e Spence (Pearson, 2003), 616 páginas, PDF de LaTeX
 * (Computer Modern, 407×629 pt). A camada de texto é boa: a conta é refeita pela geometria dos glifos (`alglin-kit.ts`), e só o que
 * ela não explica (matriz com delimitador alto, expoente empilhado) vai à visão.
 *
 * O livro, como o PDF o entrega:
 *
 *     N                       abertura de capítulo: o número em CMSSBX de 39,7 pt e o título em CMSSBX de 24,7 pt, com a lista
 *                             das seções logo abaixo (CMSS10, que não é corpo)
 *     N.M TÍTULO              seção, em maiúsculas CMSSBX de 9,9 pt (N.M* é a opcional)
 *     Definitions. / Theorem N.M (Nome). / Corollary N. / Lemma   rótulos em negrito que abrem o parágrafo; o enunciado vai
 *                             até o fim do parágrafo e a demonstração ("Proof.") até o quadradinho desenhado na margem
 *     Example N               o exemplo, sozinho numa linha em CMBX; vai até o losango "♦" que o fecha
 *     EXERCISES               o bloco de exercícios da seção (CMSSBX centrado); "1." a "N.", com as partes "(a)", "(b)" dentro
 *     INDEX OF DEFINITIONS FOR CHAPTER N    fecha o capítulo
 *     Appendices              apêndices A a E: zona ignorada
 *     Answers to Selected Exercises         as respostas dos exercícios selecionados: outro perfil (`book-alglin-friedberg-respostas-v1`)
 *
 * **A chave estável** do exercício é a seção + o número: `QUESTION:1.6:5` (o exercício 5 da seção 1.6); o grupo é `GROUP:1.6`. A
 * subquestão acrescenta a letra depois da aprovação (ADR 0012). O exemplo, `EXAMPLE:1.6:6` (o Example 6 da seção 1.6).
 */

const BIG_NUMBER = 30;
const CMSSBX = /^CMSSBX/;
const isBoldFace = (s: TextSpan): boolean => /^CMBX|^CMSSBX/.test(s.fontName);

export const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();

const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "with", "from", "into"]);
/** "BASES AND DIMENSION" vira "Bases and Dimension". */
export function titleCase(upper: string): string {
  return upper
    .toLowerCase()
    .split(/\s+/)
    .map((word, index) => (index > 0 && SMALL_WORDS.has(word) ? word : word.replace(/^(\p{L})/u, (m) => m.toUpperCase())))
    .join(" ")
    .replace(/\bLu\b/g, "LU")
    .replace(/\bQr\b/g, "QR");
}

function openingOf(_page: PageModel, spans: readonly TextSpan[]): AlglinOpening | null {
  const number = spans.find((s) => CMSSBX.test(s.fontName) && s.size >= BIG_NUMBER && /^\d{1,2}$/.test(s.text.trim()));
  if (!number) return null;
  const title = spans.filter((s) => CMSSBX.test(s.fontName) && s.size >= 22 && s.size < BIG_NUMBER && s.text.trim() !== "").sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (title.length === 0) return null;
  const text = title.map(textOf).join(" ").replace(/\s+/g, " ").trim();
  // A lista das seções do capítulo, entre o título e a primeira seção, não é corpo.
  const bottom = Math.max(...title.map((s) => s.baseline));
  const heading = spans.filter((s) => CMSSBX.test(s.fontName) && s.size >= 9 && s.size <= 12.5 && s.baseline > bottom && /^[A-Z][A-Z\s,'’:-]{3,}$/.test(s.text.trim())).sort((a, b) => a.baseline - b.baseline)[0];
  const toc = spans.filter((s) => s.baseline > bottom + 2 && s.baseline < (heading?.baseline ?? bottom) - 2);
  return { number: number.text.trim(), title: text, spans: [number, ...title, ...toc], rect: rectOf([number, ...title]) };
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const has = (page: PageModel, pattern: RegExp, minSize: number): boolean => page.lines.some((line) => line.size >= minSize && pattern.test(line.text.normalize("NFC").trim()));
  const opener = sorted.find((page) => openingOf(page, page.lines.flatMap((line) => line.spans)) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]!.pageNumber;
  if (opener.pageNumber > first) zones.push({ label: "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const appendices = sorted.find((page) => page.pageNumber > opener.pageNumber && has(page, /^Appendices$/, 22));
  const answers = sorted.find((page) => page.pageNumber > opener.pageNumber && has(page, /^Answers$/, 22));
  if (appendices) zones.push({ label: "Apêndices", from: appendices.pageNumber, skip: true });
  if (answers) zones.push({ label: "Answers to Selected Exercises", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  return zones;
}

const SECTION = /^(\d{1,2}\.\d{1,2})[*∗]?\s+(\S.*)$/;
const THEOREM = /^(Theorem|Corollary|Lemma|Proposition)\s+(\d+(?:\.\d+)?)\s*(?:\(([^)]*)\))?\s*\./;
const DEFINITION = /^Definitions?\s*\./;
const PROOF = /^Proof\b/;
const EXAMPLE = /^Example\s+(\d{1,2})$/;

function classify(context: AlglinContext): AlglinEvent | null {
  const { band, plain, first, section, mode } = context;
  const lead = textOf(first);
  const heavy = isBoldFace(first);
  if (heavy && CMSSBX.test(first.fontName) && first.size >= 9 && first.size <= 12.5) {
    if (/^INDEX OF DEFINITIONS/i.test(plain)) return { t: "end" };
    if (plain === "EXERCISES") return { t: "exercises", group: section?.number ?? context.chapter?.number ?? "0" };
    const m = SECTION.exec(plain);
    if (m && !/[a-z]{2}/.test(m[2]!)) {
      const next = context.next[0];
      const wraps = next !== undefined && leadFont(next) && next.y0 - band.y1 < 8 && !SECTION.test(plainOf(next.spans).trim()) && !/^EXERCISES$/.test(plainOf(next.spans).trim());
      return { t: "section", level: "SECTION", number: m![1]!, title: titleCase(wraps ? `${m![2]} ${plainOf(context.next[0]!.spans).trim()}` : m![2]!), ...(wraps ? { extraBands: 1 } : {}) };
    }
  }
  if (mode === "exercises") {
    const m = /^(\d{1,3})\.[†‡∗*]?\d?(?:\s|$)/.exec(plain);
    if (m && ((first.x0 >= 36 && first.x0 <= 52) || (first.x0 >= 150 && first.x0 <= 215 && context.lastQuestion !== null && Number.parseInt(m[1]!, 10) === context.lastQuestion + 1))) {
      const n = Number.parseInt(m[1]!, 10);
      const last = context.lastQuestion;
      if ((last === null && n <= 2) || (last !== null && ((n > last && n <= last + 4) || (n === 1 && last > 1)))) return { t: "question", number: String(n), label: `${n}.` };
    }
    return null;
  }
  if (mode !== "theory") return null;
  // Os rótulos de teoria abrem o parágrafo (recuado), em negrito.
  const example = heavy ? EXAMPLE.exec(plain) : null;
  if (example) {
    const label: AlglinLabel = { role: "example", label: `Example ${example[1]}`, number: example[1]!, title: null, unique: `${section?.number ?? context.chapter?.number ?? "0"}:${example[1]}` };
    return { t: "label", label };
  }
  if (first.x0 < 46) return null;
  const theorem = heavy ? THEOREM.exec(lead + " " + plain.slice(lead.length).trim()) ?? THEOREM.exec(plain) : null;
  if (theorem) {
    const [, kind, number, name] = theorem;
    const label: AlglinLabel = {
      role: "statement",
      label: `${kind} ${number}`,
      number: number!,
      title: `${kind} ${number}${name ? ` (${name.trim()})` : ""}`,
      unique: null,
    };
    return { t: "label", label };
  }
  if (heavy && DEFINITION.test(plain)) return { t: "label", label: { role: "statement", label: "Definition", number: null, title: "Definition", unique: null } };
  if (PROOF.test(plain) && /^Proof(?:\s+of\b[^.]*)?\./.test(plain)) return { t: "label", label: { role: "proof", label: "Proof", number: null, title: "Proof", unique: null } };
  return null;
}

const leadFont = (band: { readonly spans: readonly TextSpan[] }): boolean => band.spans.some((s) => CMSSBX.test(s.fontName) && s.size >= 9 && s.size <= 12.5);

export const FRIEDBERG: AlglinDialect = {
  code: "friedberg",
  lang: ENGLISH,
  headerBaseline: 50,
  footerBaseline: 590,
  left: 37,
  right: 369,
  indent: 12,
  geometry: true,
  splitColumns: true,
  proseFont: /^(CMR10|CMSL10|CMTI10|CMBX10|CMBXSL10|CMR9|CMTI9)$/,
  zones: zonesOf,
  opening: openingOf,
  // A lista de seções da abertura do capítulo (CMSS10), a nota de rodapé (corpo de 8,9 pt) e o desenho de linhas.
  isSide: (span) => span.size < 9.3 && /CMR9|CMTI9|CMSL9|CMBX9/.test(span.fontName),
  isFigureFont: (span) => /LINEW|LASY/i.test(span.fontName),
  classify,
  blockEnds: (block, band) => block.label.role === "example" && /♦\s*$/.test(plainOf(band.spans).trim()),
  spansParagraphs: (label) => label.role !== "statement",
  prompts: { item: "alglin-teo-item", teoria: "alglin-teo-teoria", exemplo: "alglin-teo-exemplo" },
  digitalGuard: true,
  figure: { minWidth: 36, minHeight: 30, maxWidth: 300 },
  proofEndsAtMark: true,
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookAlglinFriedbergV1: CaptureProfile = {
  id: "book-alglin-friedberg-v1",
  version: 1,
  label: "Friedberg, Insel e Spence — Linear Algebra",
  documentKind: "BOOK",
  description:
    'Linear Algebra, 4ª ed. (Friedberg, Insel e Spence), PDF de LaTeX: capítulos, seções "N.M TÍTULO", a teoria (definições, teoremas, demonstrações) em itens rotulados, exemplos "Example N" até o losango, exercícios "N." por seção com as partes (a), (b). Conta refeita pela geometria dos glifos; a visão lê só o que a geometria não explica.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.normalize("NFC").trim();
        if (line.size >= BIG_NUMBER && CMSSBX.test(line.fontName) && /^\d{1,2}$/.test(text)) aberturas++;
        else if (CMSSBX.test(line.fontName) && SECTION.test(text) && !/[a-z]{2,}/.test(text)) secoes++;
        else if (/^CMBX/.test(line.fontName) && (EXAMPLE.test(text) || THEOREM.test(text))) rotulos++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 4 + secoes * 2 + rotulos) / (paginas * 1.5)),
      evidence: `${aberturas} aberturas de capítulo (CMSSBX de 39,7 pt), ${secoes} seções "N.M TÍTULO" e ${rotulos} rótulos "Example N" / "Theorem N.M" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: (pages) => buildAlglinItems(pages, FRIEDBERG),

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Linear Algebra de Friedberg, Insel e Spence, em inglês: capítulo (CHAPTER), seção "N.M" (SECTION), teoria (CONTENT, EXAMPLE), bloco "EXERCISES" (EXERCISE_GROUP) e exercício "N." (QUESTION).',
    ),
};
