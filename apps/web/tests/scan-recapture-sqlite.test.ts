import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

/**
 * A recaptura aditiva contra o banco: o grupo "5" tem as questões 1, 2 e 5; a visão leu 1 a 5; a aplicação cria só
 * a 3 e a 4, entre as vizinhas e com a tag `captura-revisar`, e não toca em nenhuma questão que existia. Rodar de
 * novo não cria nada, e apagar a execução desfaz só o que ela criou.
 */

const box = { x: 0.1, y: 0.2, width: 0.3, height: 0.2 };

describe("a recaptura cria só o que falta, entre as questões que já existem", () => {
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
    const book = await prisma.publication.create({ data: { workspaceId: workspace.id, title: "Aritmética" } });
    const pdf = await prisma.asset.create({
      data: { workspaceId: workspace.id, publicationId: book.id, kind: "SOURCE_PDF", storageKey: `${slug}/aritmetica.pdf`, mimeType: "application/pdf", sha256: slug, sizeBytes: 1 },
    });
    let order = 0;
    const node = async (data: { kind: string; label: string; parentId?: string | null; statement?: string }) => {
      const question =
        data.kind === "QUESTION"
          ? await prisma.question.create({ data: { type: "DISCURSIVE", statementLatex: data.statement ?? `Enunciado ${data.label}`, solutionLatex: "", answerLatex: "" } })
          : null;
      return prisma.documentNode.create({
        data: {
          publicationId: book.id,
          parentId: data.parentId ?? null,
          kind: data.kind,
          originalLabel: data.label,
          sortKey: `a${String(order++).padStart(4, "0")}`,
          questionId: question?.id ?? null,
        },
      });
    };
    const group = await node({ kind: "QUESTION_GROUP", label: "5" });
    const q1 = await node({ kind: "QUESTION", label: "1", parentId: group.id });
    const q2 = await node({ kind: "QUESTION", label: "2", parentId: group.id });
    const q5 = await node({ kind: "QUESTION", label: "5", parentId: group.id });
    const run = await prisma.scanRun.create({
      data: {
        workspaceId: workspace.id,
        publicationId: book.id,
        sourceAssetId: pdf.id,
        profileId: "book-baldor-aritmetica-v1",
        profileVersion: 1,
        engineVersion: "test",
        settingsJson: "{}",
        runKey: `${slug}-run`,
        pageFrom: 1,
        pageTo: 10,
        state: "COMPLETED",
      },
    });
    return { prisma, book, group, nodes: [q1, q2, q5], run };
  }

  function readingOf(bookId: string, groupId: string, extra = "") {
    const text = "Reducir a su mínima expresión:\n1. $\\frac{1}{2}$ R. $\\frac{1}{2}$\n2. $\\frac{2}{4}$ R. $\\frac{1}{2}$\n3. $\\frac{3}{6}$ R. $\\frac{1}{2}$\n4. $\\frac{4}{8}$ R. $\\frac{1}{2}$\n5. $\\frac{5}{10}$ R. $\\frac{1}{2}$" + extra;
    return {
      version: 1 as const,
      promptVersion: 1,
      model: "gemma3:12b",
      publicationId: bookId,
      label: "5",
      groupNodeId: groupId,
      boxes: [{ pageNumber: 10, rect: { x0: 0, y0: 0, x1: 1, y1: 1 }, pageWidth: 1262, pageHeight: 1789, tab: true, origin: "anchor" as const, tiles: [{ role: "body" as const, box, dpi: 200 }] }],
      reads: [{ pageNumber: 10, role: "body" as const, box, dpi: 200, text, durationMs: 1, recognizedAt: "2026-12-07T00:00:00.000Z" }],
    };
  }

  async function apply(seeded: Awaited<ReturnType<typeof seed>>, extra = "") {
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { RecaptureApprovalWriter, readGroups } = await import("@modules/scan/infrastructure/prisma-recapture");
    const { applyRecapture } = await import("@modules/scan/application/recapture-apply");
    const store = new PrismaScanStore();
    const sourceRun = (await store.findRun(seeded.run.id))!;
    const groups = (await readGroups(seeded.book.id, seeded.run.id, null)).map((entry) => ({ input: { ...entry.input, solutionTop: 5 }, reading: readingOf(seeded.book.id, seeded.group.id, extra) }));
    let counter = 0;
    return applyRecapture({ store, writer: new RecaptureApprovalWriter(), newId: () => `r${seeded.run.id}-${++counter}` }, { sourceRun, groups, model: "gemma3:12b", providerId: "vision" });
  }

  const childrenOf = async (prisma: Awaited<ReturnType<typeof seed>>["prisma"], groupId: string) =>
    prisma.documentNode.findMany({ where: { parentId: groupId, deletedAt: null }, orderBy: { sortKey: "asc" }, include: { question: true } });

  it("cria a 3 e a 4 entre a 2 e a 5, e deixa as questões que existiam como estavam", async () => {
    const seeded = await seed("recaptura-a");
    const { prisma, group, nodes } = seeded;
    const before = await prisma.question.findMany({ where: { id: { in: nodes.map((n) => n.questionId!) } }, orderBy: { id: "asc" } });

    const result = await apply(seeded);
    expect(result.created).toBe(2);
    expect(result.notApproved).toEqual([]);

    const children = await childrenOf(prisma, group.id);
    expect(children.map((child) => child.originalLabel)).toEqual(["1", "2", "3", "4", "5"]);
    // As existentes são as mesmas linhas, com o mesmo enunciado.
    const after = await prisma.question.findMany({ where: { id: { in: nodes.map((n) => n.questionId!) } }, orderBy: { id: "asc" } });
    expect(after).toEqual(before);

    const created = children.filter((child) => !nodes.some((existing) => existing.id === child.id));
    expect(created[0]!.question!.statementLatex).toContain("\\frac{3}{6}");
    expect(created[0]!.question!.statementLatex).not.toContain("R.");
    expect(created[0]!.question!.answerLatex).toContain("\\frac{1}{2}");
    // A âncora é o pedaço lido, e a tag marca a questão para conferir.
    const anchors = await prisma.documentNodeAnchor.findMany({ where: { documentNodeId: created[0]!.id }, include: { sourceAnchor: true } });
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.sourceAnchor.pageNumber).toBe(10);
    const tags = (await prisma.questionTag.findMany({ where: { questionId: created[0]!.questionId! }, include: { tag: true } })).map((row) => row.tag.name);
    expect(tags).toContain("captura-revisar");
    // As que existiam não ganharam a tag.
    expect(await prisma.questionTag.count({ where: { questionId: { in: nodes.map((n) => n.questionId!) } } })).toBe(0);
  });

  it("é idempotente: rodar de novo não cria nada", async () => {
    const seeded = await seed("recaptura-b");
    await apply(seeded);
    const total = await prisma_count(seeded);
    const again = await apply(seeded);
    expect(again.created).toBe(0);
    expect(again.runId).toBeNull();
    expect(await prisma_count(seeded)).toBe(total);
  });

  it("o teto do número não cresce com o que a própria recaptura criou: rodar de novo não cria mais", async () => {
    const seeded = await seed("recaptura-d");
    // O maior item conhecido é o 5 (teto 10): o 8 entra, o 12 não — e depois de criado o 8 o 12 continua fora.
    const first = await apply(seeded, "\n8. $\\frac{8}{16}$\n12. $\\frac{12}{24}$");
    expect(first.created).toBe(3);
    const again = await apply(seeded, "\n8. $\\frac{8}{16}$\n12. $\\frac{12}{24}$");
    expect(again.created).toBe(0);
  });

  it("o item que entra como texto (sem fórmula) leva só o próprio enunciado, e não o texto dos vizinhos", async () => {
    const seeded = await seed("recaptura-e");
    const result = await apply(seeded, "\n8. Un hotel de dos pisos tiene 48 habitaciones. ¿Cuántas hay en cada piso? R. 21 y 27");
    expect(result.created).toBe(3);
    const children = await childrenOf(seeded.prisma, seeded.group.id);
    const eight = children.find((child) => child.originalLabel === "8")!;
    expect(eight.question!.statementLatex).toContain("Un hotel de dos pisos");
    expect(eight.question!.statementLatex).not.toContain("Enunciado");
    expect(eight.question!.statementLatex).not.toContain("frac");
    expect(eight.question!.statementLatex.length).toBeLessThan(120);
  });

  it("apagar a execução da recaptura tira só as questões que ela criou", async () => {
    const seeded = await seed("recaptura-c");
    const result = await apply(seeded);
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanImport } = await import("@modules/scan/infrastructure/prisma-scan-import");
    const { removeImport } = await import("@modules/scan/application/remove-import");
    await removeImport({ store: new PrismaScanStore(), imports: new PrismaScanImport() }, { runId: result.runId!, scope: "import" });
    const children = await childrenOf(seeded.prisma, seeded.group.id);
    expect(children.map((child) => child.originalLabel)).toEqual(["1", "2", "5"]);
  });

  async function prisma_count(seeded: Awaited<ReturnType<typeof seed>>) {
    return seeded.prisma.documentNode.count({ where: { publicationId: seeded.book.id, deletedAt: null } });
  }
});
