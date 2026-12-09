import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-strang-linear-algebra-v1` — *Linear Algebra and Its Applications* (Gilbert Strang, 3ª ed.), PDF **só imagem**: o
 * livro foi reconhecido pelo OCR do app (ADR 0014, `ocrmypdf`/tesseract, inglês), e a camada que sobra é uma fonte sem
 * negrito nem tamanho confiável (o corpo varia de 6 a 17 pt de uma página para outra). Por isso o perfil não usa
 * tipografia: usa o **texto** e a **sequência**, e o que o livro tem de fixo — o sumário.
 *
 * O livro:
 *  - capítulo: o título em maiúsculas ("MATRICES AND GAUSSIAN ELIMINATION") numa página de abertura; o número é a sequência
 *    (1 a 8, e os apêndices A e B), e o título é o do sumário;
 *  - seção: "THE GEOMETRY OF LINEAR EQUATIONS ■ 1.2", título em maiúsculas com o número no fim; o OCR troca o quadrado por
 *    "Mf", "M" ou "@", e às vezes erra o número, então a seção é achada pelo **título** do sumário (das seções ainda por vir
 *    no capítulo) ou pelo número esperado;
 *  - o enunciado em destaque: "1A The product Ax…", capítulo mais letra (item de teoria);
 *  - os exercícios: "EXERCISES" no fim da seção, numerados `capítulo.seção.número` ("1.3.12", que o OCR lê "41.3.2" ou
 *    "4.3.4"), mais "REVIEW EXERCISES: Chapter N" no fim do capítulo, numerados `capítulo.número` e com o número na margem.
 *
 * **A chave estável**: `CHAPTER:<n>`, `SECTION:<n.m>`, `GROUP:<n.m>` (`GROUP:<n>.RE` na revisão, `GROUP:A` no apêndice),
 * `QUESTION:<grupo>:<número>` e `…:<letra>`, `SUBSECTION:<1A>`. O grupo de uma seção sem o título "EXERCISES" na camada é
 * sintetizado quando o `…1` aparece. As respostas do fim ("Solutions to Selected Exercises") têm perfil próprio.
 */

const CHAPTERS: readonly { readonly number: string; readonly title: string; readonly head: string; readonly alt?: readonly string[] }[] = [
  { number: "1", title: "Matrices and Gaussian Elimination", head: "MATRICESAND" },
  { number: "2", title: "Vector Spaces and Linear Equations", head: "VECTORSPACES" },
  { number: "3", title: "Orthogonality", head: "ORTHOGONALIT" },
  { number: "4", title: "Determinants", head: "DETERMINANT" },
  { number: "5", title: "Eigenvalues and Eigenvectors", head: "EIGENVALUES" },
  { number: "6", title: "Positive Definite Matrices", head: "POSITIVEDEFI" },
  { number: "7", title: "Computations with Matrices", head: "COMPUTATIONS" },
  { number: "8", title: "Linear Programming and Game Theory", head: "LINEARPROGRAMM", alt: ["PROGRAMMINGAND", "GAMETHEORY"] },
  { number: "A", title: "The Singular Value Decomposition and the Pseudoinverse", head: "APPENDIXA" },
  { number: "B", title: "The Jordan Form", head: "APPENDIXB" },
];

const SECTIONS: Readonly<Record<string, readonly string[]>> = {
  "1": ["Introduction", "The Geometry of Linear Equations", "An Example of Gaussian Elimination", "Matrix Notation and Matrix Multiplication", "Triangular Factors and Row Exchanges", "Inverses and Transposes", "Special Matrices and Applications"],
  "2": ["Vector Spaces and Subspaces", "The Solution of m Equations in n Unknowns", "Linear Independence, Basis, and Dimension", "The Four Fundamental Subspaces", "Networks and Incidence Matrices", "Linear Transformations"],
  "3": ["Perpendicular Vectors and Orthogonal Subspaces", "Inner Products and Projections Onto Lines", "Projections and Least Squares Approximations", "Orthogonal Bases, Orthogonal Matrices, and Gram-Schmidt Orthogonalization", "The Fast Fourier Transform", "Review and Preview"],
  "4": ["Introduction", "The Properties of the Determinant", "Formulas for the Determinant", "Applications of Determinants"],
  "5": ["Introduction", "The Diagonal Form of a Matrix", "Difference Equations and the Powers A^k", "Differential Equations and the Exponential e^{At}", "Complex Matrices: Symmetric vs. Hermitian and Orthogonal vs. Unitary", "Similarity Transformations"],
  "6": ["Minima, Maxima, and Saddle Points", "Tests for Positive Definiteness", "Semidefinite and Indefinite Matrices; Ax = λMx", "Minimum Principles and the Rayleigh Quotient", "The Finite Element Method"],
  "7": ["Introduction", "The Norm and Condition Number of a Matrix", "The Computation of Eigenvalues", "Iterative Methods for Ax = b"],
  "8": ["Linear Inequalities", "The Simplex Method and Karmarkar's Method", "The Theory of Duality", "Network Models", "Game Theory and the Minimax Theorem"],
};

/** O título de seção sem o número e o quadrado que o OCR leu como "M", "Mf", "M@": "1.3 M@ AN EXAMPLE…" ou "… EQUATIONS ■ 1.2". */
const headingBody = (text: string): string => text.replace(/^\d\.\d\.?\s+\S{1,3}\s+/, "").replace(/\s+\S{1,3}\s+\d\.\d$/, "");
const letters = (text: string): string => text.normalize("NFC").toUpperCase().replace(/[^A-Z]/g, "");
const upperRatio = (text: string): number => {
  const all = text.match(/\p{L}/gu) ?? [];
  return all.length === 0 ? 0 : all.filter((char) => char === char.toUpperCase() && char !== char.toLowerCase()).length / all.length;
};

const EXERCISES_HEAD = /^E[XK]ERC[I1L]SES\.?$/;
const REVIEW_HEAD = /^REVIEW\s*EXERCISES\s*[:;]?\s*Chapter\s*(\d)\b/;
/** "1.3.12" na camada: o OCR põe um dígito na frente ("41.3.2"), troca o capítulo ("4.3.4") ou ponto por vírgula. */
const EXERCISE = /^\W{0,2}(\d{1,2})[.,]\s?(\d)[.,]\s?(\d{1,2})\b\s*(.*)$/;
/** O OCR perde o primeiro ponto ("55.3" é o 5.5.3, "2412" é o 2.4.12): só vale na sequência exata. */
const EXERCISE_LOOSE = /^\W{0,2}(\d)[.,]?\s?(\d)[.,]?\s?(\d{1,2})\b\s*(.*)$/;
const APPENDIX_EXERCISE = /^\W{0,2}([AB])[.,]\s?(\d{1,2})\b\s*(.*)$/;
const LETTER = /^\(\s?([a-z])\s?\)\s*(.*)$/;
const BOX = /^(\d)([A-Z])\s+(\p{Lu}\p{Ll}.*)$/u;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "SUBSECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  SECTION: ["CONTENT", "SUBSECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  SUBSECTION: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";
const sectionOf = (context: WalkContext): string | null => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? null;

/** A linha da camada que continua o título (em maiúsculas, logo abaixo, no mesmo corpo). */
function continuation(context: WalkContext, line: TextLine, max: number): number {
  let consumed = 0;
  for (let offset = 1; offset <= max; offset++) {
    const next = context.peek(offset);
    if (!next || next.pageNumber !== line.pageNumber) break;
    const previous = offset === 1 ? line : context.peek(offset - 1)!;
    if (upperRatio(next.text) < 0.8 || (next.text.match(/\p{L}/gu) ?? []).length < 3 || next.y0 - previous.y1 > line.size * 1.5 || Math.abs(next.size - line.size) > line.size * 0.4) break;
    consumed++;
  }
  return consumed;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.normalize("NFC").replace(/\s+/g, " ").trim();
  const compact = letters(text);
  const chapter = chapterOf(context);
  const page = context.doc.pages.find((entry) => entry.pageNumber === line.pageNumber);
  const upper = upperRatio(text) >= 0.8 && compact.length >= 4;

  // O capítulo: o próximo da sequência, pelo começo do título em maiúsculas (ou "APPENDIX A").
  if (upper && page && line.y0 <= page.height * 0.4) {
    const at = CHAPTERS.findIndex((entry) => entry.number === chapter);
    const next = CHAPTERS[chapter === "0" ? 0 : at + 1];
    // O título parte em duas ou três linhas ("LINEAR" / "PROGRAMMING" / "AND GAME THEORY"): o começo vale a junção delas.
    const joined = [compact, ...[1, 2].map((offset) => letters(context.peek(offset)?.text ?? ""))].join("");
    if (next && (joined.startsWith(next.head) || (next.alt ?? []).some((alt) => joined.startsWith(alt)))) {
      const extra = next.number >= "A" ? 0 : continuation(context, line, 2);
      return {
        kind: "CHAPTER",
        label: next.number >= "A" ? `Appendix ${next.number}` : `Chapter ${next.number}`,
        number: next.number,
        title: next.title,
        extent: "heading",
        lines: 1 + extra,
        confidence: { pattern: 0.9, typography: 0.8, continuity: 0.9 },
        evidence: ["título do capítulo em maiúsculas", "o número é a sequência dos capítulos"],
      };
    }
  }

  // A seção: o título do sumário (de uma das seguintes do capítulo), ou o número esperado depois do quadrado que o OCR leu mal.
  const sections = SECTIONS[chapter];
  const body = headingBody(text);
  const bodyLetters = letters(body);
  if (sections && bodyLetters.length >= 4 && upperRatio(body) >= 0.8) {
    const current = sectionOf(context);
    const currentIndex = current === null ? 0 : Number.parseInt(current.split(".")[1]!, 10);
    for (let index = currentIndex; index < sections.length; index++) {
      const title = sections[index]!;
      const head = letters(title).slice(0, 9);
      const numbered = new RegExp(`(^${chapter}\\.${index + 1}\\b)|(\\s${chapter}\\.${index + 1}$)`).test(text);
      const generic = index + 1 === currentIndex + 1; // "Introduction" só vale como a próxima
      if ((bodyLetters.startsWith(head) && (head !== "INTRODUCT" || generic)) || (numbered && generic)) {
        const code = `${chapter}.${index + 1}`;
        const extra = numbered ? 0 : continuation(context, line, 2);
        return {
          kind: "SECTION",
          label: code,
          number: code,
          title,
          extent: "heading",
          lines: 1 + extra,
          confidence: { pattern: 0.9, typography: 0.8, continuity: current === null && index === 0 ? 0.9 : 0.85 },
          evidence: ["título da seção em maiúsculas, o do sumário", `seção ${code}`],
        };
      }
    }
  }

  const review = REVIEW_HEAD.exec(text);
  if (review && review[1] === chapter) {
    return {
      kind: "EXERCISE_GROUP",
      label: `${chapter}.RE`,
      number: `${chapter}.RE`,
      title: "Review Exercises",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.8 },
      evidence: ["REVIEW EXERCISES do fim do capítulo"],
      closes: ["SECTION"],
    };
  }

  if (EXERCISES_HEAD.test(compact === "" ? "" : compact) && text.length <= 14) {
    const code = sectionOf(context) ?? chapter;
    return {
      kind: "EXERCISE_GROUP",
      label: code,
      number: code,
      title: "Exercises",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.7 },
      evidence: ["título EXERCISES no fim da seção"],
    };
  }

  const open = context.open.at(-1)?.kind;
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  const previousExercise = context.lastSibling("EXERCISE");
  const before = previousExercise?.number ? Number.parseInt(previousExercise.number, 10) : 0;
  const inReview = group?.number?.endsWith(".RE") === true;

  // Exercício da seção: "1.3.12 …", seguindo a sequência (o OCR erra o capítulo e a seção, nunca o número da ponta).
  const strict = EXERCISE.exec(text);
  const loose = strict ? null : EXERCISE_LOOSE.exec(text);
  const exercise = strict ?? (loose && Number.parseInt(loose[3]!, 10) === before + 1 && before > 0 && loose[2] === sectionOf(context)?.split(".")[1] ? loose : null);
  if (exercise && !inReview && (open === "SECTION" || open === "EXERCISE_GROUP" || open === "EXERCISE" || open === "ITEM")) {
    const section = sectionOf(context);
    const read = Number.parseInt(exercise[3]!, 10);
    // O que o OCR confunde é o capítulo e o último algarismo ("4.3.4" é o 1.3.1): a seção do meio, que bate com a aberta, é a evidência.
    const sameSection = section !== null && (exercise[2] === section.split(".")[1] || exercise[1]!.endsWith(chapter));
    // O número impresso vale quando sobe (os que o OCR perdeu ficam de fora); só o que não sobe (repetido, lido errado) segue a sequência.
    const inSequence = read > before && (before > 0 ? read <= before + 25 : read <= 3);
    if (sameSection && exercise[2] === section!.split(".")[1] && (inSequence || read > before || before === 0)) {
      const n = inSequence ? read : before + 1;
      return {
        kind: "EXERCISE",
        label: `${n}.`,
        number: String(n),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: n === before + 1 ? 0.95 : 0.7, typography: 0.7 },
        evidence: [`número ${exercise[1]}.${exercise[2]}.${read} no começo da linha, na sequência da seção`, ...(inSequence ? [] : [`o OCR leu ${read}; vale a sequência (${n})`])],
        metadata: { printed: `${section}.${n}`, ...(inSequence ? {} : { renumbered: read }) },
      };
    }
  }

  // Apêndice: "A.1", "B.3".
  const appendix = APPENDIX_EXERCISE.exec(text);
  if (appendix && appendix[1] === chapter) {
    const n = Number.parseInt(appendix[2]!, 10);
    if (n === before + 1 || (n > before && n <= before + 2 && before > 0)) {
      return {
        kind: "EXERCISE",
        label: `${n}.`,
        number: String(n),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.85, continuity: 0.9, typography: 0.6 },
        evidence: [`número ${chapter}.${n} do apêndice`],
        metadata: { printed: `${chapter}.${n}` },
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && open === "EXERCISE") {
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
        confidence: { pattern: 0.85, layout: 0.8 },
        evidence: ["letra entre parênteses, na sequência do exercício"],
      };
    }
  }

  const box = BOX.exec(text);
  if (box && box[1] === chapter && group === undefined) {
    return {
      kind: "SUBSECTION",
      label: `${box[1]}${box[2]}`,
      number: `${box[1]}${box[2]}`,
      title: `${box[1]}${box[2]}`,
      extent: "paragraph",
      lines: 1,
      confidence: { pattern: 0.8, typography: 0.6 },
      evidence: [`enunciado em destaque ${box[1]}${box[2]}`],
    };
  }
  return null;
}

/**
 * Abertura (capa, sumário, prefácio) e o que vem depois do apêndice B (o apêndice C é código de computador; as referências,
 * as soluções e o índice têm perfil próprio ou nenhum) saem.
 */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => letters(line.text).startsWith("MATRICESAND") && line.y0 <= page.height * 0.4 && upperRatio(line.text) >= 0.8));
  const codes = pages.find((page) => page.lines.some((line) => /^APPENDIX\s*C\b/.test(line.text.replace(/\s+/g, " ").trim().toUpperCase()) && line.y0 <= page.height * 0.4));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (codes) zones.push({ label: "Apêndice C, referências, soluções e índice", from: codes.pageNumber, skip: true });
  return zones;
}

/** Agrupa o exercício sem título "EXERCISES" na camada: o grupo da seção nasce no primeiro exercício solto. */
function withGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  const groupOf = new Map<string, DraftItem>();
  for (const draft of drafts) {
    if (draft.kind === "EXERCISE_GROUP" && draft.number !== null) {
      groupOf.set(`${draft.parentKey}|${draft.number}`, draft);
      out.push(draft);
      continue;
    }
    if (draft.kind === "EXERCISE") {
      const parent = drafts.find((other) => other.key === draft.parentKey);
      if (parent && parent.kind !== "EXERCISE_GROUP") {
        const code = parent.kind === "SECTION" ? (parent.number ?? "") : (parent.number ?? "");
        const known = groupOf.get(`${parent.key}|${code}`);
        const group: DraftItem =
          known ??
          ({
            ...draft,
            key: `GROUP:${code}`,
            parentKey: parent.key,
            kind: "EXERCISE_GROUP",
            originalLabel: code,
            number: code,
            title: "Exercises",
            text: "Exercises",
            latex: null,
            needsMath: false,
            regions: draft.regions.slice(0, 1),
            evidence: ["o título EXERCISES não está na camada de OCR; o primeiro exercício abre o grupo"],
            confidenceParts: { continuity: 0.85, layout: 0.6 },
            metadata: { synthetic: 1 },
            lines: [],
          } satisfies DraftItem);
        if (known === undefined) {
          groupOf.set(`${parent.key}|${code}`, group);
          out.push(group);
        }
        out.push({ ...draft, parentKey: group.key });
        continue;
      }
    }
    out.push(draft);
  }
  return out;
}


/**
 * Os "REVIEW EXERCISES: Chapter N": o número ("1.2") está na margem esquerda, numa linha à parte que a camada lê longe do
 * texto do exercício. Cada exercício é a faixa que vai do número ao número seguinte (e passa de uma página à outra), e a
 * visão lê a faixa. O número que o OCR perdeu ("1.1", "1.10") deixa o exercício dele dentro da faixa do anterior.
 */
function withReviewItems(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const out: DraftItem[] = [];
  for (const draft of drafts) {
    out.push(draft);
    if (draft.kind !== "EXERCISE_GROUP" || !draft.number?.endsWith(".RE")) continue;
    const chapter = draft.number.split(".")[0]!;
    const label = new RegExp(`^${chapter}[.,]\\s?(\\d{1,2})$`);
    const last = draft.pageNumber + 3;
    const marks: { page: PageModel; line: TextLine; n: number }[] = [];
    let previous = 0;
    for (let number = draft.pageNumber; number <= last; number++) {
      const page = byNumber.get(number);
      if (!page) break;
      // A revisão acaba onde o capítulo seguinte abre.
      if (number > draft.pageNumber && page.lines.some((line) => /^[A-Z ]{12,}$/.test(line.text.trim()) && line.y0 < page.height * 0.3 && line.size > 14)) break;
      for (const line of [...page.lines].sort((a, b) => a.y0 - b.y0)) {
        const match = label.exec(line.text.trim());
        if (!match || line.x0 > page.width * 0.3 || line.y0 < page.height * 0.07 || line.y0 > page.height * 0.96) continue;
        const n = Number.parseInt(match[1]!, 10);
        if (n <= previous || n > previous + 3) continue;
        marks.push({ page, line, n });
        previous = n;
      }
    }
    marks.forEach((mark, index) => {
      const following = marks[index + 1];
      const regions: ProposedRegion[] = [];
      const texts: string[] = [];
      for (let number = mark.page.pageNumber; number <= (following?.page.pageNumber ?? mark.page.pageNumber); number++) {
        const page = byNumber.get(number);
        if (!page) continue;
        const top = number === mark.page.pageNumber ? mark.line.y0 - 3 : page.height * 0.08;
        const end = following && number === following.page.pageNumber ? following.line.y0 - 3 : page.height * 0.955;
        if (end - top < 8) continue;
        const inside = page.lines.filter((line) => line.y0 >= top && line.y1 <= end + 2 && line.text.trim() !== mark.line.text.trim() && !label.test(line.text.trim()));
        const x0 = Math.max(0, Math.min(mark.line.x0, ...inside.map((line) => line.x0)) - 3);
        const x1 = Math.min(page.width, Math.max(...inside.map((line) => line.x1), x0 + 40) + 4);
        regions.push({ pageNumber: number, box: toNormalizedBox({ x0, y0: top, x1, y1: end }, page), role: regions.length === 0 ? "PRIMARY" : "CONTINUATION" });
        texts.push(...inside.map((line) => line.text));
      }
      if (regions.length === 0) return;
      out.push({
        key: `QUESTION:${draft.number}:${mark.n}`,
        parentKey: draft.key,
        kind: "EXERCISE",
        originalLabel: `${mark.n}.`,
        number: String(mark.n),
        title: null,
        pageNumber: mark.page.pageNumber,
        printedPage: null,
        regions,
        text: `${chapter}.${mark.n} ${texts.join("\n")}`,
        latex: null,
        needsMath: true,
        confidence: 0,
        confidenceParts: { pattern: 0.8, continuity: 0.8, layout: 0.7 },
        evidence: [`número ${chapter}.${mark.n} na margem, nos exercícios de revisão do capítulo ${chapter}`],
        metadata: { printed: `${chapter}.${mark.n}`, review: 1 },
        lines: [],
      });
    });
  }
  return out;
}

export const bookStrangLinearAlgebraV1: CaptureProfile = {
  id: "book-strang-linear-algebra-v1",
  version: 3,
  label: "Strang — Linear Algebra and Its Applications",
  documentKind: "BOOK",
  description:
    'Linear Algebra and Its Applications (Gilbert Strang, 3ª ed.), só imagem, reconhecida pelo OCR do app: capítulo, seção (achada pelo título do sumário), enunciados em destaque "1A", e os exercícios "capítulo.seção.número" com a chave "seção + número + letra". Cada item vai à visão (a camada do OCR não basta). As respostas do fim têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.8 },

  zones: zonesOf,

  score(sample) {
    const pages = Math.max(1, sample.length);
    let exercises = 0;
    let boxes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (EXERCISE.test(text)) exercises++;
        else if (BOX.test(text)) boxes++;
      }
    }
    return { score: Math.min(1, (exercises + boxes) / (pages * 2)), evidence: `${exercises} exercícios "N.M.K" e ${boxes} enunciados "1A" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const grouped = withReviewItems(withGroups(drafts), context.pages);
    const keyed = rekey(grouped, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "SUBSECTION") return draft.number === null ? null : `SUBSECTION:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed)), context.pages);
    return filled.map((draft) =>
      withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "alglin-en-item" : "alglin-en-teoria", gapped.has(draft.key) ? ["display formula (gap)"] : [], { allToVision: true }),
    );
  },

  isProtected(line) {
    const text = line.text.replace(/\s+/g, " ").trim();
    return REVIEW_HEAD.test(text) || EXERCISES_HEAD.test(letters(text)) || (EXERCISE.test(text) && !/^\d{1,2}[.,]\d{1,2}[.,]\d{1,2}\s*[=+]/.test(text));
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Linear Algebra and Its Applications, de Gilbert Strang: capítulo, seção, enunciado em destaque 1A, bloco de exercícios (EXERCISE_GROUP) e exercício numerado capítulo.seção.número com partes (a), (b)."),
};
