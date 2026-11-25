import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { OcrSourceChangedError } from "@modules/ocr/application/recognize-publication";
import type { OcrAsset, OcrBook, OcrStore, SwapSourceInput } from "@modules/ocr/application/ocr-store";
import { readOcrMetadata } from "@modules/ocr/domain/ocr-source";

/**
 * O OCR no acervo, em Prisma.
 *
 * **Não há migração.** `Asset.kind` é texto, e o PDF digitalizado é um valor novo dele
 * (`SOURCE_PDF_ORIGINAL`); o que liga a versão pesquisável ao original é o `metadataJson` dela.
 *
 * A troca é uma transação só, e a condição `sourcePdfAssetId: <o que era>` vai dentro do
 * `updateMany` — a mesma proteção da ingestão: quem trocou a fonte no meio do trabalho não é
 * sobrescrito, e a transação inteira volta.
 */

const ASSET_SELECT = {
  id: true,
  workspaceId: true,
  storageKey: true,
  originalFilename: true,
  sizeBytes: true,
  metadataJson: true,
} as const;

const toAsset = (row: {
  id: string;
  workspaceId: string;
  storageKey: string;
  originalFilename: string | null;
  sizeBytes: number;
  metadataJson: string | null;
}): OcrAsset => ({
  assetId: row.id,
  workspaceId: row.workspaceId,
  storageKey: row.storageKey,
  filename: row.originalFilename,
  sizeBytes: row.sizeBytes,
  metadataJson: row.metadataJson,
});

export class PrismaOcrStore implements OcrStore {
  async read(publicationId: string): Promise<OcrBook | null> {
    const publication = await prisma.publication.findUnique({
      where: { id: publicationId },
      select: { id: true, workspaceId: true, language: true, sourcePdfAssetId: true },
    });
    if (!publication) return null;

    const source = publication.sourcePdfAssetId
      ? await prisma.asset.findUnique({ where: { id: publication.sourcePdfAssetId }, select: ASSET_SELECT })
      : null;
    if (!source) {
      return {
        publicationId,
        workspaceId: publication.workspaceId,
        language: publication.language,
        source: null,
        original: null,
        scannedPages: null,
      };
    }

    const ocr = readOcrMetadata(source.metadataJson);
    const [original, lastScan] = await Promise.all([
      ocr
        ? prisma.asset.findUnique({ where: { id: ocr.originalAssetId }, select: ASSET_SELECT })
        : null,
      prisma.scanRun.findFirst({
        where: { publicationId, sourceAssetId: source.id, metricsJson: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { metricsJson: true },
      }),
    ]);

    return {
      publicationId,
      workspaceId: publication.workspaceId,
      language: publication.language,
      source: toAsset(source),
      original: original ? toAsset(original) : null,
      scannedPages: scannedPagesOf(lastScan?.metricsJson ?? null),
    };
  }

  swapSource(input: SwapSourceInput): Promise<{ readonly assetId: string }> {
    return prisma.$transaction(async (tx) => {
      const created = await tx.asset.create({
        data: {
          workspaceId: input.workspaceId,
          publicationId: input.publicationId,
          kind: "SOURCE_PDF",
          storageKey: input.stored.storageKey,
          mimeType: "application/pdf",
          originalFilename: input.filename,
          sha256: input.stored.sha256,
          sizeBytes: input.stored.sizeBytes,
          metadataJson: input.metadataJson,
        },
        select: { id: true },
      });

      // O original sai da lista de fontes e ganha o papel próprio. Já sendo `SOURCE_PDF_ORIGINAL`
      // (a segunda vez que se reconhece o livro), não há o que mudar.
      await tx.asset.updateMany({
        where: { id: input.originalAssetId, kind: "SOURCE_PDF" },
        data: { kind: "SOURCE_PDF_ORIGINAL" },
      });

      const swapped = await tx.publication.updateMany({
        where: { id: input.publicationId, sourcePdfAssetId: input.expectedSourceAssetId },
        data: { sourcePdfAssetId: created.id },
      });
      if (swapped.count === 0) throw new OcrSourceChangedError();

      return { assetId: created.id };
    });
  }

  async restoreOriginal(input: {
    readonly publicationId: string;
    readonly expectedSourceAssetId: string;
    readonly originalAssetId: string;
  }): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const swapped = await tx.publication.updateMany({
        where: { id: input.publicationId, sourcePdfAssetId: input.expectedSourceAssetId },
        data: { sourcePdfAssetId: input.originalAssetId },
      });
      if (swapped.count === 0) throw new OcrSourceChangedError();

      // De volta a fonte, ele volta a ser `SOURCE_PDF`; a versão pesquisável fica como fonte anterior.
      await tx.asset.updateMany({
        where: { id: input.originalAssetId, kind: "SOURCE_PDF_ORIGINAL" },
        data: { kind: "SOURCE_PDF" },
      });
    });
  }
}

function scannedPagesOf(metricsJson: string | null): number | null {
  if (metricsJson === null) return null;
  try {
    const metrics = JSON.parse(metricsJson) as { scannedPages?: unknown };
    return typeof metrics.scannedPages === "number" ? metrics.scannedPages : null;
  } catch {
    return null;
  }
}
