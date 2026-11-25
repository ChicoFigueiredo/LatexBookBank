import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação cruzada de chave de dois níveis contra o banco (ADR 0013): o Solucionario da
 * *Aritmética* escreve na questão "k" do grupo "N" do livro resolvido — e só nela.
 *
 * O livro resolvido tem grupos (`QUESTION_GROUP`, rótulo "N") com as questões (rótulo "k") dentro,
 * como o perfil da Aritmética os cria; o Solucionario tem a execução com as resoluções. É no banco
 * que se prova o que o plano promete: o par (N, k) acha a questão certa, o "1" de outro grupo e o
 * "1" solto ficam como estavam, a Resposta não é tocada, e a remoção da importação desfaz tudo.
 */

const region = { pageNumber: 20, role: "PRIMARY", box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };

describe("o Solucionario escreve na questão k do grupo N", () => {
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
    const original = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Aritmética" } });
    const solucionario = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Solucionario", resolvesPublicationId: original.id },
    });
    const pdf = await prisma.asset.create({
      data: {
        workspaceId: workspace.id,
        publicationId: solucionario.id,
        kind: "SOURCE_PDF",
        storageKey: `${slug}/solucionario.pdf`,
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
      question?: { solution?: string; answer?: string };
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
          publicationId: original.id,
          parentId: data.parentId ?? null,
          kind: data.kind,
          title: data.title ?? null,
          originalLabel: data.label ?? null,
          sortKey: `a${String(order++).padStart(4, "0")}`,
          questionId: question?.id ?? null,
        },
      });
    };

    const chapter = await node({ kind: "CHAPTER", title: "Conjuntos", label: "I" });
    const g12 = await node({ kind: "QUESTION_GROUP", label: "12", parentId: chapter.id });
    const q12_1 = await node({ kind: "QUESTION", label: "1", parentId: g12.id, question: { answer: "R12.1" } });
    const q12_2 = await node({ kind: "QUESTION", label: "2", parentId: g12.id, question: { solution: "A do livro." } });
    const q12_3 = await node({ kind: "QUESTION", label: "3", parentId: g12.id, question: {} });
    const q12_3a = await node({ kind: "QUESTION", label: "a)", parentId: q12_3.id, question: {} });
    const q12_3b = await node({ kind: "QUESTION", label: "b)", parentId: q12_3.id, question: {} });
    const g13 = await node({ kind: "QUESTION_GROUP", label: "13", parentId: chapter.id });
    const q13_1 = await node({ kind: "QUESTION", label: "1", parentId: g13.id, question: { answer: "R13.1" } });
    // O "1" solto, fora de qualquer grupo: não é o item 1 de exercício nenhum.
    const loose = await node({ kind: "QUESTION", label: "1", parentId: chapter.id, question: {} });

    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: solucionario.id,
        sourceAssetId: pdf.id,
        profileId: "book-baldor-solucionario-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: `${slug}-run`,
        pageFrom: 1,
        pageTo: 10,
        state: "READY_FOR_REVIEW",
      },
    });
    const entries: { group: string; number: string; text: string; latex?: string }[] = [
      { group: "12", number: "1", text: "R. Son cuatro." },
      { group: "12", number: "2", text: "x = (3)/(2)", latex: "\\[ x = \\frac{3}{2} \\]" },
      { group: "12", number: "3", text: "a) R. um\nb) R. dois" },
      { group: "13", number: "1", text: "R. Treze." },
      // O exercício 99 não existe no livro resolvido, e o 12 não tem item 9.
      { group: "99", number: "1", text: "R. Sem grupo." },
      { group: "12", number: "9", text: "R. Sem item." },
    ];
    let sort = 0;
    for (const entry of entries) {
      await prisma.scanItem.create({
        data: {
          runId: run.id,
          key: `RESOLUTION:${entry.group}:${entry.number}`,
          sortOrder: sort++,
          kind: "RESOLUTION",
          originalLabel: `-${entry.number}.`,
          number: entry.number,
          pageNumber: 20,
          regionsJson: JSON.stringify([region]),
          text: entry.text,
          latex: entry.latex ?? null,
          confidence: 0.9,
          confidencePartsJson: "{}",
          evidenceJson: "[]",
          metadataJson: JSON.stringify({ resolutionGroup: entry.group, exercise: Number(entry.group) }),
          reviewState: "APPROVED",
          proposedJson: "{}",
        },
      });
    }
    return { prisma, original, solucionario, pdf, run, nodes: { q12_1, q12_2, q12_3, q12_3a, q12_3b, q13_1, loose } };
  }

  async function approve(runId: string) {
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    return approveScan({ store: new PrismaScanStore(), writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: false });
  }

  const solutionOf = async (prisma: Awaited<ReturnType<typeof seed>>["prisma"], questionId: string | null) =>
    (await prisma.question.findUniqueOrThrow({ where: { id: questionId! } })).solutionLatex;

  it("escreve na questão certa do grupo, junta à que já tinha, e deixa o resto e a Resposta como estavam", async () => {
    const { prisma, nodes, run, solucionario, pdf } = await seed("dois-niveis-a");
    const { RESOLUTION_MARK } = await import("@modules/scan/domain/resolution-write");

    const result = await approve(run.id);

    expect(await solutionOf(prisma, nodes.q12_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nR. Son cuatro.`);
    // O LaTeX que o perfil montou da geometria é o que entra, e não o texto cru da camada.
    expect(await solutionOf(prisma, nodes.q12_2.questionId)).toBe(`A do livro.\n\n${RESOLUTION_MARK}\n\n\\[ x = \\frac{3}{2} \\]`);
    // As letras vão às subquestões da questão k (e o texto antes delas, nenhum, não vai ao pai).
    expect(await solutionOf(prisma, nodes.q12_3a.questionId)).toBe(`${RESOLUTION_MARK}\n\nR. um`);
    expect(await solutionOf(prisma, nodes.q12_3b.questionId)).toBe(`${RESOLUTION_MARK}\n\nR. dois`);
    // O "1" do grupo 13 recebe o texto do 13, e o "1" solto não recebe nada.
    expect(await solutionOf(prisma, nodes.q13_1.questionId)).toBe(`${RESOLUTION_MARK}\n\nR. Treze.`);
    expect(await solutionOf(prisma, nodes.loose.questionId)).toBe("");

    // A Resposta nunca é tocada.
    const answers = await prisma.question.findMany({
      where: { id: { in: [nodes.q12_1.questionId!, nodes.q13_1.questionId!] } },
      select: { answerLatex: true },
    });
    expect(answers.map((row) => row.answerLatex).sort()).toEqual(["R12.1", "R13.1"]);

    // O que não casa vai para a revisão, com o motivo.
    expect(result.summary).toMatchObject({ resolutionWrites: 5, resolutionFlagged: 0 });
    expect(result.skipped.map((entry) => entry.reason).sort()).toEqual([
      'não há exercício 99 em "Aritmética"',
      'o exercício 12 de "Aritmética" não tem o item 9',
    ]);
    const lost = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, key: "RESOLUTION:99:1" } });
    expect(lost.documentNodeId).toBeNull();
    expect(JSON.parse(lost.diagnosticJson!)).toMatchObject({ status: "suspicious", reasons: [expect.stringContaining("exercício 99")] });

    // A âncora SOLUTION é do PDF do Solucionario, e a tag marca cada questão tocada.
    const links = await prisma.documentNodeAnchor.findMany({ where: { documentNodeId: nodes.q12_1.id }, include: { sourceAnchor: true } });
    expect(links.map((link) => link.role)).toEqual(["SOLUTION"]);
    expect(links[0]!.sourceAnchor).toMatchObject({ publicationId: solucionario.id, sourceAssetId: pdf.id });
    expect(JSON.parse(links[0]!.sourceAnchor.metadataJson!)).toMatchObject({ scanRunId: run.id, itemKey: "RESOLUTION:12:1", crossResolution: true });
    const tagsOf = async (questionId: string | null) =>
      (await prisma.questionTag.findMany({ where: { questionId: questionId! }, include: { tag: true } })).map((row) => row.tag.name);
    expect(await tagsOf(nodes.q12_1.questionId)).toEqual(["resolucao-do-livro"]);
    expect(await tagsOf(nodes.loose.questionId)).toEqual([]);

    // A revisão de antes guarda a Resolução que a questão tinha.
    const revisions = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: nodes.q12_2.questionId! } });
    expect(revisions).toHaveLength(1);
    expect(JSON.parse(revisions[0]!.snapshotJson)).toMatchObject({ solutionLatex: "A do livro." });

    // O item aceito fica marcado com a questão de destino.
    const marked = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, key: "RESOLUTION:12:1" } });
    expect(marked.documentNodeId).toBe(nodes.q12_1.id);
  });

  it("é idempotente, e apagar a importação devolve cada Resolução ao que era", async () => {
    const { prisma, nodes, run } = await seed("dois-niveis-b");
    await approve(run.id);

    // Aprovar de novo: nada elegível.
    expect((await approve(run.id)).summary).toMatchObject({ resolutionWrites: 0 });

    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanImport } = await import("@modules/scan/infrastructure/prisma-scan-import");
    const { removeImport } = await import("@modules/scan/application/remove-import");
    const deps = { store: new PrismaScanStore(), imports: new PrismaScanImport() };
    const result = await removeImport(deps, { runId: run.id, scope: "import" });
    expect(result.resolutions).toMatchObject({ reverted: 5, refused: [] });

    expect(await solutionOf(prisma, nodes.q12_1.questionId)).toBe("");
    expect(await solutionOf(prisma, nodes.q12_2.questionId)).toBe("A do livro.");
    expect(await solutionOf(prisma, nodes.q13_1.questionId)).toBe("");
    expect(await prisma.documentNodeAnchor.count({ where: { documentNodeId: nodes.q12_1.id, role: "SOLUTION" } })).toBe(0);
    expect(await prisma.questionTag.count({ where: { questionId: nodes.q12_1.questionId! } })).toBe(0);
    expect((await prisma.question.findUniqueOrThrow({ where: { id: nodes.q13_1.questionId! } })).answerLatex).toBe("R13.1");
  });
});
