import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import type { ProposedRegion } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { readAlgebraAnswers, type AnswerCell } from "./algebra-answers";
import { isBold } from "./algebra-layout";
import type { Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-baldor-algebra-respuestas-v1` — as *Respuestas a los ejercicios del texto* da Álgebra de Baldor, nas
 * pp. 540–577 do mesmo PDF digital da gráfica (ADR 0017).
 *
 * O perfil do livro (`book-baldor-algebra-v1`) pula essas páginas de propósito: cada exercício reinicia a
 * numeração em 1, e a aprovação das respostas do *Fundamentos* casa a resposta pelo número da questão — "1."
 * existe em centenas de exercícios. Aqui a chave é **(exercício N, item k)**, e cada resposta é um item
 * `ANSWER` que leva `metadata.answerGroup = N`. A aprovação não cria nó: grava a resposta na questão já
 * aprovada do mesmo livro (ver `answer-approval-plan.ts`).
 *
 * Esta varredura é da **mesma publicação** do livro, sobre as páginas das respostas (`pageFrom`/`pageTo`).
 * Texto exato da camada, conta refeita pelas posições dos glifos (`algebra-answers.ts`); só o que a
 * geometria não explica (expoente fracionário, ponto sobre o algarismo) vai à visão, no recorte da resposta.
 */

const PAD_X = 2;
const PAD_Y = 1.5;

function regionsOf(slices: ReadonlyMap<number, Extent>, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = pages.get(pageNumber);
      const e = slices.get(pageNumber);
      if (!page || !e) return [];
      const rect = { x0: e.x0 - PAD_X, x1: e.x1 + PAD_X, y0: e.y0 - PAD_Y, y1: e.y1 + PAD_Y };
      return [{ pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const geometry = new Map(pages.map((page) => [page.pageNumber, { width: page.width, height: page.height }]));
  const cells = readAlgebraAnswers(pages);
  const used = new Set<string>();
  const last = new Map<number, number>();

  return cells.map((cell: AnswerCell): DraftItem => {
    const base = `ANSWER:${cell.exercise}:${cell.item}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);

    const label = `${cell.item}.`;
    const previous = last.get(cell.exercise) ?? 0;
    last.set(cell.exercise, cell.item);
    const follows = cell.item === previous + 1;
    const failed = cell.failed;
    return {
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: String(cell.item),
      title: null,
      pageNumber: cell.pageNumber,
      printedPage: null,
      regions: regionsOf(cell.slices, geometry),
      text: `${label} ${cell.plain}`.trim(),
      latex: failed ? null : cell.latex,
      needsMath: failed,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: failed ? 0.6 : 0.92, continuity: follows ? 0.95 : 0.7 },
      evidence: [
        `Ejercicio ${cell.exercise}, item ${cell.item}`,
        follows ? "numeração segue a do item anterior" : `item ${cell.item} depois do ${previous}: confira se não falta resposta`,
        failed
          ? `visão: a geometria da resposta não se explica (${cell.reasons.join(", ")}): a visão lê o recorte`
          : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        answerGroup: String(cell.exercise),
        exercise: String(cell.exercise),
        answersTo: "QUESTION",
        ...(failed ? { visionPrompt: "algebra-respuesta", captureNeedsVision: 1 } : {}),
      },
      lines: [],
    };
  });
}

export const bookBaldorAlgebraRespuestasV1: CaptureProfile = {
  id: "book-baldor-algebra-respuestas-v1",
  version: 1,
  label: "Baldor — Álgebra (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respuestas a los ejercicios del texto" da Álgebra de Baldor (pp. 540–577 do PDF digital): cada resposta é lida pela chave "Ejercicio N, item k" e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: o título "RESPUESTAS A LOS EJERCICIOS" (Swiss721 condensado de 14 pt) e os rótulos "Ejercicio N." em
    negrito de 9 pt — com o ponto, numa linha só, o que a aba de 12 pt do corpo do livro não tem.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let rotulos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.size >= 13 && /^RESPUESTAS A LOS EJERCICIOS/.test(s.text.trim()))) titulos++;
      rotulos += spans.filter((s) => isBold(s) && s.size >= 8.5 && s.size <= 10 && /^Ejercicio\s+\d{1,3}\.$/.test(s.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(titulos, paginas) * 2 + Math.min(rotulos, paginas * 4) / 2) / (paginas * 2)),
      evidence: `${titulos} páginas com o título das respostas e ${rotulos} rótulos "Ejercicio N." em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas da Álgebra de Baldor: cada resposta (ANSWER) leva o "Ejercicio N" e o número do item.'),
};
