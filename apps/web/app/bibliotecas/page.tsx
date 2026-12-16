import { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";
import { readIncludedNames } from "@modules/workspaces/infrastructure/prisma-library-reach";
import { relativeTime } from "@/shared/format/relative-time";

import { LibrariesScreen } from "./libraries-screen";

/** Todas as bibliotecas do acervo. */
export const dynamic = "force-dynamic";

export default async function LibrariesPage() {
  const [libraries, includes] = await Promise.all([
    new PrismaLibraryRepository().listByActivity(),
    readIncludedNames(),
  ]);
  const agora = new Date();

  return (
    <LibrariesScreen
      libraries={libraries.map((library) => ({
        id: library.id,
        name: library.name,
        slug: library.slug,
        publicationCount: library.publicationCount,
        humanReviewReadyCount: library.humanReviewReadyCount,
        updatedLabel: relativeTime(library.lastActivityAt, agora),
        includes: includes.get(library.id) ?? [],
      }))}
    />
  );
}
