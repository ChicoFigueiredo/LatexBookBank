import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import { contarPorPublicacao } from "./prisma-library-shelf";

/**
 * A fila de revisão humana: todo livro marcado "Pronto Revisão Humana", de todas as bibliotecas.
 *
 * O dono trabalha livro a livro, e o livro seguinte não pode depender de lembrar em qual biblioteca
 * ele estava — por isso a fila é do acervo, não da estante. A ordem é a da espera: quem espera há
 * mais tempo vem primeiro, e é a mesma que o filtro "Prontos para revisão" da estante usa.
 */

export interface HumanReviewQueueItem {
  readonly id: string;
  readonly title: string;
  readonly nickname: string | null;
  readonly subtitle: string | null;
  readonly libraryName: string;
  readonly librarySlug: string;
  /** Questões que ainda não passaram na validação — o que o dono vai olhar primeiro. */
  readonly invalidCount: number;
  readonly humanReviewReadyAt: Date;
}

export async function readHumanReviewQueue(): Promise<readonly HumanReviewQueueItem[]> {
  const rows = await prisma.publication.findMany({
    where: { humanReviewReadyAt: { not: null } },
    orderBy: [{ humanReviewReadyAt: "asc" }, { title: "asc" }],
    select: {
      id: true,
      title: true,
      nickname: true,
      subtitle: true,
      humanReviewReadyAt: true,
      workspace: { select: { name: true, slug: true } },
    },
  });

  const invalidas = await contarPorPublicacao(
    rows.map((row) => row.id),
    { deletedAt: null, question: { validationStatus: "INVALID" } },
  );

  return rows.flatMap((row) =>
    row.humanReviewReadyAt
      ? [
          {
            id: row.id,
            title: row.title,
            nickname: row.nickname,
            subtitle: row.subtitle,
            libraryName: row.workspace.name,
            librarySlug: row.workspace.slug,
            invalidCount: invalidas.get(row.id) ?? 0,
            humanReviewReadyAt: row.humanReviewReadyAt,
          },
        ]
      : [],
  );
}
