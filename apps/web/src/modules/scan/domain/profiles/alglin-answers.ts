import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import { semanticPrompt } from "./semantic-prompt";

/**
 * As respostas dos exercícios ímpares do fim dos livros de Álgebra Linear (Anton, Poole, Lay) — varredura própria (ADR 0017), na
 * publicação do próprio livro. As três páginas de respostas são de **duas colunas**, com matrizes e sistemas que a camada de
 * texto não entrega, então cada **coluna de cada página é um bloco** (`metadata.answerBlock`): a visão lê a coluna inteira
 * (prompt `alglin-resposta-*`, que escreve `Exercícios N.M` num título de lista e uma resposta por linha, `número. resposta`) e a
 * aprovação (`planAnswerApproval`) reparte a leitura pelo código da lista, pelo número e pela letra, gravando na Resposta da
 * questão `QUESTION:<lista>:<número>` do próprio livro. Rode sobre as páginas das respostas.
 */

export interface AlglinAnswersSpec {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** O nome do prompt de visão (`vision-prompts.ts`). */
  readonly visionPrompt: string;
  /** A linha de cabeçalho ou de rodapé corrente: fica fora do bloco. */
  readonly topMargin: number;
  readonly bottomMargin: number;
  /** Quantas colunas a página de respostas tem (o Anton corre a página inteira, em linhas; o Poole e o Lay têm duas). */
  readonly columns: 1 | 2;
  /** O título de lista ("Conjunto de exercícios 1.8", "Exercícios 1.1", "Section 1.5"): abre um bloco novo, para a visão reler o título de cada lista. */
  readonly isHeading: (text: string) => boolean;
}

/** Um bloco longo se parte no próximo número de resposta depois destas linhas: a visão perde respostas de uma coluna de 60 linhas. */
const MAX_BLOCK_LINES = 28;

const inBody = (line: TextLine, page: PageModel, spec: AlglinAnswersSpec): boolean => line.y0 >= spec.topMargin && line.y1 <= page.height - spec.bottomMargin;

export interface AnswerBlock {
  readonly column: number;
  readonly part: number;
  readonly lines: TextLine[];
  readonly top: number;
  readonly bottom: number;
}

/**
 * Os blocos da página: cada coluna (uma, no Anton) é cortada nos títulos de lista, e o que passa de `MAX_BLOCK_LINES` se parte num
 * número de resposta. O bloco vai do alto do título (ou da coluna) até o título seguinte: a matriz desenhada depois da última linha
 * de texto fica dentro dele.
 */
export function answerBlocksOf(page: PageModel, spec: AlglinAnswersSpec): AnswerBlock[] {
  const gutter = page.width / 2;
  const body = page.lines.filter((line) => inBody(line, page, spec)).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const columns = spec.columns === 1 ? [body] : [body.filter((line) => (line.x0 + line.x1) / 2 < gutter), body.filter((line) => (line.x0 + line.x1) / 2 >= gutter)];
  const blocks: AnswerBlock[] = [];
  columns.forEach((lines, column) => {
    const groups: TextLine[][] = [];
    for (const line of lines) {
      const current = groups.at(-1);
      const heading = spec.isHeading(line.text.normalize("NFC").trim());
      const numbered = /^\d{1,3}\.\s/.test(line.text.trim());
      if (current === undefined || heading || (current.length >= MAX_BLOCK_LINES && numbered)) groups.push([line]);
      else current.push(line);
    }
    groups.forEach((group, part) => {
      if (group.length < 2 && !group.some((line) => spec.isHeading(line.text.trim()))) return;
      const next = groups[part + 1]?.[0];
      blocks.push({
        column,
        part,
        lines: group,
        top: part === 0 ? spec.topMargin : group[0]!.y0,
        bottom: next !== undefined ? next.y0 : page.height - spec.bottomMargin,
      });
    });
  });
  return blocks.filter((block) => block.lines.length >= 2 || block.lines.some((line) => spec.isHeading(line.text.trim())));
}

