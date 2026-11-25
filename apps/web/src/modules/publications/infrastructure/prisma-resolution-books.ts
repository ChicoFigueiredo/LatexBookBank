import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { ResolutionBooks } from "@modules/publications/application/manage-resolution";
import type { ResolutionBookRef } from "@modules/publications/domain/resolution-link";

/** O livro de resoluções no banco: uma coluna em `publications` (ADR 0013). */
export class PrismaResolutionBooks implements ResolutionBooks {
  async listLibraryOf(publicationId: string): Promise<readonly ResolutionBookRef[]> {
    const book = await prisma.publication.findUnique({
      where: { id: publicationId },
      select: { workspaceId: true },
    });
    if (!book) return [];

    return prisma.publication.findMany({
      where: { workspaceId: book.workspaceId },
      orderBy: { title: "asc" },
      select: {
        id: true,
        workspaceId: true,
        title: true,
        series: true,
        volume: true,
        resolvesPublicationId: true,
      },
    });
  }

  async setResolves(publicationId: string, resolvedId: string | null): Promise<void> {
    await prisma.publication.update({
      where: { id: publicationId },
      data: { resolvesPublicationId: resolvedId },
    });
  }
}
