import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação das respostas do fim da Álgebra contra o banco (ADR 0017): a varredura das pp. 540–577 é da
 * MESMA publicação do livro, e a aprovação grava a Resposta da questão "Ejercicio N, item k" — e só dela.
 *
 * O livro tem grupos (`QUESTION_GROUP`, rótulo "Ejercicio N") com as questões (rótulo "k.") dentro, como o
 * perfil da Álgebra os cria. É no banco que se prova o que o plano promete: o par (N, k) acha a questão
 * certa, o "1." de outro grupo fica como estava, a Resposta que já existia não é sobrescrita, o enunciado e
 * a Resolução não são tocados, e a remoção da importação esvazia o que a aprovação escreveu.
 */

const region = { pageNumber: 541, role: "PRIMARY", box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };

describe("as respostas do fim do livro escrevem na questão k do exercício N", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  async function seed(slug: string) {
    const { prisma } = await import("@infrastructure/database/sqlite/client");
    const workspace = await prisma.workspace.create({ data: { name: slug, slug } });
    const book = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Álgebra" } });
    const pdf = await prisma.asset.create({
      data: {
        workspaceId: workspace.id,
        publicationId: book.id,
        kind: "SOURCE_PDF",
        storageKey: `${slug}/algebra.pdf`,
        mimeType: "application/pdf",
        sha256: slug,
        sizeBytes: 1,
      },
    });

    let order = 0;
    const node = async (data: {
      kind: string;
      label?: string;
      title?: string;
      parentId?: string | null;
      question?: { answer?: string; solution?: string };
    }) => {
      const question = data.question
        ? await prisma.question.create({
            data: {
              type: "DISCURSIVE",
              statementLatex: `Enunciado ${data.label ?? ""}`,
              solutionLatex: data.question.solution ?? "",
              answerLatex: data.question.answer ?? "",
            },
          })
        : null;
      return prisma.documentNode.create({
        data: {
          publicationId: book.id,
          parentId: data.parentId ?? null,
          kind: data.kind,
          title: data.title ?? null,
          originalLabel: data.label ?? null,
          sortKey: `a${String(order++).padStart(4, "0")}`,
          questionId: question?.id ?? null,
        },
      });
    };

    const chapter = await node({ kind: "CHAPTER", title: "Suma", label: "Capítulo I" });
    const g13 = await node({ kind: "QUESTION_GROUP", label: "Ejercicio 13", parentId: chapter.id });
    const q13_1 = await node({ kind: "QUESTION", label: "1.", parentId: g13.id, question: {} });
    const q13_2 = await node({ kind: "QUESTION", label: "2.", parentId: g13.id, question: { answer: "$9$", solution: "Do professor." } });
    const q13_3 = await node({ kind: "QUESTION", label: "3.", parentId: g13.id, question: {} });
    const g14 = await node({ kind: "QUESTION_GROUP", label: "Ejercicio 14", parentId: chapter.id });
    const q14_1 = await node({ kind: "QUESTION", label: "1.", parentId: g14.id, question: {} });

    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: book.id,
        sourceAssetId: pdf.id,
        profileId: "book-baldor-algebra-respuestas-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: `${slug}-run`,
        pageFrom: 540,
        pageTo: 577,
        state: "READY_FOR_REVIEW",
      },
    });
    const entries: { group: string; number: string; text: string; latex?: string | null; needsMath?: boolean }[] = [
      { group: "13", number: "1", text: "1. 7 (1)/(2)", latex: "$7 \\frac{1}{2}$" },
      { group: "13", number: "2", text: "2. 8", latex: "$8$" },
      { group: "13", number: "3", text: "3. a21 + a41", latex: null, needsMath: true },
      { group: "14", number: "1", text: "1. a + b + m", latex: "$a + b + m$" },
      // O exercício 99 não existe no livro, e o 14 não tem o item 9.
      { group: "99", number: "1", text: "1. 1", latex: "$1$" },
      { group: "14", number: "9", text: "9. 1", latex: "$1$" },
    ];
    let sort = 0;
    for (const entry of entries) {
      await prisma.scanItem.create({
        data: {
          runId: run.id,
          key: `ANSWER:${entry.group}:${entry.number}`,
          sortOrder: sort++,
          kind: "ANSWER",
          originalLabel: `${entry.number}.`,
          number: entry.number,
          pageNumber: 541,
          regionsJson: JSON.stringify([region]),
          text: entry.text,
          latex: entry.latex ?? null,
          needsMath: entry.needsMath ?? false,
          confidence: 0.9,
          confidencePartsJson: "{}",
          evidenceJson: "[]",
          metadataJson: JSON.stringify({ answerGroup: entry.group, exercise: entry.group, answersTo: "QUESTION" }),
          reviewState: "APPROVED",
          proposedJson: "{}",
        },
      });
    }
    return { prisma, book, pdf, run, nodes: { q13_1, q13_2, q13_3, q14_1 } };
  }

  async function approve(runId: string) {
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    return approveScan({ store: new PrismaScanStore(), writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: false });
  }

  const questionOf = async (prisma: Awaited<ReturnType<typeof seed>>["prisma"], questionId: string | null) =>
    prisma.question.findUniqueOrThrow({ where: { id: questionId! } });

  it("escreve a Resposta da questão certa, sem tocar no enunciado, na Resolução nem no que já havia", async () => {
    const { prisma, nodes, run, book, pdf } = await seed("respostas-a");
    const result = await approve(run.id);

    expect((await questionOf(prisma, nodes.q13_1.questionId)).answerLatex).toBe("$7 \\frac{1}{2}$");
    // O "1." do exercício 14 é outra questão, com outra resposta.
    expect((await questionOf(prisma, nodes.q14_1.questionId)).answerLatex).toBe("$a + b + m$");
    // A Resposta que a questão já tinha e a Resolução ficam como estavam: a resposta do livro não passa por cima.
    const kept = await questionOf(prisma, nodes.q13_2.questionId);
    expect(kept).toMatchObject({ answerLatex: "$9$", solutionLatex: "Do professor." });
    expect(await questionOf(prisma, nodes.q13_1.questionId)).toMatchObject({ statementLatex: "Enunciado 1.", solutionLatex: "" });
    // A que a geometria não leu e a visão não leu espera.
    expect((await questionOf(prisma, nodes.q13_3.questionId)).answerLatex).toBe("");

    expect(result.summary).toMatchObject({ answers: 2, materializedItems: 2, createdNodes: 0, createdQuestions: 0 });
    expect(result.skipped.map((entry) => entry.reason).sort()).toEqual([
      'não há exercício 99 em "Álgebra"',
      "o item 2 do exercício 13 já tem resposta",
      'o exercício 14 de "Álgebra" não tem o item 9',
      "a resposta precisa da visão e ainda não foi reconhecida",
    ].sort());
    const lost = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, key: "ANSWER:99:1" } });
    expect(lost.documentNodeId).toBeNull();
    expect(JSON.parse(lost.diagnosticJson!)).toMatchObject({ status: "suspicious", reasons: [expect.stringContaining("exercício 99")] });

    // A âncora ANSWER é do PDF desta execução, a tag marca a questão, e a revisão guarda a questão de antes.
    const links = await prisma.documentNodeAnchor.findMany({ where: { documentNodeId: nodes.q13_1.id }, include: { sourceAnchor: true } });
    expect(links.map((link) => link.role)).toEqual(["ANSWER"]);
    expect(links[0]!.sourceAnchor).toMatchObject({ publicationId: book.id, sourceAssetId: pdf.id, pageNumber: 541 });
    expect(JSON.parse(links[0]!.sourceAnchor.metadataJson!)).toMatchObject({ scanRunId: run.id, itemKey: "ANSWER:13:1", crossAnswer: true });
    const tagsOf = async (questionId: string | null) =>
      (await prisma.questionTag.findMany({ where: { questionId: questionId! }, include: { tag: true } })).map((row) => row.tag.name);
    expect(await tagsOf(nodes.q13_1.questionId)).toEqual(["resposta-do-livro"]);
    expect(await tagsOf(nodes.q13_2.questionId)).toEqual([]);
    const revisions = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: nodes.q13_1.questionId! } });
    expect(revisions).toHaveLength(1);
    expect(JSON.parse(revisions[0]!.snapshotJson)).toMatchObject({ answerLatex: "" });

    // O item aceito fica marcado com a questão de destino.
    const marked = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, key: "ANSWER:13:1" } });
    expect(marked.documentNodeId).toBe(nodes.q13_1.id);
  });

  it("é idempotente, e apagar a importação esvazia só a Resposta que ela escreveu", async () => {
    const { prisma, nodes, run } = await seed("respostas-b");
    await approve(run.id);
    expect((await approve(run.id)).summary).toMatchObject({ answers: 0 });

    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanImport } = await import("@modules/scan/infrastructure/prisma-scan-import");
    const { previewImportRemoval, removeImport } = await import("@modules/scan/application/remove-import");
    const deps = { store: new PrismaScanStore(), imports: new PrismaScanImport() };
    expect((await previewImportRemoval(deps, run.id)).resolutions).toMatchObject({ reverted: 2, refused: [] });
    // Sem a execução, o que ela escreveu não se desfaz: a remoção só da proposta é recusada.
    await expect(removeImport(deps, { runId: run.id, scope: "proposal" })).rejects.toThrow(/Apague a importação inteira/);

    const result = await removeImport(deps, { runId: run.id, scope: "import" });
    expect(result.resolutions).toMatchObject({ reverted: 2, refused: [] });
    expect((await questionOf(prisma, nodes.q13_1.questionId)).answerLatex).toBe("");
    expect((await questionOf(prisma, nodes.q14_1.questionId)).answerLatex).toBe("");
    // A Resposta que já havia não é esvaziada.
    expect((await questionOf(prisma, nodes.q13_2.questionId)).answerLatex).toBe("$9$");
    expect(await prisma.documentNodeAnchor.count({ where: { documentNodeId: nodes.q13_1.id, role: "ANSWER" } })).toBe(0);
    expect(await prisma.questionTag.count({ where: { questionId: nodes.q13_1.questionId! } })).toBe(0);
    // O enunciado e os nós ficam: a importação das respostas não criou nada.
    expect(await prisma.documentNode.count({ where: { id: nodes.q13_1.id, deletedAt: null } })).toBe(1);
  });

  it("a Resposta que alguém editou depois da aprovação não é esvaziada pela remoção", async () => {
    const { prisma, nodes, run } = await seed("respostas-c");
    await approve(run.id);
    // Uma pessoa corrige a resposta do 13-1 depois da aprovação: a edição deixa uma revisão USER.
    const { appendQuestionRevision } = await import("@infrastructure/agent/prisma-question-state");
    await prisma.$transaction(async (tx) => {
      await appendQuestionRevision(tx, { questionId: nodes.q13_1.questionId!, origin: "USER", summary: "edição" });
      await tx.question.update({ where: { id: nodes.q13_1.questionId! }, data: { answerLatex: "$7\\frac12$" } });
    });

    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanImport } = await import("@modules/scan/infrastructure/prisma-scan-import");
    const { removeImport } = await import("@modules/scan/application/remove-import");
    const result = await removeImport({ store: new PrismaScanStore(), imports: new PrismaScanImport() }, { runId: run.id, scope: "import" });
    expect(result.resolutions.reverted).toBe(1);
    expect(result.resolutions.refused).toEqual([{ label: "1.", reason: "a resposta foi editada à mão depois da aprovação" }]);
    expect((await questionOf(prisma, nodes.q13_1.questionId)).answerLatex).toBe("$7\\frac12$");
    expect((await questionOf(prisma, nodes.q14_1.questionId)).answerLatex).toBe("");
  });
});
