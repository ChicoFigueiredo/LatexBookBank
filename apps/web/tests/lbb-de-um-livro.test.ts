import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { StorageProvider } from "@/shared/ports";
import {
  BookArchiveNeedsLibraryError,
  LibraryArchiveIntoLibraryError,
  type PortableScope,
} from "@modules/portability/domain/portable-schema";

import type * as ArchiveModule from "@modules/portability/domain/portable-archive";
import type * as ExportModule from "@modules/portability/application/export-workspace";
import type * as ImportModule from "@modules/portability/application/import-archive";
import type * as IndexModule from "@modules/portability/infrastructure/prisma-import-index";
import type * as SinkModule from "@modules/portability/infrastructure/prisma-workspace-sink";
import type * as SourceModule from "@modules/portability/infrastructure/prisma-workspace-source";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * O `.lbb` de um livro e as referências no `.lbb` de biblioteca (ADR 0024), contra um SQLite real.
 *
 * O cenário é o do PR 1: o Halliday é de Física, tem resolucionário e é compartilhado com Cálculo;
 * Matemática Superior inclui Cálculo. Exportar o Halliday dá um arquivo de livro que entra numa
 * biblioteca escolhida; exportar uma biblioteca leva as referências, e restaurá-la as refaz onde o
 * livro ou a biblioteca citados existem.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let storage: StorageProvider;
let m: {
  archive: typeof ArchiveModule;
  exporter: typeof ExportModule;
  importer: typeof ImportModule;
  index: typeof IndexModule;
  sink: typeof SinkModule;
  source: typeof SourceModule;
};

const ids = {} as Record<"fisica" | "calculo" | "matsup" | "halliday" | "resolucao" | "stewart", string>;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;

  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { LocalFileStorageProvider } =
    await import("@infrastructure/storage/local/local-file-storage-provider");
  storage = new LocalFileStorageProvider({
    rootDir: mkdtempSync(path.join(tmpdir(), "lbb-test-storage-")),
  });
  m = {
    archive: await import("@modules/portability/domain/portable-archive"),
    exporter: await import("@modules/portability/application/export-workspace"),
    importer: await import("@modules/portability/application/import-archive"),
    index: await import("@modules/portability/infrastructure/prisma-import-index"),
    sink: await import("@modules/portability/infrastructure/prisma-workspace-sink"),
    source: await import("@modules/portability/infrastructure/prisma-workspace-source"),
  };

  const lib = (name: string, slug: string) =>
    prisma.workspace.create({ data: { name, slug } }).then((w) => w.id);
  ids.fisica = await lib("Física", "fisica");
  ids.calculo = await lib("Cálculo", "calculo");
  ids.matsup = await lib("Matemática Superior", "matematica-superior");

  ids.halliday = (
    await prisma.publication.create({
      data: { workspaceId: ids.fisica, title: "Halliday 1", isbn: "9788521630357" },
    })
  ).id;
  ids.resolucao = (
    await prisma.publication.create({
      data: { workspaceId: ids.fisica, title: "Halliday 1 — Resolução", resolvesPublicationId: ids.halliday },
    })
  ).id;
  ids.stewart = (
    await prisma.publication.create({ data: { workspaceId: ids.calculo, title: "Stewart 1" } })
  ).id;

  // Uma questão com tag no Halliday, e uma tag de Física que o Halliday não usa.
  const usada = await prisma.tag.create({ data: { workspaceId: ids.fisica, name: "cinemática", kind: "TOPIC" } });
  await prisma.tag.create({ data: { workspaceId: ids.fisica, name: "óptica", kind: "TOPIC" } });
  const question = await prisma.question.create({
    data: {
      type: "DISCURSIVE",
      statementLatex: "Um bloco desliza num plano inclinado.",
      tags: { create: [{ tagId: usada.id }] },
      errataNotes: {
        create: [{ chave: "cap01-s01.e1#1", bookAnswer: "3", correctAnswer: "2", note: "n", createdBy: "dono" }],
      },
    },
  });
  await prisma.documentNode.create({
    data: { publicationId: ids.halliday, kind: "QUESTION", sortKey: "a0", originalLabel: "1", questionId: question.id },
  });

  const stored = await storage.put({
    workspaceId: ids.fisica,
    content: new TextEncoder().encode("%PDF halliday"),
    mimeType: "application/pdf",
    originalFilename: "halliday.pdf",
  });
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
  });

  // Uma avaliação de Física: é da biblioteca, e o `.lbb` de livro não a leva.
  await prisma.assessment.create({ data: { workspaceId: ids.fisica, title: "Prova 1" } });

  await prisma.publicationShare.create({ data: { publicationId: ids.halliday, workspaceId: ids.calculo } });
  await prisma.workspaceInclusion.create({ data: { parentId: ids.matsup, childId: ids.calculo } });
});

