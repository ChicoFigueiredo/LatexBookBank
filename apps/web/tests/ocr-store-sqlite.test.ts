import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { PrismaOcrStore as OcrStoreClass } from "@modules/ocr/infrastructure/prisma-ocr-store";
import { OcrSourceChangedError } from "@modules/ocr/application/recognize-publication";
import { withOcrMetadata } from "@modules/ocr/domain/ocr-source";

import { createTempDatabase } from "./support/temp-database";

/**
 * A troca da fonte contra um SQLite de verdade: o que é uma transação só, e o que a âncora vê.
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let store: OcrStoreClass;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const { PrismaOcrStore } = await import("@modules/ocr/infrastructure/prisma-ocr-store");
  store = new PrismaOcrStore();
});

afterAll(async () => {
  await dispose();
});

async function book(slug: string, language: string | null = "es") {
  const workspace = await prisma.workspace.create({ data: { name: slug, slug } });
  const publication = await prisma.publication.create({
    data: { workspaceId: workspace.id, title: slug, language },
  });
  const original = await prisma.asset.create({
    data: {
      workspaceId: workspace.id,
      publicationId: publication.id,
      kind: "SOURCE_PDF",
      storageKey: `${slug}/orig.pdf`,
      mimeType: "application/pdf",
      originalFilename: "Livro.pdf",
      sha256: "1".repeat(64),
      sizeBytes: 100,
    },
  });
  await prisma.publication.update({ where: { id: publication.id }, data: { sourcePdfAssetId: original.id } });
  return { workspace, publication, original };
}

const swapInput = (b: Awaited<ReturnType<typeof book>>, overrides: Record<string, unknown> = {}) => ({
  publicationId: b.publication.id,
  workspaceId: b.workspace.id,
  expectedSourceAssetId: b.original.id,
  originalAssetId: b.original.id,
  stored: { storageKey: `${b.publication.title}/ocr.pdf`, sha256: "2".repeat(64), sizeBytes: 120 },
  filename: "Livro (OCR).pdf",
  metadataJson: withOcrMetadata(null, {
    originalAssetId: b.original.id,
    languages: "spa",
    engine: "ocrmypdf 16",
    pages: 2,
    recognizedPages: 2,
    createdAt: "2026-11-25T00:00:00.000Z",
  }),
  ...overrides,
});

describe("trocar o PDF fonte pela versão pesquisável", () => {
  it("grava o asset, reclassifica o original e aponta a fonte, numa transação", async () => {
    const b = await book("troca");
    const { assetId } = await store.swapSource(swapInput(b));

    const publication = await prisma.publication.findUniqueOrThrow({ where: { id: b.publication.id } });
    expect(publication.sourcePdfAssetId).toBe(assetId);

    const created = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(created).toMatchObject({
      kind: "SOURCE_PDF",
      publicationId: b.publication.id,
      mimeType: "application/pdf",
      originalFilename: "Livro (OCR).pdf",
    });

    const original = await prisma.asset.findUniqueOrThrow({ where: { id: b.original.id } });
    expect(original.kind).toBe("SOURCE_PDF_ORIGINAL");
  });

  it("a âncora feita no PDF de antes continua apontando para ele, que continua no acervo", async () => {
    const b = await book("ancora");
    const anchor = await prisma.sourceAnchor.create({
      data: {
        publicationId: b.publication.id,
        sourceAssetId: b.original.id,
        pageNumber: 1,
        xNormalized: 0.1,
        yNormalized: 0.2,
        widthNormalized: 0.5,
        heightNormalized: 0.3,
      },
    });
    await store.swapSource(swapInput(b));

    const after = await prisma.sourceAnchor.findUniqueOrThrow({
      where: { id: anchor.id },
      include: { sourceAsset: true },
    });
    expect(after.sourceAssetId).toBe(b.original.id);
    expect(after.sourceAsset.storageKey).toBe("ancora/orig.pdf");
  });

  it("a fonte mudou no meio: nada é gravado, nem o asset, nem a reclassificação", async () => {
    const b = await book("corrida");
    await expect(store.swapSource(swapInput(b, { expectedSourceAssetId: "outra-fonte" }))).rejects.toBeInstanceOf(
      OcrSourceChangedError,
    );

    expect(await prisma.asset.count({ where: { publicationId: b.publication.id } })).toBe(1);
    const original = await prisma.asset.findUniqueOrThrow({ where: { id: b.original.id } });
    expect(original.kind).toBe("SOURCE_PDF");
    const publication = await prisma.publication.findUniqueOrThrow({ where: { id: b.publication.id } });
    expect(publication.sourcePdfAssetId).toBe(b.original.id);
  });
});

describe("ler o livro para o OCR", () => {
  it("sem PDF fonte, não há fonte nem original", async () => {
    const workspace = await prisma.workspace.create({ data: { name: "vazio", slug: "vazio" } });
    const publication = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Vazio", language: "pt-BR" },
    });
    const read = await store.read(publication.id);
    expect(read).toMatchObject({ language: "pt-BR", source: null, original: null, scannedPages: null });
    expect(await store.read("nao-existe")).toBeNull();
  });

  it("depois da troca, a fonte é a pesquisável e o original vem da metadata", async () => {
    const b = await book("leitura");
    const { assetId } = await store.swapSource(swapInput(b));

    const read = await store.read(b.publication.id);
    expect(read?.source?.assetId).toBe(assetId);
    expect(read?.original?.assetId).toBe(b.original.id);
    expect(read?.original?.filename).toBe("Livro.pdf");
  });

  it("as páginas sem texto vêm da última varredura deste PDF", async () => {
    const b = await book("varredura");
    const run = (sourceAssetId: string, scannedPages: number, createdAt: string) =>
      prisma.scanRun.create({
        data: {
          workspaceId: b.workspace.id,
          publicationId: b.publication.id,
          sourceAssetId,
          profileId: "book-v1",
          profileVersion: 1,
          engineVersion: "t",
          settingsJson: "{}",
          runKey: `k-${scannedPages}`,
          pageFrom: 1,
          pageTo: 10,
          metricsJson: JSON.stringify({ pages: 10, scannedPages }),
          createdAt: new Date(createdAt),
        },
      });
    await run(b.original.id, 7, "2026-11-01T00:00:00Z");
    await run(b.original.id, 9, "2026-11-02T00:00:00Z");

    expect((await store.read(b.publication.id))?.scannedPages).toBe(9);

    // Reconhecida a fonte, a varredura do PDF de antes não vale para o novo.
    await store.swapSource(swapInput(b));
    expect((await store.read(b.publication.id))?.scannedPages).toBeNull();
  });
});

describe("voltar ao PDF digitalizado", () => {
  it("a fonte volta ao original, que volta a ser SOURCE_PDF; a pesquisável fica no acervo", async () => {
    const b = await book("volta");
    const { assetId } = await store.swapSource(swapInput(b));

    await store.restoreOriginal({
      publicationId: b.publication.id,
      expectedSourceAssetId: assetId,
      originalAssetId: b.original.id,
    });

    const publication = await prisma.publication.findUniqueOrThrow({ where: { id: b.publication.id } });
    expect(publication.sourcePdfAssetId).toBe(b.original.id);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: b.original.id } })).kind).toBe("SOURCE_PDF");
    expect(await prisma.asset.findUnique({ where: { id: assetId } })).not.toBeNull();
  });

  it("recusa quando a fonte já não é a que a pessoa viu", async () => {
    const b = await book("volta-corrida");
    await store.swapSource(swapInput(b));
    await expect(
      store.restoreOriginal({
        publicationId: b.publication.id,
        expectedSourceAssetId: "outra",
        originalAssetId: b.original.id,
      }),
    ).rejects.toBeInstanceOf(OcrSourceChangedError);
  });
});
