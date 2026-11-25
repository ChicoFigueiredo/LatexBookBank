/**
 * Como o livro de resoluções escreve na Resolução de uma questão, e como desfaz (ADR 0013).
 *
 * **Junta, não substitui.** A resolução que a questão já tinha fica, e a do livro entra depois dela
 * sob uma linha-marca de comentário. A marca faz três coisas: deixa a aprovação idempotente (onde
 * ela já está, nada entra de novo), permite achar o trecho para retirá-lo com a importação, e não
 * aparece na página compilada, porque é comentário de LaTeX.
 *
 * A marca entra também quando a questão não tinha resolução nenhuma. Sem ela, a segunda varredura
 * do mesmo livro de resoluções veria uma Resolução preenchida, sem marca, e juntaria o texto de
 * novo ao que ela mesma escreveu.
 */

export const RESOLUTION_MARK = "% [livro-de-resolucoes]";

/** A tag das questões que receberam o texto do livro de resoluções. */
export const RESOLUTION_BOOK_TAG = "resolucao-do-livro";
/** A tag da questão em que o texto do livro não se repartiu como devia: alguém precisa olhar. */
export const RESOLUTION_REVIEW_TAG = "resolucao-revisar";

/** O começo do resumo da revisão que a aprovação grava: é por ele que a remoção a acha. */
export const RESOLUTION_REVISION_SOURCE = "Livro de resoluções";

export const hasResolutionMark = (solutionLatex: string): boolean => solutionLatex.includes(RESOLUTION_MARK);

/** A Resolução depois da junção; a que já tem a marca volta como está. */
export function joinResolution(existing: string, piece: string): string {
  if (hasResolutionMark(existing)) return existing;
  if (existing.trim() === "") return `${RESOLUTION_MARK}\n\n${piece}`;
  return `${existing}\n\n${RESOLUTION_MARK}\n\n${piece}`;
}

/** A Resolução sem o trecho do livro: o que havia antes dele, ou vazio. Sem marca, volta igual. */
export function withoutResolution(solutionLatex: string): string {
  const at = solutionLatex.indexOf(RESOLUTION_MARK);
  return at < 0 ? solutionLatex : solutionLatex.slice(0, at).trimEnd();
}

/** Uma questão em que a execução escreveu, com o que a remoção precisa saber dela. */
export interface WrittenResolution {
  readonly questionId: string;
  readonly nodeId: string;
  /** Como a questão aparece para a pessoa: "48", "48 a)". */
  readonly label: string;
  readonly solutionLatex: string;
  /** Há revisão de pessoa (ou agente a mando dela) depois da que a aprovação gravou. */
  readonly editedAfter: boolean;
}

export interface ResolutionRevertPlan {
  /** As questões em que o trecho sai, com a Resolução que passam a ter. */
  readonly revert: readonly { readonly questionId: string; readonly nodeId: string; readonly solutionLatex: string }[];
  /** As que ficam como estão, com o motivo. */
  readonly refused: readonly { readonly questionId: string; readonly nodeId: string; readonly label: string; readonly reason: string }[];
}

/**
 * O que a remoção da importação faz com cada questão em que ela escreveu.
 *
 * Recusa **por questão**: a resolução que alguém editou depois fica como está, com a marca, a
 * âncora e a tag — retirar o trecho dela apagaria também o que a pessoa fez em cima.
 */
export function planResolutionRevert(written: readonly WrittenResolution[]): ResolutionRevertPlan {
  const revert: { questionId: string; nodeId: string; solutionLatex: string }[] = [];
  const refused: { questionId: string; nodeId: string; label: string; reason: string }[] = [];
  for (const question of written) {
    if (question.editedAfter) {
      refused.push({
        questionId: question.questionId,
        nodeId: question.nodeId,
        label: question.label,
        reason: "a resolução foi editada à mão depois da aprovação",
      });
    } else {
      revert.push({ questionId: question.questionId, nodeId: question.nodeId, solutionLatex: withoutResolution(question.solutionLatex) });
    }
  }
  return { revert, refused };
}