afterAll(async () => {
  await dispose();
});

/** O `.lbb` como a rota o escreve: de livro (com ou sem o par) ou de biblioteca. */
async function exportArchive(
  what: { readonly book: string; readonly withPair: boolean } | { readonly library: string },
): Promise<Uint8Array> {
  const book = "book" in what ? await m.source.bookExportScope(what.book, what.withPair) : null;
  const workspaceId = book?.workspaceId ?? ("library" in what ? what.library : "");
  const source = await m.source.readWorkspaceForExport(
    workspaceId,
    storage,
    book === null ? {} : { publicationIds: book.publicationIds },
  );
  const scope: PortableScope = book === null ? "workspace" : "book";
  return m.archive.writeArchive({
    scope,
    workspace: m.exporter.toPortable(source!.workspace),
    assets: source!.assets,
    appVersion: "test",
    exportedAt: "2026-12-16T00:00:00Z",
  });
}

const importInto = (bytes: Uint8Array, target: string | null, acceptCollisions = false) =>
  m.importer.importArchive(
    bytes,
    { dryRun: false, acceptCollisions, targetWorkspaceId: target },
    {
      readIndex: m.index.readExistingIndex,
      describeConflicts: m.index.describeConflicts,
      write: (plan, assets, into) => m.sink.writeImportedWorkspace(plan, assets, storage, into),
    },
  );

