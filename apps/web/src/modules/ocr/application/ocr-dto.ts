import type { OcrJob } from "@modules/ocr/domain/ocr-job";
import { readOcrMetadata } from "@modules/ocr/domain/ocr-source";

import type { OcrAssetDto, OcrJobDto, OcrStatusResponse } from "./ocr-contract";
import type { OcrAsset } from "./ocr-store";
import type { OcrStatus } from "./recognize-publication";

/** Do que os casos de uso devolvem para o que as rotas mandam e a tela lê. */

export const ocrJobDto = (job: OcrJob): OcrJobDto => ({
  state: job.state,
  languages: job.languages,
  pagesDone: job.pagesDone,
  pagesTotal: job.pagesTotal,
  startedAt: job.startedAt.toISOString(),
  finishedAt: job.finishedAt?.toISOString() ?? null,
  error: job.error,
  pausedReason: job.pausedReason,
});

const assetDto = (asset: OcrAsset): OcrAssetDto => ({
  assetId: asset.assetId,
  filename: asset.filename ?? "fonte.pdf",
  sizeBytes: asset.sizeBytes,
});

export function ocrStatusDto(status: OcrStatus): OcrStatusResponse {
  const { book } = status;
  return {
    engine: {
      available: status.availability.ok,
      reason: status.availability.reason,
      name: status.availability.engine,
    },
    languages: status.languages,
    source: book.source
      ? { ...assetDto(book.source), recognized: readOcrMetadata(book.source.metadataJson) !== null }
      : null,
    original: book.original ? assetDto(book.original) : null,
    scannedPages: book.scannedPages,
    job: status.job ? ocrJobDto(status.job) : null,
  };
}
