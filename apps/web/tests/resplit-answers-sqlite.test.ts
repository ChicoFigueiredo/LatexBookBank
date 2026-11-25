import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resplitAnswers } from "@modules/questions/application/resplit-answers";

import type { PrismaClient } from "@/generated/prisma/client";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A repartição da resposta inteira do pai pelas filhas, contra um banco de verdade: grava a letra
 * em cada filha, esvazia o pai, guarda o motivo na história, tira só a tag de revisão e, rodando
 * de novo, não muda nada. O que o analisador não reparte fica intacto.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
});

afterAll(async () => {
  await dispose();
});

async function pai(publicationId: string, sortKey: string, label: string, answer: string, letters: string) {
  const parent = await prisma.question.create({ data: { type: "DISCURSIVE", statementLatex: "Julgue cada item.", answerLatex: answer } });
  const node = await prisma.documentNode.create({ data: { publicationId, kind: "QUESTION", originalLabel: label, sortKey, questionId: parent.id } });
  const children: string[] = [];
  for (const [index, letter] of [...letters].entries()) {
    const child = await prisma.question.create({
      data: { type: "DISCURSIVE", statementLatex: `Afirmação ${letter}.`, boundToParent: true },
    });
    await prisma.documentNode.create({
      data: { publicationId, parentId: node.id, kind: "QUESTION", originalLabel: `${letter})`, sortKey: `c${index}`, questionId: child.id },
    });
    children.push(child.id);
  }
  for (const name of ["subquestoes-auto", "subquestoes-revisar"]) {
    const workspaceId = (await prisma.publication.findUniqueOrThrow({ where: { id: publicationId } })).workspaceId;
    const tag = await prisma.tag.upsert({ where: { workspaceId_name: { workspaceId, name } }, create: { workspaceId, name }, update: {} });
    await prisma.questionTag.create({ data: { questionId: parent.id, tagId: tag.id } });
  }
  await prisma.question.update({ where: { id: parent.id }, data: { validationStatus: "INVALID" } });
  return { parent: parent.id, children };
}

describe("a repartição das respostas", () => {
  it("reparte, revisa, tira a tag de revisão, e é idempotente", async () => {
    const workspace = await prisma.workspace.create({ data: { name: "Resplit", slug: "resplit" } });
    const publication = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Livro" } });
    const boa = await pai(publication.id, "k1", "1", "São verdadeiras: a, c. As demais são falsas.", "abcd");
    const posicional = await pai(publication.id, "k2", "2", "V, F, V", "abc");
    const ruim = await pai(publication.id, "k3", "3", "a, b, c", "abc");

    const { PrismaAnswerResplit } = await import("@modules/questions/infrastructure/prisma-answer-resplit");
    const run = () => resplitAnswers({ store: new PrismaAnswerResplit("Teste") }, { publicationIds: [publication.id], apply: true });

    const first = await run();
    expect(first.errors).toEqual([]);
    expect(first.publications[0]).toMatchObject({ candidates: 3, resolved: 2, clearedTag: 2, left: 1 });

    const answers = async (ids: string[]) =>
      (await prisma.question.findMany({ where: { id: { in: ids } }, select: { id: true, answerLatex: true } }))
        .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
        .map((row) => row.answerLatex);
    expect(await answers(boa.children)).toEqual(["V", "F", "V", "F"]);
    expect(await answers(posicional.children)).toEqual(["V", "F", "V"]);
    expect(await answers([boa.parent])).toEqual([""]);
    expect(await answers(ruim.children)).toEqual(["", "", ""]);
    expect(await answers([ruim.parent])).toEqual(["a, b, c"]);

    const tagsOf = async (id: string) =>
      (await prisma.questionTag.findMany({ where: { questionId: id }, select: { tag: { select: { name: true } } } })).map((l) => l.tag.name);
    expect(await tagsOf(boa.parent)).toEqual(["subquestoes-auto"]);
    expect(await tagsOf(ruim.parent)).toContain("subquestoes-revisar");
    expect((await prisma.question.findUniqueOrThrow({ where: { id: boa.parent } })).validationStatus).toBe("VALID");
    expect((await prisma.question.findUniqueOrThrow({ where: { id: ruim.parent } })).validationStatus).toBe("INVALID");

    const revisions = await prisma.revision.findMany({ where: { entityId: boa.parent }, orderBy: { revisionNumber: "asc" } });
    expect(revisions.at(-1)?.summary).toMatch(/^Teste: resposta repartida pelas 4 subquestões/);

    const second = await run();
    expect(second.publications[0]).toMatchObject({ candidates: 1, resolved: 0 });
    expect(await prisma.revision.count({ where: { entityId: boa.parent } })).toBe(revisions.length);
  });
});
