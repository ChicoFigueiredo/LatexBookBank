import { NextResponse } from "next/server";

import {
  sharePublication,
  unsharePublication,
} from "@modules/workspaces/application/share-and-include";
import { PrismaSharingRepository } from "@modules/workspaces/infrastructure/prisma-sharing-repository";

import { readJson, requireId, withErrors } from "../../../http";

/**
 * Compartilhar um livro com outra biblioteca, e deixar de compartilhar (ADR 0024).
 *
 * Corpo `{ workspaceId, withPair? }` nos dois. `withPair` (padrão `true`) leva junto o
 * resolucionário vinculado, ou o livro que ele resolve — o par tem a mesma origem (ADR 0013).
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

async function input(request: Request, params: Params["params"]) {
  const { id } = await params;
  const body = await readJson(request);
  return {
    publicationId: id,
    workspaceId: requireId(body["workspaceId"], "workspaceId"),
    withPair: body["withPair"] !== false,
  };
}

export const POST = withErrors(async (request: Request, { params }: Params) => {
  const result = await sharePublication(new PrismaSharingRepository(), await input(request, params));
  return NextResponse.json(result, { status: 201 });
});

export const DELETE = withErrors(async (request: Request, { params }: Params) => {
  const result = await unsharePublication(
    new PrismaSharingRepository(),
    await input(request, params),
  );
  return NextResponse.json(result);
});
