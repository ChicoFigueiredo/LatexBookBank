import { notFound } from "next/navigation";

import { ocrStatusDto } from "@modules/ocr/application/ocr-dto";
import { getOcrStatus } from "@modules/ocr/application/recognize-publication";
import { ocrDeps } from "@modules/ocr/infrastructure/ocr-deps";
import { readResolution } from "@modules/publications/application/manage-resolution";
import { looksLikeResolutionTitle } from "@modules/publications/domain/resolution-link";
import { PrismaResolutionBooks } from "@modules/publications/infrastructure/prisma-resolution-books";
import { describeHumanReviewWait } from "@modules/publications/domain/human-review";
import { readBookOverview } from "@modules/publications/infrastructure/prisma-book-overview";
import {
  libraryContextFor,
  readBookLibraries,
} from "@modules/workspaces/infrastructure/prisma-library-reach";

import { BookOverviewScreen } from "./book-overview-screen";

/**
 * O overview de um livro (protótipo, 492–599).
 *
 * Esta rota abria o workbench direto. O editor mudou para `/publications/[id]/editor` e o lugar
 * onde se **escolhe o que fazer com o livro** passou a existir — que é o que o rail do protótipo
 * já dizia ao separar `Publicações` de `Editor do livro`.
 *
 * Server Component: o read model roda aqui e só DTO atravessa a fronteira.
 */

/** Dinâmica: contagem de questão e fila de captura mudam a cada edição. */
export const dynamic = "force-dynamic";

export default async function PublicationOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const { biblioteca } = await searchParams;

  const book = await readBookOverview(id);
  if (!book) notFound();

  // O bloco do livro de resoluções só aparece quando há o que dizer: uma ligação, uma sugestão, um
  // livro que o resolve, ou um título que parece de resolução (e então vale oferecer o vínculo).
  const view = await readResolution(new PrismaResolutionBooks(), id);
  const brief = (b: { id: string; title: string }) => ({ id: b.id, title: b.title });
  const resolution =
    view.resolves || view.suggestions.length > 0 || view.resolutionBooks.length > 0 || looksLikeResolutionTitle(book.title)
      ? {
          resolves: view.resolves ? brief(view.resolves) : null,
          suggestions: view.suggestions.map(brief),
          resolutionBooks: view.resolutionBooks.map(brief),
          candidates: view.candidates.map(brief),
        }
      : null;

  // O "Reconhecer texto (OCR)" só existe com PDF fonte para reconhecer.
  const ocr = book.source ? ocrStatusDto(await getOcrStatus(ocrDeps(), id)) : null;

  // `Date` fica no servidor: a tela recebe a frase da espera já pronta, que é o que a hidratação
  // precisa para concordar com o HTML.
  const { humanReviewReadyAt, ...rest } = book;
  const humanReviewWait = humanReviewReadyAt
    ? describeHumanReviewWait(humanReviewReadyAt, new Date())
    : null;

  // Aberto de outra biblioteca (`?biblioteca=<slug>`, ADR 0024): o caminho de volta e as tags do
  // editor são os dela — se o livro aparece lá; senão, os da origem, como sempre.
  const [libraries, contexto] = await Promise.all([
    readBookLibraries(id),
    libraryContextFor(id, typeof biblioteca === "string" ? biblioteca : null),
  ]);

  return (
    <BookOverviewScreen
      book={{ ...rest, humanReviewWait }}
      resolution={resolution}
      ocr={ocr}
      libraries={libraries}
      context={contexto}
    />
  );
}
