import {
  assertCanResolve,
  suggestResolvedBooks,
  type ResolutionBookRef,
} from "@modules/publications/domain/resolution-link";

/**
 * Ligar e desligar o livro de resoluções do livro que ele resolve (ADR 0013).
 *
 * `suggest` só lê: a sugestão nunca grava sozinha, e quem confirma é a pessoa, com `link`.
 */

export interface ResolutionBooks {
  /** Todos os livros da biblioteca do livro dado, com o que cada um resolve. */
  listLibraryOf(publicationId: string): Promise<readonly ResolutionBookRef[]>;
  setResolves(publicationId: string, resolvedId: string | null): Promise<void>;
}

export interface ResolutionView {
  /** O livro que este resolve, se a ligação existe. */
  readonly resolves: ResolutionBookRef | null;
  /** Candidatos para ligar, só enquanto não há ligação. */
  readonly suggestions: readonly ResolutionBookRef[];
  /** Os livros de resoluções que apontam para este. */
  readonly resolutionBooks: readonly ResolutionBookRef[];
  /** Os livros que a pessoa pode escolher à mão ao ligar ou trocar: os que não formariam ciclo. */
  readonly candidates: readonly ResolutionBookRef[];
}

export class ResolutionBookNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Publicação ${id} não existe.`);
    this.name = "ResolutionBookNotFoundError";
  }
}

export async function readResolution(
  books: ResolutionBooks,
  publicationId: string,
): Promise<ResolutionView> {
  const all = await books.listLibraryOf(publicationId);
  const book = all.find((b) => b.id === publicationId);
  if (!book) throw new ResolutionBookNotFoundError(publicationId);

  const byId = new Map(all.map((b) => [b.id, b]));
  const resolves = book.resolvesPublicationId
    ? (all.find((b) => b.id === book.resolvesPublicationId) ?? null)
    : null;

  return {
    resolves,
    suggestions: resolves ? [] : suggestResolvedBooks(book, all),
    resolutionBooks: all
      .filter((b) => b.resolvesPublicationId === publicationId)
      .sort((a, b) => a.title.localeCompare(b.title, "pt-BR")),
    candidates: all.filter((b) => {
      try {
        assertCanResolve(publicationId, b.id, byId);
        return true;
      } catch {
        return false;
      }
    }),
  };
}

/** Liga (ou troca) o livro que `publicationId` resolve. Recusa a si, ciclo e outra biblioteca. */
export async function linkResolution(
  books: ResolutionBooks,
  publicationId: string,
  resolvedId: string,
): Promise<void> {
  const all = await books.listLibraryOf(publicationId);
  if (!all.some((b) => b.id === publicationId)) throw new ResolutionBookNotFoundError(publicationId);

  assertCanResolve(publicationId, resolvedId, new Map(all.map((b) => [b.id, b])));
  await books.setResolves(publicationId, resolvedId);
}

export async function unlinkResolution(books: ResolutionBooks, publicationId: string): Promise<void> {
  const all = await books.listLibraryOf(publicationId);
  if (!all.some((b) => b.id === publicationId)) throw new ResolutionBookNotFoundError(publicationId);

  await books.setResolves(publicationId, null);
}
