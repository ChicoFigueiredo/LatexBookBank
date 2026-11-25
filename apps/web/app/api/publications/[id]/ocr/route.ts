import { NextResponse } from "next/server";

import type { OcrStartResponse, OcrStatusResponse } from "@modules/ocr/application/ocr-contract";
import { ocrJobDto, ocrStatusDto } from "@modules/ocr/application/ocr-dto";
import { cancelOcr, getOcrStatus, startOcr } from "@modules/ocr/application/recognize-publication";
import { ocrDeps } from "@modules/ocr/infrastructure/ocr-deps";

import { readJson, toErrorResponse } from "../../../http";

/**
 * "Reconhecer texto (OCR)" de um livro (decisão do dono).
 *
 * O `POST` responde assim que o trabalho está registrado, com 202: o `ocrmypdf` roda depois, fora
 * da requisição, e a tela acompanha pelo `GET`. Pedir de novo enquanto roda devolve o mesmo
 * trabalho (`reused: true`, 200). O `DELETE` cancela e mata o processo.
 */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const status = await getOcrStatus(ocrDeps(), id);
    return NextResponse.json(ocrStatusDto(status) satisfies OcrStatusResponse);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJson(request);
    const { job, reused } = await startOcr(ocrDeps(), {
      publicationId: id,
      ...(typeof body["languages"] === "string" ? { languages: body["languages"] } : {}),
    });

    return NextResponse.json({ job: ocrJobDto(job), reused } satisfies OcrStartResponse, {
      status: reused ? 200 : 202,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const cancelled = cancelOcr(ocrDeps(), id);
    return NextResponse.json({ cancelled });
  } catch (error) {
    return toErrorResponse(error);
  }
}
