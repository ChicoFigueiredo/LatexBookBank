import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { StorageProvider } from "@/shared/ports";
import { asStorageKey } from "@/shared/ports";
import { EMPTY_QUERY } from "@modules/questions/domain/search-query";
import {
  InclusionLoopError,
  NotSharedWithError,
  ShareWithOriginError,
} from "@modules/workspaces/domain/sharing";

import type * as AssessmentModule from "@modules/assessments/infrastructure/prisma-assessment-repository";
import type * as ShelfModule from "@modules/publications/infrastructure/prisma-library-shelf";
import type { PrismaQuestionSearch } from "@modules/questions/infrastructure/prisma-question-search";
import type * as TagModule from "@modules/questions/infrastructure/prisma-tag-repository";
import type * as ShareModule from "@modules/workspaces/application/share-and-include";
import type { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";
import type { PrismaSharingRepository } from "@modules/workspaces/infrastructure/prisma-sharing-repository";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * Compartilhar livros e incluir bibliotecas, contra um SQLite real (ADR 0024).
 *
 * O cenário é o do pedido: o Halliday é de Física, compartilhado com Cálculo; Matemática Superior
 * inclui Cálculo. O Halliday tem um resolucionário (o par do ADR 0013), um PDF fonte e uma figura.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let storage: StorageProvider;
let app: {
  share: typeof ShareModule;
  repo: PrismaSharingRepository;
  shelf: typeof ShelfModule;
  search: PrismaQuestionSearch;
  tags: typeof TagModule;
  assessments: typeof AssessmentModule;
  libraries: PrismaLibraryRepository;
};

const ids = {} as Record<
  "fisica" | "calculo" | "matsup" | "halliday" | "resolucao" | "stewart" | "qHalliday" | "pdf",
  string
>;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;

  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { LocalFileStorageProvider } =
    await import("@infrastructure/storage/local/local-file-storage-provider");
  storage = new LocalFileStorageProvider({
    rootDir: mkdtempSync(path.join(tmpdir(), "lbb-test-storage-")),
  });

  const sharing = await import("@modules/workspaces/infrastructure/prisma-sharing-repository");
  const searching = await import("@modules/questions/infrastructure/prisma-question-search");
  const librariesModule =
    await import("@modules/workspaces/infrastructure/prisma-library-repository");
  app = {
    share: await import("@modules/workspaces/application/share-and-include"),
    repo: new sharing.PrismaSharingRepository(),
    shelf: await import("@modules/publications/infrastructure/prisma-library-shelf"),
    search: new searching.PrismaQuestionSearch(),
    tags: await import("@modules/questions/infrastructure/prisma-tag-repository"),
    assessments: await import("@modules/assessments/infrastructure/prisma-assessment-repository"),
    libraries: new librariesModule.PrismaLibraryRepository(),
  };

  const lib = (name: string, slug: string) =>
    prisma.workspace.create({ data: { name, slug } }).then((w) => w.id);
  ids.fisica = await lib("Física", "fisica");
  ids.calculo = await lib("Cálculo", "calculo");
  ids.matsup = await lib("Matemática Superior", "matematica-superior");

  ids.halliday = (
    await prisma.publication.create({ data: { workspaceId: ids.fisica, title: "Halliday 1" } })
  ).id;
  ids.resolucao = (
    await prisma.publication.create({
      data: {
        workspaceId: ids.fisica,
        title: "Halliday 1 — Resolução",
        resolvesPublicationId: ids.halliday,
      },
    })
  ).id;
  ids.stewart = (
    await prisma.publication.create({ data: { workspaceId: ids.calculo, title: "Stewart 1" } })
  ).id;

  const question = await prisma.question.create({
    data: { type: "DISCURSIVE", statementLatex: "Um bloco desliza num plano inclinado." },
  });
  ids.qHalliday = question.id;
  await prisma.documentNode.create({
    data: {
      publicationId: ids.halliday,
      kind: "QUESTION",
      sortKey: "a0",
      originalLabel: "1",
      questionId: question.id,
    },
  });

  const stored = await storage.put({
    workspaceId: ids.fisica,
    content: new TextEncoder().encode("%PDF halliday"),
    mimeType: "application/pdf",
    originalFilename: "halliday.pdf",
  });
  ids.pdf = (
    await prisma.asset.create({
      data: {
        workspaceId: ids.fisica,
        publicationId: ids.halliday,
        kind: "SOURCE_PDF",
        storageKey: stored.storageKey,
        mimeType: "application/pdf",
        sha256: stored.sha256,
        sizeBytes: stored.sizeBytes,
      },
    })
  ).id;
});

