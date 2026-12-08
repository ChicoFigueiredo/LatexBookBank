import type { CaptureProfile } from "../capture-profile";
import { decodeElonText } from "../elon-symbols";
import {
  buildElonItems,
  isChapterFont,
  live,
  rectOf,
  titleOf,
  zonesOf,
  type ElonDialect,
  type Opening,
} from "./book-elon-analise-v1";
import { HEADER_BASELINE, type ElonPage } from "./elon-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-elon-curso-analise-v1` — o *Curso de Análise* de Elon Lages Lima (IMPA, Projeto Euclides), volumes 1 e 2, lido do
 * **PDF digital** (LaTeX, fontes Computer Modern e Euler, corpo de 12 pt).
 *
 * É o mesmo autor e a mesma máquina de leitura da Análise Real (`book-elon-analise-v1`), com outra página: o capítulo abre
 * em numeração romana ("Capítulo I" e o título, ambos em CMBX de 24,8 pt), as seções são "N Título" em CMBX de 17 pt, e
 * os exercícios vêm todos juntos no fim do capítulo, sob um título "Exercícios" sem número, numerados de 1 em diante
 * (as partes a), b)… ficam no enunciado). Não há capítulo de respostas.
 *
 * A **chave** do exercício é capítulo + número (`QUESTION:3:12`, no bloco `GROUP:3`): o capítulo vem em algarismo arábico.
 */

const ROMAN = new Map([
  ["I", 1],
  ["V", 5],
  ["X", 10],
  ["L", 50],
  ["C", 100],
]);

export function romanToNumber(text: string): number | null {
  if (!/^[IVXLC]+$/.test(text)) return null;
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const value = ROMAN.get(text[i]!)!;
    const next = i + 1 < text.length ? ROMAN.get(text[i + 1]!)! : 0;
    total += value < next ? -value : value;
  }
  return total;
}

const isBold = (s: { fontName: string }) => /^CMBX/.test(s.fontName);

/** A abertura de capítulo: "Capítulo I" e o título, ambos em CMBX de 24,8 pt. */
export function cursoOpeningOf(read: ElonPage): Opening | null {
  const big = live(read.spans).filter((s) => isBold(s) && s.size >= 19);
  if (big.length === 0) return null;
  const rows = [...big].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const firstBaseline = rows[0]!.baseline;
  const head = rows.filter((s) => Math.abs(s.baseline - firstBaseline) < 3);
  const headText = titleOf(head).replace(/\s+/g, " ");
  const m = /^Cap[ií]tulo\s+([IVXLC]+)$/.exec(headText);
  if (!m) return null;
  const number = romanToNumber(m[1]!);
  if (number === null) return null;
  const titleSpans = rows.filter((s) => !head.includes(s));
  if (titleSpans.length === 0) return null;
  return {
    number,
    title: titleOf(titleSpans),
    rect: rectOf([...head, ...titleSpans]),
    spans: [...head, ...titleSpans],
  };
}

const SECTION_HEAD = (s: { fontName: string; size: number }) =>
  isBold(s) && s.size >= 16.5 && s.size <= 18.2;
const bibliography = (min: number) => (read: ElonPage) =>
  live(read.spans).some((s) => isBold(s) && s.size >= min && /^Bibliografia$/.test(s.text.trim()));

/** O volume 1: seções em CMBX de 17 pt, "Exercícios" sem blocos, itens "N." recuados 14 pt. */
export const CURSO: ElonDialect = {
  opening: cursoOpeningOf,
  isSectionFont: SECTION_HEAD,
  exercisesHeading: (first, plain) =>
    isBold(first) && first.size >= 13.5 && first.size <= 15 && /^Exerc[ií]cios$/.test(plain),
  left: 64,
  right: 390,
  header: HEADER_BASELINE,
  itemNumber: (text) => {
    const m = /^(\d{1,3})\.(?=\s|$)/.exec(text);
    return m ? Number.parseInt(m[1]!, 10) : null;
  },
  itemPrefix: /^(\s*)\d{1,3}\.\s*/,
  openingEvidence: 'abertura de capítulo: "Capítulo I" e o título em 24,8 pt (CMBX)',
  sectionEvidence: 'título de seção "N Título" em CMBX de 17 pt',
  tail: bibliography(16.5),
};

