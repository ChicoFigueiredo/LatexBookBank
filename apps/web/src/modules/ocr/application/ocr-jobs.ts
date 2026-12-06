import type { OcrJob, OcrJobState } from "@modules/ocr/domain/ocr-job";

/**
 * Quem executa o trabalho fora da requisição, e lembra do andamento (D49, como o scan).
 *
 * Um livro tem no máximo um trabalho ativo: pedir de novo enquanto roda devolve o que já roda.
 */

export interface OcrJobRun {
  /** Dispara quando alguém pede para cancelar. */
  readonly signal: AbortSignal;
  stage(state: Extract<OcrJobState, "PREPARING" | "RECOGNIZING" | "SAVING">): void;
  progress(done: number, total: number): void;
  /** A mensagem da pausa térmica, ou `null` quando ela acabou. */
  pause(reason: string | null): void;
}

export interface OcrJobs {
  /** O trabalho ativo do livro, ou o último que terminou nesta execução do servidor. */
  get(publicationId: string): OcrJob | null;
  start(
    publicationId: string,
    languages: string,
    work: (run: OcrJobRun) => Promise<{ readonly resultAssetId: string }>,
  ): { readonly job: OcrJob; readonly reused: boolean };
  /** `false` quando não há trabalho ativo. */
  cancel(publicationId: string): boolean;
}
