import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildRenderBundle } from "@modules/rendering/domain/build-render-bundle";
import { QUESTION_PREVIEW_PROFILE } from "@modules/rendering/domain/latex-profile";
import {
  deleteNode,
  duplicateNode,
  restoreNode,
} from "@modules/document-tree/application/mutate-tree";

import type { PrismaClient } from "@/generated/prisma/client";
import type { loadQuestionForRender as LoadQuestionForRender } from "@modules/rendering/infrastructure/prisma-question-render-source";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * As subquestões contra o banco de verdade (ADR 0012): a leitura que alimenta a compilação, a
 * cópia dos campos novos e a lixeira da subárvore.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let deps: Parameters<typeof duplicateNode>[0];
let loadQuestionForRender: typeof LoadQuestionForRender;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;

  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { PrismaDocumentTreeRepository } =
    await import("@modules/document-tree/infrastructure/prisma-document-tree-repository");
  const repository = new PrismaDocumentTreeRepository();
  deps = { reader: repository, writer: repository };
  ({ loadQuestionForRender } =
    await import("@modules/rendering/infrastructure/prisma-question-render-source"));
});

afterAll(async () => {
  await dispose();
});

let sequence = 0;

/** Uma questão-pai com `a)`, `b)` (e uma neta `i)` sob a `b)`), num livro só deste teste. */
async function livro() {
  sequence += 1;
  const workspace = await prisma.workspace.create({
    data: { name: `Sub ${sequence}`, slug: `sub-${sequence}` },
  });
  const publication = await prisma.publication.create({
    data: { workspaceId: workspace.id, title: `Livro ${sequence}` },
  });

  const make = async (input: {
    parentId: string | null;
    sortKey: string;
    label: string | null;
    statement: string;
    solution?: string;
    boundToParent?: boolean;
    parentFields?: { instructionsLatex: string; shuffleSubquestions: boolean };
  }) => {
    const question = await prisma.question.create({
      data: {
        type: "DISCURSIVE",
        statementLatex: input.statement,
        solutionLatex: input.solution ?? "",
        boundToParent: input.boundToParent ?? false,
        ...(input.parentFields ?? {}),
      },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: publication.id,
        parentId: input.parentId,
        kind: "QUESTION",
        sortKey: input.sortKey,
        originalLabel: input.label,
        questionId: question.id,
      },
    });
    return { question, node };
  };

  const pai = await make({
    parentId: null,
    sortKey: "a0",
    label: "1",
    statement: "Pai",
    parentFields: { instructionsLatex: "Justifique.", shuffleSubquestions: true },
  });
  // Criadas fora de ordem de propósito: a ordem é a do `sortKey`, não a de criação.
  const b = await make({
    parentId: pai.node.id,
    sortKey: "a1",
    label: "b)",
    statement: "Filha B",
    solution: "Res B",
  });
  const a = await make({
    parentId: pai.node.id,
    sortKey: "a0",
    label: "a)",
    statement: "Filha A",
    boundToParent: true,
  });
  const neta = await make({ parentId: b.node.id, sortKey: "a0", label: "i)", statement: "Neta" });

  return { publication, pai, a, b, neta };
}

describe("a compilação lê as subquestões do banco", () => {
  it("em ordem de nó, em qualquer profundidade, com o rótulo original de cada uma", async () => {
    const { pai } = await livro();

    const loaded = await loadQuestionForRender(pai.question.id);
    const subs = loaded?.question.subquestions;

    expect(subs?.map((sub) => [sub.originalLabel, sub.statementLatex])).toEqual([
      ["a)", "Filha A"],
      ["b)", "Filha B"],
    ]);
    expect(subs?.[1]?.subquestions?.map((sub) => sub.statementLatex)).toEqual(["Neta"]);
    expect(subs?.[0]?.subquestions).toBeUndefined();

    const latex = buildRenderBundle({
      jobId: "j",
      question: loaded!.question,
      profile: QUESTION_PREVIEW_PROFILE,
    }).sourceLatex;
    expect(latex.indexOf("Filha A")).toBeLessThan(latex.indexOf("Filha B"));
    expect(latex.indexOf("Filha B")).toBeLessThan(latex.indexOf("Neta"));
  });

  it("a subquestão compilada sozinha não carrega o pai, e a questão sem filhas segue igual", async () => {
    const { a, pai } = await livro();

    const sozinha = await loadQuestionForRender(a.question.id);
    expect(sozinha?.question.subquestions).toBeUndefined();
    expect("subquestions" in (sozinha?.question ?? {})).toBe(false);

    await prisma.documentNode.deleteMany({ where: { parentId: pai.node.id } });
    expect("subquestions" in ((await loadQuestionForRender(pai.question.id))?.question ?? {})).toBe(
      false,
    );
  });

  it("a subquestão na lixeira não compila", async () => {
    const { publication, pai, b } = await livro();

    await deleteNode(deps, publication.id, b.node.id);

    const subs = (await loadQuestionForRender(pai.question.id))?.question.subquestions;
    expect(subs?.map((sub) => sub.statementLatex)).toEqual(["Filha A"]);
  });
});

describe("duplicar e a lixeira", () => {
  it("duplicar a questão-pai copia as filhas, a ordem e os campos novos", async () => {
    const { publication, pai } = await livro();

    const copiaNodeId = await duplicateNode(deps, publication.id, pai.node.id, {
      kind: "after",
      siblingId: pai.node.id,
    });
    const copia = await prisma.documentNode.findUniqueOrThrow({
      where: { id: copiaNodeId },
      select: { question: true },
    });
    expect(copia.question).toMatchObject({
      instructionsLatex: "Justifique.",
      shuffleSubquestions: true,
    });

    const loaded = await loadQuestionForRender(copia.question!.id);
    expect(loaded?.question.subquestions?.map((sub) => sub.statementLatex)).toEqual([
      "Filha A",
      "Filha B",
    ]);
    const filhaA = await prisma.question.findFirstOrThrow({
      where: { id: loaded!.question.subquestions![0]!.id },
    });
    expect(filhaA.boundToParent).toBe(true);
    // A cópia é outra questão: as filhas dela não são as do original.
    expect(filhaA.id).not.toBe(
      (await loadQuestionForRender(pai.question.id))!.question.subquestions![0]!.id,
    );
  });

  it("excluir o pai leva as filhas num ato só, e restaurar devolve a subárvore", async () => {
    const { publication, pai, a, b, neta } = await livro();

    await deleteNode(deps, publication.id, pai.node.id);
    const nodes = await prisma.documentNode.findMany({
      where: { id: { in: [pai.node.id, a.node.id, b.node.id, neta.node.id] } },
      select: { deletedAt: true },
    });
    expect(new Set(nodes.map((node) => node.deletedAt?.getTime())).size).toBe(1);
    expect(nodes.every((node) => node.deletedAt !== null)).toBe(true);

    await restoreNode(deps, publication.id, pai.node.id);
    const subs = (await loadQuestionForRender(pai.question.id))?.question.subquestions;
    expect(subs?.map((sub) => sub.statementLatex)).toEqual(["Filha A", "Filha B"]);
    expect(subs?.[1]?.subquestions).toHaveLength(1);
  });
});
