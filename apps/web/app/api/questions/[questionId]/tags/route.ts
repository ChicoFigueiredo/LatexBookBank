import { NextResponse } from "next/server";

import { tagQuestionMany } from "@modules/questions/application/tag-question";
import { parseTagInput } from "@modules/questions/domain/tag";
import {
  PrismaTagRepository,
  tagWorkspaceFor,
} from "@modules/questions/infrastructure/prisma-tag-repository";

import { BadRequestError, readJson, toErrorResponse } from "../../../http";

/**
 * As tags de uma questão.
 *
 * O `POST` aceita **uma lista**, porque colar "álgebra, funções, 2º grau" é o gesto real de quem
 * está organizando o acervo. A aplicação é sequencial (`tagQuestionMany`): duas grafias da mesma
 * tag numa mesma colagem criariam duas linhas se fossem resolvidas em paralelo.
 *
 * O `workspaceId` **não vem do cliente** sem conferência. Sem `?workspaceId=`, é o da origem do
 * livro; com ele, é a biblioteca de onde o livro foi aberto, **se a questão aparece nela** — um
 * livro compartilhado mostra, em cada biblioteca, só as tags dela (ADR 0024). Aceitar o valor sem
 * conferir seria deixar o navegador criar tag na biblioteca dos outros.
 *
 * Ver spec §33 · issue #141.
 */
export const dynamic = "force-dynamic";

const NOT_FOUND = {
  error: "not_found",
  message: "Esta questão não existe ou não aparece nesta biblioteca.",
} as const;

const requestedWorkspace = (request: Request): string | null =>
  new URL(request.url).searchParams.get("workspaceId");

export async function GET(
  request: Request,
  { params }: { params: Promise<{ questionId: string }> },
) {
  const { questionId } = await params;

  try {
    const workspaceId = await tagWorkspaceFor(questionId, requestedWorkspace(request));
    if (workspaceId === null) return NextResponse.json(NOT_FOUND, { status: 404 });

    const tags = await new PrismaTagRepository().listQuestionTags(questionId, workspaceId);
    return NextResponse.json({ tags });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ questionId: string }> },
) {
  const { questionId } = await params;

  try {
    const body = await readJson(request);
    const raw = body["names"];

    // Aceita a string colada **ou** a lista já quebrada: o campo da tela manda texto, e o agente
    // manda array. Uma rota que só aceitasse um dos dois obrigaria um dos dois a se adaptar.
    const names =
      typeof raw === "string"
        ? parseTagInput(raw)
        : Array.isArray(raw)
          ? parseTagInput(raw.filter((item) => typeof item === "string").join(","))
          : null;

    if (names === null) throw new BadRequestError("`names` precisa ser texto ou lista de textos.");
    if (names.length === 0) throw new BadRequestError("Nenhum nome de tag utilizável na entrada.");

    const workspaceId = await tagWorkspaceFor(questionId, requestedWorkspace(request));
    if (workspaceId === null) return NextResponse.json(NOT_FOUND, { status: 404 });

    const repository = new PrismaTagRepository();
    await tagQuestionMany(repository, workspaceId, questionId, names);

    // Devolve a lista inteira, e não só as aplicadas: a tela precisa do estado final, e montá-lo
    // no cliente somando o que veio exigiria repetir a regra de deduplicação lá.
    return NextResponse.json(
      { tags: await repository.listQuestionTags(questionId, workspaceId) },
      {
        status: 201,
      },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
