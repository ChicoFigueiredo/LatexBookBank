import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { readGuidorizziPage } from "./guidorizzi-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-guidorizzi-respostas-v1` — "Respostas, Sugestões ou Soluções" do fim de cada volume de *Um Curso de
 * Cálculo* (Guidorizzi, 6ª ed.), no mesmo PDF do livro (`book-guidorizzi-v1` pula essas páginas).
 *
 * Nesses volumes a resposta é **imagem** (v. 1: a página inteira; vols. 2 a 4: imagens com um pouco de texto
 * solto, que continua o exercício da página anterior), e os exercícios não reiniciam por página: a chave é a
 * seção "N.M" mais o número do exercício. Por isso cada **página é um bloco** (`metadata.answerBlock`): a visão
 * lê a página inteira (`guidorizzi-resposta`), e a aprovação (`planAnswerApproval`) reparte a leitura pelo
 * número da seção, pelo número do exercício e pela letra, gravando cada pedaço na Resposta da questão do
 * livro com a chave `QUESTION:<capítulo>.<seção>:<número>`.
 *
 * O que é resposta e o que é solução: o livro mistura, no mesmo lugar, "x < 3/2" e a demonstração inteira. A
 * Resposta da questão leva as duas, sem distinção; a Resolução do livro (o caminho) não existe como outro texto.
 *
 * Rode sobre as páginas das respostas, na publicação do próprio livro (`pageFrom`/`pageTo`).
 */

const PAD = 2;

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  let scale = 14.2;
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const read = readGuidorizziPage(page, scale);
    scale = read.scale;
    const parts = [...read.lines, ...read.images];
    if (parts.length === 0) continue;
    const rect = {
      x0: Math.min(...parts.map((p) => p.x0)) - PAD,
      y0: Math.min(...parts.map((p) => p.y0)) - PAD,
      x1: Math.max(...parts.map((p) => p.x1)) + PAD,
      y1: Math.max(...parts.map((p) => p.y1)) + PAD,
    };
    const typed = read.lines.map((line) => line.text).join(" ").trim();
    items.push({
      key: `ANSWERS:${page.pageNumber}`,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: null,
      number: null,
      title: null,
      pageNumber: page.pageNumber,
      printedPage: null,
      regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(rect, page), role: "PRIMARY" }],
      text: typed,
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.85, layout: 0.7 },
      evidence: [`respostas da p. ${page.pageNumber}: a página é imagem, a visão lê o bloco inteiro e a aprovação o reparte por seção e exercício`],
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "guidorizzi-resposta", captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookGuidorizziRespostasV1: CaptureProfile = {
  id: "book-guidorizzi-respostas-v1",
  version: 1,
  label: "Guidorizzi — Respostas, Sugestões ou Soluções",
  documentKind: "BOOK",
  description:
    'As "Respostas, Sugestões ou Soluções" do fim de cada volume de Um Curso de Cálculo: cada página é lida inteira pela visão, e a aprovação reparte a leitura pela seção, pelo exercício e pela letra, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: página sem prosa de corpo (quase só imagem), com a frase de abertura "Abaixo as respostas…" ou o
    número da seção. Ninguém usa este perfil sem escolhê-lo; a nota só impede que ele ganhe de um livro de verdade.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    const abertura = sample.filter((page) => /Abaixo as respostas da maioria/i.test(page.lines.map((line) => line.text).join(" "))).length;
    const vazias = sample.filter((page) => page.lines.length <= 12 && page.graphics.some((graphic) => graphic.kind === "image")).length;
    return {
      score: Math.min(0.5, (abertura * 2 + vazias) / (paginas * 2)),
      evidence: `${abertura} páginas com a frase de abertura das respostas e ${vazias} quase só de imagem, em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas de "Um Curso de Cálculo": cada bloco (ANSWER) é uma página, repartida depois por seção e número do exercício.'),
};
