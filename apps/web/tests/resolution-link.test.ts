import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  linkResolution,
  readResolution,
  unlinkResolution,
  type ResolutionBooks,
} from "@modules/publications/application/manage-resolution";
import {
  ResolutionLinkError,
  suggestResolvedBooks,
  type ResolutionBookRef,
} from "@modules/publications/domain/resolution-link";
import { AnchorEditError, addQuestionAnchor } from "@modules/assets/application/edit-node-anchors";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** O livro de resoluções e o livro que ele resolve (ADR 0013). */

const SERIE = "Fundamentos de Matemática Elementar";
const book = (id: string, title: string, over: Partial<ResolutionBookRef> = {}): ResolutionBookRef => ({
  id,
  workspaceId: "w",
  title,
  series: SERIE,
  volume: null,
  resolvesPublicationId: null,
  ...over,
});

describe("suggestResolvedBooks", () => {
  const v1 = book("v1", "Fundamentos - Vol.01: Conjuntos", { volume: "1" });
  const v1r = book("v1r", "Fundamentos - Vol.01: Conjuntos - Resolução", { volume: "1" });
  const v2 = book("v2", "Fundamentos - Vol.02: Logaritmos", { volume: "2" });

  it("mesma série e mesmo volume, sem trazer o próprio livro nem outro volume", () => {
    expect(suggestResolvedBooks(v1r, [v1, v1r, v2]).map((b) => b.id)).toEqual(["v1"]);
  });

  it("o Vol.10 original, de volume nulo, entra pelo título sem o sufixo", () => {
    const original = book("o", "Fundamentos - Vol.10: Geometria Espacial", { series: null });
    const resolucao = book("r", "Fundamentos - Vol.10: Geometria Espacial - Resolução", { volume: "10" });
    const limpo = book("c", "Fundamentos - Vol.10: Geometria Espacial", { volume: "10" });

    // O que tem série+volume e título igual vem antes do que só tem o título.
    expect(suggestResolvedBooks(resolucao, [original, resolucao, limpo]).map((b) => b.id)).toEqual([
      "c",
      "o",
    ]);
  });

  it("não sugere livro de resoluções, nem de outra biblioteca", () => {
    const outra = book("x", "Fundamentos - Vol.01: Conjuntos", { volume: "1", workspaceId: "outra" });
    const jaResolve = book("y", "Fundamentos - Vol.01: Conjuntos", { volume: "1", resolvesPublicationId: "z" });
    expect(suggestResolvedBooks(v1r, [outra, jaResolve, book("v1r2", v1r.title, { volume: "1" })])).toEqual([]);
  });
});

describe("regras da ligação", () => {
  const fake = (books: ResolutionBookRef[]): ResolutionBooks & { calls: unknown[] } => {
    const calls: unknown[] = [];
    return {
      calls,
      listLibraryOf: async () => books,
      setResolves: async (id, resolved) => {
        calls.push([id, resolved]);
        const b = books.find((x) => x.id === id);
        if (b) books[books.indexOf(b)] = { ...b, resolvesPublicationId: resolved };
      },
    };
  };

  it("recusa apontar para si, e ciclo, e outra biblioteca", async () => {
    const books = fake([
      book("a", "A"),
      book("b", "B", { resolvesPublicationId: "a" }),
      book("c", "C", { workspaceId: "outra" }),
    ]);

    await expect(linkResolution(books, "a", "a")).rejects.toMatchObject({ problem: "self" });
    await expect(linkResolution(books, "a", "b")).rejects.toMatchObject({ problem: "cycle" });
    await expect(linkResolution(books, "a", "c")).rejects.toMatchObject({ problem: "other-library" });
    await expect(linkResolution(books, "a", "nada")).rejects.toBeInstanceOf(ResolutionLinkError);
    expect(books.calls).toEqual([]);
  });

  it("um livro resolvido pode ter vários livros de resoluções; trocar substitui", async () => {
    const books = fake([book("a", "A"), book("r1", "A - Resolução"), book("r2", "A - Resolução 2"), book("z", "Z")]);

    await linkResolution(books, "r1", "a");
    await linkResolution(books, "r2", "a");
    expect((await readResolution(books, "a")).resolutionBooks.map((b) => b.id)).toEqual(["r1", "r2"]);

    await linkResolution(books, "r1", "z");
    const view = await readResolution(books, "r1");
    expect(view.resolves?.id).toBe("z");
    expect(view.suggestions).toEqual([]);

    await unlinkResolution(books, "r1");
    expect((await readResolution(books, "r1")).resolves).toBeNull();
  });

  it("a sugestão não grava", async () => {
    const books = fake([book("a", "A: Título", { volume: "1" }), book("r", "A: Título - Resolução", { volume: "1" })]);
    const view = await readResolution(books, "r");
    expect(view.suggestions.map((b) => b.id)).toEqual(["a"]);
    expect(books.calls).toEqual([]);
  });
});

