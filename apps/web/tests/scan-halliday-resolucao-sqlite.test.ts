import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação cruzada da Resolução do Halliday contra o banco (ADR 0013): a chave é `<capítulo>:<número>`,
 * o problema "1" existe em todo capítulo, e o capítulo do livro resolvido ("Capítulo 2") é o do
 * `metadata.chapter` da resolução ("2").
 */

const region = { pageNumber: 20, role: "PRIMARY", box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };

describe("a Resolução do Halliday escreve no problema N do capítulo C", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  it("o 1 do capítulo 1 e o 1 do capítulo 2 vão cada um para o seu; (a) e (b) viram subquestões; o que não existe fica de fora", async () => {
    const { prisma } = await import("@infrastructure/database/sqlite/client");
    const workspace = await prisma.workspace.create({ data: { name: "halliday", slug: "halliday" } });
    const livro = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Fundamentos de Física, vol. 1" } });
    const resolucao = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Resolução, vol. 1", resolvesPublicationId: livro.id },
    });
    const pdf = await prisma.asset.create({
      data: {
        workspaceId: workspace.id,
        publicationId: resolucao.id,
        kind: "SOURCE_PDF",
        storageKey: "halliday/resolucao.pdf",
        mimeType: "application/pdf",
        sha256: "halliday",
        sizeBytes: 1,
      },
    });

    let order = 0;
    const node = async (data: { kind: string; label?: string; title?: string; parentId?: string | null; question?: boolean }) => {
      const question = data.question
        ? await prisma.question.create({ data: { type: "DISCURSIVE", statementLatex: `Enunciado ${data.label ?? ""}`, solutionLatex: "", answerLatex: "" } })
        : null;
      return prisma.documentNode.create({
        data: {
          publicationId: livro.id,
          parentId: data.parentId ?? null,
          kind: data.kind,
          title: data.title ?? null,
          originalLabel: data.label ?? null,
          sortKey: `a${String(order++).padStart(4, "0")}`,
          questionId: question?.id ?? null,
        },
      });
    };

    const c1 = await node({ kind: "CHAPTER", label: "Capítulo 1", title: "Medição" });
    const q1_1 = await node({ kind: "QUESTION", label: "1", parentId: c1.id, question: true });
    // O capítulo 2 vem só com o título ("2 Movimento retilíneo"): o número arábico basta.
    const c2 = await node({ kind: "CHAPTER", title: "2 Movimento retilíneo" });
    const q2_1 = await node({ kind: "QUESTION", label: "1", parentId: c2.id, question: true });
    const q2_2 = await node({ kind: "QUESTION", label: "2", parentId: c2.id, question: true });
    const q2_2a = await node({ kind: "QUESTION", label: "(a)", parentId: q2_2.id, question: true });
    const q2_2b = await node({ kind: "QUESTION", label: "(b)", parentId: q2_2.id, question: true });

    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: resolucao.id,
        sourceAssetId: pdf.id,
        profileId: "book-halliday-resolucao-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: "halliday-run",
        pageFrom: 1,
        pageTo: 10,
        state: "READY_FOR_REVIEW",
      },
    });
    const entries = [
      { chapter: "1", number: "1", text: "Solução 1:1" },
      { chapter: "2", number: "1", text: "Solução 2:1" },
      { chapter: "2", number: "2", text: "(a) um\n(b) dois" },
      // O livro-texto não tem o problema 9 do capítulo 2, nem o capítulo 3.
      { chapter: "2", number: "9", text: "Sem problema" },
      { chapter: "3", number: "1", text: "Sem capítulo" },
    ];
    let sort = 0;
    for (const entry of entries) {
      await prisma.scanItem.create({
        data: {
          runId: run.id,
          key: `RESOLUTION:${entry.chapter}:${entry.number}`,
          sortOrder: sort++,
          kind: "RESOLUTION",
          originalLabel: `${entry.number}.`,
          number: entry.number,
          pageNumber: 20,
          regionsJson: JSON.stringify([region]),
          text: entry.text,
          latex: null,
          confidence: 0.9,
          confidencePartsJson: "{}",
          evidenceJson: "[]",
          metadataJson: JSON.stringify({ chapter: entry.chapter }),
          reviewState: "APPROVED",
          proposedJson: "{}",
        },
      });
    }

    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    const { RESOLUTION_MARK } = await import("@modules/scan/domain/resolution-write");
    const result = await approveScan({ store: new PrismaScanStore(), writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: false });

    const solutionOf = async (questionId: string | null) => (await prisma.question.findUniqueOrThrow({ where: { id: questionId! } })).solutionLatex;
    expect(await solutionOf(q1_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nSolução 1:1`);
    expect(await solutionOf(q2_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nSolução 2:1`);
    expect(await solutionOf(q2_2a.questionId)).toContain("um");
    expect(await solutionOf(q2_2b.questionId)).toContain("dois");

    expect(result.summary).toMatchObject({ resolutionFlagged: 0 });
    expect(result.skipped).toHaveLength(2);
  });
});
