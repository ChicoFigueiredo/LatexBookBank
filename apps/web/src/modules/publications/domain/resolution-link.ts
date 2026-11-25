/**
 * A ligação entre o livro de resoluções e o livro que ele resolve (ADR 0013).
 *
 * A ligação é explícita: a pessoa a confirma uma vez e ela fica guardada. O que o sistema faz sozinho
 * é **sugerir** — pela série, pelo volume e pelo título — e a sugestão nunca grava. Um livro de
 * resoluções resolve um livro só (a coluna é uma); o livro resolvido pode ter vários.
 */

export interface ResolutionBookRef {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly series: string | null;
  readonly volume: string | null;
  /** O livro que este resolve, quando já foi ligado. */
  readonly resolvesPublicationId: string | null;
}

export type ResolutionLinkProblem = "self" | "cycle" | "other-library" | "unknown-book";

export class ResolutionLinkError extends Error {
  constructor(
    readonly problem: ResolutionLinkProblem,
    message: string,
  ) {
    super(message);
    this.name = "ResolutionLinkError";
  }
}

/**
 * Confere se `bookId` pode passar a resolver `resolvedId`.
 *
 * `books` é o conjunto do acervo que a cadeia atravessa: seguir de `resolvedId` para quem ele
 * resolve, e assim por diante, e recusar se a cadeia volta a `bookId` — A resolve B e B resolve A
 * não descreve livro nenhum.
 */
export function assertCanResolve(
  bookId: string,
  resolvedId: string,
  books: ReadonlyMap<string, ResolutionBookRef>,
): void {
  if (bookId === resolvedId) {
    throw new ResolutionLinkError("self", "Um livro não pode resolver a si mesmo.");
  }

  const book = books.get(bookId);
  const resolved = books.get(resolvedId);
  if (!book || !resolved) {
    throw new ResolutionLinkError("unknown-book", "O livro não existe.");
  }
  if (book.workspaceId !== resolved.workspaceId) {
    throw new ResolutionLinkError("other-library", "Os dois livros precisam ser da mesma biblioteca.");
  }

  const visited = new Set<string>();
  let cursor: string | null = resolvedId;
  while (cursor !== null && !visited.has(cursor)) {
    if (cursor === bookId) {
      throw new ResolutionLinkError(
        "cycle",
        "Essa ligação formaria um ciclo: o livro escolhido já é resolvido por este.",
      );
    }
    visited.add(cursor);
    cursor = books.get(cursor)?.resolvesPublicationId ?? null;
  }
}

/* ─────────────────────────────── sugestão ─────────────────────────────── */

const RESOLUTION_SUFFIX = /\s*[-–—]\s*resolu[cç][aã]o\s*$/i;

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** O título sem o sufixo " - Resolução" que o Calibre põe nos livros de resolução. */
export function titleWithoutResolutionSuffix(title: string): string {
  return fold(title.normalize("NFC").replace(RESOLUTION_SUFFIX, ""));
}

export function looksLikeResolutionTitle(title: string): boolean {
  return RESOLUTION_SUFFIX.test(title.normalize("NFC"));
}

const sameText = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && fold(a) !== "" && fold(a) === fold(b);

/**
 * Os livros que este provavelmente resolve, do mais para o menos provável.
 *
 * Entra quem tem a mesma série **e** o mesmo volume, ou o mesmo título sem o sufixo — o segundo
 * existe porque o Vol. 10 original veio do Calibre com `volume` nulo. Quem tem os dois sinais vem
 * primeiro. Saem o próprio livro, os de outra biblioteca e os que já são livros de resoluções.
 */
export function suggestResolvedBooks(
  book: ResolutionBookRef,
  candidates: readonly ResolutionBookRef[],
): readonly ResolutionBookRef[] {
  const wanted = titleWithoutResolutionSuffix(book.title);

  return candidates
    .filter(
      (c) =>
        c.id !== book.id &&
        c.workspaceId === book.workspaceId &&
        c.resolvesPublicationId === null &&
        !looksLikeResolutionTitle(c.title),
    )
    .flatMap((c) => {
      const bySeriesVolume = sameText(book.series, c.series) && sameText(book.volume, c.volume);
      const byTitle = titleWithoutResolutionSuffix(c.title) === wanted && wanted !== "";
      if (!bySeriesVolume && !byTitle) return [];
      return [{ c, score: (bySeriesVolume ? 1 : 0) + (byTitle ? 2 : 0) }];
    })
    .sort((a, b) => b.score - a.score || a.c.title.localeCompare(b.c.title, "pt-BR"))
    .map((entry) => entry.c);
}