describe("âncora que atravessa publicações", () => {
  it("aceita desenhar no PDF de uma âncora existente, e recusa PDF estranho", async () => {
    const created: unknown[] = [];
    const editor = {
      findByQuestion: async () => ({
        nodeId: "n",
        publicationId: "p",
        links: [{ sourceAnchorId: "a1", role: "PRIMARY" as const }],
        sourceAssetId: "pdf-livro",
        anchorAssetIds: ["pdf-livro", "pdf-resolucao"],
      }),
      createAnchor: async (input: unknown) => {
        created.push(input);
        return "a2";
      },
      replaceLinks: async () => {},
    };
    const command = { questionId: "q", pageNumber: 3, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } };

    await addQuestionAnchor(editor, { ...command, role: "SOLUTION", sourceAssetId: "pdf-resolucao" });
    expect(created[0]).toMatchObject({ sourceAssetId: "pdf-resolucao" });
    await expect(
      addQuestionAnchor(editor, { ...command, role: "SOLUTION", sourceAssetId: "outro" }),
    ).rejects.toBeInstanceOf(AnchorEditError);
  });
});

describe("contra um SQLite com as migrações reais", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  it("liga, vira SetNull ao apagar o resolvido, e a âncora SOLUTION mostra o livro de origem", async () => {
    const { prisma } = await import("@infrastructure/database/sqlite/client");
    const { PrismaResolutionBooks } = await import("@modules/publications/infrastructure/prisma-resolution-books");
    const { PrismaNodeAnchors } = await import("@modules/assets/infrastructure/prisma-node-anchors");
    const { PrismaQuestionCreator } = await import("@modules/questions/infrastructure/prisma-question-creator");

    const ws = await prisma.workspace.create({ data: { name: "R", slug: "r-resolucoes" } });
    const livro = await prisma.publication.create({
      data: { workspaceId: ws.id, title: "Vol.01", series: SERIE, volume: "1" },
    });
    const resolucao = await prisma.publication.create({
      data: { workspaceId: ws.id, title: "Vol.01 - Resolução", series: SERIE, volume: "1" },
    });

    const repo = new PrismaResolutionBooks();
    const view = await readResolution(repo, resolucao.id);
    expect(view.suggestions.map((b) => b.id)).toEqual([livro.id]);
    await linkResolution(repo, resolucao.id, livro.id);
    expect((await readResolution(repo, livro.id)).resolutionBooks.map((b) => b.id)).toEqual([resolucao.id]);

    // O PDF do livro de resoluções, e uma questão do livro com âncora PRIMARY + SOLUTION.
    const pdf = (publicationId: string, sha: string) =>
      prisma.asset.create({
        data: {
          workspaceId: ws.id,
          publicationId,
          kind: "SOURCE_PDF",
          storageKey: `k-${sha}`,
          mimeType: "application/pdf",
          sha256: sha.repeat(64),
          sizeBytes: 1,
        },
      });
    const own = await pdf(livro.id, "1");
    const solution = await pdf(resolucao.id, "2");
    const anchor = (publicationId: string, sourceAssetId: string, pageNumber: number) =>
      prisma.sourceAnchor.create({
        data: {
          publicationId,
          sourceAssetId,
          pageNumber,
          xNormalized: 0.1,
          yNormalized: 0.1,
          widthNormalized: 0.5,
          heightNormalized: 0.5,
        },
      });
    const a1 = await anchor(livro.id, own.id, 10);
    const a2 = await anchor(livro.id, solution.id, 42);
    const created = await new PrismaQuestionCreator().createQuestionWithNode({
      publicationId: livro.id,
      parentId: null,
      sortKey: "a0",
      title: null,
      originalLabel: "27",
      blueprint: { type: "DISCURSIVE", difficulty: 5, optionSortKeys: [] },
      sourceAnchorId: a1.id,
    });
    const anchors = new PrismaNodeAnchors();
    await anchors.replace(created.nodeId, [
      { sourceAnchorId: a1.id, role: "PRIMARY" },
      { sourceAnchorId: a2.id, role: "SOLUTION" },
    ]);

    const list = await anchors.listForQuestion(created.questionId);
    expect(list.map((a) => [a.role, a.sourceAssetId, a.sourcePublicationTitle])).toEqual([
      ["PRIMARY", own.id, "Vol.01"],
      ["SOLUTION", solution.id, "Vol.01 - Resolução"],
    ]);
    const found = await anchors.findByQuestion(created.questionId);
    expect(found?.anchorAssetIds).toEqual([own.id, solution.id]);

    // Apagar o livro resolvido solta a ligação, sem apagar o livro de resoluções.
    const alvo = await prisma.publication.create({ data: { workspaceId: ws.id, title: "Alvo" } });
    const dele = await prisma.publication.create({
      data: { workspaceId: ws.id, title: "Alvo - Resolução", resolvesPublicationId: alvo.id },
    });
    await prisma.publication.delete({ where: { id: alvo.id } });
    expect((await prisma.publication.findUnique({ where: { id: dele.id } }))?.resolvesPublicationId).toBeNull();
  });
});
