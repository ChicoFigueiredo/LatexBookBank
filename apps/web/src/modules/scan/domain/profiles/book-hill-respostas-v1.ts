import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { EXERCISE_SECTION } from "./book-hill-econometrics-v1";
import { bodyLinesOf, blockRect } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-hill-respostas-v1` — "Appendix D: Answers to Selected Exercises" (pp. 549–575 do livro, PDF 577–603) de *Principles of
 * Econometrics*, no mesmo PDF do livro (ADR 0017).
 *
 * Uma lista corrida por capítulo ("Chapter 3 / 3.3 (a) … 3.6 (a) …"), com o número do exercício na margem e as partes
 * `(a)`, `(b)` dentro. Só os exercícios marcados com `*` têm resposta. Cada **página é um bloco** (`metadata.answerBlock`): a
 * visão a lê inteira (prompt `hill-resposta`, uma resposta por linha com o número impresso) e `hillAnswersToBlocks` converte
 * o número `5.8` em "Exercises 5.7" + "8.", que é o que o plano da aprovação (`planAnswerApproval`) reparte pelo grupo e pelo
 * número, gravando na Resposta da questão `QUESTION:5.7:8` do próprio livro.
 *
 * Só se liga a resposta ao exercício cujo número a visão confirmou (ver o script de aplicação): a numeração do livro vem da
 * sequência de marcas na margem, e uma marca que o OCR perdeu deslocaria todos os exercícios seguintes.
 */

/** "5.8 (a) …" vira "Exercises 5.7" e "8. (a) …": o capítulo e o número dentro dele. O que vem antes do primeiro número continua a página anterior. */
export function hillAnswersToBlocks(reading: string): string {
  const out: string[] = [];
  let group: string | null = null;
  for (const line of reading.split("\n")) {
    const label = /^\s*\$?([A-C]|\d{1,2})\.(\d{1,2})\*?\$?\s+(\S.*)$/.exec(line);
    const section = label ? EXERCISE_SECTION[label[1]!] : undefined;
    if (label && section !== undefined) {
      if (section !== group) {
        out.push(`Exercises ${section}`);
        group = section;
      }
      out.push(`${Number.parseInt(label[2]!, 10)}. ${label[3]}`);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    items.push({
      key: `ANSWERS:${page.pageNumber}`,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: null,
      number: null,
      title: null,
      pageNumber: page.pageNumber,
      printedPage: null,
      regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(blockRect(lines), page), role: "PRIMARY" }],
      text: lines.map((line) => line.text.trim()).join("\n"),
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.85, layout: 0.7 },
      evidence: [`respostas da p. ${page.pageNumber}: a visão lê o bloco inteiro e a aprovação o reparte por capítulo e número`],
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "hill-resposta", captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookHillRespostasV1: CaptureProfile = {
  id: "book-hill-respostas-v1",
  version: 1,
  label: "Hill, Griffiths e Lim — Answers to Selected Exercises",
  documentKind: "BOOK",
  description:
    'O Apêndice D de Principles of Econometrics: cada página é lida inteira pela visão, e a aprovação reparte a leitura pelo capítulo e pelo número do exercício, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const pages = Math.max(1, sample.length);
    const answers = sample.reduce((sum, page) => sum + page.lines.filter((line) => /^\s*(?:[A-C]|\d{1,2})\.\d{1,2}\s+\(a\)/.test(line.text)).length, 0);
    return { score: Math.min(0.5, answers / (pages * 4)), evidence: `${answers} respostas "N.k (a)" em ${pages} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento são as respostas do Apêndice D de "Principles of Econometrics": cada bloco (ANSWER) é uma página, repartida depois por capítulo e número do exercício.'),
};
