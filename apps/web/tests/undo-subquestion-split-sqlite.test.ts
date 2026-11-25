import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { correctSubquestions, type StructureArbiter } from "@modules/questions/application/correct-subquestions";
import {
  checkUndoSplit,
  undoSubquestionSplit,
  UndoSplitRefusedError,
} from "@modules/questions/application/undo-subquestion-split";

import type { PrismaClient } from "@/generated/prisma/client";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * "Desfazer divisão" contra um banco de verdade: o pai volta ao texto de antes, as filhas vão para a
 * lixeira (recuperáveis), as tags saem, o Histórico guarda o estado de antes do desfazer — e uma
 * filha editada por pessoa recusa tudo, sem escrever nada.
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

let sequence = 0;

async function livro(questoes: readonly { label: string; type?: string; statement: string; answer?: string; options?: [string, boolean][] }[]) {
  sequence += 1;
  const workspace = await prisma.workspace.create({ data: { name: `Corr ${sequence}`, slug: `corr-${sequence}` } });
  const publication = await prisma.publication.create({ data: { workspaceId: workspace.id, title: `Livro ${sequence}` } });
  const source = await prisma.asset.create({
    data: {
      workspaceId: workspace.id,
      publicationId: publication.id,
      kind: "SOURCE_PDF",
      storageKey: `k${sequence}`,
      mimeType: "application/pdf",
      originalFilename: "x.pdf",
      sha256: `sha${sequence}`,
      sizeBytes: 1,
    },
  });
  const nodes: Record<string, { nodeId: string; questionId: string }> = {};
  let key = 0;
  for (const questao of questoes) {
    key += 1;
    const anchor = await prisma.sourceAnchor.create({
      data: {
        publicationId: publication.id,
        sourceAssetId: source.id,
        pageNumber: key,
        xNormalized: 0.1,
        yNormalized: 0.2,
        widthNormalized: 0.5,
        heightNormalized: 0.3,
        extractionMethod: "scan:test@1",
      },
    });
    const question = await prisma.question.create({
      data: {
        type: questao.type ?? "DISCURSIVE",
        statementLatex: questao.statement,
        answerLatex: questao.answer ?? "",
        sourceAnchorId: anchor.id,
        options: {
          create: (questao.options ?? []).map(([statementLatex, isCorrect], index) => ({ sortKey: `a${index}`, statementLatex, isCorrect })),
        },
      },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: publication.id,
        kind: "QUESTION",
        originalLabel: questao.label,
        sortKey: `k${String(key).padStart(3, "0")}`,
        questionId: question.id,
        sourceAnchorId: anchor.id,
        anchors: { create: { sourceAnchorId: anchor.id, sortOrder: 0, role: "PRIMARY" } },
      },
    });
    nodes[questao.label] = { nodeId: node.id, questionId: question.id };
  }
  return { workspace, publication, nodes };
}


async function correcao() {
  const { PrismaSubquestionCorrection } = await import("@modules/questions/infrastructure/prisma-subquestion-correction");
  return new PrismaSubquestionCorrection("Correção das subquestões");
}

async function desfazedor() {
  const { PrismaUndoSubquestionSplit } = await import("@modules/questions/infrastructure/prisma-undo-subquestion-split");
  return new PrismaUndoSubquestionSplit();
}

const proposicoes =
  "Classifique em verdadeira ou falsa cada uma das proposições:\n\na) $3 > 1$ e $4 > 2$\n\nb) $3 > 1$ ou $3 = 1$\n\nc) $2 \\mid 4$\n\nd) $3 \\mid 7$";
const resposta = "a) V\n\nb) V\n\nc) V\n\nd) F";

async function dividida() {
  const { publication, nodes } = await livro([{ label: "3", statement: proposicoes, answer: resposta }]);
  await correctSubquestions({ store: await correcao() }, { publicationIds: [publication.id], apply: true });
  return { publication, ...nodes["3"]! };
}

