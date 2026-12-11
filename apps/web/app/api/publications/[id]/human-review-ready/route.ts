import { NextResponse } from "next/server";

import {
  clearHumanReviewReady,
  markHumanReviewReady,
  type HumanReviewMark,
} from "@modules/publications/application/manage-publications";
import { PrismaPublicationRepository } from "@modules/publications/infrastructure/prisma-publication-repository";

import { toErrorResponse } from "../../../http";

/**
 * A marca manual "Pronto Revisão Humana" de um livro.
 *
 * `PUT` marca e `DELETE` desmarca, os dois idempotentes e sem corpo: o recurso é "a marca", e
 * repetir o pedido leva ao mesmo estado. Quem marca é o agente (pelo script); quem tira, depois do
 * parecer, é o dono pelo menu da estante.
 */
export const dynamic = "force-dynamic";

const deps = () => ({ publications: new PrismaPublicationRepository() });

const body = (mark: HumanReviewMark) => ({
  publication: {
    id: mark.id,
    title: mark.title,
    humanReviewReadyAt: mark.humanReviewReadyAt?.toISOString() ?? null,
  },
});

/**
 * O corpo é opcional: `{ "readyAt": "<ISO>" }` restaura a data de quem tirou a marca e se
 * arrependeu (o "Desfazer"), para o livro voltar à fila onde estava. Corpo ausente, malformado ou
 * com data inválida cai no caso comum — marcar agora —, porque o pedido sem corpo é o contrato
 * original e o script do agente o usa.
 */
async function restoreDate(request: Request): Promise<Date | undefined> {
  try {
    const payload = (await request.json()) as { readyAt?: unknown };
    if (typeof payload.readyAt !== "string") return undefined;

    const at = new Date(payload.readyAt);
    return Number.isNaN(at.getTime()) ? undefined : at;
  } catch {
    return undefined;
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  try {
    const restoreAt = await restoreDate(request);
    return NextResponse.json(body(await markHumanReviewReady(deps(), id, new Date(), restoreAt)));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  try {
    return NextResponse.json(body(await clearHumanReviewReady(deps(), id)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
