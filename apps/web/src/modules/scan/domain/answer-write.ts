/**
 * Como a aprovação das respostas de fim de livro marca o que escreveu, e como desfaz (ADR 0017).
 *
 * Diferente da resolução, a Resposta não tem junção: a aprovação só escreve onde ela está **vazia**, e a
 * remoção da importação só a esvazia onde ela continua sendo o que a aprovação escreveu (sem revisão de
 * pessoa depois). A marca é a âncora `ANSWER` com `crossAnswer`, a revisão de antes e a tag.
 */

/** A tag das questões que receberam a Resposta do fim do livro. */
export const ANSWER_BOOK_TAG = "resposta-do-livro";

/** O começo do resumo da revisão que a aprovação grava: é por ele que a remoção a acha. */
export const ANSWER_REVISION_SOURCE = "Respostas do livro";

/** Uma questão em que a execução escreveu a Resposta, com o que a remoção precisa saber dela. */
export interface WrittenAnswer {
  readonly questionId: string;
  readonly nodeId: string;
  /** Como a questão aparece para a pessoa: "12-3". */
  readonly label: string;
  /** Há revisão de pessoa (ou agente a mando dela) depois da que a aprovação gravou. */
  readonly editedAfter: boolean;
}

export interface AnswerRevertPlan {
  /** As questões cuja Resposta volta a ficar vazia. */
  readonly revert: readonly { readonly questionId: string; readonly nodeId: string }[];
  /** As que ficam como estão, com o motivo. */
  readonly refused: readonly { readonly questionId: string; readonly nodeId: string; readonly label: string; readonly reason: string }[];
}

/** Recusa **por questão**: a resposta que alguém editou depois fica, com a marca e a âncora. */
export function planAnswerRevert(written: readonly WrittenAnswer[]): AnswerRevertPlan {
  const revert: { questionId: string; nodeId: string }[] = [];
  const refused: { questionId: string; nodeId: string; label: string; reason: string }[] = [];
  for (const question of written) {
    if (question.editedAfter) {
      refused.push({ questionId: question.questionId, nodeId: question.nodeId, label: question.label, reason: "a resposta foi editada à mão depois da aprovação" });
    } else revert.push({ questionId: question.questionId, nodeId: question.nodeId });
  }
  return { revert, refused };
}
