import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { correctSubquestions, type StructureArbiter } from "@modules/questions/application/correct-subquestions";

import type { PrismaClient } from "@/generated/prisma/client";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A correção das subquestões nos livros já aprovados, contra um banco de verdade: o pai mantém o
 * nó e a `Question`, as filhas nascem com a letra do livro e a resposta repartida, o que não se
 * resolve fica marcado com tag e motivo, e rodar de novo não muda nada.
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

const proposicoes =
  "Classifique em verdadeira ou falsa cada uma das proposições:\n\na) $3 > 1$ e $4 > 2$\n\nb) $3 > 1$ ou $3 = 1$\n\ne) $5 \\mid 11$\n\nc) $2 \\mid 4$\n\nd) $3 \\mid 7$";


async function store() {
  const { PrismaSubquestionCorrection } = await import("@modules/questions/infrastructure/prisma-subquestion-correction");
  return new PrismaSubquestionCorrection("Teste");
}

describe("a correção no lugar", () => {
  it("divide a questão, reparte a resposta, mantém o nó do pai e marca com tag e motivo", async () => {
    const { publication, nodes } = await livro([
      { label: "3", statement: proposicoes, answer: "a) V\n\ne) F\n\nb) V\n\nc) V\n\nd) F" },
      { label: "4", statement: "Calcule $2 + 2$.", answer: "$4$" },
    ]);
    const report = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });

    expect(report.errors).toEqual([]);
    expect(report.publications[0]).toMatchObject({
      candidates: 2,
      decisions: { split: 1, none: 1 },
      outcomes: { restructured: 1, createdSubquestions: 5, unchanged: 1 },
    });

    const pai = await prisma.documentNode.findUniqueOrThrow({
      where: { id: nodes["3"]!.nodeId },
      select: {
        questionId: true,
        question: { select: { statementLatex: true, answerLatex: true, validationStatus: true, tags: { select: { tag: { select: { name: true } } } } } },
        children: { where: { kind: "QUESTION" }, orderBy: { sortKey: "asc" }, select: { originalLabel: true, createdByScanRunId: true, anchors: true, question: { select: { type: true, statementLatex: true, answerLatex: true, boundToParent: true, sourceAnchorId: true } } } },
      },
    });
    // O mesmo nó e a mesma Question, com o enunciado comum.
    expect(pai.questionId).toBe(nodes["3"]!.questionId);
    expect(pai.question?.statementLatex).toBe("Classifique em verdadeira ou falsa cada uma das proposições:");
    expect(pai.question?.answerLatex).toBe("");
    expect(pai.question?.tags.map((link) => link.tag.name)).toEqual(["subquestoes-auto"]);
    expect(pai.question?.validationStatus).toBe("VALID");

    expect(pai.children.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
    expect(pai.children.map((filha) => filha.question?.answerLatex)).toEqual(["V", "V", "V", "F", "F"]);
    expect(pai.children.every((filha) => filha.question?.type === "DISCURSIVE" && filha.question.boundToParent === false)).toBe(true);
    // Herdam a visão do pai: uma âncora de questão, e a principal da `Question` aponta para ela.
    expect(pai.children.every((filha) => filha.anchors.length === 1 && filha.question?.sourceAnchorId !== null)).toBe(true);

    // O motivo, na história da questão, com origem de sistema; o antes está no snapshot.
    const revisoes = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: nodes["3"]!.questionId } });
    expect(revisoes).toHaveLength(1);
    expect(revisoes[0]).toMatchObject({ origin: "SYSTEM" });
    expect(revisoes[0]?.summary).toContain("5 subquestões criadas");
    expect(JSON.parse(revisoes[0]?.snapshotJson ?? "{}").statementLatex).toContain("a) $3 > 1$");
  });

  it("rodar de novo não muda nada", async () => {
    const { publication } = await livro([{ label: "3", statement: proposicoes, answer: "a) V\n\nb) V\n\nc) V\n\nd) F\n\ne) F" }]);
    const first = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(first.publications[0]?.outcomes.restructured).toBe(1);

    const nodesBefore = await prisma.documentNode.count({ where: { publicationId: publication.id } });
    const second = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(second.publications[0]).toMatchObject({ candidates: 0, outcomes: { restructured: 0, marked: 0 } });
    expect(await prisma.documentNode.count({ where: { publicationId: publication.id } })).toBe(nodesBefore);
  });

  it("o ensaio (sem apply) não escreve nada", async () => {
    const { publication } = await livro([{ label: "3", statement: proposicoes, answer: "a) V\n\nb) V\n\nc) V\n\nd) F\n\ne) F" }]);
    const report = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: false });
    expect(report.publications[0]?.outcomes.restructured).toBe(1);
    expect(await prisma.documentNode.count({ where: { publicationId: publication.id } })).toBe(1);
  });

  it("a resposta que não se reparte: divide o enunciado, a resposta fica inteira no pai e a questão vai para revisão", async () => {
    const { publication, nodes } = await livro([
      { label: "1", statement: "Quais são verdadeiras?\n\na) um é um\n\nb) um é dois\n\nc) dois é dois", answer: "a, c" },
    ]);
    const report = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(report.publications[0]).toMatchObject({ decisions: { problemWithFallback: 1 }, invalid: 1 });
    expect(report.marked).toMatchObject([{ decision: "problemWithFallback", restructured: true, alreadyMarked: false }]);

    const pai = await prisma.question.findUniqueOrThrow({
      where: { id: nodes["1"]!.questionId },
      select: { statementLatex: true, answerLatex: true, validationStatus: true, tags: { select: { tag: { select: { name: true } } } } },
    });
    expect(pai.answerLatex).toBe("a, c");
    expect(pai.statementLatex).toBe("Quais são verdadeiras?");
    // INVALID depois da revalidação, e as duas tags que duram mais que ele.
    expect(pai.validationStatus).toBe("INVALID");
    expect(pai.tags.map((link) => link.tag.name).sort()).toEqual(["subquestoes-auto", "subquestoes-revisar"]);
    expect(await prisma.documentNode.count({ where: { parentId: nodes["1"]!.nodeId, kind: "QUESTION" } })).toBe(3);
    const revisao = await prisma.revision.findFirstOrThrow({ where: { entityId: nodes["1"]!.questionId } });
    expect(revisao.summary).toContain("cita as letras");
  });

  it("sem fallback, nada muda além do INVALID e da tag; a segunda rodada não regrava", async () => {
    const { publication, nodes } = await livro([
      { label: "1", type: "MULTIPLE_CHOICE", statement: "Calcule:\n\na) um\n\nb) dois\n\nc) três", options: [["1", false], ["2", true], ["3", false], ["4", false]] },
    ]);
    const first = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(first.publications[0]).toMatchObject({ decisions: { problemWithoutFallback: 1 }, outcomes: { marked: 1 } });

    const question = await prisma.question.findUniqueOrThrow({ where: { id: nodes["1"]!.questionId }, select: { statementLatex: true, validationStatus: true } });
    expect(question.statementLatex).toContain("a) um");
    expect(question.validationStatus).toBe("INVALID");

    const second = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(second.publications[0]?.outcomes).toMatchObject({ marked: 0, alreadyMarked: 1 });
    expect(await prisma.revision.count({ where: { entityId: nodes["1"]!.questionId } })).toBe(1);
  });

  it("doubtful: sem IA fica marcada; com o árbitro, a resposta decide (e tira a marca de revisão)", async () => {
    const lista = "(Uneb-BA) O valor de $x$ é:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$";
    const { publication, nodes } = await livro([{ label: "7", statement: lista }]);

    const semIa = await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    expect(semIa.publications[0]).toMatchObject({ decisions: { doubtful: 1 }, outcomes: { marked: 1 }, invalid: 1 });
    const tags = async () =>
      (await prisma.questionTag.findMany({ where: { questionId: nodes["7"]!.questionId }, select: { tag: { select: { name: true } } } })).map((link) => link.tag.name).sort();
    expect(await tags()).toEqual(["subquestoes-revisar"]);

    let perguntas = 0;
    const arbiter: StructureArbiter = {
      arbitrate: async () => (perguntas++, { cached: false, arbitration: { natureza: "subquestoes", rotulos: ["a", "b", "c", "d"], confianca: 0.93 } }),
    };
    const comIa = await correctSubquestions({ store: await store(), arbiter }, { publicationIds: [publication.id], apply: true });
    expect(perguntas).toBe(1);
    expect(comIa.publications[0]).toMatchObject({ ai: { asked: 1, resolved: 1 }, outcomes: { restructured: 1, createdSubquestions: 4 } });
    // A marca de revisão da rodada anterior sai; fica a de reestruturação.
    expect(await tags()).toEqual(["subquestoes-auto"]);
    expect(await prisma.documentNode.count({ where: { parentId: nodes["7"]!.nodeId, kind: "QUESTION" } })).toBe(4);
  });

  it("a lista de alternativas sem resposta vira múltipla escolha, com a certa por marcar", async () => {
    const lista = "(Uneb-BA) O valor de $x$ é:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$";
    const { publication, nodes } = await livro([{ label: "8", statement: lista }]);
    const arbiter: StructureArbiter = {
      arbitrate: async () => ({ cached: true, arbitration: { natureza: "alternativas", rotulos: ["a", "b", "c", "d"], confianca: 0.9 } }),
    };
    const report = await correctSubquestions({ store: await store(), arbiter }, { publicationIds: [publication.id], apply: true });
    expect(report.publications[0]?.outcomes.convertedToMultipleChoice).toBe(1);

    const question = await prisma.question.findUniqueOrThrow({
      where: { id: nodes["8"]!.questionId },
      select: { type: true, statementLatex: true, validationStatus: true, options: { orderBy: { sortKey: "asc" }, select: { statementLatex: true, isCorrect: true } } },
    });
    expect(question.type).toBe("MULTIPLE_CHOICE");
    expect(question.statementLatex).toBe("(Uneb-BA) O valor de $x$ é:");
    expect(question.options.map((option) => [option.statementLatex, option.isCorrect])).toEqual([["$1$", false], ["$2$", false], ["$3$", false], ["$4$", false]]);
    // Sem a certa marcada, a validação a recusa — e a tag de revisão fica.
    expect(question.validationStatus).toBe("INVALID");
    const tags = await prisma.questionTag.findMany({ where: { questionId: nodes["8"]!.questionId }, select: { tag: { select: { name: true } } } });
    expect(tags.map((link) => link.tag.name).sort()).toEqual(["subquestoes-auto", "subquestoes-revisar"]);
  });

  it("a questão-pai que começa direto em a) valida sem 'enunciado vazio'", async () => {
    const { publication, nodes } = await livro([{ label: "9", statement: "a) Calcule $1 + 1$.\n\nb) Calcule $2 + 2$." }]);
    await correctSubquestions({ store: await store() }, { publicationIds: [publication.id], apply: true });
    const pai = await prisma.question.findUniqueOrThrow({ where: { id: nodes["9"]!.questionId }, select: { statementLatex: true, validationStatus: true } });
    expect(pai.statementLatex).toBe("");
    expect(pai.validationStatus).toBe("VALID");
  });
});
