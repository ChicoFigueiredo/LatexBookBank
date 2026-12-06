import type { OcrJobState } from "@modules/ocr/domain/ocr-job";

/**
 * O que as rotas do OCR devolvem e a tela lê. Um tipo só, que a rota anota com `satisfies`.
 */

export interface OcrJobDto {
  readonly state: OcrJobState;
  readonly languages: string;
  readonly pagesDone: number;
  readonly pagesTotal: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly error: string | null;
  /** "pausado pela temperatura (…)" enquanto espera a máquina esfriar; `null` fora da pausa (ADR 0016). */
  readonly pausedReason: string | null;
}

export interface OcrAssetDto {
  readonly assetId: string;
  readonly filename: string;
  readonly sizeBytes: number;
}

export interface OcrStatusResponse {
  /** O motor está instalado e tem o idioma do livro? `reason` diz o que falta. */
  readonly engine: { readonly available: boolean; readonly reason: string | null; readonly name: string | null };
  /** O idioma que o reconhecimento usaria agora, a partir do livro. */
  readonly languages: string;
  /** `null`: o livro não tem PDF fonte. */
  readonly source: (OcrAssetDto & { readonly recognized: boolean }) | null;
  /** O PDF de antes do reconhecimento, quando a fonte de agora saiu dele. */
  readonly original: OcrAssetDto | null;
  /** Páginas sem texto na última varredura; `null` quando ela não aconteceu. */
  readonly scannedPages: number | null;
  readonly job: OcrJobDto | null;
}

export interface OcrStartResponse {
  readonly job: OcrJobDto;
  readonly reused: boolean;
}
