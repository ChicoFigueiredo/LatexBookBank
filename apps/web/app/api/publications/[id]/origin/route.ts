import { NextResponse } from "next/server";

import { storage } from "@infrastructure/composition";
import { changeOrigin } from "@modules/workspaces/application/share-and-include";
import { PrismaSharingRepository } from "@modules/workspaces/infrastructure/prisma-sharing-repository";

import { readJson, requireId, withErrors } from "../../../http";

/**
 * Trocar a biblioteca de origem de um livro (ADR 0024). Corpo `{ workspaceId }`: uma biblioteca
 * com que o livro já é compartilhado. O par vai junto, sempre; os arquivos são copiados para a
 * pasta da nova origem, e a antiga passa a ver o livro como compartilhado.
 */
export const dynamic = "force-dynamic";

export const PUT = withErrors(
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const body = await readJson(request);
    const result = await changeOrigin(new PrismaSharingRepository(), storage(), {
      publicationId: id,
      workspaceId: requireId(body["workspaceId"], "workspaceId"),
    });
    return NextResponse.json(result);
  },
);
