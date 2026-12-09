import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { romanToNumber } from "../text";
import { relativeSize } from "../typography";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-lang-linear-algebra-v1` — *Linear Algebra*, 3ª ed., de Serge Lang (Springer, UTM), PDF **escaneado com uma
 * camada de OCR** (Acrobat Paper Capture): a camada acerta as palavras e perde ou desmonta a matemática, e a fórmula em
 * destaque quase sempre está fora dela. O texto vem da camada; a visão lê o item em que ela tem sinal de matemática, com o
 * recorte esticado até o próximo item para levar a fórmula (`alglin-en-kit.ts`, ADR 0022).
 *
 * O livro: capítulo ("CHAPTER" em 15,6 pt, o título em 27 pt e o número romano, que a camada perde, vem da sequência),
 * seção "I, §2. BASES" (capítulo romano, vírgula, §, número), "Example 3.", teoremas numerados pela seção ("Theorem 2.1.",
 * "Corollary 3.5."), e os exercícios no fim de cada seção sob "I, §1. EXERCISES" — numerados 1, 2, 3, recomeçando em cada
 * seção. O livro **não tem respostas**.
 *
 * **A chave estável** é o endereço do livro: `CHAPTER:<n>`, `SECTION:<capítulo>.<seção>`, `GROUP:<capítulo>.<seção>` (o
 * segundo bloco da mesma seção — "EXERCISES ON DIMENSION" depois de "ON MATRICES" — ganha `b`), `QUESTION:<grupo>:<número>`
 * e `QUESTION:<grupo>:<número>:<letra>`, `EXAMPLE:<seção>.<n>`, `SUBSECTION:<capítulo>:<rótulo>`. O apêndice é o capítulo
 * `A1` ("APP. EXERCISES" é o grupo `A1`).
 */

const SECTION = /^([IVX]{1,5}|APP\.?\s*[IVX]*)\s*,\s*§\s*(\d{1,2})\s*\.\s*(.*)$/;
const EXERCISES_TITLE = /^EXERCISES\b/i;
const EXAMPLE = /^Example\s+(\d{1,2})\s*\./;
const NUMBERED = /^(\d{1,2})\s*\.\s+(\S.*)$/;
const LETTER = /^\(\s?([a-z])\s?\)\s*(.*)$/;
const THEORY = /^(Theorem|Corollary|Lemma|Proposition|Definition)\s+(\d{1,2}\.\d{1,2})\s*\./;
/** Os títulos dos capítulos, do sumário do livro: a camada de OCR parte palavras ("Determ inants"). */
const CHAPTER_TITLES: Readonly<Record<string, string>> = {
  "1": "Vector Spaces",
  "2": "Matrices",
  "3": "Linear Mappings",
  "4": "Linear Maps and Matrices",
  "5": "Scalar Products and Orthogonality",
  "6": "Determinants",
  "7": "Symmetric, Hermitian, and Unitary Operators",
  "8": "Eigenvectors and Eigenvalues",
  "9": "Polynomials and Matrices",
  "10": "Triangulation of Matrices and Linear Maps",
  "11": "Polynomials and Primary Decomposition",
  "12": "Convex Sets",
  A1: "Complex Numbers",
  A2: "Iwasawa Decomposition and Others",
};
const HEAD_FRACTION = 0.052;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

const chapterOf = (context: WalkContext): { number: string; code: string } => {
  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  return { number: chapter?.number ?? "0", code: chapter?.number ?? "0" };
};
const sectionOf = (context: WalkContext): string | null => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? null;

/** O código do capítulo da linha de seção: "II" é 2, e "APP. I" é o apêndice `A1`. */
function chapterCode(prefix: string): string | null {
  const compact = squash(prefix).toUpperCase();
  if (compact.startsWith("APP")) {
    const roman = /[IVX]+/.exec(compact.slice(3))?.[0];
    return `A${roman ? (romanToNumber(roman) ?? 1) : 1}`;
  }
  const n = romanToNumber(compact);
  return n === null ? null : String(n);
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line, style } = context;
  const text = squash(line.text.normalize("NFC"));
  const ratio = relativeSize(line, style);

  // "CHAPTER" (corpo 15,6) e o título (27,2) logo abaixo; "APPENDIX" abre o apêndice.
  const opener = /^(CHAPTER|APPENDIX)(?:\s+([IVX]+))?$/.exec(text);
  if (opener && line.size >= 13) {
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 17) break;
      title.push(squash(next.text));
    }
    const appendix = opener[1] === "APPENDIX";
    const previous = context.lastSibling("CHAPTER");
    const sequence = previous?.number && /^\d+$/.test(previous.number) ? Number.parseInt(previous.number, 10) + 1 : 1;
    const roman = opener[2] ? romanToNumber(opener[2]) : null;
    const appendixIndex = [...context.doc.lines].filter((other) => /^APPENDIX/.test(squash(other.text)) && other.order <= line.order && other.size >= 13).length;
    const code = appendix ? `A${roman ?? appendixIndex}` : String(roman ?? sequence);
    return {
      kind: "CHAPTER",
      label: appendix ? `Appendix ${code.slice(1)}` : `Chapter ${code}`,
      number: code,
      title: CHAPTER_TITLES[code] ?? (title.length > 0 ? title.join(" ") : appendix ? `Appendix ${code.slice(1)}` : `Chapter ${code}`),
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: 0.95, continuity: 0.9 },
      evidence: ['"CHAPTER" em corpo de título', title.length > 0 ? "o nome logo abaixo" : "sem o nome na camada", appendix ? "apêndice" : roman ? "o número romano está na camada" : "o número é a sequência dos capítulos"],
    };
  }

  const section = SECTION.exec(text);
  // "III, §5." sozinho é uma remissão no meio do texto, não o título de uma seção: o título tem palavras.
  if (section && line.size >= 12.4 && !/^\[/.test(text) && (section[3]!.match(/\p{L}/gu) ?? []).length >= 3) {
    const code = chapterCode(section[1]!);
    const sectionNumber = Number.parseInt(section[2]!, 10);
    if (code !== null) {
      const title: string[] = [section[3]!.trim()];
      // O título que continua na linha de baixo, no mesmo corpo e em maiúsculas ("COMPOSITION AND INVERSE OF LINEAR" / "MAPPINGS").
      const next = context.peek(1);
      if (next && next.pageNumber === line.pageNumber && Math.abs(next.size - line.size) <= 0.6 && /^[A-Z][A-Z ,'’-]+$/.test(squash(next.text)) && next.y0 - line.y1 < line.size * 1.2) title.push(squash(next.text));
      const heading = title.join(" ");
      if (EXERCISES_TITLE.test(heading)) {
        return {
          kind: "EXERCISE_GROUP",
          label: `${code}.${sectionNumber}`,
          number: `${code}.${sectionNumber}`,
          title: "Exercises",
          extent: "until-boundary",
          lines: title.length,
          confidence: { pattern: 0.95, typography: 0.9 },
          evidence: [`bloco de exercícios da seção ${code}.${sectionNumber}`],
          metadata: { sectionCode: `${code}.${sectionNumber}`, ...(heading.length > 9 ? { subtitle: heading.slice(9).trim() } : {}) },
        };
      }
      return {
        kind: "SECTION",
        label: `§${sectionNumber}`,
        number: `${code}.${sectionNumber}`,
        title: heading,
        extent: "heading",
        lines: title.length,
        confidence: { pattern: 0.95, typography: 0.9 },
        evidence: [`seção "${squash(section[1]!)}, §${sectionNumber}"`, `corpo ${ratio.toFixed(2)}× o do livro`],
      };
    }
  }

  // "APP. EXERCISES": o bloco de exercícios do apêndice (a seção não tem número).
  if (/^APP\.?\s+EXERCISES$/.test(text)) {
    const chapter = chapterOf(context).code;
    return {
      kind: "EXERCISE_GROUP",
      label: chapter,
      number: chapter,
      title: "Exercises",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8 },
      evidence: ["exercícios do apêndice"],
      metadata: { sectionCode: chapter },
    };
  }

  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  const example = EXAMPLE.exec(text);
  if (example && !inGroup) {
    const sectionCode = sectionOf(context) ?? chapterOf(context).code;
    return {
      kind: "EXAMPLE",
      label: `Example ${example[1]}`,
      number: `${sectionCode}.${example[1]}`,
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.95, layout: 0.85 },
      evidence: ["\"Example N.\" seguido do desenvolvimento"],
    };
  }

  const numbered = NUMBERED.exec(text);
  if (numbered && inGroup) {
    const number = Number.parseInt(numbered[1]!, 10);
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    // A numeração recomeça em 1 em cada bloco; seguir o anterior é a evidência forte, e pular até 2 é o OCR que perdeu um número.
    if (number === before + 1 || (number > before && number <= before + 2 && before > 0)) {
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, typography: 0.85 },
        evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && context.open.at(-1)?.kind === "EXERCISE") {
    const previous = context.lastSibling("ITEM");
    const expected = previous?.number ? String.fromCharCode(previous.number.charCodeAt(0) + 1) : "a";
    if (letter[1] === expected) {
      return {
        kind: "ITEM",
        label: `(${letter[1]})`,
        number: letter[1] ?? null,
        title: null,
        extent: "paragraph",
        lines: 1,
        confidence: { pattern: 0.9, layout: 0.85 },
        evidence: ["letra entre parênteses, na sequência do exercício"],
      };
    }
  }

  // O enunciado vem em itálico; "Corollary 3.6. The assertion…" no meio da prosa é uma remissão, e não abre item de teoria.
  const theory = THEORY.exec(text);
  if (theory && !inGroup && (line.italic || line.bold)) {
    const title = `${theory[1]} ${theory[2]}`;
    return {
      kind: "SUBSECTION",
      label: `${title}.`,
      number: theory[2] ?? null,
      title,
      extent: "paragraph",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8 },
      evidence: [`item de teoria: ${title}`],
    };
  }
  return null;
}

/** A abertura do livro (capa, sumário, prefácio) e o índice (a partir da página que abre com "Index") saem. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => /^CHAPTER\b/.test(squash(line.text)) && line.size >= 13));
  const index = [...pages].reverse().find((page) => page.lines.some((line) => squash(line.text) === "Index" && line.size >= 14));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, créditos, sumário)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (index) zones.push({ label: "Índice remissivo", from: index.pageNumber, skip: true });
  return zones;
}

export const bookLangLinearAlgebraV1: CaptureProfile = {
  id: "book-lang-linear-algebra-v1",
  version: 2,
  label: "Lang — Linear Algebra",
  documentKind: "BOOK",
  description:
    'Linear Algebra, 3ª ed. (Serge Lang), escaneado com camada de OCR: capítulo, seção "I, §2", exemplos, teoremas e o bloco "EXERCISES" de cada seção, com a chave "seção + número + letra". O texto vem da camada; a visão lê o item com sinal de matemática, com o recorte até a fórmula em destaque. O livro não tem respostas.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  score(sample) {
    const pages = Math.max(1, sample.length);
    let sections = 0;
    let examples = 0;
    let groups = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = squash(line.text);
        const match = SECTION.exec(text);
        if (match && EXERCISES_TITLE.test(match[3]!)) groups++;
        else if (match) sections++;
        else if (EXAMPLE.test(text)) examples++;
      }
    }
    return {
      score: Math.min(1, (sections * 2 + examples + groups * 3) / (pages * 1.5)),
      evidence: `${sections} seções "I, §N", ${examples} exemplos e ${groups} blocos "EXERCISES" em ${pages} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    // A cabeça corrente ("BASES", "[I, §2]", o número da página) cai no meio do texto do item que vira a página: sai dele.
    const heights = new Map(context.pages.map((page) => [page.pageNumber, page.height]));
    const headless = drafts.map((draft) => {
      if (draft.lines.length === 0) return draft;
      const body = draft.lines.filter((line) => line.y0 >= (heights.get(line.pageNumber) ?? 792) * HEAD_FRACTION);
      return body.length === draft.lines.length || body.length === 0 ? draft : { ...draft, text: body.map((line) => line.text).join("\n") };
    });
    // O segundo bloco de exercícios da mesma seção ("EXERCISES ON DIMENSION") ganha `b`, `c`: o primeiro conserva o código da seção.
    const seen = new Map<string, number>();
    const regrouped = headless.map((draft) => {
      if (draft.kind !== "EXERCISE_GROUP" || draft.number === null) return draft;
      const count = (seen.get(draft.number) ?? 0) + 1;
      seen.set(draft.number, count);
      return count === 1 ? draft : { ...draft, number: `${draft.number}${String.fromCharCode(96 + count)}` };
    });
    const keyed = rekey(regrouped, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") return draft.number === null ? null : `EXAMPLE:${draft.number}`;
      if (draft.kind === "SUBSECTION") return draft.number === null || draft.title === null ? null : `SUBSECTION:${draft.title.replace(/\s+/g, "-")}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed)), context.pages);
    return filled.map((draft) => {
      const prompt = draft.kind === "EXERCISE" ? "alglin-en-item" : "alglin-en-teoria";
      return withVisionCriterionEn(draft, prompt, gapped.has(draft.key) ? ["display formula (gap)"] : []);
    });
  },

  isProtected(line, style) {
    const text = squash(line.text.normalize("NFC"));
    const ratio = relativeSize(line, style);
    return (/^(CHAPTER|APPENDIX)\b/.test(text) && line.size >= 13) || (SECTION.test(text) && ratio >= 1.0) || EXAMPLE.test(text) || /^APP\.?\s+EXERCISES$/.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Linear Algebra, de Serge Lang: capítulo, seção \"I, §2\", exemplo, teorema, bloco de exercícios (EXERCISE_GROUP) e exercício numerado com partes (a), (b)."),
};
