import { SUBQUESTIONS_AUTO_TAG } from "../domain/subquestion-marks";
import { tagKey } from "../domain/tag";

/**
 * Desfaz a divisão automática em subquestões (ADR 0012): o pai volta ao estado de antes, as filhas
 * vão para a lixeira do livro (recuperáveis) e as marcas da divisão saem.
 *
 * Restaurar o pai pelo Histórico devolvia o texto e deixava as filhas, e o conteúdo aparecia duas
 * vezes. Esta é a ação inteira, numa só transação do armazenamento.
 *
 * Regras de recusa — todas viram 409, com a mensagem pronta para a tela:
 * - a questão não foi dividida automaticamente (sem a tag, ou sem filhas);
 * - uma filha foi editada por pessoa depois da divisão: apagá-la perderia o trabalho;
 * - não há revisão do "antes" (a da correção ou a da aprovação do scan).
 */

export const SPLIT_REVISION_PREFIXES = ["Correção das subquestões:", "Aprovação do scan:"] as const;

export const UNDO_SPLIT_SUMMARY = "Divisão desfeita";

export type UndoSplitRefusal = "not_split" | "edited_by_user" | "no_before_state";

export class UndoSplitRefusedError extends Error {
  constructor(
    readonly code: UndoSplitRefusal,
    message: string,
  ) {
    super(message);
    this.name = "UndoSplitRefusedError";
  }
}

export class UndoSplitQuestionNotFoundError extends Error {
  constructor(questionId: string) {
    super(`A questão ${questionId} não existe nesta publicação.`);
    this.name = "UndoSplitQuestionNotFoundError";
  }
}

export interface SplitRevision {
  readonly revisionNumber: number;
  readonly summary: string;
  readonly createdAt: Date;
  readonly snapshotJson: string;
}

/** O que o armazenamento sabe da questão-pai e das filhas. */
export interface SplitInspection {
  readonly nodeId: string;
  readonly tags: readonly string[];
  /** As filhas diretas vivas: é a data da mais antiga que separa o "antes" do "depois". */
  readonly childCreatedAt: readonly Date[];
  /** As filhas e os descendentes delas, vivos: o que vai para a lixeira. */
  readonly subtreeNodeIds: readonly string[];
  /** Alguma filha (ou descendente) tem revisão de origem `USER`. */
  readonly editedByUser: boolean;
  /** As revisões do pai, qualquer ordem. */
  readonly revisions: readonly SplitRevision[];
}

export interface UndoSplitPlan {
  readonly snapshotJson: string;
  readonly fromRevision: number;
  readonly subtreeNodeIds: readonly string[];
}

export interface UndoSplitStore {
  /** `null` quando a questão não existe nesta publicação. */
  inspect(publicationId: string, questionId: string): Promise<SplitInspection | null>;
  /** Restaura, move para a lixeira, tira as tags, grava a revisão e revalida — tudo ou nada. */
  apply(publicationId: string, questionId: string, plan: UndoSplitPlan): Promise<{ readonly revisionNumber: number }>;
}

/** A decisão, pura: o plano, ou a recusa com o motivo. */
export function planUndoSplit(inspection: SplitInspection): UndoSplitPlan {
  const hasAutoTag = inspection.tags.some((name) => tagKey(name) === tagKey(SUBQUESTIONS_AUTO_TAG));
  if (!hasAutoTag || inspection.childCreatedAt.length === 0) {
    throw new UndoSplitRefusedError(
      "not_split",
      "Esta questão não tem uma divisão automática em subquestões para desfazer.",
    );
  }
  if (inspection.editedByUser) {
    throw new UndoSplitRefusedError(
      "edited_by_user",
      "Uma subquestão foi editada depois da divisão. Desfazer a divisão apagaria essa edição; " +
        "junte o conteúdo à mão ou restaure as subquestões da lixeira uma a uma.",
    );
  }

  const firstChild = Math.min(...inspection.childCreatedAt.map((date) => date.getTime()));
  const marks = inspection.revisions
    .filter((revision) => SPLIT_REVISION_PREFIXES.some((prefix) => revision.summary.startsWith(prefix)))
    .sort((a, b) => b.revisionNumber - a.revisionNumber);
  // A correção grava o "antes" ANTES de criar as filhas, e só essa revisão tem o texto com os
  // itens. A da aprovação do scan é gravada depois, com o pai já reduzido ao enunciado comum:
  // voltar a ela e mandar as filhas para a lixeira deixaria a questão sem os itens. Sem uma
  // revisão que preceda as filhas, recusa.
  const before = marks.find((revision) => revision.createdAt.getTime() <= firstChild);
  if (before === undefined) {
    throw new UndoSplitRefusedError(
      "no_before_state",
      "Esta questão já nasceu dividida (na captura): não há um texto de antes da divisão para " +
        "onde voltar. Junte as subquestões à mão, se for o caso.",
    );
  }

  return {
    snapshotJson: before.snapshotJson,
    fromRevision: before.revisionNumber,
    subtreeNodeIds: inspection.subtreeNodeIds,
  };
}

async function inspected(store: UndoSplitStore, publicationId: string, questionId: string) {
  const inspection = await store.inspect(publicationId, questionId);
  if (inspection === null) throw new UndoSplitQuestionNotFoundError(questionId);
  return inspection;
}

/** Diz se dá para desfazer, sem escrever nada: é o que o botão consulta para se explicar. */
export async function checkUndoSplit(
  store: UndoSplitStore,
  publicationId: string,
  questionId: string,
): Promise<{ readonly canUndo: true } | { readonly canUndo: false; readonly code: UndoSplitRefusal; readonly reason: string }> {
  try {
    planUndoSplit(await inspected(store, publicationId, questionId));
    return { canUndo: true };
  } catch (error) {
    if (error instanceof UndoSplitRefusedError) return { canUndo: false, code: error.code, reason: error.message };
    throw error;
  }
}

export async function undoSubquestionSplit(
  store: UndoSplitStore,
  publicationId: string,
  questionId: string,
): Promise<{ readonly revisionNumber: number; readonly movedToTrash: number }> {
  const plan = planUndoSplit(await inspected(store, publicationId, questionId));
  const { revisionNumber } = await store.apply(publicationId, questionId, plan);
  return { revisionNumber, movedToTrash: plan.subtreeNodeIds.length };
}
