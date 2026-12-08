import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
// Só o tipo: o valor vem por `import()` depois do banco, porque o cliente Prisma lê
// `DATABASE_URL` ao ser importado.
import type { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A lista de bibliotecas pela atividade mais recente, contra um SQLite com as migrações reais.
 *
 * O caso que motivou: a biblioteca "Cálculo" acabou de receber seis livros e a tela ainda dizia
 * "há 3 meses" — porque o cartão mostrava o `updatedAt` do próprio workspace, que ninguém mexe ao
 * importar ou capturar um livro. A atividade é a mais recente entre a da biblioteca e a de seus
 * livros (`publications`) e capturas (`scan_runs`).
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let repository: PrismaLibraryRepository;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;

  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { PrismaLibraryRepository } =
    await import("@modules/workspaces/infrastructure/prisma-library-repository");
  repository = new PrismaLibraryRepository();
});

afterAll(async () => {
  await dispose();
});

const dia = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

async function biblioteca(name: string, slug: string, updatedAt: Date) {
  return prisma.workspace.create({ data: { name, slug, updatedAt } });
}

async function livro(workspaceId: string, updatedAt: Date) {
  return prisma.publication.create({ data: { workspaceId, title: "Livro", updatedAt } });
}

async function captura(workspaceId: string, publicationId: string, updatedAt: Date) {
  const pdf = await prisma.asset.create({
    data: {
      workspaceId,
      publicationId,
      kind: "SOURCE_PDF",
      storageKey: `${publicationId}/fonte.pdf`,
      mimeType: "application/pdf",
      sha256: "0".repeat(64),
      sizeBytes: 1,
    },
  });
  return prisma.scanRun.create({
    data: {
      workspaceId,
      publicationId,
      sourceAssetId: pdf.id,
      profileId: "book-v1",
      profileVersion: 1,
      engineVersion: "teste",
      settingsJson: "{}",
      runKey: `${publicationId}-run`,
      pageFrom: 1,
      pageTo: 1,
      updatedAt,
    },
  });
}

describe("listByActivity", () => {
  it("ordena da atividade mais recente para a mais antiga e mostra essa data", async () => {
    // Alfabética seria: Álgebra, Cálculo, Física, Geometria.
    await biblioteca("Álgebra", "algebra", dia("2026-06-01"));
    // O workspace de Cálculo é velho; os livros acabaram de chegar.
    const calculo = await biblioteca("Cálculo", "calculo", dia("2026-09-01"));
    await livro(calculo.id, dia("2026-12-07"));
    await livro(calculo.id, dia("2026-11-20"));
    // Física: só uma captura recente, sem livro novo — capturar também é atividade.
    const fisica = await biblioteca("Física", "fisica", dia("2026-05-01"));
    const livroFisica = await livro(fisica.id, dia("2026-05-02"));
    await captura(fisica.id, livroFisica.id, dia("2026-12-01"));
    // Geometria: o workspace é o mais recente que ela tem, e vence os livros velhos.
    const geometria = await biblioteca("Geometria", "geometria", dia("2026-10-15"));
    await livro(geometria.id, dia("2026-03-01"));

    const lista = await repository.listByActivity();

    expect(lista.map((item) => [item.name, item.lastActivityAt.toISOString()])).toEqual([
      ["Cálculo", dia("2026-12-07").toISOString()],
      ["Física", dia("2026-12-01").toISOString()],
      ["Geometria", dia("2026-10-15").toISOString()],
      ["Álgebra", dia("2026-06-01").toISOString()],
    ]);
    // O resto do resumo segue valendo.
    expect(lista.find((item) => item.slug === "calculo")?.publicationCount).toBe(2);
  });

  it("não deixa a atividade de uma biblioteca vazar para a vizinha", async () => {
    const lista = await repository.listByActivity();
    const algebra = lista.find((item) => item.slug === "algebra");

    expect(algebra?.lastActivityAt.toISOString()).toBe(dia("2026-06-01").toISOString());
  });
});
