import { wouldCloseLoop, type InclusionEdge } from "@modules/workspaces/domain/library-reach";
import { LibraryNotFoundError } from "@modules/workspaces/domain/library";
import {
  InclusionLoopError,
  NotSharedWithError,
  OriginLegacyCollisionError,
  SharedBookNotFoundError,
  ShareWithOriginError,
} from "@modules/workspaces/domain/sharing";
import { asStorageKey, type StorageProvider } from "@/shared/ports";

/**
 * Compartilhar livros, incluir bibliotecas e trocar a biblioteca de origem (ADR 0024).
 *
 * **O par anda junto.** Livro e resolucionário têm a mesma origem (ADR 0013), e o vínculo só vale
 * assim. Compartilhar, deixar de compartilhar ou trocar a origem de um deles leva o par junto
 * quando `withPair` vem — e a tela o manda marcado. Sem ele, trocar a origem de só um dos dois
 * quebraria o vínculo; por isso a troca de origem leva o par **sempre**.
 */

export interface SharedBook {
  readonly id: string;
  readonly title: string;
  /** A biblioteca de origem. */
  readonly workspaceId: string;
  readonly legacyId: number | null;
  /** O livro que este resolve e os que o resolvem — o par do ADR 0013. */
  readonly pairIds: readonly string[];
  /** As bibliotecas com que é compartilhado. */
  readonly sharedWith: readonly string[];
}

/** Um arquivo que acompanha o livro quando a origem muda. */
export interface MovableAsset {
  readonly id: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly originalFilename: string | null;
}

export interface SharingRepository {
  findBook(id: string): Promise<SharedBook | null>;
  libraryName(id: string): Promise<string | null>;
  share(publicationIds: readonly string[], workspaceId: string): Promise<void>;
  unshare(publicationIds: readonly string[], workspaceId: string): Promise<void>;
  inclusionEdges(): Promise<readonly InclusionEdge[]>;
  include(parentId: string, childId: string): Promise<void>;
  exclude(parentId: string, childId: string): Promise<void>;
  /** Algum livro da biblioteca já usa este id do legado? */
  legacyIdTaken(workspaceId: string, legacyId: number): Promise<boolean>;
  /** Os arquivos dos livros: fontes, recortes, figuras das questões, renders. */
  assetsOf(publicationIds: readonly string[]): Promise<readonly MovableAsset[]>;
  /**
   * Grava a troca numa transação: a origem dos livros, os arquivos com a chave nova, os scans,
   * renders e conversas com o agente; a biblioteca nova deixa de ser compartilhamento e a antiga
   * passa a ser.
   */
  commitOriginChange(input: {
    readonly publicationIds: readonly string[];
    readonly from: string;
    readonly to: string;
    readonly movedAssets: readonly { readonly id: string; readonly storageKey: string }[];
  }): Promise<void>;
  /** Alguma linha de arquivo ainda aponta para esta chave? */
  isKeyReferenced(storageKey: string): Promise<boolean>;
}

async function requireBook(repository: SharingRepository, id: string): Promise<SharedBook> {
  const book = await repository.findBook(id);
  if (!book) throw new SharedBookNotFoundError(id);
  return book;
}

async function requireLibrary(repository: SharingRepository, id: string): Promise<string> {
  const name = await repository.libraryName(id);
  if (name === null) throw new LibraryNotFoundError(id);
  return name;
}

/** O livro e, se pedido, o par — só os que têm a mesma origem, que é quando o vínculo vale. */
async function withPairOf(
  repository: SharingRepository,
  book: SharedBook,
  withPair: boolean,
): Promise<SharedBook[]> {
  const books = [book];
  if (!withPair) return books;
  for (const id of book.pairIds) {
    const pair = await repository.findBook(id);
    if (pair && pair.workspaceId === book.workspaceId) books.push(pair);
  }
  return books;
}