afterAll(async () => {
  await dispose();
});

const titlesOn = async (workspaceId: string) =>
  (await app.shelf.readLibraryShelf(workspaceId)).books.map((book) => [
    book.title,
    book.via ? `${book.via.kind}:${book.via.libraryName}` : "proprio",
  ]);

describe("compartilhar um livro", () => {
  it("recusa compartilhar com a própria origem", async () => {
    await expect(
      app.share.sharePublication(app.repo, {
        publicationId: ids.halliday,
        workspaceId: ids.fisica,
        withPair: true,
      }),
    ).rejects.toThrow(ShareWithOriginError);
  });

  it("**leva o par junto**: o resolucionário aparece em Cálculo com o livro", async () => {
    const result = await app.share.sharePublication(app.repo, {
      publicationId: ids.halliday,
      workspaceId: ids.calculo,
      withPair: true,
    });

    expect(new Set(result.sharedIds)).toEqual(new Set([ids.halliday, ids.resolucao]));
    expect(await titlesOn(ids.calculo)).toEqual(
      expect.arrayContaining([
        ["Stewart 1", "proprio"],
        ["Halliday 1", "compartilhado:Física"],
        ["Halliday 1 — Resolução", "compartilhado:Física"],
      ]),
    );
  });

  it("não muda nada na origem", async () => {
    expect(await titlesOn(ids.fisica)).toEqual(
      expect.arrayContaining([
        ["Halliday 1", "proprio"],
        ["Halliday 1 — Resolução", "proprio"],
      ]),
    );
  });
});

describe("incluir uma biblioteca", () => {
  it("**passa adiante**: Matemática Superior mostra o que Cálculo mostra, inclusive o compartilhado", async () => {
    await app.share.includeLibrary(app.repo, { parentId: ids.matsup, childId: ids.calculo });

    expect(await titlesOn(ids.matsup)).toEqual(
      expect.arrayContaining([
        ["Stewart 1", "incluida:Cálculo"],
        ["Halliday 1", "incluida:Cálculo"],
      ]),
    );
  });

  it("recusa o laço", async () => {
    await expect(
      app.share.includeLibrary(app.repo, { parentId: ids.calculo, childId: ids.matsup }),
    ).rejects.toThrow(InclusionLoopError);
  });
});

describe("busca, tags e prova enxergam o compartilhado", () => {
  it("a busca em Cálculo acha a questão do Halliday; a de Física também", async () => {
    const em = async (workspaceId: string) =>
      (await app.search.search({ ...EMPTY_QUERY, scope: { workspaceId } })).hits.map((h) => h.id);

    expect(await em(ids.calculo)).toContain(ids.qHalliday);
    expect(await em(ids.matsup)).toContain(ids.qHalliday);
    expect(await em(ids.fisica)).toContain(ids.qHalliday);
  });

  it("**cada biblioteca vê e põe as próprias tags** na questão compartilhada", async () => {
    expect(await app.tags.tagWorkspaceFor(ids.qHalliday, ids.calculo)).toBe(ids.calculo);

    const repository = new app.tags.PrismaTagRepository();
    const integral = await repository.createTag(ids.calculo, "integral");
    await repository.attach(ids.qHalliday, integral.id);
    const cinematica = await repository.createTag(ids.fisica, "cinemática");
    await repository.attach(ids.qHalliday, cinematica.id);

    expect((await repository.listQuestionTags(ids.qHalliday, ids.calculo)).map((t) => t.name)).toEqual([
      "integral",
    ]);
    expect((await repository.listQuestionTags(ids.qHalliday, ids.fisica)).map((t) => t.name)).toEqual([
      "cinemática",
    ]);

    // A busca pela tag de Cálculo, em Física, não acha: lá a tag não existe.
    const porTag = async (workspaceId: string, tag: string) =>
      (await app.search.search({ ...EMPTY_QUERY, tags: [tag], scope: { workspaceId } })).hits.length;
    expect(await porTag(ids.calculo, "integral")).toBe(1);
    expect(await porTag(ids.fisica, "integral")).toBe(0);
  });

  it("recusa as tags de uma biblioteca onde a questão não aparece", async () => {
    const outra = await prisma.workspace.create({ data: { name: "Química", slug: "quimica" } });
    expect(await app.tags.tagWorkspaceFor(ids.qHalliday, outra.id)).toBeNull();
  });

  it("a prova de Cálculo pode levar a questão do Halliday", async () => {
    const prova = await prisma.assessment.create({
      data: { workspaceId: ids.calculo, title: "Prova 1" },
    });

    const candidatas = await app.assessments.listCandidateQuestions(prova.id);
    expect(candidatas.map((c) => c.id)).toContain(ids.qHalliday);
    expect(await app.assessments.standingOf(prova.id, ids.qHalliday)).toMatchObject({ kind: "own" });

    const section = await prisma.assessmentSection.create({
      data: { assessmentId: prova.id, sortKey: "a0" },
    });
    await prisma.assessmentItem.create({
      data: { sectionId: section.id, questionId: ids.qHalliday, sortKey: "a0" },
    });
  });
});

