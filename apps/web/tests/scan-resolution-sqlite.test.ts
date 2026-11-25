import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação cruzada do livro de resoluções e a remoção dela, contra o banco (ADR 0013, 0006).
 *
 * Dois livros: o resolvido, com exercícios, subquestões e uma questão de vestibular de mesmo
 * número; e o de resoluções, com a execução e as resoluções. É no banco que se prova o que o plano
 * só promete: a revisão de antes, a âncora para o PDF **da execução**, a tag, a Resposta intocada,
 * e a remoção que devolve cada Resolução ao que era — menos a que alguém editou.
 */

const region = { pageNumber: 8, role: "PRIMARY", box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } };

describe("o livro de resoluções escreve no livro que ele resolve", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  /** Um par de livros novo, com a execução do livro de resoluções e as resoluções dela. */
  async function seed(slug: string, options: { resolutions?: { number: string; text: string }[] } = {}) {
    const { prisma } = await import("@infrastructure/database/sqlite/client");
    const workspace = await prisma.workspace.create({ data: { name: slug, slug } });
    const original = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Vol. 1" } });
    const resolutions = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Vol. 1 - Resolução", resolvesPublicationId: original.id },
    });
    const pdf = await prisma.asset.create({
      data: {
        workspaceId: workspace.id,
        publicationId: resolutions.id,
        kind: "SOURCE_PDF",
        storageKey: `${slug}/resolucoes.pdf`,
        mimeType: "application/pdf",
        sha256: slug,
        sizeBytes: 1,
      },
    });

    let order = 0;
    const node = async (data: {
      kind: string;
      title?: string;
      label?: string;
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
        include: { question: true },
      });
    };

    const chapter = await node({ kind: "CHAPTER", title: "Conjuntos", label: "II" });
    const group = await node({ kind: "QUESTION_GROUP", parentId: chapter.id });
    const q48 = await node({ kind: "QUESTION", label: "48", parentId: group.id, question: { answer: "RESPOSTA 48" } });
    const q49 = await node({ kind: "QUESTION", label: "49", parentId: group.id, question: { solution: "A do livro 49." } });
    const q60 = await node({ kind: "QUESTION", label: "60", parentId: group.id, question: { answer: "RESPOSTA 60" } });
    const q60a = await node({ kind: "QUESTION", label: "a)", parentId: q60.id, question: { answer: "ra" } });
    const q60b = await node({ kind: "QUESTION", label: "b)", parentId: q60.id, question: {} });
    const q61 = await node({ kind: "QUESTION", label: "61", parentId: group.id, question: {} });
    const q61a = await node({ kind: "QUESTION", label: "a)", parentId: q61.id, question: {} });
    await node({ kind: "QUESTION", label: "62", parentId: group.id, question: {} });
    // A seção de vestibulares reinicia a numeração: o 48 dela não é o exercício 48.
    const vestibulares = await node({ kind: "CHAPTER", title: "Questões de vestibulares" });
    const v48 = await node({ kind: "QUESTION", label: "48", parentId: vestibulares.id, question: { answer: "V48" } });

    // A questão 48 tem origem no próprio livro: a âncora principal tem de continuar principal.
    const primary = await prisma.sourceAnchor.create({
      data: { publicationId: original.id, sourceAssetId: pdf.id, pageNumber: 1, xNormalized: 0, yNormalized: 0, widthNormalized: 1, heightNormalized: 1 },
    });
    await prisma.documentNodeAnchor.create({ data: { documentNodeId: q48.id, sourceAnchorId: primary.id, role: "PRIMARY", sortOrder: 0 } });
    await prisma.documentNode.update({ where: { id: q48.id }, data: { sourceAnchorId: primary.id } });

    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: resolutions.id,
        sourceAssetId: pdf.id,
        profileId: "book-fme-resolucoes-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: `${slug}-run`,
        pageFrom: 1,
        pageTo: 10,
        state: "READY_FOR_REVIEW",
      },
    });
    const texts = options.resolutions ?? [
      { number: "48", text: "Então n(A) = 12." },
      { number: "49", text: "A do Complemento 49." },
      { number: "60", text: "Antes.\n\na) 12\n\nb) 34" },
      { number: "61", text: "Como x = 2, a conta fecha." },
      { number: "700", text: "Sem questão." },
    ];
    let sort = 0;
    for (const entry of texts) {
      await prisma.scanItem.create({
        data: {
          runId: run.id,
          key: `RESOLUTION:${entry.number}`,
          sortOrder: sort++,
          kind: "RESOLUTION",
          originalLabel: `${entry.number}.`,
          number: entry.number,
          pageNumber: 8,
          regionsJson: JSON.stringify([region]),
          text: `${entry.number}.\n${entry.text}`,
          confidence: 0.9,
          confidencePartsJson: "{}",
          evidenceJson: "[]",
          metadataJson: JSON.stringify({ chapter: "II" }),
          reviewState: "APPROVED",
          proposedJson: "{}",
        },
      });
    }

    return { prisma, workspace, original, resolutions, pdf, run, nodes: { q48, q49, q60, q60a, q60b, q61, q61a, v48 } };
  }

  async function approve(runId: string) {
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    return approveScan({ store: new PrismaScanStore(), writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: false });
  }

  const solutionOf = async (prisma: Awaited<ReturnType<typeof seed>>["prisma"], questionId: string | null) =>
    (await prisma.question.findUniqueOrThrow({ where: { id: questionId! } })).solutionLatex;

  it("escreve a Resolução pelo número e pela letra, e deixa a Resposta como está", async () => {
    const { prisma, nodes, run, resolutions, pdf } = await seed("cruzada-a");
    const { RESOLUTION_MARK } = await import("@modules/scan/domain/resolution-write");

    const result = await approve(run.id);

    // Vazia: grava o texto sob a marca. Com resolução: junta depois dela.
    expect(await solutionOf(prisma, nodes.q48.questionId)).toBe(`${RESOLUTION_MARK}\n\nEntão n(A) = 12.`);
    expect(await solutionOf(prisma, nodes.q49.questionId)).toBe(`A do livro 49.\n\n${RESOLUTION_MARK}\n\nA do Complemento 49.`);
    // As letras vão às subquestões; o que vem antes fica no pai.
    expect(await solutionOf(prisma, nodes.q60.questionId)).toContain("Antes.");
    expect(await solutionOf(prisma, nodes.q60a.questionId)).toBe(`${RESOLUTION_MARK}\n\n12`);
    expect(await solutionOf(prisma, nodes.q60b.questionId)).toBe(`${RESOLUTION_MARK}\n\n34`);
    // A questão de vestibular de mesmo número não é tocada.
    expect(await solutionOf(prisma, nodes.v48.questionId)).toBe("");

    // A Resposta nunca é tocada.
    const answers = await prisma.question.findMany({ where: { id: { in: [nodes.q48.questionId!, nodes.q60.questionId!, nodes.q60a.questionId!] } }, select: { answerLatex: true } });
    expect(answers.map((row) => row.answerLatex).sort()).toEqual(["RESPOSTA 48", "RESPOSTA 60", "ra"]);

    expect(result.summary).toMatchObject({ resolutionWrites: 6, resolutionFlagged: 1 });
    // A 700 não tem questão: nada escrito, e o motivo aparece no resumo e no item.
    expect(result.skipped).toEqual([{ itemId: expect.any(String), reason: expect.stringContaining("não há exercício 700") }]);
    const lost = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, number: "700" } });
    expect(lost.documentNodeId).toBeNull();
    expect(JSON.parse(lost.diagnosticJson!)).toMatchObject({ status: "suspicious", reasons: [expect.stringContaining("700")] });

    // A âncora SOLUTION é do PDF desta execução, e a principal do nó continua principal.
    const links = await prisma.documentNodeAnchor.findMany({
      where: { documentNodeId: nodes.q48.id },
      orderBy: { sortOrder: "asc" },
      include: { sourceAnchor: true },
    });
    expect(links.map((link) => link.role)).toEqual(["PRIMARY", "SOLUTION"]);
    expect(links[1]!.sourceAnchor).toMatchObject({ publicationId: resolutions.id, sourceAssetId: pdf.id });
    expect(JSON.parse(links[1]!.sourceAnchor.metadataJson!)).toMatchObject({ scanRunId: run.id, crossResolution: true });
    expect((await prisma.documentNode.findUniqueOrThrow({ where: { id: nodes.q48.id } })).sourceAnchorId).toBe(links[0]!.sourceAnchorId);

    // A revisão de antes: origem SYSTEM, "Livro de resoluções: …", com a Resolução de antes dentro.
    const revisions = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: nodes.q49.questionId! } });
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ origin: "SYSTEM", summary: expect.stringContaining("Livro de resoluções:") });
    expect(JSON.parse(revisions[0]!.snapshotJson)).toMatchObject({ solutionLatex: "A do livro 49." });

    // A tag em cada questão tocada; a da 61, que não se repartiu, também vai para "Com problema".
    const tagsOf = async (questionId: string | null) =>
      (await prisma.questionTag.findMany({ where: { questionId: questionId! }, include: { tag: true } })).map((row) => row.tag.name).sort();
    expect(await tagsOf(nodes.q48.questionId)).toEqual(["resolucao-do-livro"]);
    expect(await tagsOf(nodes.q60a.questionId)).toEqual(["resolucao-do-livro"]);
    expect(await tagsOf(nodes.q61.questionId)).toEqual(["resolucao-do-livro", "resolucao-revisar"]);
    expect(await tagsOf(nodes.v48.questionId)).toEqual([]);
    const flagged = await prisma.question.findUniqueOrThrow({ where: { id: nodes.q61.questionId! } });
    expect(flagged.validationStatus).toBe("INVALID");
    expect(await solutionOf(prisma, nodes.q61.questionId)).toContain("Como x = 2");
    expect(await solutionOf(prisma, nodes.q61a.questionId)).toBe("");
    const reason = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: nodes.q61.questionId! } });
    expect(reason[0]!.summary).toMatch(/A revisar: .*não traz as letras/);

    // Os itens aceitos ficam marcados com a questão de destino.
    const marked = await prisma.scanItem.findFirstOrThrow({ where: { runId: run.id, number: "48" } });
    expect(marked.documentNodeId).toBe(nodes.q48.id);
  });

  it("é idempotente: aprovar de novo, ou uma segunda execução do mesmo livro, não duplica", async () => {
    const { prisma, nodes, run, workspace, resolutions, pdf } = await seed("cruzada-b", { resolutions: [{ number: "48", text: "Então n(A) = 12." }] });
    await approve(run.id);
    const first = await solutionOf(prisma, nodes.q48.questionId);

    // A mesma execução: nada elegível.
    expect((await approve(run.id)).summary).toMatchObject({ resolutionWrites: 0 });

    // Outra execução do mesmo livro, com o mesmo texto: a questão já tem a marca.
    const second = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id, publicationId: resolutions.id, sourceAssetId: pdf.id, profileId: "book-fme-resolucoes-v1", profileVersion: 1,
        engineVersion: "test", settingsJson: "{}", runKey: "cruzada-b-2", pageFrom: 1, pageTo: 10, state: "READY_FOR_REVIEW",
      },
    });
    await prisma.scanItem.create({
      data: {
        runId: second.id, key: "RESOLUTION:48", sortOrder: 0, kind: "RESOLUTION", originalLabel: "48.", number: "48", pageNumber: 8,
        regionsJson: JSON.stringify([region]), text: "48.\nOutro texto.", confidence: 0.9, confidencePartsJson: "{}", evidenceJson: "[]",
        metadataJson: JSON.stringify({ chapter: "II" }), reviewState: "APPROVED", proposedJson: "{}",
      },
    });
    const again = await approve(second.id);
    expect(again.summary).toMatchObject({ resolutionWrites: 0 });
    expect(again.skipped[0]!.reason).toMatch(/já tem o texto/);
    expect(await solutionOf(prisma, nodes.q48.questionId)).toBe(first);
  });

  it("apagar a importação devolve a Resolução, tira âncoras e tags — e recusa a que foi editada à mão", async () => {
    const { prisma, nodes, run } = await seed("cruzada-c");
    await approve(run.id);

    // Alguém reescreve a resolução da 49 depois: uma revisão USER, e o texto muda.
    const { appendQuestionRevision } = await import("@infrastructure/agent/prisma-question-state");
    await prisma.$transaction(async (tx) => {
      await appendQuestionRevision(tx, { questionId: nodes.q49.questionId!, origin: "USER", summary: "edição" });
      await tx.question.update({ where: { id: nodes.q49.questionId! }, data: { solutionLatex: "Reescrita por mim." } });
    });

    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanImport } = await import("@modules/scan/infrastructure/prisma-scan-import");
    const { previewImportRemoval, removeImport } = await import("@modules/scan/application/remove-import");
    const deps = { store: new PrismaScanStore(), imports: new PrismaScanImport() };

    // A confirmação diz antes o que volta e o que fica.
    const preview = await previewImportRemoval(deps, run.id);
    expect(preview.resolutions.reverted).toBe(5);
    expect(preview.resolutions.refused).toEqual([{ label: "49", reason: expect.stringContaining("editada à mão") }]);

    // Só a proposta não se apaga: sem a execução, a Resolução escrita não se desfaria.
    await expect(removeImport(deps, { runId: run.id, scope: "proposal" })).rejects.toThrow(/Apague a importação inteira/);

    const result = await removeImport(deps, { runId: run.id, scope: "import" });
    expect(result.resolutions).toMatchObject({ reverted: 5, refused: [{ label: "49" }] });

    expect(await solutionOf(prisma, nodes.q48.questionId)).toBe("");
    expect(await solutionOf(prisma, nodes.q60a.questionId)).toBe("");
    expect(await solutionOf(prisma, nodes.q61.questionId)).toBe("");
    // A editada fica como a pessoa deixou, com a âncora e a tag.
    expect(await solutionOf(prisma, nodes.q49.questionId)).toBe("Reescrita por mim.");
    expect(await prisma.documentNodeAnchor.count({ where: { documentNodeId: nodes.q49.id, role: "SOLUTION" } })).toBe(1);

    // Âncoras SOLUTION e tags saem das questões revertidas; a principal do 48 fica.
    expect(await prisma.documentNodeAnchor.count({ where: { documentNodeId: nodes.q48.id, role: "SOLUTION" } })).toBe(0);
    expect(await prisma.documentNodeAnchor.count({ where: { documentNodeId: nodes.q48.id, role: "PRIMARY" } })).toBe(1);
    const tags = await prisma.questionTag.findMany({ where: { questionId: { in: [nodes.q48.questionId!, nodes.q61.questionId!, nodes.q60a.questionId!] } } });
    expect(tags).toEqual([]);
    const kept = await prisma.questionTag.findMany({ where: { questionId: nodes.q49.questionId! }, include: { tag: true } });
    expect(kept.map((row) => row.tag.name)).toEqual(["resolucao-do-livro"]);

    // A Resposta segue intocada, e a execução some.
    expect((await prisma.question.findUniqueOrThrow({ where: { id: nodes.q48.questionId! } })).answerLatex).toBe("RESPOSTA 48");
    expect(await deps.store.findRun(run.id)).toBeNull();
  });
});
