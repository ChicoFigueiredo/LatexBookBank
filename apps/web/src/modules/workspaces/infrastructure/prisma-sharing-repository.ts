import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { InclusionEdge } from "@modules/workspaces/domain/library-reach";
import type {
  MovableAsset,
  SharedBook,
  SharingRepository,
} from "@modules/workspaces/application/share-and-include";

/** Implementação Prisma de `SharingRepository` (ADR 0024). */
export class PrismaSharingRepository implements SharingRepository {
  async findBook(id: string): Promise<SharedBook | null> {
    const row = await prisma.publication.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        workspaceId: true,
        legacyId: true,
        resolvesPublicationId: true,
        resolutionBooks: { select: { id: true } },
        shares: { select: { workspaceId: true } },
      },
    });
    if (!row) return null;

    return {
      id: row.id,
      title: row.title,
      workspaceId: row.workspaceId,
      legacyId: row.legacyId,
      pairIds: [
        ...(row.resolvesPublicationId ? [row.resolvesPublicationId] : []),
        ...row.resolutionBooks.map((b) => b.id),
      ],
      sharedWith: row.shares.map((s) => s.workspaceId),
    };
  }

  async libraryName(id: string): Promise<string | null> {
    const row = await prisma.workspace.findUnique({ where: { id }, select: { name: true } });
    return row?.name ?? null;
  }

  async share(publicationIds: readonly string[], workspaceId: string): Promise<void> {
    // Compartilhar de novo o que já está compartilhado é clique duplo, não erro.
    await prisma.$transaction(
      publicationIds.map((publicationId) =>
        prisma.publicationShare.upsert({
          where: { publicationId_workspaceId: { publicationId, workspaceId } },
          create: { publicationId, workspaceId },
          update: {},
        }),
      ),
    );
  }

  async unshare(publicationIds: readonly string[], workspaceId: string): Promise<void> {
    await prisma.publicationShare.deleteMany({
      where: { publicationId: { in: [...publicationIds] }, workspaceId },
    });
  }

  async inclusionEdges(): Promise<readonly InclusionEdge[]> {
    return prisma.workspaceInclusion.findMany({ select: { parentId: true, childId: true } });
  }

  async include(parentId: string, childId: string): Promise<void> {
    await prisma.workspaceInclusion.upsert({
      where: { parentId_childId: { parentId, childId } },
      create: { parentId, childId },
      update: {},
    });
  }

  async exclude(parentId: string, childId: string): Promise<void> {
    await prisma.workspaceInclusion.deleteMany({ where: { parentId, childId } });
  }

  async legacyIdTaken(workspaceId: string, legacyId: number): Promise<boolean> {
    return (await prisma.publication.count({ where: { workspaceId, legacyId } })) > 0;
  }

  /**
   * Os arquivos dos livros, por todos os caminhos que levam a eles.
   *
   * Por relação e não por lista de ids: um livro grande tem dez mil questões, e um `IN` com todos
   * os ids passa do limite de parâmetros do SQLite (o mesmo tropeço do resumo do livro).
   */
  async assetsOf(publicationIds: readonly string[]): Promise<readonly MovableAsset[]> {
    const ids = [...publicationIds];
    const inBooks = { is: { node: { is: { publicationId: { in: ids } } } } };
    return prisma.asset.findMany({
      where: {
        OR: [
          { publicationId: { in: ids } },
          { question: inBooks },
          { renderJob: { is: { question: inBooks } } },
          { anchorsAsSource: { some: { publicationId: { in: ids } } } },
          { anchorsAsCrop: { some: { publicationId: { in: ids } } } },
          { scanRuns: { some: { publicationId: { in: ids } } } },
        ],
      },
      select: { id: true, storageKey: true, mimeType: true, originalFilename: true },
    });
  }

  async commitOriginChange(input: {
    readonly publicationIds: readonly string[];
    readonly from: string;
    readonly to: string;
    readonly movedAssets: readonly { readonly id: string; readonly storageKey: string }[];
  }): Promise<void> {
    const ids = [...input.publicationIds];
    const ofBooks = { is: { node: { is: { publicationId: { in: ids } } } } };

    await prisma.$transaction([
      ...input.movedAssets.map((asset) =>
        prisma.asset.update({
          where: { id: asset.id },
          data: { workspaceId: input.to, storageKey: asset.storageKey },
        }),
      ),
      prisma.scanRun.updateMany({
        where: { publicationId: { in: ids } },
        data: { workspaceId: input.to },
      }),
      prisma.renderJob.updateMany({ where: { question: ofBooks }, data: { workspaceId: input.to } }),
      prisma.agentRun.updateMany({ where: { question: ofBooks }, data: { workspaceId: input.to } }),
      prisma.publication.updateMany({ where: { id: { in: ids } }, data: { workspaceId: input.to } }),
      // A nova origem deixa de ser compartilhamento; a antiga passa a ser.
      prisma.publicationShare.deleteMany({
        where: { publicationId: { in: ids }, workspaceId: input.to },
      }),
      ...ids.map((publicationId) =>
        prisma.publicationShare.upsert({
          where: { publicationId_workspaceId: { publicationId, workspaceId: input.from } },
          create: { publicationId, workspaceId: input.from },
          update: {},
        }),
      ),
    ]);
  }

  async isKeyReferenced(storageKey: string): Promise<boolean> {
    return (await prisma.asset.count({ where: { storageKey } })) > 0;
  }
}
