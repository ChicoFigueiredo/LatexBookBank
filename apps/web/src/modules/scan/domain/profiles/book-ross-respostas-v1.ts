import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { bodyLinesOf, blockRect } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-ross-respostas-v1` — "Respostas para Problemas Selecionados" (pp. 536–538 do livro) de *Probabilidade: Um
 * Curso Moderno com Aplicações*, no mesmo PDF escaneado do livro (ADR 0017).
 *
 * São listas corridas por capítulo ("CAPÍTULO 3 / 1. 1/13 2. 1/16; 1/15; 1/14 … 5. 6/91"), só dos problemas
 * (bloco P, `book-ross-v1`) selecionados, com a numeração recomeçando em cada capítulo, e a camada de OCR perde
 * as frações ("1.113" é 1/13) e até capítulos inteiros (os capítulos 1 e 2 estão na imagem e não na camada).
 * Por isso cada **página é um bloco** (`metadata.answerBlock`): a visão lê a página inteira (prompt
 * `estat-mr-resposta-ross`, que escreve `Exercícios N.1` para o "CAPÍTULO N" e uma resposta por linha), e a aprovação
 * (`planAnswerApproval`) reparte a leitura pelo grupo `N.1` e pelo número, gravando na Resposta da questão
 * `QUESTION:<N>.1:<número>` do próprio livro.
 *
 * Resposta, e não Resolução: o apêndice imprime só o resultado. A solução completa do que o livro chama de autoteste
 * está em `book-ross-solucoes-v1`, que vai para a Resolução.
 */

/** Os capítulos que cada página de respostas traz (3 por página, nas pp. 537–539 do PDF). */
const CHAPTERS_BY_PAGE: Readonly<Record<number, string>> = { 537: "1-3", 538: "4-6", 539: "7-9" };
const promptOf = (pageNumber: number): string => (CHAPTERS_BY_PAGE[pageNumber] ? `estat-mr-resposta-ross-${CHAPTERS_BY_PAGE[pageNumber]}` : "estat-mr-resposta-ross");

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    const text = lines.map((line) => line.text.trim()).join("\n");
    // A página de abertura do capítulo só traz o título.
    if (lines.length < 3 && /Respostas para Problemas/i.test(text)) continue;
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
      evidence: [`respostas da p. ${page.pageNumber}: a visão lê o bloco inteiro e a aprovação o reparte por seção, número e letra`],
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: promptOf(page.pageNumber), captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookRossRespostasV1: CaptureProfile = {
  id: "book-ross-respostas-v1",
  version: 5,
  label: "Ross — Respostas para Problemas Selecionados",
  documentKind: "BOOK",
  description:
    'As "Respostas para Problemas Selecionados" de Probabilidade: Um Curso Moderno com Aplicações: cada página é lida inteira pela visão, e a aprovação reparte a leitura pelo capítulo e pelo número do problema, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const capitulos = sample.reduce((sum, page) => sum + page.lines.filter((line) => /^CAP.TULO\s?\d{1,2}$/i.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, capitulos / paginas), evidence: `${capitulos} títulos "CAPÍTULO N" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de "Probabilidade: Um Curso Moderno": cada bloco (ANSWER) é uma página, repartida depois por capítulo e número do problema.'),
};
