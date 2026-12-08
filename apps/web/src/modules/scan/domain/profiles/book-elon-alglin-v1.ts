import type { CaptureProfile } from "../capture-profile";
import { decodeElonText } from "../elon-symbols";
import type { PageModel } from "../page";
import {
  buildElonItems,
  live,
  rectOf,
  titleOf,
  zonesOf,
  type ElonDialect,
  type Opening,
} from "./book-elon-analise-v1";
import type { ElonPage } from "./elon-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * Os dois livros de Elon Lages Lima de Álgebra Linear, lidos do **PDF digital** (LaTeX, 453×652 pt):
 *
 * - `book-elon-algebra-linear-v1` — *Álgebra Linear* (Coleção Matemática Universitária, IMPA): 22 "seções" (capítulos) que
 *   abrem com o número em AvantGarde de 24,8 pt e o título em CMSSBX de 23,7 pt, texto em New Century Schoolbook de 10,9 pt e
 *   a conta em Euler. A margem esquerda muda de página para página (43 ou 71 pt). Os subtítulos são "9.A.", "17.B"; o bloco
 *   "Exercícios" fecha a seção, numerado "S.N." (1.1., 1.2., …); o Apêndice (Forma Canônica de Jordan) vira o capítulo 23.
 * - `book-elon-geometria-analitica-v1` — *Geometria Analítica e Álgebra Linear*: 47 seções que abrem com o número e o título
 *   em CMSSBX de 24,8 pt (a mesma abertura da Análise Real); o bloco "Exercícios" fecha a seção, numerado de 1 em diante, com
 *   as partes "a)", "(i)" no enunciado.
 *
 * Nenhum dos dois traz respostas ou resoluções (a lista de soluções é de outro livro, de Ralph Costa Teixeira).
 *
 * A chave do exercício é a seção + o número: `QUESTION:3:12`, no bloco `GROUP:3`. A leitura do texto, dos acentos e da
 * conta é a dos livros de Análise (`buildElonItems`); a matriz (colchetes altos do CMEX, entradas em duas linhas) a geometria
 * dos glifos não explica, e a visão lê o recorte.
 */

const isTitle = (s: { fontName: string; size: number }): boolean => /^CMSSBX/.test(s.fontName) && s.size >= 22;
const isNumberFace = (s: { fontName: string; size: number }): boolean => /^AvantGarde/.test(s.fontName) && s.size >= 22;

/** A abertura do capítulo da Álgebra Linear: o número em AvantGarde e o título; o Apêndice não tem número (é o 23). */
export function linearOpeningOf(read: ElonPage): Opening | null {
  const spans = live(read.spans);
  const titles = spans.filter(isTitle);
  if (titles.length === 0) return null;
  const numberSpan = spans.find((s) => isNumberFace(s) && /^\d{1,2}$/.test(s.text.trim()));
  const title = titleOf(titles);
  if (numberSpan) {
    return { number: Number.parseInt(numberSpan.text.trim(), 10), title, rect: rectOf([numberSpan, ...titles]), spans: [numberSpan, ...titles] };
  }
  if (/^Ap[êe]ndice/.test(title)) return { number: 23, title: title.replace(/^(Ap[êe]ndice)\s+/, "$1: "), rect: rectOf(titles), spans: titles };
  return null;
}

/** A abertura da Geometria Analítica: o número e o título, ambos em CMSSBX de 24,8 pt (o "ℝ³" do título é de outra fonte). */
export function geometriaOpeningOf(read: ElonPage): Opening | null {
  const spans = live(read.spans);
  const number = spans.find((s) => isTitle(s) && /^\d{1,2}$/.test(s.text.trim()));
  if (!number) return null;
  const titleSpans = spans
    .filter((s) => s !== number && s.size >= 16 && s.baseline > number.baseline + 5)
    .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (titleSpans.length === 0) return null;
  return { number: Number.parseInt(number.text.trim(), 10), title: titleOf(titleSpans), rect: rectOf([number, ...titleSpans]), spans: [number, ...titleSpans] };
}

