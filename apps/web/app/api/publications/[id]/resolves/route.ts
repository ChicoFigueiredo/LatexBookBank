import { NextResponse } from "next/server";

import {
  linkResolution,
  readResolution,
  unlinkResolution,
} from "@modules/publications/application/manage-resolution";
import { PrismaResolutionBooks } from "@modules/publications/infrastructure/prisma-resolution-books";

import { BadRequestError, readJson, toErrorResponse } from "../../../http";

/**
 * O livro que este livro de resoluções resolve (ADR 0013).
 *
 * GET devolve a ligação, as sugestões e os livros de resoluções que apontam para este. PUT confirma
 * (ou troca); DELETE desfaz. A sugestão nunca grava: só o PUT grava.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    return NextResponse.json(await readResolution(new PrismaResolutionBooks(), id));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const body = await readJson(request);
    const resolvedId = body["resolvedId"];
    if (typeof resolvedId !== "string" || resolvedId === "") {
      throw new BadRequestError("`resolvedId` é obrigatório.");
    }
    const books = new PrismaResolutionBooks();
    await linkResolution(books, id, resolvedId);
    return NextResponse.json(await readResolution(books, id));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const books = new PrismaResolutionBooks();
    await unlinkResolution(books, id);
    return NextResponse.json(await readResolution(books, id));
  } catch (error) {
    return toErrorResponse(error);
  }
}
