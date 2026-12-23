import { NextResponse } from "next/server";

import {
  confirmCells,
  markCells,
  saveEditedCell,
  type ActDeps,
  type SaveInput,
} from "@modules/math-derive/application/act-on-panel";
import { loadPanel } from "@modules/math-derive/application/load-panel";
import type { SendDeps } from "@modules/math-derive/application/send-to-acervo";
import { areaOfBook, type PublicationMap } from "@modules/math-derive/domain/acervo";
import { causeOf } from "@modules/math-derive/domain/cause-proposal";
import { AcervoHttpClient } from "@modules/math-derive/infrastructure/acervo-http-client";
import {
  loadPublicationMap,
  readAcervoKey,
} from "@modules/math-derive/infrastructure/acervo-config";
import { PrismaAcervoStore } from "@modules/math-derive/infrastructure/prisma-acervo-store";
import { PrismaCauseStore } from "@modules/math-derive/infrastructure/prisma-cause-store";
import { PrismaConferenceStore } from "@modules/math-derive/infrastructure/prisma-conference-store";
import {
  PrismaPanelStore,
  recordCaptureRevision,
} from "@modules/math-derive/infrastructure/prisma-panel-store";
import { PrismaQuestionRepository } from "@modules/questions/infrastructure/prisma-question-repository";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";
import { env } from "@/shared/config/env";

import { BadRequestError, readJson, requireId, requireText, toErrorResponse } from "../../../http";

/**
 * O Painel e o Pop-up do Math Derive (ADR 0027): `GET ?node=` lê as células da questão; `POST`
 * confirma, marca a causa ou guarda a fonte editada. O motor roda no navegador, não aqui.
 */

type Params = { params: Promise<{ id: string }> };

/** `publicacoes.json` do Math Derive; sem o clone à mão, o motor roda sem área e o envio espera. */
async function publicationMap(): Promise<PublicationMap> {
  const dir = env().mathDeriveDir;
  if (dir === null) return new Map();
  return loadPublicationMap(dir).catch(() => new Map());
}

/** Sem chave do acervo, a confirmação vale no LBB e a célula fica na fila de saída. */
async function sendDeps(): Promise<SendDeps> {
  const config = env();
  const url = config.mathAcervoUrl;
  const key = url === null ? null : await readAcervoKey(config).catch(() => null);
  return {
    store: new PrismaAcervoStore(),
    client: new AcervoHttpClient({
      baseUrl: url ?? "http://acervo.invalid",
      apiKey: key ?? "sem-chave",
    }),
    publications: key === null ? new Map() : await publicationMap(),
  };
}

const deps = (): ActDeps => ({
  publications: new PrismaConferenceStore(),
  panel: new PrismaPanelStore(),
  areaOf: async (publicationId) => {
    const mapping = (await publicationMap()).get(publicationId);
    return (mapping && areaOfBook(mapping.colecao, mapping.grupo)) ?? null;
  },
  send: sendDeps,
  mark: {
    store: new PrismaCauseStore(),
    questions: new PrismaQuestionRepository(),
    validation: new PrismaValidationWriter(),
    recordRevision: recordCaptureRevision,
  },
});

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const nodeId = requireId(new URL(request.url).searchParams.get("node"), "node");
    const data = await loadPanel(deps(), id, nodeId);
    if (data === null)
      return NextResponse.json(
        { error: "not_found", message: "Nó que não é deste livro." },
        { status: 404 },
      );
    return NextResponse.json(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}

const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const body = await readJson(request);
    const target = {
      publicationId: id,
      nodeId: requireId(body["nodeId"], "nodeId"),
      by: requireText(body["by"], "by"),
    };
    const keys = Array.isArray(body["keys"])
      ? body["keys"].map((key) => requireId(key, "keys"))
      : [];

    switch (body["action"]) {
      case "confirm":
        return NextResponse.json(await confirmCells(deps(), target, keys));
      case "mark": {
        const cause = body["cause"] === undefined ? undefined : causeOf(body["cause"]);
        if (cause === null) throw new BadRequestError("Causa desconhecida.");
        const note = optionalText(body["note"]);
        const correctAnswer = optionalText(body["correctAnswer"]);
        const outcomes = await markCells(deps(), target, keys, {
          ...(cause ? { cause } : {}),
          ...(note ? { note } : {}),
          ...(correctAnswer ? { correctAnswer } : {}),
          confirmTextChanges: body["confirmTextChanges"] === true,
        });
        return NextResponse.json({ outcomes });
      }
      case "save":
        return NextResponse.json(await saveEditedCell(deps(), target, body["cell"] as SaveInput));
      default:
        throw new BadRequestError("Ação desconhecida.");
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
