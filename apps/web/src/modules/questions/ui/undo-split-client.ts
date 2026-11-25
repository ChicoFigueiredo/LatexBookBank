"use client";

import { readLenientReply } from "@/shared/http/api-client";

/** O que a rota diz sobre desfazer a divisão: pode, ou não pode e por quê. */
export type UndoSplitCheck =
  | { readonly canUndo: true }
  | { readonly canUndo: false; readonly reason: string };

export type UndoSplitOutcome =
  | { readonly ok: true; readonly movedToTrash: number }
  | { readonly ok: false; readonly message: string };

const urlOf = (publicationId: string, questionId: string) =>
  `/api/publications/${publicationId}/questions/${questionId}/undo-split`;

export const undoSplitApi = {
  /** Consulta sem escrever. Resposta que a tela não entende vira "não dá", com o motivo. */
  async check(publicationId: string, questionId: string): Promise<UndoSplitCheck> {
    const reply = await readLenientReply<{ canUndo: boolean; reason: string }>(urlOf(publicationId, questionId));
    if (reply.ok && reply.body.canUndo === true) return { canUndo: true };
    return {
      canUndo: false,
      reason: typeof reply.body.reason === "string" ? reply.body.reason : (reply.body.message ?? "Não foi possível verificar a divisão."),
    };
  },

  async undo(publicationId: string, questionId: string): Promise<UndoSplitOutcome> {
    const reply = await readLenientReply<{ movedToTrash: number }>(urlOf(publicationId, questionId), { method: "POST" });
    if (reply.ok) return { ok: true, movedToTrash: reply.body.movedToTrash ?? 0 };
    return { ok: false, message: reply.body.message ?? `Falha ao desfazer (HTTP ${reply.status}).` };
  },
};