describe("apagar e trocar a origem", () => {
  it("**Física não pode ser apagada** enquanto o Halliday estiver compartilhado", async () => {
    const blockers = await app.libraries.deletionBlockers(ids.fisica);

    expect(blockers.sharedBooks.map((b) => b.title)).toEqual([
      "Halliday 1",
      "Halliday 1 — Resolução",
    ]);
    // A prova de Cálculo usa uma questão de Física: também trava.
    expect(blockers.foreignAssessments.map((a) => a.title)).toEqual(["Prova 1"]);
  });

  it("recusa trocar a origem para quem não recebeu o livro", async () => {
    await expect(
      app.share.changeOrigin(app.repo, storage, {
        publicationId: ids.halliday,
        workspaceId: ids.matsup,
      }),
    ).rejects.toThrow(NotSharedWithError);
  });

  it("**troca a origem com o par e os arquivos**; Física passa a ver o livro como compartilhado", async () => {
    const antes = await prisma.asset.findUniqueOrThrow({ where: { id: ids.pdf } });

    const result = await app.share.changeOrigin(app.repo, storage, {
      publicationId: ids.halliday,
      workspaceId: ids.calculo,
    });

    expect(new Set(result.movedIds)).toEqual(new Set([ids.halliday, ids.resolucao]));

    const depois = await prisma.asset.findUniqueOrThrow({ where: { id: ids.pdf } });
    expect(depois.workspaceId).toBe(ids.calculo);
    expect(depois.storageKey.startsWith(`${ids.calculo}/`)).toBe(true);
    expect(await storage.exists(asStorageKey(depois.storageKey))).toBe(true);
    // A cópia velha saiu: ninguém mais a referencia.
    expect(await storage.exists(asStorageKey(antes.storageKey))).toBe(false);

    expect(await titlesOn(ids.calculo)).toEqual(
      expect.arrayContaining([
        ["Halliday 1", "proprio"],
        ["Halliday 1 — Resolução", "proprio"],
      ]),
    );
    expect(await titlesOn(ids.fisica)).toEqual(
      expect.arrayContaining([
        ["Halliday 1", "compartilhado:Cálculo"],
        ["Halliday 1 — Resolução", "compartilhado:Cálculo"],
      ]),
    );
    // As tags de cada biblioteca ficaram onde estavam.
    const repository = new app.tags.PrismaTagRepository();
    expect((await repository.listQuestionTags(ids.qHalliday, ids.fisica)).map((t) => t.name)).toEqual([
      "cinemática",
    ]);
  });

  it("deixar de compartilhar tira o livro só de lá, com o par", async () => {
    const result = await app.share.unsharePublication(app.repo, {
      publicationId: ids.halliday,
      workspaceId: ids.fisica,
      withPair: true,
    });

    expect(new Set(result.unsharedIds)).toEqual(new Set([ids.halliday, ids.resolucao]));
    expect(await titlesOn(ids.fisica)).toEqual([]);
    expect((await titlesOn(ids.calculo)).length).toBe(3);
  });

  it("Física, sem livro compartilhado e sem prova alheia, pode ser apagada", async () => {
    const blockers = await app.libraries.deletionBlockers(ids.fisica);
    expect(blockers).toEqual({ sharedBooks: [], foreignAssessments: [] });
    expect(await app.libraries.delete(ids.fisica)).toBe(true);
    // O livro continua em Cálculo, inteiro.
    expect((await titlesOn(ids.calculo)).length).toBe(3);
  });
});
