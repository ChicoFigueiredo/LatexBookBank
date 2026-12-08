import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { bodyLinesOf, blockRect } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-morgado-respostas-v1` — o capítulo 7, "Respostas dos Exercícios" (pp. 171–176 do livro), de *Análise
 * Combinatória e Probabilidade*, no mesmo PDF escaneado do livro (ADR 0017).
 *
 * O capítulo é uma lista corrida por seção ("Seção 2.1 / 1) 15 600; 2) 9 765 625; 6) a) 3864; b) 1567; …"), com
 * a numeração recomeçando em cada seção, o resultado de várias partes na mesma linha e a matemática ("Cn,p",
 * "2ⁿ", frações) que a camada de OCR devolve em pedaços soltos ("C„C22", "2"2-n"). Por isso cada **página é um
 * bloco** (`metadata.answerBlock`): a visão lê a página inteira (prompt `estat-mr-resposta`, que escreve
 * `Exercícios N.M` e uma resposta por linha, `número. resposta`), e a aprovação (`planAnswerApproval`) reparte a
 * leitura pela seção, pelo número e pela letra, gravando na Resposta da questão `QUESTION:<seção>:<número>`
 * (subquestão `…:<letra>`) do próprio livro.
 *
 * Resposta, e não Resolução: o capítulo imprime só o resultado. O caminho está no capítulo 8
 * (`book-morgado-solucoes-v1`), que vai para a Resolução.
 */

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    const text = lines.map((line) => line.text.trim()).join("\n");
    // A página de abertura do capítulo só traz o título.
    if (lines.length < 3 && /Respostas dos Exerc/i.test(text)) continue;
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
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "estat-mr-resposta", captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookMorgadoRespostasV1: CaptureProfile = {
  id: "book-morgado-respostas-v1",
  version: 1,
  label: "Morgado — Respostas dos Exercícios",
  documentKind: "BOOK",
  description:
    'O capítulo 7 ("Respostas dos Exercícios") de Análise Combinatória e Probabilidade: cada página é lida inteira pela visão, e a aprovação reparte a leitura pela seção, pelo exercício e pela letra, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const secoes = sample.reduce((sum, page) => sum + page.lines.filter((line) => /^Se[cç][aã]o\s+\d{1,2}\.\d{1,2}$/.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, secoes / paginas), evidence: `${secoes} títulos "Seção N.M" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de "Análise Combinatória e Probabilidade": cada bloco (ANSWER) é uma página, repartida depois por seção e número do exercício.'),
};
