import { NextResponse } from "next/server";

import { cropsOfNode } from "@modules/math-derive/infrastructure/served-page-crops";

import { requireId, toErrorResponse } from "../../../../http";

/** O recorte da página do livro de onde a questão (ou o trecho) saiu, para conferir a célula. */

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const nodeId = requireId(new URL(request.url).searchParams.get("node"), "node");
    const images = await cropsOfNode(id, nodeId);
    if (images === null)
      return NextResponse.json({ error: "not_found", message: "Nó que não é deste livro." }, { status: 404 });
    return NextResponse.json({ images });
  } catch (error) {
    return toErrorResponse(error);
  }
}
