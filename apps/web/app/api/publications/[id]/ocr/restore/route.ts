import { NextResponse } from "next/server";

import { restoreOriginal } from "@modules/ocr/application/recognize-publication";
import { ocrDeps } from "@modules/ocr/infrastructure/ocr-deps";

import { toErrorResponse } from "../../../../http";

/**
 * Volta o PDF fonte do livro ao PDF digitalizado, o de antes do reconhecimento de texto. A versão
 * pesquisável continua no acervo, como fonte anterior.
 */
export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await restoreOriginal(ocrDeps(), id);
    return NextResponse.json({ restored: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
