import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { seedLibrary } from "./support/assessment-seed";
import { installRouteFetch, type RouteEntry } from "./support/route-fetch";
import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A estrutura de subquestões no caminho de salvar e no histórico (ADR 0012, Fase B3).
 *
 * `instructionsLatex`, `shuffleSubquestions` e `boundToParent` vão no mesmo `PATCH` da questão, com
 * a mesma versão, e entram no snapshot da revisão — que é o que o Histórico mostra e restaura.
 */

const ROUTE = () => import("../app/api/publications/[id]/questions/[questionId]/route");
const ROUTES: readonly RouteEntry[] = [
  ["GET", "/api/publications/:id/questions/:questionId", ROUTE],
  ["PATCH", "/api/publications/:id/questions/:questionId", ROUTE],
];

let dispose: () => Promise<void>;
let restore: () => void = () => {};

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});
afterAll(async () => {
  await dispose();
});
afterEach(() => restore());

async function cenario(slug: string) {
  const library = await seedLibrary(slug);
  const { questionId } = await library.question({ type: "DISCURSIVE", statement: "Pai." });
  restore = installRouteFetch(ROUTES).restore;
  const { questionApi } = await import("@modules/questions/ui/question-client");
  return { library, questionId, publicationId: library.publication.id, questionApi };
}

const versionOf = async (library: Awaited<ReturnType<typeof seedLibrary>>, id: string) =>
  (await library.prisma.question.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();

describe("o PATCH da questão aceita os campos da subquestão", () => {
  it("a questão nasce sem instruções, não embaralhável e não presa", async () => {
    const { questionId, publicationId, questionApi } = await cenario("sub-rota-1");

    expect(await questionApi.metadata(publicationId, questionId)).toMatchObject({
      instructionsLatex: "",
      shuffleSubquestions: false,
      boundToParent: false,
    });
  });

  it("grava os três, e a leitura os devolve", async () => {
    const { library, questionId, publicationId, questionApi } = await cenario("sub-rota-2");

    const outcome = await questionApi.save(publicationId, questionId, {
      expectedVersion: await versionOf(library, questionId),
      instructionsLatex: "Julgue cada item.",
      shuffleSubquestions: true,
      boundToParent: true,
    });
    expect(outcome.kind).toBe("saved");

    const row = await library.prisma.question.findUniqueOrThrow({ where: { id: questionId } });
    expect(row).toMatchObject({
      instructionsLatex: "Julgue cada item.",
      shuffleSubquestions: true,
      boundToParent: true,
    });
    expect(await questionApi.metadata(publicationId, questionId)).toMatchObject({
      instructionsLatex: "Julgue cada item.",
      shuffleSubquestions: true,
      boundToParent: true,
    });
  });

  it("mudar só a chave conta como escrita e move a versão", async () => {
    const { library, questionId, publicationId, questionApi } = await cenario("sub-rota-3");
    const antes = await versionOf(library, questionId);

    const outcome = await questionApi.save(publicationId, questionId, {
      expectedVersion: antes,
      shuffleSubquestions: true,
    });

    expect(outcome.kind === "saved" ? outcome.version : null).not.toBe(antes);
  });

  it("recusa chave que não é booleana, com 400", async () => {
    const { library, questionId, publicationId, questionApi } = await cenario("sub-rota-4");

    const outcome = await questionApi.save(publicationId, questionId, {
      expectedVersion: await versionOf(library, questionId),
      boundToParent: "sim" as unknown as boolean,
    });

    expect(outcome).toMatchObject({ kind: "failed", status: 400 });
  });
});

describe("a revisão da questão leva a estrutura de subquestões", () => {
  it("o snapshot guarda os três, e restaurar os devolve", async () => {
    const { library, questionId } = await cenario("sub-revisao-1");
    await library.prisma.question.update({
      where: { id: questionId },
      data: { instructionsLatex: "Julgue.", shuffleSubquestions: true, boundToParent: true },
    });

    const { readQuestionState } = await import("@infrastructure/agent/prisma-question-state");
    const state = await readQuestionState(questionId);
    expect(state?.metadata).toMatchObject({
      instructionsLatex: "Julgue.",
      shuffleSubquestions: true,
      boundToParent: true,
    });

    await library.prisma.question.update({
      where: { id: questionId },
      data: { instructionsLatex: null, shuffleSubquestions: false, boundToParent: false },
    });

    const { revertQuestion } = await import("@modules/agents/application/apply-question-patch");
    const { PrismaPatchApplier } = await import("@infrastructure/agent/prisma-patch-applier");
    await revertQuestion(new PrismaPatchApplier(), {
      questionId,
      snapshotJson: JSON.stringify(state),
      summary: "Restaurar.",
    });

    const row = await library.prisma.question.findUniqueOrThrow({ where: { id: questionId } });
    expect(row).toMatchObject({
      instructionsLatex: "Julgue.",
      shuffleSubquestions: true,
      boundToParent: true,
    });
  });
});