/** O volume 2: corpo de 10,9 pt, seções em CMBX de 14,3 pt e exercícios em blocos "§p." com itens "p.q.". */
export const CURSO2: ElonDialect = {
  opening: cursoOpeningOf,
  isSectionFont: (s) => isBold(s) && s.size >= 13.5 && s.size <= 15,
  exercisesHeading: (first, plain) =>
    isBold(first) && first.size >= 13.5 && first.size <= 15 && /^Exerc[ií]cios$/.test(plain),
  groupHeading: (first, plain) => {
    const m = first.size > 10 ? /^§\s*(\d{1,2})\.\s*$/.exec(plain) : null;
    return m ? { code: m[1]!, title: "" } : null;
  },
  left: 57,
  right: 397,
  header: 70,
  itemNumber: (text) => {
    const m = /^(\d{1,2})\.(\d{1,3})\./.exec(text);
    return m ? Number.parseInt(m[2]!, 10) : null;
  },
  itemPrefix: /^(\s*)\d{1,2}\.\d{1,3}\.\s*/,
  openingEvidence: 'abertura de capítulo: "Capítulo I" em 20,7 pt e o título em 24,8 pt (CMBX)',
  sectionEvidence: 'título de seção "N Título" em CMBX de 14,3 pt',
  tail: bibliography(14),
};

const CONTAINS: Readonly<Record<string, readonly string[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

function cursoProfile(id: string, label: string, dialect: ElonDialect): CaptureProfile {
  return {
    id,
    version: 1,
    label,
    documentKind: "BOOK",
    description:
      'O Curso de Análise de Elon Lages Lima (IMPA), volumes 1 e 2, lido do PDF digital: capítulos em romano, seções "N Título" com a teoria (definições, teoremas, exemplos e demonstrações) como corpo e o bloco "Exercícios" do fim do capítulo com um QUESTION por número. Mesma leitura de acentos e de conta da Análise Real.',
    kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
    settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

    score(sample) {
      const paginas = Math.max(1, sample.length);
      let capitulos = 0;
      let secoes = 0;
      let rotulos = 0;
      let sans = false;
      for (const page of sample) {
        const spans = page.lines.flatMap((line) => line.spans);
        if (spans.some((s) => isBold(s) && s.size >= 22 && /^Cap/.test(s.text.trim()))) capitulos++;
        secoes += spans.filter(
          (s) => dialect.isSectionFont(s) && /^\d{1,2}\s/.test(s.text.trim()),
        ).length;
        rotulos += spans.filter(
          (s) =>
            isBold(s) &&
            s.size >= 11.5 &&
            s.size <= 12.6 &&
            /^(Teorema|Exemplo|Corol|Lema|Proposi)/.test(s.text.trim()),
        ).length;
        if (spans.some((s) => isChapterFont(s))) sans = true;
      }
      // O Curso de Análise abre em CMBX, a Análise Real em CMSSBX: não se confundem.
      return {
        score: sans
          ? 0
          : Math.min(
              1,
              (capitulos * 4 + Math.min(secoes, paginas) + Math.min(rotulos, paginas * 2)) /
                (paginas * 1.5),
            ),
        evidence: `${capitulos} aberturas "Capítulo N" em CMBX, ${secoes} títulos de seção e ${rotulos} rótulos de teorema em ${paginas} páginas`,
      };
    },

    classifyLine: () => null,
    canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
    decodeSpanText: decodeElonText,
    zones: (pages) => zonesOf(pages, dialect),
    buildItems: (pages) => buildElonItems(pages, dialect),
    buildSemanticPrompt: (input) =>
      semanticPrompt(
        input,
        'O documento é o Curso de Análise de Elon Lages Lima em PDF digital, em português: capítulo (CHAPTER), seção "N Título" (SECTION), bloco "Exercícios" do fim do capítulo (EXERCISE_GROUP) e exercício numerado (QUESTION).',
      ),
  };
}

export const bookElonCursoAnaliseV1 = cursoProfile(
  "book-elon-curso-analise-v1",
  "Elon Lages Lima — Curso de Análise, vol. 1",
  CURSO,
);
export const bookElonCursoAnalise2V1 = cursoProfile(
  "book-elon-curso-analise-2-v1",
  "Elon Lages Lima — Curso de Análise, vol. 2",
  CURSO2,
);
