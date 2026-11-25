import { NextResponse } from "next/server";

import { addQuestionAnchor } from "@modules/assets/application/edit-node-anchors";
import { PrismaNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchors";

import { BadRequestError, readJson, toErrorResponse } from "../../../http";

/**
 * As âncoras de uma questão, em ordem e com papel (D50) — o que o *Ver fonte* do editor marca no
 * PDF (D43). Acrescentar cria uma âncora nova sobre o mesmo PDF; questão sem âncora devolve lista
 * vazia, e o PDF fonte do livro quando há.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ questionId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { questionId } = await params;
    const repository = new PrismaNodeAnchors();
    const [question, anchors] = await Promise.all([
      repository.findByQuestion(questionId),
      repository.listForQuestion(questionId),
    ]);
    return NextResponse.json({
      sourceAssetId: question?.sourceAssetId ?? null,
      // O livro aberto: uma âncora cujo PDF é de outro livro (a resolução) se reconhece por ele.
      publicationId: question?.publicationId ?? null,
      anchors,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { questionId } = await params;
    const body = await readJson(request);
    const box = body["box"] as Record<string, unknown> | undefined;
    const pageNumber = Number(body["pageNumber"]);
    if (!box || typeof box !== "object") throw new BadRequestError("`box` é obrigatório.");

    const anchorId = await addQuestionAnchor(new PrismaNodeAnchors(), {
      questionId,
      pageNumber,
      box: { x: Number(box["x"]), y: Number(box["y"]), width: Number(box["width"]), height: Number(box["height"]) },
      role: body["role"],
      sourceAssetId: typeof body["sourceAssetId"] === "string" ? body["sourceAssetId"] : null,
    });
    return NextResponse.json({ anchorId }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