export async function sharePublication(
  repository: SharingRepository,
  input: { readonly publicationId: string; readonly workspaceId: string; readonly withPair: boolean },
): Promise<{ readonly sharedIds: readonly string[] }> {
  const book = await requireBook(repository, input.publicationId);
  await requireLibrary(repository, input.workspaceId);
  if (book.workspaceId === input.workspaceId) throw new ShareWithOriginError(book.title);

  const books = await withPairOf(repository, book, input.withPair);
  const ids = books.map((b) => b.id);
  await repository.share(ids, input.workspaceId);
  return { sharedIds: ids };
}

export async function unsharePublication(
  repository: SharingRepository,
  input: { readonly publicationId: string; readonly workspaceId: string; readonly withPair: boolean },
): Promise<{ readonly unsharedIds: readonly string[] }> {
  const book = await requireBook(repository, input.publicationId);
  const books = await withPairOf(repository, book, input.withPair);
  const ids = books.filter((b) => b.sharedWith.includes(input.workspaceId)).map((b) => b.id);
  await repository.unshare(ids, input.workspaceId);
  return { unsharedIds: ids };
}

export async function includeLibrary(
  repository: SharingRepository,
  input: { readonly parentId: string; readonly childId: string },
): Promise<void> {
  const parentName = await requireLibrary(repository, input.parentId);
  const childName = await requireLibrary(repository, input.childId);

  if (wouldCloseLoop(input.parentId, input.childId, await repository.inclusionEdges())) {
    throw new InclusionLoopError(parentName, childName);
  }
  await repository.include(input.parentId, input.childId);
}

export async function excludeLibrary(
  repository: SharingRepository,
  input: { readonly parentId: string; readonly childId: string },
): Promise<void> {
  await repository.exclude(input.parentId, input.childId);
}

/**
 * Trocar a biblioteca de origem de um livro — e do par — para uma com que ele é compartilhado.
 *
 * A antiga passa a vê-lo como compartilhado: ninguém perde o livro de vista por trocar quem guarda.
 *
 * **A ordem é a do `deleteLibrary`, ao contrário.** Os arquivos são **copiados** para a pasta da
 * biblioteca nova antes de o banco mudar; se a cópia falhar no meio, o banco ainda aponta para os
 * originais, intactos, e o que sobra são cópias órfãs. Só depois do banco gravado as chaves antigas
 * que ninguém mais referencia são apagadas, e esse passo é best-effort.
 */
export async function changeOrigin(
  repository: SharingRepository,
  storage: StorageProvider,
  input: { readonly publicationId: string; readonly workspaceId: string },
): Promise<{ readonly movedIds: readonly string[]; readonly movedAssets: number }> {
  const book = await requireBook(repository, input.publicationId);
  await requireLibrary(repository, input.workspaceId);
  if (book.workspaceId === input.workspaceId) return { movedIds: [], movedAssets: 0 };
  if (!book.sharedWith.includes(input.workspaceId)) throw new NotSharedWithError(book.title);

  const books = await withPairOf(repository, book, true);
  for (const b of books) {
    if (b.legacyId !== null && (await repository.legacyIdTaken(input.workspaceId, b.legacyId))) {
      throw new OriginLegacyCollisionError(b.title);
    }
  }
  const ids = books.map((b) => b.id);

  const assets = await repository.assetsOf(ids);
  const copied = new Map<string, string>();
  const moved: { id: string; storageKey: string }[] = [];
  for (const asset of assets) {
    let key = copied.get(asset.storageKey);
    if (key === undefined) {
      const content = await storage.get(asStorageKey(asset.storageKey));
      const stored = await storage.put({
        workspaceId: input.workspaceId,
        content: content.content,
        mimeType: asset.mimeType,
        ...(asset.originalFilename ? { originalFilename: asset.originalFilename } : {}),
      });
      key = String(stored.storageKey);
      copied.set(asset.storageKey, key);
    }
    moved.push({ id: asset.id, storageKey: key });
  }

  await repository.commitOriginChange({
    publicationIds: ids,
    from: book.workspaceId,
    to: input.workspaceId,
    movedAssets: moved,
  });

  for (const oldKey of copied.keys()) {
    if (await repository.isKeyReferenced(oldKey)) continue;
    await storage.delete(asStorageKey(oldKey)).catch(() => undefined);
  }

  return { movedIds: ids, movedAssets: moved.length };
}
