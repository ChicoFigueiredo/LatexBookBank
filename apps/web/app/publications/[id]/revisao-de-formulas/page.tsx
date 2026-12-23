import { notFound } from "next/navigation";

import { readBookOverview } from "@modules/publications/infrastructure/prisma-book-overview";

import { ReviewScreen } from "./review-screen";

/** A Revisão de fórmulas por capítulo (ADR 0027): `?capitulo=N`. Os dados vêm pela API. */
export const dynamic = "force-dynamic";

export default async function FormulaReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const book = await readBookOverview(id);
  if (!book) notFound();
  const wanted = Number((await searchParams)["capitulo"]);

  return <ReviewScreen publicationId={id} title={book.title} chapter={Number.isInteger(wanted) ? wanted : null} />;
}