describe("desfazer a divisão", () => {
  it("restaura o pai, manda as filhas para a lixeira, tira as tags e grava a revisão", async () => {
    const { publication, nodeId, questionId } = await dividida();
    const store = await desfazedor();
    expect(await checkUndoSplit(store, publication.id, questionId)).toEqual({ canUndo: true });

    const done = await undoSubquestionSplit(store, publication.id, questionId);
    expect(done.movedToTrash).toBe(4);

    const pai = await prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      select: { statementLatex: true, answerLatex: true, tags: { select: { tag: { select: { name: true } } } } },
    });
    expect(pai.statementLatex).toBe(proposicoes);
    expect(pai.answerLatex).toBe(resposta);
    expect(pai.tags).toEqual([]);

    // Nenhuma filha viva; as quatro na lixeira, com a mesma marca (um ato só) e ainda ligadas ao pai.
    expect(await prisma.documentNode.count({ where: { parentId: nodeId, deletedAt: null } })).toBe(0);
    const lixeira = await prisma.documentNode.findMany({ where: { parentId: nodeId, deletedAt: { not: null } } });
    expect(lixeira).toHaveLength(4);
    expect(new Set(lixeira.map((n) => n.deletedAt?.getTime())).size).toBe(1);
    expect((await prisma.documentNode.findUniqueOrThrow({ where: { id: nodeId } })).deletedAt).toBeNull();

    // O Histórico guarda o estado de antes do desfazer (o pai já dividido), com origem de sistema.
    const ultima = await prisma.revision.findFirstOrThrow({
      where: { entityType: "QUESTION", entityId: questionId },
      orderBy: { revisionNumber: "desc" },
    });
    expect(ultima.origin).toBe("SYSTEM");
    expect(ultima.summary).toContain("Divisão desfeita");
    expect(JSON.parse(ultima.snapshotJson).statementLatex).toBe(
      "Classifique em verdadeira ou falsa cada uma das proposições:",
    );

    // Revalida: o pai tem enunciado de novo e voltou a ser uma questão comum.
    expect((await prisma.question.findUniqueOrThrow({ where: { id: questionId } })).validationStatus).toBe("VALID");

    // Já desfeita: não há mais o que desfazer.
    expect(await checkUndoSplit(store, publication.id, questionId)).toMatchObject({ canUndo: false, code: "not_split" });
  });

  it("recusa, sem escrever nada, quando uma filha foi editada por pessoa", async () => {
    const { publication, nodeId, questionId } = await dividida();
    const filha = await prisma.documentNode.findFirstOrThrow({ where: { parentId: nodeId }, orderBy: { sortKey: "asc" } });
    await prisma.revision.create({
      data: {
        entityType: "QUESTION",
        entityId: filha.questionId!,
        revisionNumber: 1,
        origin: "USER",
        summary: "Edição",
        snapshotJson: "{}",
      },
    });

    const store = await desfazedor();
    expect(await checkUndoSplit(store, publication.id, questionId)).toMatchObject({ canUndo: false, code: "edited_by_user" });
    await expect(undoSubquestionSplit(store, publication.id, questionId)).rejects.toBeInstanceOf(UndoSplitRefusedError);

    expect(await prisma.documentNode.count({ where: { parentId: nodeId, deletedAt: null } })).toBe(4);
    const pai = await prisma.question.findUniqueOrThrow({ where: { id: questionId }, select: { statementLatex: true } });
    expect(pai.statementLatex).not.toBe(proposicoes);
  });

  it("recusa a questão que já nasceu dividida na captura: a revisão é de depois das filhas", async () => {
    const { publication, nodeId, questionId } = await dividida();
    // Na aprovação do scan a revisão é gravada depois de criar as filhas, com o pai já reduzido
    // ao enunciado comum. Voltar a ela e apagar as filhas deixaria a questão sem os itens.
    const marca = await prisma.revision.findFirstOrThrow({
      where: { entityType: "QUESTION", entityId: questionId, summary: { startsWith: "Correção das subquestões" } },
    });
    await prisma.revision.update({
      where: { id: marca.id },
      data: {
        summary: "Aprovação do scan: subquestões a–d",
        createdAt: new Date(Date.now() + 60_000),
        snapshotJson: JSON.stringify({ ...JSON.parse(marca.snapshotJson), statementLatex: "Classifique:" }),
      },
    });

    const store = await desfazedor();
    expect(await checkUndoSplit(store, publication.id, questionId)).toMatchObject({ canUndo: false, code: "no_before_state" });
    await expect(undoSubquestionSplit(store, publication.id, questionId)).rejects.toMatchObject({ code: "no_before_state" });
    expect(await prisma.documentNode.count({ where: { parentId: nodeId, deletedAt: null } })).toBe(4);
  });

  it("recusa a questão sem divisão automática", async () => {
    const { publication, nodes } = await livro([{ label: "4", statement: "Calcule $2 + 2$.", answer: "$4$" }]);
    const store = await desfazedor();
    await expect(undoSubquestionSplit(store, publication.id, nodes["4"]!.questionId)).rejects.toMatchObject({ code: "not_split" });
  });

  it("a lista convertida em múltipla escolha, que não criou filhas, não tem divisão a desfazer", async () => {
    const lista = "(Uneb-BA) O valor de $x$ é:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$";
    const { publication, nodes } = await livro([{ label: "8", statement: lista, options: [["x", false], ["y", true]] }]);
    const arbiter: StructureArbiter = {
      arbitrate: async () => ({ cached: true, arbitration: { natureza: "alternativas", rotulos: ["a", "b", "c", "d"], confianca: 0.9 } }),
    };
    await correctSubquestions({ store: await correcao(), arbiter }, { publicationIds: [publication.id], apply: true });
    const { questionId } = nodes["8"]!;
    const antes = await prisma.question.findUniqueOrThrow({ where: { id: questionId }, select: { type: true } });
    expect(antes.type).toBe("MULTIPLE_CHOICE");

    await expect(undoSubquestionSplit(await desfazedor(), publication.id, questionId)).rejects.toMatchObject({ code: "not_split" });
  });

  it("leva os descendentes das filhas junto", async () => {
    const { publication, nodeId, questionId } = await dividida();
    const filha = await prisma.documentNode.findFirstOrThrow({ where: { parentId: nodeId, deletedAt: null } });
    const neto = await prisma.documentNode.create({
      data: { publicationId: publication.id, kind: "QUESTION", parentId: filha.id, sortKey: "n1" },
    });

    const done = await undoSubquestionSplit(await desfazedor(), publication.id, questionId);
    expect(done.movedToTrash).toBe(5);
    expect((await prisma.documentNode.findUniqueOrThrow({ where: { id: neto.id } })).deletedAt).not.toBeNull();
  });
});
