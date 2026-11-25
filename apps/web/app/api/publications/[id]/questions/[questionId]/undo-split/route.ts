import { NextResponse } from "next/server";

import { requireQuestionScope } from "@/shared/authorization/question-scope";
import {
  checkUndoSplit,
  undoSubquestionSplit,
  UndoSplitQuestionNotFoundError,
  UndoSplitRefusedError,
} from "@modules/questions/application/undo-subquestion-split";
import { PrismaUndoSubquestionSplit } from "@modules/questions/infrastructure/prisma-undo-subquestion-split";

import { toErrorResponse } from "../../../../../http";

/**
 * "Desfazer divisão" de uma questão-pai marcada `subquestoes-auto`.
 *
 * `GET` diz se dá, e por que não — é o que o botão consulta. `POST` desfaz: restaura o estado de
 * antes, manda as filhas para a lixeira do livro e grava a revisão. A recusa é **409** (estado, não
 * pedido mal formado): uma filha editada por pessoa, ou uma questão que não foi dividida.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; questionId: string }> };

function refusal(error: unknown): NextResponse | null {
  if (error instanceof UndoSplitRefusedError) {
    return NextResponse.json({ error: error.code, message: error.message }, { status: 409 });
  }
  if (error instanceof UndoSplitQuestionNotFoundError) {
    return NextResponse.json({ error: "not_found", message: error.message }, { status: 404 });
  }
  return null;
}

export async function GET(_request: Request, { params }: Params) {
  const { id, questionId } = await params;
  try {
    await requireQuestionScope(id, questionId);
    return NextResponse.json(await checkUndoSplit(new PrismaUndoSubquestionSplit(), id, questionId));
  } catch (error) {
    return refusal(error) ?? toErrorResponse(error);
  }
}

export async function POST(_request: Request, { params }: Params) {
  const { id, questionId } = await params;
  try {
    await requireQuestionScope(id, questionId);
    const done = await undoSubquestionSplit(new PrismaUndoSubquestionSplit(), id, questionId);
    return NextResponse.json(done);
  } catch (error) {
    return refusal(error) ?? toErrorResponse(error);
  }
}