describe("o .lbb de um livro", () => {
  it("leva o livro e o par, as tags que ele usa e nada que seja da biblioteca", async () => {
    const read = await m.archive.readArchive(await exportArchive({ book: ids.halliday, withPair: true }));

    expect(read.manifest.scope).toBe("book");
    expect(read.manifest.formatVersion).toBe(4);
    expect(read.workspace.publications.map((p) => p.title).sort()).toEqual([
      "Halliday 1",
      "Halliday 1 — Resolução",
    ]);
    const resolucao = read.workspace.publications.find((p) => p.title.endsWith("Resolução"))!;
    const halliday = read.workspace.publications.find((p) => p.title === "Halliday 1")!;
    expect(resolucao.resolvesRef).toBe(halliday.ref);
    expect(read.workspace.tags.map((tag) => tag.name)).toEqual(["cinemática"]);
    expect(read.workspace.assessments).toEqual([]);
    expect(read.workspace.sharedIn).toEqual([]);
    expect(read.workspace.includes).toEqual([]);
    // Com quem o livro é compartilhado é da biblioteca, não do livro.
    expect(halliday.sharedWith).toEqual([]);
    expect(read.assets).toHaveLength(1);
  });

  it("sem o par, leva só o livro", async () => {
    const read = await m.archive.readArchive(await exportArchive({ book: ids.halliday, withPair: false }));
    expect(read.workspace.publications.map((p) => p.title)).toEqual(["Halliday 1"]);
  });

  it("pedido a partir do resolucionário, o par também vem", async () => {
    const scope = await m.source.bookExportScope(ids.resolucao, true);
    expect([...scope!.publicationIds].sort()).toEqual([ids.halliday, ids.resolucao].sort());
  });

  it("livro que não existe não tem escopo", async () => {
    expect(await m.source.bookExportScope("nao-existe", true)).toBeNull();
  });

  it("sem biblioteca de destino, a importação recusa; o de biblioteca não entra dentro de outra", async () => {
    const book = await exportArchive({ book: ids.halliday, withPair: true });
    await expect(importInto(book, null)).rejects.toBeInstanceOf(BookArchiveNeedsLibraryError);
    const library = await exportArchive({ library: ids.calculo });
    await expect(importInto(library, ids.matsup)).rejects.toBeInstanceOf(LibraryArchiveIntoLibraryError);
  });

  it("a simulação de um livro não exige destino: é ela que diz que o arquivo é de livro", async () => {
    const book = await exportArchive({ book: ids.halliday, withPair: false });
    const outcome = await m.importer.importArchive(
      book,
      { dryRun: true, acceptCollisions: false },
      {
        readIndex: m.index.readExistingIndex,
        describeConflicts: m.index.describeConflicts,
        write: () => Promise.reject(new Error("a simulação não grava")),
      },
    );
    expect(outcome.kind).toBe("simulated");
    expect(outcome.manifest.scope).toBe("book");
  });

  it("colide pelo ISBN, e aceito entra na biblioteca escolhida com o par ligado — sem criar biblioteca", async () => {
    const bytes = await exportArchive({ book: ids.halliday, withPair: true });
    const libraries = await prisma.workspace.count();

    const first = await importInto(bytes, ids.matsup);
    expect(first.kind).toBe("needs-decision");
    expect(first.collisions.some((c) => c.kind === "publication")).toBe(true);

    const outcome = await importInto(bytes, ids.matsup, true);
    expect(outcome.kind).toBe("imported");
    if (outcome.kind !== "imported") return;
    expect(outcome.report.workspaceId).toBe(ids.matsup);
    expect(await prisma.workspace.count()).toBe(libraries);

    const copies = await prisma.publication.findMany({
      where: { workspaceId: ids.matsup },
      select: { id: true, title: true, resolvesPublicationId: true },
    });
    const copia = copies.find((p) => p.title === "Halliday 1")!;
    const copiaResolucao = copies.find((p) => p.title.endsWith("Resolução"))!;
    expect(copiaResolucao.resolvesPublicationId).toBe(copia.id);

    // A tag entra na biblioteca de destino, pelo nome, e a questão continua marcada com ela.
    const tagged = await prisma.questionTag.findMany({
      where: { question: { node: { publicationId: copia.id } } },
      select: { tag: { select: { name: true, workspaceId: true } } },
    });
    expect(tagged).toEqual([{ tag: { name: "cinemática", workspaceId: ids.matsup } }]);

    // A Nota de errata viaja com a questão (campo opcional, sem subir a versão).
    const errata = await prisma.errataNote.findMany({
      where: { question: { node: { publicationId: copia.id } } },
      select: { chave: true, correctAnswer: true },
    });
    expect(errata).toEqual([{ chave: "cap01-s01.e1#1", correctAnswer: "2" }]);

    // O PDF fonte mora no prefixo da biblioteca de destino.
    const pdf = await prisma.asset.findFirst({ where: { publicationId: copia.id, kind: "SOURCE_PDF" } });
    expect(pdf?.workspaceId).toBe(ids.matsup);
    expect(pdf?.storageKey.startsWith(`${ids.matsup}/`)).toBe(true);
  });

  it("a segunda importação no mesmo destino reaproveita a tag de mesmo nome", async () => {
    const bytes = await exportArchive({ book: ids.halliday, withPair: false });
    const outcome = await importInto(bytes, ids.matsup, true);
    expect(outcome.kind).toBe("imported");
    expect(await prisma.tag.count({ where: { workspaceId: ids.matsup, name: "cinemática" } })).toBe(1);
  });
});

