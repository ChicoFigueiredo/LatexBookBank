import "server-only";

import { isOcrJobActive, type OcrJob } from "@modules/ocr/domain/ocr-job";
import { OcrCancelledError } from "@modules/ocr/application/ocr-engine";
import type { OcrJobRun, OcrJobs } from "@modules/ocr/application/ocr-jobs";

/**
 * Os trabalhos de OCR, dentro do próprio processo do Next, como o laço do scan (D49).
 *
 * Um `Map` no `globalThis`: sobrevive ao hot reload e responde "tem alguém cuidando deste livro?".
 * O que mora aqui é só o andamento. Se o servidor reinicia, o processo filho morre junto, o livro
 * continua com a fonte que tinha — a troca é a última coisa do trabalho — e a tela volta a
 * oferecer o botão.
 */

interface Entry {
  job: OcrJob;
  readonly controller: AbortController;
}

const holder = globalThis as typeof globalThis & { __latexbookbankOcrJobs?: Map<string, Entry> };
const entries = (holder.__latexbookbankOcrJobs ??= new Map<string, Entry>());

export class InProcessOcrJobs implements OcrJobs {
  get(publicationId: string): OcrJob | null {
    return entries.get(publicationId)?.job ?? null;
  }

  start(
    publicationId: string,
    languages: string,
    work: (run: OcrJobRun) => Promise<{ readonly resultAssetId: string }>,
  ) {
    const current = entries.get(publicationId);
    if (current && isOcrJobActive(current.job.state)) return { job: current.job, reused: true };

    const entry: Entry = {
      controller: new AbortController(),
      job: {
        publicationId,
        state: "PREPARING",
        languages,
        pagesDone: 0,
        pagesTotal: 0,
        startedAt: new Date(),
        finishedAt: null,
        error: null,
        pausedReason: null,
        resultAssetId: null,
      },
    };
    entries.set(publicationId, entry);

    const update = (patch: Partial<OcrJob>) => {
      entry.job = { ...entry.job, ...patch };
    };
    const run: OcrJobRun = {
      signal: entry.controller.signal,
      stage: (state) => update({ state }),
      progress: (done, total) => update({ pagesDone: done, pagesTotal: total }),
      pause: (reason) => update({ pausedReason: reason }),
    };

    // Fora da requisição: o `POST` responde assim que o trabalho está registrado.
    void work(run).then(
      ({ resultAssetId }) => {
        update({ state: "DONE", pausedReason: null, resultAssetId, finishedAt: new Date() });
      },
      (error: unknown) => {
        if (error instanceof OcrCancelledError || entry.controller.signal.aborted) {
          update({ state: "CANCELLED", pausedReason: null, finishedAt: new Date(), error: null });
          return;
        }
        console.error(`[ocr] livro ${publicationId} falhou`, error);
        update({
          state: "FAILED",
          pausedReason: null,
          finishedAt: new Date(),
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );

    return { job: entry.job, reused: false };
  }

  cancel(publicationId: string): boolean {
    const entry = entries.get(publicationId);
    if (!entry || !isOcrJobActive(entry.job.state)) return false;
    // Salvando já é a troca no banco, curta e sem volta: cancelar agora a deixaria pela metade.
    if (entry.job.state === "SAVING") return false;
    entry.controller.abort();
    return true;
  }
}
