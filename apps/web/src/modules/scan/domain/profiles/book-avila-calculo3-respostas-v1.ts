import type { CaptureProfile } from "../capture-profile";
import type { PageModel } from "../page";
import { avilaAnswerItems } from "./book-avila-calculo-respostas-v1";
import { AVILA3_LAYOUT } from "./book-avila-calculo3-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-avila-calculo3-respostas-v1` — os blocos "Respostas e sugestões" do *Cálculo* vol. 3 (Geraldo Ávila), no mesmo PDF do livro (ADR 0017), no mesmo modelo
 * do vol. 1 (`book-avila-calculo-respostas-v1`): um item `ANSWER` por seção, que a aprovação reparte por número.
 */

const aberturaDeResposta = (page: PageModel): boolean =>
  AVILA3_LAYOUT.answers.some((block) => page.pageNumber === block.heading.page && page.lines.some((line) => /sugest/i.test(line.text) && Math.abs(line.y0 - block.heading.y) <= 16));

export const bookAvilaCalculo3RespostasV1: CaptureProfile = {
  id: "book-avila-calculo3-respostas-v1",
  version: 1,
  label: "Ávila — Cálculo vol. 3 — Respostas e sugestões",
  documentKind: "BOOK",
  description: 'Os blocos "Respostas e sugestões" do Cálculo vol. 3 (Geraldo Ávila): um bloco por seção, lido pela visão por faixas de linha, e a aprovação reparte a leitura por número e grava na Resposta da questão da mesma seção.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const found = sample.filter(aberturaDeResposta).length;
    return { score: found > 0 ? Math.min(0.5, 0.2 + 0.15 * found) : 0, evidence: `${found} aberturas de "Respostas e sugestões" da planta do vol. 3 em ${Math.max(1, sample.length)} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems: (pages) => avilaAnswerItems(AVILA3_LAYOUT, pages),

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento são as "Respostas e sugestões" do Cálculo vol. 3 de Ávila: um bloco ANSWER por seção, repartido depois por número do exercício.'),
};
