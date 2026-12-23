import "server-only";

import { PrismaQuestionRepository } from "@modules/questions/infrastructure/prisma-question-repository";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";
import { env } from "@/shared/config/env";

import type { ActDeps } from "../application/act-on-panel";
import type { SendDeps } from "../application/send-to-acervo";
import { areaOfBook, type PublicationMap } from "../domain/acervo";
import { AcervoHttpClient } from "./acervo-http-client";
import { loadPublicationMap, readAcervoKey } from "./acervo-config";
import { PrismaAcervoStore } from "./prisma-acervo-store";
import { PrismaCauseStore } from "./prisma-cause-store";
import { PrismaConferenceStore } from "./prisma-conference-store";
import { PrismaPanelStore, recordCaptureRevision } from "./prisma-panel-store";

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

export const panelDeps = (): ActDeps => ({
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
