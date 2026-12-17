import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import { bodyLinesOf, blockRect } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-simon-blume-respostas-v1` — "Selected Answers" do fim de *Mathematics for Economists* (Simon e Blume), no mesmo PDF do livro (ADR 0017).
 *
 * As respostas dos ímpares vêm por capítulo ("Chapter 8 Answers"), numeradas `capítulo.número` ("8.1 c) …", "8.7 …"), às vezes várias por linha e
 * com matrizes que a camada de OCR devolve em pedaços. Por isso cada **página é um bloco** (`metadata.answerBlock`): a visão lê a página inteira
 * (prompt `simon-resposta`, uma resposta por linha com o rótulo impresso), `simonAnswersToBlocks` converte a leitura em "Exercises <capítulo>" e
 * "<número>. resposta", e a aprovação (`planAnswerApproval`) grava na Resposta da questão `QUESTION:<capítulo>:<número>` do próprio livro.
 */

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    const text = lines.map((line) => line.text.trim()).join("\n");
    // A página de abertura do apêndice só traz o título.
    if (lines.length < 3 && /Selected\s+Answers/i.test(text)) continue;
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
      metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "simon-resposta", captureNeedsVision: 1 },
      lines: [],
    });
  }
  return items;
}

export const bookSimonBlumeRespostasV1: CaptureProfile = {
  id: "book-simon-blume-respostas-v1",
  version: 2,
  label: "Simon & Blume — Selected Answers",
  documentKind: "BOOK",
  description:
    'As "Selected Answers" de Mathematics for Economists (Simon e Blume): cada página é lida inteira pela visão, e a aprovação reparte a leitura por capítulo e número do exercício, gravando na Resposta da questão do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const pages = Math.max(1, sample.length);
    const answers = sample.reduce((sum, page) => sum + page.lines.filter((line) => /^\d{1,2}\.\d{1,3}\s/.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, answers / (pages * 8)), evidence: `${answers} respostas "N.K" em ${pages} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas do fim de "Mathematics for Economists": cada bloco (ANSWER) é uma página, repartida depois por capítulo e número do exercício.'),
};

/**
 * A leitura da visão (uma resposta por linha, com o rótulo impresso `8.1 c) …`) vira o que o plano de aprovação reparte: `Exercises 8` e `1. c) …`.
 * O rótulo só vale se o número SOBE dentro do capítulo (as respostas vêm em ordem crescente): "3.5 units" no meio de uma resposta continua a anterior.
 * O que vem antes do primeiro rótulo da página continua a resposta da página anterior.
 */
export function simonAnswersToBlocks(reading: string): string {
  const out: string[] = [];
  let chapter: string | null = null;
  let last = 0;
  for (const line of reading.split("\n")) {
    const heading = /^\s*(?:Chapter\s+)?(\d{1,2})\s+Answers\s*$/i.exec(line);
    if (heading) {
      chapter = heading[1]!;
      last = 0;
      out.push(`Exercises ${chapter}`);
      continue;
    }
    const label = /^\s*\$?\s*(\d{1,2})\s?\.\s?(\d{1,3})\s*\$?\.?\s+(.*)$/.exec(line);
    if (label) {
      const n = Number.parseInt(label[2]!, 10);
      const sameChapter = label[1] === chapter;
      if ((sameChapter && n > last && n <= last + 40) || (!sameChapter && (chapter === null || n <= 3 || Number.parseInt(label[1]!, 10) === Number.parseInt(chapter, 10) + 1))) {
        if (!sameChapter) {
          chapter = label[1]!;
          out.push(`Exercises ${chapter}`);
        }
        last = n;
        out.push(`${n}. ${label[3]}`);
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}
