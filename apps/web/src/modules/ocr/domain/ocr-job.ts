/**
 * Um trabalho de OCR em andamento — ou o último que terminou.
 *
 * Mora na memória do processo, como as execuções do scan (D49): é só o andamento de uma tarefa
 * longa. O que sobra dele de verdade, o PDF novo, é um asset no acervo.
 */

export const OCR_JOB_STATES = [
  "PREPARING",
  "RECOGNIZING",
  "SAVING",
  "DONE",
  "FAILED",
  "CANCELLED",
] as const;
export type OcrJobState = (typeof OCR_JOB_STATES)[number];

export const isOcrJobActive = (state: OcrJobState): boolean =>
  state === "PREPARING" || state === "RECOGNIZING" || state === "SAVING";

export interface OcrJob {
  readonly publicationId: string;
  readonly state: OcrJobState;
  readonly languages: string;
  /** Páginas já reconhecidas, de `pagesTotal`. `pagesTotal` 0 é "ainda não sei". */
  readonly pagesDone: number;
  readonly pagesTotal: number;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly error: string | null;
  /** O asset do PDF pesquisável, quando o trabalho terminou. */
  readonly resultAssetId: string | null;
}
