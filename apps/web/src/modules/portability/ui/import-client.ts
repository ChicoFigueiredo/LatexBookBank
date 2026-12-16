"use client";

import type {
  ImportArchiveResponse,
  ImportSimulationResponse,
} from "@modules/portability/application/import-contract";
import { requestJson } from "@/shared/http/api-client";

/**
 * A rota de importar `.lbb`, tipada pelo contrato que ela mesma anota (ADR 0010).
 *
 * Recusa vira `ApiError`, com a mensagem da rota — inclusive o 409 de colisão sem aceite (#270).
 * Rede fora ou corpo que não é JSON sobem como o erro do `fetch`.
 */

const post = <T>(file: Blob, query: string): Promise<T> =>
  requestJson<T>(`/api/workspaces/import${query}`, {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: file,
  });

/** `workspaceId` é a biblioteca onde entra o `.lbb` de um livro (ADR 0024). */
const query = (pairs: Record<string, string | null | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(pairs)) if (value) params.set(key, value);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
};

export const importApi = {
  /** O ensaio: o que o arquivo traz e com o que colide, sem gravar nada. */
  simulate: (file: Blob, workspaceId?: string | null) =>
    post<ImportSimulationResponse>(file, query({ dryRun: "1", workspaceId })),

  /**
   * Grava. `acceptCollisions` é a pessoa ter visto os conflitos e escolhido importar como cópia: o
   * servidor recusa a gravação com colisão sem ele, e um conflito que surja entre a simulação e
   * a gravação volta como recusa, não passa calado.
   */
  run: (
    file: Blob,
    { acceptCollisions, workspaceId }: { readonly acceptCollisions: boolean; readonly workspaceId?: string | null },
  ) => post<ImportArchiveResponse>(file, query({ acceptCollisions: acceptCollisions ? "1" : null, workspaceId })),
};
