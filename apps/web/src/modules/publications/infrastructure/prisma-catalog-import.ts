import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { storage } from "@infrastructure/composition";
import { storeAsset } from "@modules/assets/application/store-asset";
import { createAsset } from "@modules/assets/infrastructure/prisma-asset-writer";
import type {
  AttachSourceInput,
  AttachSourceResult,
  PublicationSourceWriter,
} from "@modules/publications/application/attach-from-catalog";
import type { CatalogAssetWriter } from "@modules/publications/application/catalog-source";
import type { PublicationOriginWriter } from "@modules/publications/application/import-from-catalog";
import { PrismaPublicationRepository } from "@modules/publications/infrastructure/prisma-publication-repository";
import type { ExistingPublication } from "@modules/publications/domain/catalog-import";

/**
 * Os dois lados de escrita da importação de catálogo, e a leitura que a duplicata precisa.
 *
 * Nada aqui decide regra: o domínio já escolheu o que copiar e o caso de uso já sabe se é
 * duplicata. O que estes adaptadores fazem é gravar o que foi decidido.
 */

/** Copia o arquivo do catálogo para o storage gerenciado e registra o `Asset`. */
export class PrismaCatalogAssetWriter implements CatalogAssetWriter {
  async store(
    input: Parameters<CatalogAssetWriter["store"]>[0],
  ): Promise<{ readonly id: string }> {
    const stored = await storeAsset(
      {
        workspaceId: input.workspaceId,
        filename: input.filename,
        mimeType: input.mimeType,
        content: input.content,
        kind: input.kind,
      },
      storage(),
    );

    return createAsset({
      ...stored,
      workspaceId: input.workspaceId,
      ...(input.publicationId ? { publicationId: input.publicationId } : {}),
    });
  }
}

/**
 * Desfaz uma importação que falhou no meio: apaga a publicação, seus assets e, do storage, só o que
 * ficou sem dono (a mesma regra da exclusão de livro — o arquivo é endereçado pelo hash e pode ser
 * de outro livro). Best-effort no disco, como em `deletePublication`.
 */
export async function discardImportedPublication(publicationId: string): Promise<void> {
  const orphaned = await new PrismaPublicationRepository().delete(publicationId);
  const disk = storage();
  await Promise.all((orphaned ?? []).map((key) => disk.delete(key).catch(() => undefined)));
}

/** Liga capa, fonte e a origem do catálogo à publicação. */
export class PrismaPublicationOriginWriter implements PublicationOriginWriter {
  async attachOrigin(
    publicationId: string,
    input: Parameters<PublicationOriginWriter["attachOrigin"]>[1],
  ): Promise<void> {
    await prisma.publication.update({
      where: { id: publicationId },
      data: {
        coverAssetId: input.coverAssetId,
        sourcePdfAssetId: input.sourcePdfAssetId,
        metadataJson: input.metadataJson,
        importedAt: input.importedAt,
      },
    });
  }
}

/**
 * Aponta o PDF fonte de um livro que **já existe** — o lado de escrita do "anexar" (D44).
 *
 * Três coisas numa transação só, e cada uma consertando um jeito conhecido de perder o arquivo:
 *
 * 1. **Adoção do órfão.** Até a #254, `createAsset` deduplicava só por `storageKey`, e anexar um
 *    PDF que já tinha sido subido antes devolvia a **linha que já existia**. No banco de dev há
 *    exatamente essa linha — um `SOURCE_PDF` de "Curso de Analise Vol. 1" com `publicationId`
 *    nulo, resíduo da tentativa que a D44 cita como evidência. Sem este `updateMany`, anexar
 *    apontaria a fonte para um asset que continua sem dono, que é metade do defeito original.
 *    Hoje a linha devolvida já é do livro; a adoção fica para o órfão que veio de antes.
 *    O filtro `publicationId: null` é o que impede o outro extremo: roubar o arquivo de outro
 *    livro que legitimamente o tem.
 * 2. **A troca condicionada ao que se leu.** `where: { sourcePdfAssetId: <o que estava lá> }` é a
 *    mesma peça do `PrismaAssetWriter` da ingestão, generalizada de "só se estiver nulo" para "só
 *    se ainda for aquele". Quem perde a corrida volta com `count: 0` e ouve a pergunta de novo,
 *    em vez de sobrescrever uma decisão que outro acabou de tomar.
 * 3. **A capa que não apaga.** `coverAssetId` só entra quando há um; `null` aqui significa "não
 *    mexa", e nunca "apague a que está lá".
 *
 * O PDF anterior **continua** sendo `Asset` do livro: nada é apagado, porque os recortes já feitos
 * apontam para ele (D44.5).
 */
export class PrismaPublicationSourceWriter implements PublicationSourceWriter {
  async attachSource(input: AttachSourceInput): Promise<AttachSourceResult> {
    return prisma.$transaction(async (tx) => {
      await tx.asset.updateMany({
        where: { id: input.sourcePdfAssetId, publicationId: null },
        data: { publicationId: input.publicationId },
      });

      const asset = await tx.asset.findUnique({
        where: { id: input.sourcePdfAssetId },
        select: { publicationId: true },
      });

      const escrita = await tx.publication.updateMany({
        where: { id: input.publicationId, sourcePdfAssetId: input.expectedSourcePdfAssetId },
        data: {
          sourcePdfAssetId: input.sourcePdfAssetId,
          ...(input.coverAssetId === null ? {} : { coverAssetId: input.coverAssetId }),
        },
      });

      return {
        attached: escrita.count > 0,
        ownedByBook: asset?.publicationId === input.publicationId,
      };
    });
  }
}

/**
 * As publicações da biblioteca, como a checagem de duplicata as vê.
 *
 * O `externalId` sai de `metadataJson` — é onde a origem do catálogo fica guardada. Ler o JSON
 * aqui, e não no domínio, é o que mantém o formato de serialização como assunto da infraestrutura:
 * o domínio recebe `externalId: string | null` e não sabe de onde veio.
 */
export async function existingPublicationsOf(
  libraryId: string,
): Promise<readonly ExistingPublication[]> {
  const rows = await prisma.publication.findMany({
    where: { workspaceId: libraryId },
    select: {
      id: true,
      title: true,
      isbn: true,
      metadataJson: true,
      authors: { orderBy: { position: "asc" }, select: { author: { select: { name: true } } } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    isbn: row.isbn,
    authors: row.authors.map((link) => link.author.name),
    externalId: externalIdOf(row.metadataJson),
  }));
}

/** JSON corrompido vira `null`: um metadado ilegível não pode derrubar a tela do catálogo. */
function externalIdOf(metadataJson: string | null): string | null {
  if (metadataJson === null) return null;

  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (typeof parsed !== "object" || parsed === null) return null;

    const value = (parsed as Record<string, unknown>)["externalId"];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}
