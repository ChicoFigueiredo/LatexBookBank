import type { OcrStartResponse, OcrStatusResponse } from "@modules/ocr/application/ocr-contract";
import { requestJson, sendJson } from "@/shared/http/api-client";

/** O que as rotas do OCR devolvem, do jeito que a tela lê. */

export type OcrStatusView = OcrStatusResponse;

export const ocrApi = {
  status: (publicationId: string) => requestJson<OcrStatusResponse>(`/api/publications/${publicationId}/ocr`),
  start: (publicationId: string) => sendJson<OcrStartResponse>(`/api/publications/${publicationId}/ocr`, "POST", {}),
  cancel: (publicationId: string) => sendJson<{ cancelled: boolean }>(`/api/publications/${publicationId}/ocr`, "DELETE"),
  restore: (publicationId: string) =>
    sendJson<{ restored: boolean }>(`/api/publications/${publicationId}/ocr/restore`, "POST", {}),
};
