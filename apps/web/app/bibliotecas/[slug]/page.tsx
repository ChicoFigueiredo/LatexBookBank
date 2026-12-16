import { notFound } from "next/navigation";

import { describeHumanReviewWait } from "@modules/publications/domain/human-review";
import { readLibraryShelf } from "@modules/publications/infrastructure/prisma-library-shelf";
import { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";
import { readInclusions } from "@modules/workspaces/infrastructure/prisma-library-reach";
import { relativeTime } from "@/shared/format/relative-time";

import { LibraryScreen } from "./library-screen";

/** Uma biblioteca e os livros dentro dela. */
export const dynamic = "force-dynamic";

export default async function LibraryPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  // `?adicionar=1` chega do diálogo de criação: a biblioteca abre já perguntando de onde vem o
  // primeiro livro, em vez de exigir um segundo clique no mesmo passo do raciocínio.
  const addOnMount = (await searchParams)["adicionar"] === "1";

  const library = await new PrismaLibraryRepository().findBySlug(slug);
  if (!library) notFound();

  const [shelf, inclusions] = await Promise.all([
    readLibraryShelf(library.id),
    readInclusions(library.id),
  ]);

  // Um relógio só para a página: formatar no cliente faz servidor e hidratação discordarem na
  // virada do minuto, e hidratação abortada deixa a tela sem reagir a clique.
  const agora = new Date();

  return (
    <LibraryScreen
      addOnMount={addOnMount}
      library={{
        id: library.id,
        name: library.name,
        slug: library.slug,
        description: library.description,
      }}
      books={shelf.books.map(({ humanReviewReadyAt, updatedAt, ...book }) => ({
        ...book,
        // `Date` não atravessa a fronteira servidor/cliente: o texto da espera sai pronto daqui.
        humanReviewWait: humanReviewReadyAt ? describeHumanReviewWait(humanReviewReadyAt, agora) : null,
        updatedLabel: relativeTime(updatedAt, agora),
      }))}
      questionTotal={shelf.questionTotal}
      included={inclusions.included}
      otherLibraries={inclusions.others}
      lastActivityLabel={shelf.lastActivity ? relativeTime(shelf.lastActivity, agora) : null}
    />
  );
}
