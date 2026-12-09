import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import type { ProposedRegion } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { readLarsonAnswers, type AnswerCell, type AnswerOptions } from "./larson-answers";
import { decodeLarsonText } from "./larson-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-calculo-respuestas-v1` — as *Respuestas a los problemas con numeración impar* do fim de cada Tomo
 * do *Cálculo* de Larson e Edwards (Tomo I: pp. 705–771 do PDF; Tomo II: pp. 468–509), o mesmo PDF digital do
 * livro (ADR 0017).
 *
 * O perfil do livro (`book-larson-calculo-v1`) pula essas páginas: cada conjunto de exercícios reinicia a
 * numeração em 1, e "1." existe em dezenas de conjuntos. Aqui a chave é **(conjunto, número)** — o conjunto é o
 * rótulo do `EXERCISE_GROUP` do livro ("1.1"; "1.R" nos "Ejercicios de repaso"; "1.S" na "Solución de problemas") —,
 * e cada resposta é um item `ANSWER` com `metadata.answerGroup`. A aprovação não cria nó: grava a Resposta
 * (`answerLatex`) da questão já aprovada do mesmo livro (`answer-approval-plan.ts`); a resposta que traz as letras
 * "(a) … (b) …" é repartida pelas subquestões.
 *
 * Esta varredura é da **mesma publicação** do livro, sobre as páginas das respostas (`pageFrom`/`pageTo`). Texto
 * da camada quando ela se basta; onde ela perde símbolo da conta (quase sempre: "(−∞, ∞)", "x = 3"), a visão lê
 * o recorte da resposta. A resposta que é só um gráfico não é emitida.
 */

const PAD_X = 2;
const PAD_Y = 1.5;

function regionsOf(cell: AnswerCell, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return cell.pieces.flatMap(({ pageNumber, rect }, index) => {
    const page = pages.get(pageNumber);
    if (!page) return [];
    const padded = { x0: rect.x0 - PAD_X, x1: rect.x1 + PAD_X, y0: rect.y0 - PAD_Y, y1: rect.y1 + PAD_Y };
    return [{ pageNumber, box: toNormalizedBox(padded, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
  });
}

export function answerItems(pages: readonly PageModel[], options: AnswerOptions = {}): DraftItem[] {
  const geometry = new Map(pages.map((page) => [page.pageNumber, { width: page.width, height: page.height }]));
  const used = new Set<string>();
  return readLarsonAnswers(pages, options).map((cell): DraftItem => {
    const base = `ANSWER:${cell.group}:${cell.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${cell.number}.`;
    return {
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: String(cell.number),
      title: null,
      pageNumber: cell.pageNumber,
      printedPage: null,
      regions: regionsOf(cell, geometry),
      text: `${label} ${cell.plain}`.trim(),
      latex: cell.failed ? null : cell.latex,
      needsMath: cell.failed,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: cell.failed ? 0.6 : 0.92, continuity: cell.follows ? 0.95 : 0.75 },
      evidence: [
        `Ejercicios ${cell.group}, número ${cell.number}`,
        ...(cell.ranged ? [`faixa de respostas "${cell.number}" dentro de "N–M.": o mesmo texto vale para todos os números da faixa`] : []),
        cell.failed
          ? `visão: a camada perdeu símbolo da resposta ou a geometria não se explica (${cell.reasons.join(", ") || "ilegível"}): a visão lê o recorte`
          : "texto da camada",
      ],
      metadata: {
        answerGroup: cell.group,
        exercise: cell.group,
        answersTo: "QUESTION",
        visionPrompt: "larson-respuesta",
        // O livro imprime o número com a resposta, a 9 pt: a 300 dpi o modelo lê.
        visionDpi: 300,
        ...(cell.failed ? { captureNeedsVision: 1 } : {}),
      },
      lines: [],
    };
  });
}

export const bookLarsonCalculoRespuestasV1: CaptureProfile = {
  id: "book-larson-calculo-respuestas-v1",
  version: 1,
  label: "Larson e Edwards — Cálculo (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respuestas a los problemas con numeración impar" do fim do Tomo I e do Tomo II do Cálculo de Larson e Edwards: cada resposta é lida pela chave "conjunto + número" ("1.1", 7) e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },
  decodeSpanText: decodeLarsonText,

  /*
    A nota: o título "Respuestas a los problemas con numeración impar" no cabeçalho corrente e os rótulos
    "Sección N.M (página K)" em Univers negrito de 11 pt.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let rotulos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.baseline < 50 && /^Respuestas a los problemas con numeraci[oó]n impar/i.test(s.text.trim()))) cabecalhos++;
      rotulos += spans.filter((s) => /Univers-Bold/i.test(s.fontName) && s.size >= 10.4 && s.size <= 12 && /^(?:Secci[oó]n|Ejercicios de repaso|Soluci[oó]n de problemas)/.test(s.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(cabecalhos, paginas) * 2 + Math.min(rotulos, paginas * 2)) / (paginas * 2.5)),
      evidence: `${cabecalhos} páginas com o cabeçalho das respostas e ${rotulos} rótulos "Sección N.M"/"Ejercicios de repaso" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems: (pages) => answerItems(pages),

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas dos ímpares do Cálculo de Larson e Edwards: cada resposta (ANSWER) leva o conjunto ("Sección 1.1") e o número do exercício.'),
};
