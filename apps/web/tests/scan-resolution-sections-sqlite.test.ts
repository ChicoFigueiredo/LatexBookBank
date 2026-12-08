import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação cruzada do Solucionario do Larson contra o banco (ADR 0013): o grupo da chave é a
 * **seção** ("2.4", "2.R"), e o livro resolvido (o Tomo) não guarda o grupo num campo: ele está no
 * título da seção e no capítulo. `readResolvedBook` entrega o caminho de cada questão, e o plano o lê.
 */

const region = { pageNumber: 20, role: "PRIMARY", box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };

describe("o Solucionario do Larson escreve na questão k da seção", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  it("a 2.4 vai para a seção 2.4, a 2.5 para a 2.5, o repaso para o repaso; o que não existe fica de fora", async () => {
    const { prisma } = await import("@infrastructure/database/sqlite/client");
    const workspace = await prisma.workspace.create({ data: { name: "larson", slug: "larson" } });
    const tomo = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Cálculo, Tomo I" } });
    const solucionario = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Solucionario", resolvesPublicationId: tomo.id },
    });
    const pdf = await prisma.asset.create({
      data: {
        workspaceId: workspace.id,
        publicationId: solucionario.id,
        kind: "SOURCE_PDF",
        storageKey: "larson/solucionario.pdf",
        mimeType: "application/pdf",
        sha256: "larson",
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
          publicationId: tomo.id,
          parentId: data.parentId ?? null,
          kind: data.kind,
          title: data.title ?? null,
          originalLabel: data.label ?? null,
          sortKey: `a${String(order++).padStart(4, "0")}`,
          questionId: question?.id ?? null,
        },
      });
    };

    const chapter = await node({ kind: "CHAPTER", label: "2", title: "Derivación" });
    const s24 = await node({ kind: "SECTION", label: "2.4", title: "La regla de la cadena", parentId: chapter.id });
    const g24 = await node({ kind: "QUESTION_GROUP", title: "Ejercicios", parentId: s24.id });
    const q24_1 = await node({ kind: "QUESTION", label: "1", parentId: g24.id, question: true });
    const q24_2 = await node({ kind: "QUESTION", label: "2", parentId: g24.id, question: true });
    const q24_2a = await node({ kind: "QUESTION", label: "a)", parentId: q24_2.id, question: true });
    const q24_2b = await node({ kind: "QUESTION", label: "b)", parentId: q24_2.id, question: true });
    const s25 = await node({ kind: "SECTION", label: "2.5", title: "Derivación implícita", parentId: chapter.id });
    const q25_1 = await node({ kind: "QUESTION", label: "1", parentId: s25.id, question: true });
    const gRepaso = await node({ kind: "QUESTION_GROUP", title: "Ejercicios de repaso", parentId: chapter.id });
    const qR_1 = await node({ kind: "QUESTION", label: "1", parentId: gRepaso.id, question: true });

    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: solucionario.id,
        sourceAssetId: pdf.id,
        profileId: "book-larson-solucionario-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: "larson-run",
        pageFrom: 1,
        pageTo: 10,
        state: "READY_FOR_REVIEW",
      },
    });
    const entries = [
      { group: "2.4", number: "1", text: "Solução 2.4-1" },
      { group: "2.4", number: "2", text: "(a) um\n(b) dois" },
      { group: "2.5", number: "1", text: "Solução 2.5-1" },
      { group: "2.R", number: "1", text: "Solução do repaso" },
      // O Tomo I não tem a seção 16.1 nem o problema 2.SP: o Solucionario as traz, e elas ficam de fora.
      { group: "16.1", number: "1", text: "Sem seção" },
      { group: "2.SP", number: "1", text: "Sem problemas" },
    ];
    let sort = 0;
    for (const entry of entries) {
      await prisma.scanItem.create({
        data: {
          runId: run.id,
          key: `RESOLUTION:${entry.group}:${entry.number}`,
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
          metadataJson: JSON.stringify({ resolutionGroup: entry.group, chapter: entry.group.split(".")[0] }),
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
    expect(await solutionOf(q24_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nSolução 2.4-1`);
    expect(await solutionOf(q24_2a.questionId)).toContain("um");
    expect(await solutionOf(q24_2b.questionId)).toContain("dois");
    expect(await solutionOf(q25_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nSolução 2.5-1`);
    expect(await solutionOf(qR_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nSolução do repaso`);

    expect(result.summary).toMatchObject({ resolutionWrites: 5, resolutionFlagged: 0 });
    expect(result.skipped.map((entry) => entry.reason).sort()).toEqual([
      'não há seção 16.1 em "Cálculo, Tomo I"',
      'não há seção 2.SP em "Cálculo, Tomo I"',
    ]);
  });
});