describe("o .lbb de biblioteca leva as referências", () => {
  it("os livros compartilhados com ela, as que ela inclui e com quem os dela são compartilhados", async () => {
    const calculo = await m.archive.readArchive(await exportArchive({ library: ids.calculo }));
    expect(calculo.manifest.scope).toBe("workspace");
    expect(calculo.workspace.sharedIn).toEqual([
      {
        id: ids.halliday,
        title: "Halliday 1",
        isbn: "9788521630357",
        legacyUuid: null,
        origin: { slug: "fisica", name: "Física" },
      },
    ]);
    // O livro compartilhado vai por referência, nunca como cópia.
    expect(calculo.workspace.publications.map((p) => p.title)).toEqual(["Stewart 1"]);

    const matsup = await m.archive.readArchive(await exportArchive({ library: ids.matsup }));
    expect(matsup.workspace.includes).toEqual([{ slug: "calculo", name: "Cálculo" }]);

    const fisica = await m.archive.readArchive(await exportArchive({ library: ids.fisica }));
    const halliday = fisica.workspace.publications.find((p) => p.title === "Halliday 1")!;
    expect(halliday.sharedWith).toEqual([{ slug: "calculo", name: "Cálculo" }]);
  });

  it("restaurada no mesmo acervo, as referências são refeitas", async () => {
    const outcome = await importInto(await exportArchive({ library: ids.fisica }), null, true);
    expect(outcome.kind).toBe("imported");
    if (outcome.kind !== "imported") return;
    expect(outcome.report.references).toEqual({ restored: 1, missing: [] });
    const copia = await prisma.publication.findFirst({
      where: { workspaceId: outcome.report.workspaceId, title: "Halliday 1" },
      select: { shares: { select: { workspaceId: true } } },
    });
    expect(copia?.shares).toEqual([{ workspaceId: ids.calculo }]);

    const matsup = await importInto(await exportArchive({ library: ids.matsup }), null, true);
    if (matsup.kind !== "imported") throw new Error(matsup.kind);
    expect(matsup.report.references.missing).toEqual([]);
    expect(
      await prisma.workspaceInclusion.findMany({
        where: { parentId: matsup.report.workspaceId },
        select: { childId: true },
      }),
    ).toEqual([{ childId: ids.calculo }]);

    // Cálculo agora vê dois Halliday compartilhados: o original e a cópia de Física restaurada acima.
    const calculo = await importInto(await exportArchive({ library: ids.calculo }), null, true);
    if (calculo.kind !== "imported") throw new Error(calculo.kind);
    expect(calculo.report.references).toEqual({ restored: 2, missing: [] });
    expect(
      await prisma.publicationShare.count({
        where: { publicationId: ids.halliday, workspaceId: calculo.report.workspaceId },
      }),
    ).toBe(1);
  });

  it("o que o destino não tem vai para o relatório, e nada é inventado", async () => {
    const bytes = await exportArchive({ library: ids.calculo });
    const portable = (await m.archive.readArchive(bytes)).workspace;
    const shared = portable.sharedIn![0]!;
    const changed = await m.archive.writeArchive({
      workspace: {
        ...portable,
        sharedIn: [{ ...shared, id: "outro-banco", isbn: null, title: "Livro que não existe aqui" }],
        includes: [{ slug: "algebra", name: "Álgebra" }],
      },
      assets: [],
      appVersion: "test",
      exportedAt: "2026-12-16T00:00:00Z",
    });
    const outcome = await importInto(changed, null, true);
    if (outcome.kind !== "imported") throw new Error(outcome.kind);
    expect(outcome.report.references).toEqual({
      restored: 0,
      missing: ["Livro “Livro que não existe aqui” (de Física)", "Biblioteca “Álgebra”"],
    });
  });
});