export function alglinAnswersProfile(spec: AlglinAnswersSpec): CaptureProfile {
  function buildItems(pages: readonly PageModel[]): DraftItem[] {
    const items: DraftItem[] = [];
    for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
      for (const { column, part, lines, top, bottom } of answerBlocksOf(page, spec)) {
        const gutter = page.width / 2;
        const rect = {
          x0: spec.columns === 1 ? Math.max(0, Math.min(...lines.map((line) => line.x0)) - 6) : column === 0 ? Math.max(0, Math.min(...lines.map((line) => line.x0)) - 6) : gutter + 1,
          x1: spec.columns === 1 ? Math.min(page.width, Math.max(...lines.map((line) => line.x1)) + 6) : column === 0 ? gutter - 1 : Math.min(page.width, Math.max(...lines.map((line) => line.x1)) + 6),
          y0: Math.max(0, top - 3),
          y1: Math.min(page.height, bottom),
        };
        items.push({
          key: `ANSWERS:${page.pageNumber}:${column}:${part}`,
          parentKey: null,
          kind: "ANSWER",
          originalLabel: null,
          number: null,
          title: null,
          pageNumber: page.pageNumber,
          printedPage: null,
          regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(rect, page), role: "PRIMARY" }],
          text: lines.map((line) => line.text.trim()).join("\n"),
          latex: null,
          needsMath: true,
          confidence: 0,
          confidenceParts: { pattern: 0.85, layout: 0.7 },
          evidence: [`respostas da p. ${page.pageNumber}, coluna ${column + 1}, trecho ${part + 1}: a visão lê o bloco e a aprovação o reparte por lista, número e letra`],
          metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: spec.visionPrompt, captureNeedsVision: 1 },
          lines: [],
        });
      }
    }
    return items;
  }

  return {
    id: spec.id,
    version: 1,
    label: spec.label,
    documentKind: "BOOK",
    description: spec.description,
    kinds: ["ANSWER"],
    singleColumn: true,
    settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
    score: (sample) => ({ score: 0, evidence: `${sample.length} páginas: perfil de respostas, escolhido pelo nome` }),
    classifyLine: () => null,
    canContain: (parent, child) => parent === null && child === "ANSWER",
    buildItems,
    buildSemanticPrompt: (input) => semanticPrompt(input, "O documento são as respostas dos exercícios ímpares do fim de um livro de álgebra linear: cada bloco (ANSWER) é uma coluna de página, repartida depois por lista e número do exercício."),
  };
}

export const bookAntonAlglinRespostasV1 = alglinAnswersProfile({
  id: "book-anton-alglin-respostas-v1",
  label: "Anton — Respostas dos exercícios ímpares",
  description: "As respostas dos exercícios ímpares (pp. 737–776) de Álgebra Linear com Aplicações: cada coluna de página é lida pela visão e repartida por lista, número e letra.",
  visionPrompt: "alglin-resposta-anton",
  topMargin: 56,
  bottomMargin: 30,
  columns: 1,
  isHeading: (text) => /^(?:Conjunto de exerc[ií]cios\s+\d|Cap[ií]tulo\s+\d+\s+Exerc[ií]cios suplementares|Se[cç][aã]o\s+\d+\.\d+\s+Exerc[ií]cios com tecnologia)/.test(text),
});

export const bookPooleAlglinRespostasV1 = alglinAnswersProfile({
  id: "book-poole-alglin-respostas-v1",
  label: "Poole — Respostas dos exercícios ímpares",
  description: "As respostas dos exercícios ímpares (RESP1–RESP34) de Álgebra Linear: cada coluna de página é lida pela visão e repartida por lista, número e letra.",
  visionPrompt: "alglin-resposta-poole",
  topMargin: 56,
  bottomMargin: 40,
  columns: 2,
  isHeading: (text) => /^(?:Exerc[ií]cios\s+\d+\.\d+$|Cap[ií]tulo\s+\d+$|Quest[õo]es de Revis[ãa]o$)/.test(text),
});

export const bookLayAlglinRespostasV1 = alglinAnswersProfile({
  id: "book-lay-alglin-respostas-v1",
  label: "Lay — Answers to Odd-Numbered Exercises",
  description: "Answers to Odd-Numbered Exercises (pp. A17–A55) de Linear Algebra and Its Applications: cada coluna de página é lida pela visão e repartida por lista, número e letra.",
  visionPrompt: "alglin-resposta-lay",
  topMargin: 52,
  bottomMargin: 30,
  columns: 2,
  isHeading: (text) => /^(?:Section\s+\d+\.\d+|Chapter\s+\d+\s+Supplementary|Supplementary Exercises)/i.test(text),
});
