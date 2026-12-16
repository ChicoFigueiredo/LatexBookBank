import { NextResponse } from "next/server";

import { excludeLibrary, includeLibrary } from "@modules/workspaces/application/share-and-include";
import { PrismaSharingRepository } from "@modules/workspaces/infrastructure/prisma-sharing-repository";

import { readJson, requireId, withErrors } from "../../../http";

/**
 * Incluir uma biblioteca nesta, e deixar de incluir (ADR 0024). Corpo `{ childId }` nos dois.
 * O laço é recusado com 409.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ libraryId: string }> };

async function input(request: Request, params: Params["params"]) {
  const { libraryId } = await params;
  const body = await readJson(request);
  return { parentId: libraryId, childId: requireId(body["childId"], "childId") };
}

export const POST = withErrors(async (request: Request, { params }: Params) => {
  await includeLibrary(new PrismaSharingRepository(), await input(request, params));
  return NextResponse.json({ included: true }, { status: 201 });
});

export const DELETE = withErrors(async (request: Request, { params }: Params) => {
  await excludeLibrary(new PrismaSharingRepository(), await input(request, params));
  return NextResponse.json({ included: false });
});
