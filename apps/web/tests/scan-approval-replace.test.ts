import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ScanRunner } from "@modules/scan/application/scan-store";

import { createTempDatabase } from "./support/temp-database";
import { seedBookWithSource } from "./support/scan-seed";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

/**
 * `PrismaScanApproval({ replaceExisting: true })`: a carga nova de um livro entra no lugar da antiga, na MESMA
 * transação (como o `--substituir` das provas ANPEC). Os nós antigos vão para a lixeira (`deletedAt`), sem apagar nada,
 * e a aprovação planeja como numa publicação vazia — sem reaproveitar capítulo da carga antiga.
 */

const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
const idle: ScanRunner = { ensure: () => undefined, isRunning: () => false };

describe("aprovar substituindo a carga anterior", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  async function aprovarDuasVezes(slug: string, segunda: { replaceExisting: boolean }) {
    const seeded = await seedBookWithSource("book-a.pdf", slug);
    const { PrismaScanStore, PrismaScanSources, storageKeyOfAsset } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PdfjsDocumentReader } = await import("@modules/scan/infrastructure/pdfjs-document-reader");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { startScan } = await import("@modules/scan/application/start-scan");
    const { runScan } = await import("@modules/scan/application/run-scan");
    const { reviewScan } = await import("@modules/scan/application/review-scan");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    const store = new PrismaScanStore();

    const rodada = async (options: { replaceExisting: boolean }) => {
      const { run } = await startScan(
        { store, runner: idle, sources: new PrismaScanSources(), sha256 },
        { publicationId: seeded.publication.id, profileId: "book-v1", recognizeMath: "never", forceNew: true },
      );
      await runScan({ store, storage: seeded.storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset }, run.id);
      await reviewScan({ store, newId: () => crypto.randomUUID() }, run.id, { type: "acceptSuggested" });
      await approveScan({ store, writer: new PrismaScanApproval(options) }, { runId: run.id, destinationId: null, includeSuggested: false });
      return run.id;
    };

    const first = await rodada({ replaceExisting: false });
    const antes = await seeded.prisma.documentNode.findMany({ where: { publicationId: seeded.publication.id, deletedAt: null }, select: { id: true } });
    const second = await rodada(segunda);
    return { ...seeded, first, second, antes: antes.map((node) => node.id) };
  }

  it("com replaceExisting, os nós antigos vão para a lixeira e os novos ocupam o lugar, sem duplicar", async () => {
    const { prisma, publication, antes } = await aprovarDuasVezes("replace-a", { replaceExisting: true });
    expect(antes.length).toBeGreaterThan(0);

    const vivos = await prisma.documentNode.findMany({ where: { publicationId: publication.id, deletedAt: null }, select: { id: true } });
    const naLixeira = await prisma.documentNode.findMany({ where: { publicationId: publication.id, deletedAt: { not: null } }, select: { id: true } });

    // Nenhum nó antigo continua vivo; todos estão na lixeira, e a carga nova tem o mesmo tamanho da antiga.
    expect(vivos.some((node) => antes.includes(node.id))).toBe(false);
    expect(naLixeira.map((node) => node.id).sort()).toEqual([...antes].sort());
    expect(vivos.length).toBe(antes.length);
  });

  it("sem replaceExisting, a segunda aprovação reaproveita a estrutura e não manda nada para a lixeira", async () => {
    const { prisma, publication, antes } = await aprovarDuasVezes("replace-b", { replaceExisting: false });
    const naLixeira = await prisma.documentNode.count({ where: { publicationId: publication.id, deletedAt: { not: null } } });
    expect(naLixeira).toBe(0);
    const vivos = await prisma.documentNode.findMany({ where: { publicationId: publication.id, deletedAt: null }, select: { id: true } });
    expect(antes.every((id) => vivos.some((node) => node.id === id))).toBe(true);
  });
});
