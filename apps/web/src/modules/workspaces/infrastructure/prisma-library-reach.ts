import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import {
  entryPointsOf,
  reachOf,
  type InclusionEdge,
} from "@modules/workspaces/domain/library-reach";

import { publicationsInReachWhere } from "./library-reach-where";

/**
 * O alcance de uma biblioteca, lido do banco (ADR 0024).
 *
 * A tabela de inclusões é carregada inteira: tem uma linha por "A inclui B", dezenas no máximo, e
 * resolver em memória (`reachOf`) é mais simples do que uma CTE recursiva que o Postgres e o
 * SQLite escreveriam igual mas o Prisma não monta.
 */
export async function loadInclusionEdges(): Promise<readonly InclusionEdge[]> {
  return prisma.workspaceInclusion.findMany({ select: { parentId: true, childId: true } });
}

export interface LibraryReach {
  /** A biblioteca e todas as que ela alcança pelas inclusões, ela primeiro. */
  readonly libraryIds: readonly string[];
  /** Por qual biblioteca incluída diretamente cada uma do alcance chega (sem a própria). */
  readonly entryPoints: ReadonlyMap<string, string>;
}

export async function loadLibraryReach(workspaceId: string): Promise<LibraryReach> {
  const edges = await loadInclusionEdges();
  return {
    libraryIds: reachOf(workspaceId, edges),
    entryPoints: entryPointsOf(workspaceId, edges),
  };
}

/** O `where` de publicação que aparece na biblioteca — com o alcance lido do banco. */
export async function publicationsVisibleInWhere(
  workspaceId: string,
): Promise<Record<string, unknown>> {
  return publicationsInReachWhere((await loadLibraryReach(workspaceId)).libraryIds);
}

export interface LibraryRefRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** As bibliotecas que esta inclui diretamente, e as outras do acervo (as que se pode incluir). */
export async function readInclusions(workspaceId: string): Promise<{
  readonly included: readonly LibraryRefRow[];
  readonly others: readonly LibraryRefRow[];
}> {
  const [included, others] = await Promise.all([
    prisma.workspaceInclusion.findMany({
      where: { parentId: workspaceId },
      select: { child: { select: { id: true, name: true, slug: true } } },
      orderBy: { child: { name: "asc" } },
    }),
    prisma.workspace.findMany({
      where: { id: { not: workspaceId } },
      select: { id: true, name: true, slug: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { included: included.map((row) => row.child), others };
}

/**
 * A biblioteca de onde um livro foi aberto, pelo slug da URL (`?biblioteca=`), **se o livro
 * aparece nela** (ADR 0024). `null` sem slug, com slug desconhecido ou quando o livro não aparece
 * ali — e quem chama cai na biblioteca de origem, que é o caminho de sempre.
 */
export async function libraryContextFor(
  publicationId: string,
  slug: string | null,
): Promise<LibraryRefRow | null> {
  if (slug === null || slug === "") return null;
  const library = await prisma.workspace.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!library) return null;

  const visible = await prisma.publication.count({
    where: { AND: [{ id: publicationId }, await publicationsVisibleInWhere(library.id)] },
  });
  return visible > 0 ? library : null;
}

/** O que a página do livro mostra sobre as bibliotecas dele (ADR 0024). `null` sem o livro. */
export async function readBookLibraries(publicationId: string): Promise<{
  readonly origin: LibraryRefRow;
  readonly sharedWith: readonly LibraryRefRow[];
  readonly candidates: readonly LibraryRefRow[];
  readonly pairTitle: string | null;
} | null> {
  const book = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: {
      workspaceId: true,
      workspace: { select: { id: true, name: true, slug: true } },
      shares: {
        select: { workspace: { select: { id: true, name: true, slug: true } } },
        orderBy: { workspace: { name: "asc" } },
      },
      resolvesPublication: { select: { title: true, workspaceId: true } },
      resolutionBooks: { select: { title: true, workspaceId: true }, take: 1 },
    },
  });
  if (!book) return null;

  const sharedWith = book.shares.map((share) => share.workspace);
  const taken = new Set([book.workspaceId, ...sharedWith.map((library) => library.id)]);
  const all = await prisma.workspace.findMany({
    select: { id: true, name: true, slug: true },
    orderBy: { name: "asc" },
  });
  // O par só conta com a mesma origem: é quando o vínculo vale e quando ele anda junto.
  const pair = [book.resolvesPublication, ...book.resolutionBooks].find(
    (candidate) => candidate !== null && candidate.workspaceId === book.workspaceId,
  );

  return {
    origin: book.workspace,
    sharedWith,
    candidates: all.filter((library) => !taken.has(library.id)),
    pairTitle: pair?.title ?? null,
  };
}

/** Para cada biblioteca que inclui outras, os nomes das que ela inclui diretamente, em ordem. */
export async function readIncludedNames(): Promise<ReadonlyMap<string, readonly string[]>> {
  const rows = await prisma.workspaceInclusion.findMany({
    select: { parentId: true, child: { select: { name: true } } },
    orderBy: { child: { name: "asc" } },
  });
  const names = new Map<string, string[]>();
  for (const row of rows) {
    const list = names.get(row.parentId);
    if (list) list.push(row.child.name);
    else names.set(row.parentId, [row.child.name]);
  }
  return names;
}
