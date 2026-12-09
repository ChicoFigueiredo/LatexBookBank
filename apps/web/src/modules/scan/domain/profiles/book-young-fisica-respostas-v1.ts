import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-young-fisica-respostas-v1` — o "Answers to Odd-Numbered Problems" do fim do *University Physics* de Young e Freedman
 * (13ª ed., PDF pp. 1557–1570, apêndice A-9 a A-22), no mesmo PDF do livro (ADR 0017).
 *
 * A página tem **três colunas** em corpo 7: a resposta abre com o número impresso inteiro ("5.17 a) 2,5 m/s² b) …") e o título
 * "Chapter N" (Formata-Medium, 10 pt) separa os capítulos. A camada de texto troca "/" por ">" e "×" por "*", e a fração e o
 * vetor saem em pedaços: **todo bloco vai à visão**. Cada coluna de cada página é cortada nos títulos de capítulo, e o que passa
 * de `MAX_BLOCK_LINES` linhas se parte no próximo rótulo de resposta (a visão perde respostas de uma coluna de 80 linhas).
 *
 * A **chave** é a da questão do livro (`book-young-fisica-v1`): o grupo é o capítulo ("5") e o número é o do exercício dentro
 * do capítulo (17). A leitura do bloco traz o rótulo impresso (`5.17`); `youngAnswersToBlocks` a converte em `Exercises 5` +
 * `17. …`, que é o que `splitAnswerBlock` reparte. A aprovação não cria nó: grava a resposta na questão já aprovada
 * (`planAnswerApproval`).
 */

const LABEL = /^\d{1,2}\.\d{1,3}(?=\s|$)/;
const CHAPTER = /^Chapter\s+\d{1,2}$/i;
const MAX_BLOCK_LINES = 36;
const TOP = 52;
const BOTTOM = 40;

const textOf = (line: TextLine): string => line.text.normalize("NFC").trim();
const isLabel = (line: TextLine): boolean => line.size <= 8.5 && LABEL.test(textOf(line));
const isHeading = (line: TextLine): boolean => line.size >= 9.5 && CHAPTER.test(textOf(line));

/**
 * Os x onde as colunas começam: os rótulos de resposta ("5.17") agrupados por margem esquerda. A linha de continuação que abre com
 * número ("6.24 m/s", "1.10 * 108 N") parece rótulo e cai uns 20 pt à direita da margem: o agrupamento junta o que está a menos de
 * 100 pt (a coluna mais estreita tem 165 pt).
 */
export function columnStarts(page: PageModel): number[] {
  const xs = page.lines.filter(isLabel).map((line) => line.x0).sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of xs) {
    const group = groups.at(-1);
    if (group && x - group[0]! <= 100) group.push(x);
    else groups.push([x]);
  }
  return groups.filter((group) => group.length >= 3).map((group) => group[0]!);
}

export interface YoungBlock {
  readonly column: number;
  readonly part: number;
  readonly lines: TextLine[];
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export function youngAnswerBlocks(page: PageModel): YoungBlock[] {
  const starts = columnStarts(page);
  if (starts.length === 0) return [];
  const body = page.lines.filter((line) => line.y0 >= TOP && line.y1 <= page.height - BOTTOM && line.size < 12).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const blocks: YoungBlock[] = [];
  starts.forEach((start, column) => {
    const left = start - 5;
    const right = column + 1 < starts.length ? starts[column + 1]! - 5 : page.width - 8;
    const lines = body.filter((line) => line.x0 >= left - 1 && line.x0 < right);
    const groups: TextLine[][] = [];
    for (const line of lines) {
      const current = groups.at(-1);
      if (current === undefined || isHeading(line) || (current.length >= MAX_BLOCK_LINES && isLabel(line))) groups.push([line]);
      else current.push(line);
    }
    groups.forEach((group, part) => {
      if (group.length === 1 && isHeading(group[0]!)) return;
      const next = groups[part + 1]?.[0];
      blocks.push({
        column,
        part,
        lines: group,
        left,
        right,
        top: part === 0 ? TOP : group[0]!.y0,
        bottom: next !== undefined ? next.y0 : page.height - BOTTOM,
      });
    });
  });
  return blocks;
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const items: DraftItem[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    for (const block of youngAnswerBlocks(page)) {
      const rect = { x0: Math.max(0, block.left), x1: Math.min(page.width, block.right), y0: Math.max(0, block.top - 3), y1: Math.min(page.height, block.bottom) };
      items.push({
        key: `ANSWERS:${page.pageNumber}:${block.column}:${block.part}`,
        parentKey: null,
        kind: "ANSWER",
        originalLabel: null,
        number: null,
        title: null,
        pageNumber: page.pageNumber,
        printedPage: null,
        regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(rect, page), role: "PRIMARY" }],
        text: block.lines.map(textOf).join("\n"),
        latex: null,
        needsMath: true,
        confidence: 0,
        confidenceParts: { pattern: 0.85, layout: 0.75 },
        evidence: [`respostas da p. ${page.pageNumber}, coluna ${block.column + 1}, trecho ${block.part + 1}: a visão lê o bloco e a aprovação o reparte por capítulo e número`],
        metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: "young-resposta", captureNeedsVision: 1, visionDpi: 300 },
        lines: [],
      });
    }
  }
  return items;
}

/**
 * A leitura do bloco (`5.17 a) … b) …`) no formato que `splitAnswerBlock` reparte: um título `Exercises N` quando o capítulo
 * muda e `17. …` por resposta. O texto que vem antes do primeiro rótulo continua a resposta do bloco anterior e fica como está.
 * O rótulo de outro capítulo no meio do bloco abre o título dele (a coluna que atravessa o fim de um capítulo).
 */
export function youngAnswersToBlocks(reading: string): string {
  const out: string[] = [];
  let chapter: string | null = null;
  for (const line of reading.split("\n")) {
    const label = /^\s*\$?(\d{1,2})\.(\d{1,3})\$?\.?(?:\s+|$)(.*)$/.exec(line);
    if (label) {
      if (label[1] !== chapter) {
        out.push(`Exercises ${label[1]}`);
        chapter = label[1]!;
      }
      out.push(`${label[2]}. ${label[3]}`.trimEnd());
      continue;
    }
    if (/^\s*Chapter\s+\d{1,2}\s*$/i.test(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}

export const bookYoungFisicaRespostasV1: CaptureProfile = {
  id: "book-young-fisica-respostas-v1",
  version: 1,
  label: "Young e Freedman — Answers to Odd-Numbered Problems",
  documentKind: "BOOK",
  description:
    "As respostas dos problemas ímpares (A-9 a A-22) do University Physics de Young e Freedman: cada coluna de página é lida pela visão e repartida por capítulo e número, e gravada na Resposta da questão `<capítulo>:<número>`.",
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  score: (sample) => ({ score: 0, evidence: `${sample.length} páginas: perfil de respostas, escolhido pelo nome` }),
  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,
  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento são as respostas dos problemas ímpares do fim de um livro de física: cada bloco (ANSWER) é uma coluna de página, repartida depois por capítulo e número."),
};
