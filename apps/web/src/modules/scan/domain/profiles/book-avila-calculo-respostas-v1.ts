import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { AVILA_LAYOUT, coveredRegions, pageMap, regionOf, textInBox, type AvilaLayout } from "./avila-calculo-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-avila-calculo-respostas-v1` — os blocos "Respostas, sugestões e soluções" do *Cálculo* vol. 1 (Geraldo Ávila), no mesmo PDF do livro (ADR 0017).
 *
 * Cada lista de exercícios com respostas tem o seu bloco, logo depois dela, numerado como a lista (só alguns exercícios têm resposta, e uma resposta pode
 * continuar na linha seguinte). Um bloco é **um item `ANSWER` por seção** (`metadata.answerBlock`, `answerGroup` = a seção): as regiões são faixas de linha da
 * página (a planta as parte entre linhas), a visão lê cada faixa (prompt `avila-resposta`, uma resposta por linha com o número impresso), e o que se lê é
 * precedido de "Exercícios <seção>" para a aprovação (`planAnswerApproval`) gravar cada resposta na questão `QUESTION:<seção>:<número>` do livro. Só entra
 * resposta que o livro imprime: o que não está no bloco não se deduz.
 */

export function avilaAnswerItems(layout: AvilaLayout, pages: readonly PageModel[]): DraftItem[] {
  const byNumber = pageMap(pages);
  const items: DraftItem[] = [];
  for (const block of layout.answers) {
    const regions = coveredRegions(block.regions, byNumber);
    if (regions === null || regions.length === 0) continue;
    items.push({
      key: `ANSWER:${block.section}`,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: block.section,
      number: block.section,
      title: `Respostas ${block.section}`,
      pageNumber: regions[0]!.page,
      printedPage: null,
      regions: regions.map((region, at) => regionOf(byNumber.get(region.page)!, region, at === 0 ? "PRIMARY" : "CONTINUATION")),
      text: regions.map((region) => textInBox(byNumber.get(region.page)!, region.box)).join("\n"),
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: 0.85 },
      evidence: [`respostas da seção ${block.section}: a visão lê cada faixa e a aprovação reparte por número`],
      metadata: { answerGroup: block.section, answerBlock: 1, answersTo: "QUESTION", visionPrompt: "avila-resposta", visionDpi: 250, captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

const aberturaDeResposta = (page: PageModel): boolean =>
  AVILA_LAYOUT.answers.some((block) => page.pageNumber === block.heading.page && page.lines.some((line) => /sugest/i.test(line.text) && Math.abs(line.y0 - block.heading.y) <= 16));

export const bookAvilaCalculoRespostasV1: CaptureProfile = {
  id: "book-avila-calculo-respostas-v1",
  version: 1,
  label: "Ávila — Cálculo vol. 1 — Respostas, sugestões e soluções",
  documentKind: "BOOK",
  description:
    'Os blocos "Respostas, sugestões e soluções" do Cálculo vol. 1 (Geraldo Ávila): um bloco por seção, lido pela visão por faixas de linha, e a aprovação reparte a leitura por número e grava na Resposta da questão da mesma seção.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const found = sample.filter(aberturaDeResposta).length;
    return { score: found > 0 ? Math.min(0.5, 0.2 + 0.15 * found) : 0, evidence: `${found} aberturas de "Respostas, sugestões e soluções" da planta em ${Math.max(1, sample.length)} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems: (pages) => avilaAnswerItems(AVILA_LAYOUT, pages),

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento são as "Respostas, sugestões e soluções" do Cálculo vol. 1 de Ávila: um bloco ANSWER por seção, repartido depois por número do exercício.'),
};
