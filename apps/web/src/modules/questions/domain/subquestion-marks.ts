import type { SubquestionDecision } from "./subquestion-split";

/**
 * As marcas que a divisão em subquestões deixa na questão-pai (ADR 0012).
 *
 * "Com problema" é a validação inválida, e uma revalidação a apaga sem ninguém olhar. A marca que
 * dura é a **tag**, mais o motivo na história de revisões, onde o dono vê o que mudou e por quê.
 * A aprovação do scan e o script que corrige os livros já aprovados usam as mesmas marcas.
 */

/** A questão-pai que o sistema reestruturou sozinho: tem filhas que o dono não pediu. */
export const SUBQUESTIONS_AUTO_TAG = "subquestoes-auto";
/** A questão cujo divisor não decidiu, ou decidiu pela metade: alguém precisa olhar. */
export const SUBQUESTIONS_REVIEW_TAG = "subquestoes-revisar";

export interface SubquestionMarks {
  readonly tags: readonly string[];
  /** Entra em "Com problema" (`validationStatus = INVALID`). */
  readonly invalid: boolean;
  /** A frase da revisão: o que mudou e por quê. */
  readonly note: string;
}

/**
 * `restructured`: o que o sistema fez ("3 subquestões criadas: a), b), c)"), ou `null`.
 * `review`: por que alguém precisa olhar, ou `null` quando não precisa.
 * Sem nenhum dos dois, não há marca.
 */
export function subquestionMarks(input: {
  readonly restructured: string | null;
  readonly review: string | null;
}): SubquestionMarks | null {
  const { restructured, review } = input;
  if (restructured === null && review === null) return null;
  return {
    tags: [
      ...(restructured === null ? [] : [SUBQUESTIONS_AUTO_TAG]),
      ...(review === null ? [] : [SUBQUESTIONS_REVIEW_TAG]),
    ],
    invalid: review !== null,
    note: [restructured, review === null ? null : `A revisar: ${review}`].filter((part) => part !== null).join(". "),
  };
}

const labelsOf = (parts: readonly { readonly originalLabel: string }[]): string =>
  parts.map((part) => part.originalLabel).join(" ");

/** O que a decisão do divisor fez com o enunciado, em uma frase. */
function restructuredBy(decision: SubquestionDecision): string | null {
  if (decision.kind === "split") {
    return `${decision.parts.length} subquestões criadas a partir do enunciado (${labelsOf(decision.parts)})`;
  }
  if (decision.kind === "toMultipleChoice") {
    const bound = decision.parts.length > 0 ? ` e ${decision.parts.length} afirmações presas (${labelsOf(decision.parts)})` : "";
    return `lista de alternativas convertida em múltipla escolha com ${decision.options.length} alternativas${bound}`;
  }
  if (decision.kind === "problem" && decision.fallback !== null) {
    return `${decision.fallback.parts.length} subquestões criadas a partir do enunciado (${labelsOf(decision.fallback.parts)}); a resposta ficou inteira na questão`;
  }
  return null;
}

/**
 * As marcas de uma decisão do divisor: `problem` e `doubtful` ficam para revisão, e o que o divisor
 * dividiu leva a tag de reestruturação.
 *
 * `viaAi`: quem desempatou foi a IA que olhou o PDF, e a revisão diz isso. `correctUnknown`: a lista
 * virou múltipla escolha, mas a questão não tem resposta, e a alternativa certa fica por marcar.
 */
export function marksOfDecision(
  decision: SubquestionDecision,
  options: { readonly viaAi?: string; readonly correctUnknown?: boolean } = {},
): SubquestionMarks | null {
  const base =
    decision.kind === "problem"
      ? decision.reason
      : decision.kind === "doubtful"
        ? `dúvida: ${decision.reason}`
        : null;
  const review = options.correctUnknown === true ? "a questão não tem resposta: marque a alternativa correta" : base;
  const done = restructuredBy(decision);
  const restructured = done === null || options.viaAi === undefined ? done : `${done}, conforme a IA que olhou o PDF (${options.viaAi})`;
  return subquestionMarks({ restructured, review });
}
