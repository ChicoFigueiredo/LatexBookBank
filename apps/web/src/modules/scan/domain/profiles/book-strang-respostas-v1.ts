import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { bodyLinesOf, blockRect } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-strang-respostas-v1` — "Solutions to Selected Exercises" (pp. 473–497 do livro, PDF 485–511) de *Linear Algebra
 * and Its Applications*, no mesmo PDF do livro (ADR 0017).
 *
 * O apêndice é uma lista corrida por seção ("1.2.4 No; 3 lines through origin; 3, 0, 1.   1.2.6 (-2, 1, 3)."), em duas
 * colunas, com o número `capítulo.seção.número`, respostas de várias linhas e matrizes que a camada de OCR devolve em
 * pedaços. Por isso cada **página é um bloco** (`metadata.answerBlock`): a visão lê a página inteira (prompt
 * `alglin-en-resposta`, que escreve uma resposta por linha, com o rótulo impresso `c.s.n`; o `cleanReading` do script converte isso em
 * `Exercises c.s` e `n. resposta`), e a aprovação
 * (`planAnswerApproval`) reparte a leitura pela seção e pelo número, gravando na Resposta da questão
 * `QUESTION:<N.M>:<número>` (subquestão `…:<letra>`) do próprio livro. As respostas dos apêndices ("A.1", "B.3") e dos
 * exercícios de revisão do capítulo não têm seção numérica, e ficam de fora.
 */

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    const text = lines.map((line) => line.text.trim()).join("\n");
    // A página de abertura do apêndice só traz o título.
    if (lines.length < 3 && /Solutions\s+to\s+Selected/i.test(text)) continue;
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
      text,
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.85, layout: 0.7 },
      evidence: [`respostas da p. ${page.pageNumber}: a visão lê o bloco inteiro e a aprovação o reparte por seção e número`],
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "alglin-en-resposta", captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookStrangRespostasV1: CaptureProfile = {
  id: "book-strang-respostas-v1",
  version: 2,
  label: "Strang — Solutions to Selected Exercises",
  documentKind: "BOOK",
  description:
    'As "Solutions to Selected Exercises" de Linear Algebra and Its Applications (Strang): cada página é lida inteira pela visão, e a aprovação reparte a leitura pela seção e pelo número do exercício, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const pages = Math.max(1, sample.length);
    const answers = sample.reduce((sum, page) => sum + page.lines.filter((line) => /^\d\.\d\.\d{1,2}\s/.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, answers / (pages * 8)), evidence: `${answers} respostas "N.M.K" em ${pages} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de "Linear Algebra and Its Applications": cada bloco (ANSWER) é uma página, repartida depois por seção e número do exercício.'),
};