const exercisesTitle = (first: { fontName: string; size: number; bold: boolean }, plain: string): boolean =>
  first.bold && first.size >= 11.5 && first.size <= 14.8 && /^Exerc[ií]cios$/.test(plain);

/** A página em que o corpo acaba: o capítulo sem número "Indicações Bibliográficas" / "Bibliografia". */
const endsWith = (pattern: RegExp) => (read: ElonPage) => live(read.spans).some((s) => isTitle(s) && pattern.test(s.text.trim()));

/** A margem esquerda da Álgebra Linear: 43 pt nas páginas pares do livro e 71 pt nas ímpares (o corpo tem 340 pt). */
function linearMargins(read: ElonPage): { left: number; right: number } {
  const xs = live(read.spans)
    .filter((s) => s.x0 >= 36 && s.text.trim().length >= 1)
    .map((s) => s.x0)
    .sort((a, b) => a - b);
  const low = xs.length > 0 ? xs[Math.min(2, xs.length - 1)]! : 71;
  return low < 57 ? { left: 43, right: 383 } : { left: 71, right: 411 };
}

/** A Álgebra Linear: subtítulos "9.A.", "17.B" e "A1." (apêndice) em New Century Bold de 12 pt, itens "S.N." na margem. */
export const ALGEBRA_LINEAR: ElonDialect = {
  opening: linearOpeningOf,
  isSectionFont: (s) => s.bold && /^NewCentury/.test(s.fontName) && s.size >= 11.5 && s.size <= 12.6,
  exercisesHeading: exercisesTitle,
  sectionHeading: /^(?:\d{1,2}\.(?=[A-Z]))?([A-Z]\d?)\.?\s+(\S.*)$/,
  left: 71,
  right: 411,
  header: 62,
  margins: linearMargins,
  itemX: [-3, 12],
  itemNumber: (text, chapter) => {
    const m = /^(\d{1,2})\.(\d{1,3})\.?(?=\s|$)/.exec(text);
    // "11.17." numa página do capítulo 13 é erro de impressão do livro: não abre exercício.
    if (m && chapter !== undefined && Number.parseInt(m[1]!, 10) !== chapter) return null;
    return m ? Number.parseInt(m[2]!, 10) : null;
  },
  itemPrefix: /^(\s*)\d{1,2}\.\d{1,3}\.?\s*/,
  labelOf: (chapter, item) => `${chapter}.${item}.`,
  promptKey: "alglin",
  matrices: true,
  figureLabels: true,
  continuationPrompt: true,
  strictGeometry: true,
  openingEvidence: "abertura de seção: o número em AvantGarde e o título em CMSSBX de 23,7 pt",
  sectionEvidence: 'subtítulo "9.A." em New Century Bold de 12 pt',
  tail: endsWith(/^Indica[çc][õo]es$|^Indica/),
};

/** A Geometria Analítica: sem subtítulos; "Exercícios" em CMSSBX de 12 pt e itens "N." recuados 14 pt. */
export const GEOMETRIA_ANALITICA: ElonDialect = {
  opening: geometriaOpeningOf,
  isSectionFont: () => false,
  exercisesHeading: (first, plain) => /^CMSSBX/.test(first.fontName) && exercisesTitle(first, plain),
  left: 51,
  right: 391,
  header: 45,
  itemX: [8, 22],
  itemNumber: (text) => {
    const m = /^(\d{1,3})\.(?=\s|$)/.exec(text);
    return m ? Number.parseInt(m[1]!, 10) : null;
  },
  itemPrefix: /^(\s*)\d{1,3}\.\s*/,
  promptKey: "alglin",
  matrices: true,
  figureLabels: true,
  continuationPrompt: true,
  strictGeometry: true,
  openingEvidence: "abertura de seção: o número e o título em CMSSBX de 24,8 pt",
  sectionEvidence: "sem subtítulos numerados",
  tail: endsWith(/^Bibliografia/),
};

const CONTAINS: Readonly<Record<string, readonly string[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

const LABEL = /^(Teorema|Exemplo|Corol|Lema|Proposi|Defini)/;

function alglinProfile(input: {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly dialect: ElonDialect;
  readonly book: string;
  readonly signature: (page: PageModel) => { chapter: boolean; label: number };
}): CaptureProfile {
  return {
    id: input.id,
    version: 1,
    label: input.label,
    documentKind: "BOOK",
    description: input.description,
    kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
    settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

    score(sample) {
      const paginas = Math.max(1, sample.length);
      let aberturas = 0;
      let rotulos = 0;
      for (const page of sample) {
        const signature = input.signature(page);
        if (signature.chapter) aberturas++;
        rotulos += signature.label;
      }
      return {
        score: Math.min(1, (aberturas * 4 + Math.min(rotulos, paginas * 2)) / (paginas * 1.5)),
        evidence: `${aberturas} aberturas de seção e ${rotulos} rótulos de teorema/exemplo em ${paginas} páginas (${input.book})`,
      };
    },

    classifyLine: () => null,
    canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
    decodeSpanText: decodeElonText,
    zones: (pages) => zonesOf(pages, input.dialect),
    buildItems: (pages) => buildElonItems(pages, input.dialect),
    buildSemanticPrompt: (prompt) =>
      semanticPrompt(
        prompt,
        `O documento é ${input.book} de Elon Lages Lima em PDF digital, em português: seção (CHAPTER), subtítulo (SECTION), bloco "Exercícios" do fim da seção (EXERCISE_GROUP) e exercício numerado (QUESTION), com matrizes e vetores.`,
      ),
  };
}

const spansOf = (page: PageModel) => page.lines.flatMap((line) => line.spans);

export const bookElonAlgebraLinearV1: CaptureProfile = alglinProfile({
  id: "book-elon-algebra-linear-v1",
  label: "Elon Lages Lima — Álgebra Linear",
  book: "a Álgebra Linear (Coleção Matemática Universitária)",
  description:
    'A Álgebra Linear de Elon Lages Lima (IMPA, Coleção Matemática Universitária), lida do PDF digital: 22 seções e o Apêndice (capítulo 23) com a teoria (definições, teoremas, exemplos e demonstrações) como corpo, subtítulos "9.A." como SECTION e o bloco "Exercícios" do fim da seção com um QUESTION por número "S.N.". Sem respostas impressas. Matrizes vão à visão.',
  dialect: ALGEBRA_LINEAR,
  signature: (page) => {
    const spans = spansOf(page);
    return {
      chapter: spans.some((s) => isNumberFace(s) && /^\d{1,2}$/.test(s.text.trim())),
      label: spans.filter((s) => s.bold && /^NewCentury/.test(s.fontName) && LABEL.test(s.text.trim())).length,
    };
  },
});

export const bookElonGeometriaAnaliticaV1: CaptureProfile = alglinProfile({
  id: "book-elon-geometria-analitica-v1",
  label: "Elon Lages Lima — Geometria Analítica e Álgebra Linear",
  book: "a Geometria Analítica e Álgebra Linear",
  description:
    'A Geometria Analítica e Álgebra Linear de Elon Lages Lima (IMPA), lida do PDF digital: 47 seções com a teoria como corpo e o bloco "Exercícios" do fim da seção com um QUESTION por número (partes a), (i) no enunciado). Sem respostas impressas; a sugestão fica dentro do enunciado.',
  dialect: GEOMETRIA_ANALITICA,
  signature: (page) => {
    const spans = spansOf(page);
    return {
      chapter: spans.some((s) => isTitle(s) && /^\d{1,2}$/.test(s.text.trim())),
      label: spans.filter((s) => s.bold && /^CMBX/.test(s.fontName) && LABEL.test(s.text.trim())).length,
    };
  },
});
