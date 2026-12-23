import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { isAnchorRole, planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import { recordOwnedAsset } from "@modules/assets/infrastructure/prisma-owned-assets";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import type { RuntimeAsset } from "@modules/portability/application/export-workspace";
import type { ImportReport } from "@modules/portability/application/import-archive";
import type { ImportPlan } from "@modules/portability/application/import-workspace";
import type { ArchiveAsset } from "@modules/portability/domain/portable-archive";
import { translateSnapshotIds } from "@modules/portability/domain/snapshot-ids";
import type { PortableBookRef, PortableLibraryRef } from "@modules/portability/domain/portable-schema";
import { LibraryNotFoundError } from "@modules/workspaces/domain/library";
import { wouldCloseLoop } from "@modules/workspaces/domain/library-reach";
import type { StorageProvider } from "@/shared/ports";

/**
 * Grava um workspace importado — **numa transação, e nunca por cima**.
 *
 * Colisão não é resolvida aqui: quem chama já recebeu a lista no `ImportPlan` e decidiu. Este
 * arquivo grava o que foi decidido. Um sink que decidisse sozinho transformaria "trazer um acervo"
 * em "sobrescrever o meu".
 *
 * Os assets são regravados no `StorageProvider` de **destino**, e as chaves são novas. É o que o
 * endereçamento por `sha256` compra: o arquivo não sabe onde os bytes vão morar, e o destino não
 * precisa saber de onde vieram. As linhas de `Asset` nascem pelo repositório de assets
 * (`recordOwnedAsset`), uma por dono, com o nome, o tipo e o MIME de origem — é o nome que o
 * `\includegraphics` do enunciado cita.
 *
 * Ver spec §7 · issue #117 · #268.
 */

const date = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));

/**
 * `target` é a biblioteca onde entra o `.lbb` de livro (ADR 0024): os livros nascem nela, as tags
 * se juntam às dela pelo nome, e nenhuma biblioteca nova é criada. `null` é o caminho de sempre —
 * o `.lbb` de biblioteca vira biblioteca nova, e as referências dele são refeitas no destino.
 */
export async function writeImportedWorkspace(
  plan: ImportPlan,
  assets: readonly ArchiveAsset[],
  storage: StorageProvider,
  target: string | null = null,
): Promise<ImportReport> {
  const bySha = new Map(assets.map((asset) => [asset.sha256, asset]));
  const missingAssets = new Set<string>();

  return prisma.$transaction(async (client) => {
    if (target !== null) {
      const exists = await client.workspace.findUnique({ where: { id: target }, select: { id: true } });
      if (!exists) throw new LibraryNotFoundError(target);
    }

    // `legacyId` é `@unique`: é a identidade da biblioteca de origem, e se ela já está neste banco
    // (restaurar com a original ainda aqui), a cópia entra sem ele — duas bibliotecas não podem
    // ser "a" biblioteca 42 do legado, e a que já estava continua sendo.
    const legacyId =
      plan.workspace.legacyId !== null &&
      (await client.workspace.findUnique({ where: { legacyId: plan.workspace.legacyId }, select: { id: true } })) ===
        null
        ? plan.workspace.legacyId
        : null;

    const workspace = target !== null ? { id: target } : await client.workspace.create({
      // Slug é `@unique`: dois imports do mesmo arquivo precisam de nomes distintos, e sufixar
      // com o instante é mais honesto que falhar — quem importou duas vezes quer as duas.
      data: {
        name: plan.workspace.name,
        slug: `${plan.workspace.slug}-${Date.now()}`,
        description: plan.workspace.description,
        legacyId,
        legacySourcePath: plan.workspace.legacySourcePath,
      },
      select: { id: true },
    });

    /** Id do plano → id deste banco, para tudo o que avaliações e revisões citam. */
    const idOf = new Map<string, string>();

    const tagIdByName = new Map<string, string>();
    for (const tag of plan.workspace.tags) {
      // Na biblioteca que já existe, a tag de mesmo nome é a mesma tag: o livro se junta a ela.
      const created = await client.tag.upsert({
        where: { workspaceId_name: { workspaceId: workspace.id, name: tag.name } },
        create: { workspaceId: workspace.id, name: tag.name, kind: tag.kind },
        update: {},
        select: { id: true },
      });
      tagIdByName.set(tag.name, created.id);
    }

    let nodes = 0;
    let questions = 0;
    let options = 0;
    let storedAssets = 0;

    /** Os bytes vão ao storage uma vez por hash, sejam quantos forem os donos. */
    const stored = new Map<string, Awaited<ReturnType<StorageProvider["put"]>>>();
    const record = async (
      asset: RuntimeAsset,
      owner: { readonly publicationId: string; readonly questionId: string | null },
    ): Promise<string | null> => {
      const content = bySha.get(asset.sha256);
      if (content === undefined) {
        // Referência sem bytes: some do banco e entra no relatório — uma linha de `Asset` sem
        // conteúdo seria pior, porque a tela tentaria abri-la.
        missingAssets.add(asset.sha256);
        return null;
      }
      let put = stored.get(asset.sha256);
      if (put === undefined) {
        put = await storage.put({
          workspaceId: workspace.id,
          content: content.bytes,
          mimeType: asset.mimeType,
          ...(asset.originalFilename ? { originalFilename: asset.originalFilename } : {}),
        });
        stored.set(asset.sha256, put);
      }
      const created = await recordOwnedAsset(client, {
        workspaceId: workspace.id,
        publicationId: owner.publicationId,
        questionId: owner.questionId,
        kind: asset.kind,
        storageKey: put.storageKey,
        sha256: put.sha256,
        sizeBytes: put.sizeBytes,
        mimeType: asset.mimeType,
        originalFilename: asset.originalFilename,
        width: asset.width,
        height: asset.height,
        metadataJson: asset.metadataJson,
      });
      storedAssets += 1;
      return created.id;
    };

    for (const publication of plan.workspace.publications) {
      const createdPublication = await client.publication.create({
        data: {
          workspaceId: workspace.id,
          title: publication.title,
          subtitle: publication.subtitle,
          publisher: publication.publisher,
          nickname: publication.nickname,
          isbn: publication.isbn,
          otherIdentifier: publication.otherIdentifier,
          edition: publication.edition,
          editionYear: publication.editionYear,
          decimalSeparator: publication.decimalSeparator ?? ",",
          thousandsSeparator: publication.thousandsSeparator ?? ".",
          publicationDate: date(publication.publicationDate),
          language: publication.language,
          series: publication.series,
          volume: publication.volume,
          notes: publication.notes,
          captureProfileId: publication.captureProfileId,
          // Na biblioteca que já existe, o id do legado pode já ser de outro livro dela (a cópia
          // aceita na colisão): o livro entra sem ele, e o que já estava continua sendo aquele.
          legacyId:
            target !== null &&
            publication.legacyId !== null &&
            (await client.publication.count({
              where: { workspaceId: workspace.id, legacyId: publication.legacyId },
            })) > 0
              ? null
              : publication.legacyId,
          legacyUuid: publication.legacyUuid,
          legacyUpdatedAt: date(publication.legacyUpdatedAt),
          metadataJson: publication.metadataJson,
          importedAt: new Date(),
        },
        select: { id: true },
      });
      idOf.set(publication.id, createdPublication.id);

      /**
       * Os autores renascem **por nome**, e não por id.
       *
       * `Author` é compartilhado por todo o acervo e tem `name` único: o id do banco de origem não
       * significa nada aqui, e trazê-lo colidiria com um autor homônimo já existente. `upsert` por
       * nome é o que faz "Gelson Iezzi" importado de dois arquivos diferentes continuar sendo uma
       * pessoa só — que é a razão de a tabela existir separada.
       *
       * A ordem é preservada em `position`: quem assina primeiro assina primeiro, e a estante
       * mostra "Iezzi e outros" a partir dela.
       */
      for (const [posicao, nome] of publication.authors.entries()) {
        const autor = await client.author.upsert({
          where: { name: nome },
          create: { name: nome },
          update: {},
          select: { id: true },
        });

        await client.publicationAuthor.create({
          data: { publicationId: createdPublication.id, authorId: autor.id, position: posicao },
        });
      }

      // O endereço de cada arquivo **neste livro**: a capa, o PDF fonte e as âncoras citam um hash,
      // e o hash vira a linha criada aqui — do livro ou de uma questão dele.
      const assetIdBySha = new Map<string, string>();
      for (const asset of publication.assets) {
        const id = await record(asset, { publicationId: createdPublication.id, questionId: null });
        if (id !== null && !assetIdBySha.has(asset.sha256)) assetIdBySha.set(asset.sha256, id);
      }

      // Três passadas: os nós nascem sem pai e sem âncora, o `parentId` é ligado depois, e as
      // âncoras por último — o recorte de uma âncora pode ser a figura de uma questão que vem
      // depois dela no arquivo.
      const nodeIdByRef = new Map<string, string>();

      for (const node of publication.nodes) {
        const question = node.question;

        const created = await insertNode(client, {
          columns: {
            publicationId: createdPublication.id,
            kind: node.kind,
            title: node.title,
            slug: node.slug,
            sortKey: node.sortKey,
            numberingStyle: node.numberingStyle,
            originalLabel: node.originalLabel,
            legacyId: node.legacyId,
            bodyLatex: node.bodyLatex,
            deletedAt: date(node.deletedAt),
          },
          question:
            question === null
              ? null
              : {
                  columns: {
                    type: question.type,
                    nickname: question.nickname,
                    statementLatex: question.statementLatex,
                    solutionLatex: question.solutionLatex,
                    answerLatex: question.answerLatex,
                    complementLatex: question.complementLatex,
                    originalLatex: question.originalLatex,
                    instructionsLatex: question.instructionsLatex,
                    shuffleSubquestions: question.shuffleSubquestions,
                    boundToParent: question.boundToParent,
                    difficulty: question.difficulty,
                    year: question.year,
                    board: question.board,
                    institution: question.institution,
                    role: question.role,
                    roleLevel: question.roleLevel,
                    publisher: question.publisher,
                    videoUrl: question.videoUrl,
                    status: question.status,
                    validationStatus: question.validationStatus,
                    legacyId: question.legacyId,
                  },
                  options: question.options.map((option) => ({
                    sortKey: option.sortKey,
                    statementLatex: option.statementLatex,
                    solutionLatex: option.solutionLatex,
                    originalLatex: option.originalLatex,
                    isCorrect: option.isCorrect,
                    weight: option.weight,
                    legacyId: option.legacyId,
                    legacyMarcacao: option.legacyMarcacao,
                  })),
                  tagIds: question.tags.flatMap((name) => tagIdByName.get(name) ?? []),
                },
        });

        if (question !== null && created.questionId !== null) {
          const questionId = created.questionId;
          questions += 1;
          idOf.set(question.id, questionId);
          question.options.forEach((option, index) => {
            const optionId = created.optionIds[index];
            if (optionId !== undefined) idOf.set(option.id, optionId);
          });
          options += created.optionIds.length;

          if (question.errataNotes?.length) {
            await client.errataNote.createMany({
              data: question.errataNotes.map((note) => ({ ...note, questionId })),
            });
          }

          // A figura da questão é da questão, e o livro é o contexto: `publicationId` junto.
          for (const asset of question.assets) {
            const id = await record(asset, { publicationId: createdPublication.id, questionId });
            if (id !== null && !assetIdBySha.has(asset.sha256)) assetIdBySha.set(asset.sha256, id);
          }
        }

        nodeIdByRef.set(node.id, created.nodeId);
        idOf.set(node.id, created.nodeId);
        nodes += 1;
      }

      const pointer = (sha256: string | null): string | null => {
        if (sha256 === null) return null;
        const id = assetIdBySha.get(sha256);
        if (id === undefined) missingAssets.add(sha256);
        return id ?? null;
      };

      const coverAssetId = pointer(publication.coverAssetSha256);
      const sourcePdfAssetId = pointer(publication.sourcePdfAssetSha256);
      if (coverAssetId !== null || sourcePdfAssetId !== null) {
        await client.publication.update({
          where: { id: createdPublication.id },
          data: { coverAssetId, sourcePdfAssetId },
        });
      }

      for (const node of publication.nodes) {
        if (node.parentId === null) continue;

        const id = nodeIdByRef.get(node.id);
        const parentId = nodeIdByRef.get(node.parentId);
        if (id === undefined || parentId === undefined) continue;

        await client.documentNode.update({ where: { id }, data: { parentId } });
      }

      // As âncoras renascem em ordem, e a lista passa pelo mesmo escritor da aprovação e do
      // editor: é ele que põe a principal na coluna antiga do nó e da questão.
      for (const node of publication.nodes) {
        const nodeId = nodeIdByRef.get(node.id);
        if (nodeId === undefined) continue;

        const links: NodeAnchorLink[] = [];
        for (const anchor of node.anchors) {
          const sourceAssetId = pointer(anchor.sha256);
          if (sourceAssetId === null) continue;
          const createdAnchor = await client.sourceAnchor.create({
            data: {
              publicationId: createdPublication.id,
              sourceAssetId,
              cropAssetId: pointer(anchor.cropSha256),
              pageNumber: anchor.pageNumber,
              xNormalized: anchor.box.x,
              yNormalized: anchor.box.y,
              widthNormalized: anchor.box.width,
              heightNormalized: anchor.box.height,
              rotation: anchor.rotation,
              sourceText: anchor.sourceText,
              extractionMethod: anchor.extractionMethod,
              extractionModel: anchor.extractionModel,
              metadataJson: anchor.metadataJson,
            },
            select: { id: true },
          });
          // Papel que este banco não conhece (um arquivo escrito à mão) entra como continuação,
          // como na aprovação do scan: a âncora não se perde, e não disputa a principal.
          links.push({
            sourceAnchorId: createdAnchor.id,
            role: isAnchorRole(anchor.role) ? anchor.role : "CONTINUATION",
          });
        }
        if (links.length > 0) await writeNodeAnchors(client, nodeId, planNodeAnchors(links));
      }
    }

    // O livro de resoluções aponta para o livro que resolve, e só agora todos os livros existem. O
    // que não está no arquivo fica sem ligação: não há para onde apontar.
    for (const publication of plan.workspace.publications) {
      if (publication.resolvesPublicationId == null) continue;
      const id = idOf.get(publication.id);
      const resolvedId = idOf.get(publication.resolvesPublicationId);
      if (id === undefined || resolvedId === undefined) continue;
      await client.publication.update({ where: { id }, data: { resolvesPublicationId: resolvedId } });
    }

    for (const template of plan.workspace.templates) {
      await client.documentTemplate.create({ data: { workspaceId: workspace.id, ...template } });
    }

    // As avaliações e o gabarito de cada variante. Um item que cita questão fora do arquivo
    // não tem para onde apontar — o export já não o leva, e aqui é só a rede.
    for (const assessment of plan.workspace.assessments) {
      const createdAssessment = await client.assessment.create({
        data: {
          workspaceId: workspace.id,
          title: assessment.title,
          subtitle: assessment.subtitle,
          notes: assessment.notes,
        },
        select: { id: true },
      });

      for (const section of assessment.sections) {
        const createdSection = await client.assessmentSection.create({
          data: { assessmentId: createdAssessment.id, title: section.title, sortKey: section.sortKey },
          select: { id: true },
        });
        for (const item of section.items) {
          const questionId = idOf.get(item.questionId);
          if (questionId === undefined) continue;
          await client.assessmentItem.create({
            data: {
              sectionId: createdSection.id,
              questionId,
              sortKey: item.sortKey,
              points: item.points,
              pinnedLastOptionIdsJson: JSON.stringify(
                item.pinnedLastOptionIds.flatMap((id) => idOf.get(id) ?? []),
              ),
              subquestions: {
                create: item.subquestions.flatMap((entry) => {
                  const subquestionId = idOf.get(entry.questionId);
                  return subquestionId === undefined
                    ? []
                    : [{ subquestionId, included: entry.included, points: entry.points }];
                }),
              },
            },
          });
        }
      }

      for (const variant of assessment.variants) {
        const createdVariant = await client.assessmentVariant.create({
          data: {
            assessmentId: createdAssessment.id,
            label: variant.label,
            seed: variant.seed,
            shuffleQuestions: variant.shuffleQuestions,
            shuffleOptions: variant.shuffleOptions,
            shuffleSubquestions: variant.shuffleSubquestions,
            createdAt: new Date(variant.createdAt),
          },
          select: { id: true },
        });
        for (const entry of variant.questions) {
          const questionId = idOf.get(entry.questionId);
          if (questionId === undefined) continue;
          await client.assessmentVariantQuestion.create({
            data: {
              variantId: createdVariant.id,
              questionId,
              position: entry.position,
              options: {
                create: entry.options.flatMap((option) => {
                  const optionId = idOf.get(option.optionId);
                  return optionId === undefined
                    ? []
                    : [{ optionId, displayedLabel: option.displayedLabel, position: option.position }];
                }),
              },
              subquestions: {
                create: entry.subquestions.flatMap((map) => {
                  const parentQuestionId = idOf.get(map.parentQuestionId);
                  const subquestionId = idOf.get(map.subquestionId);
                  return parentQuestionId === undefined || subquestionId === undefined
                    ? []
                    : [
                        {
                          parentQuestionId,
                          subquestionId,
                          displayedLabel: map.displayedLabel,
                          position: map.position,
                        },
                      ];
                }),
              },
            },
          });
        }
      }
    }

    // O histórico, com o snapshot apontando para as alternativas deste banco.
    for (const revision of plan.workspace.revisions) {
      const entityId = idOf.get(revision.entityId);
      if (entityId === undefined) continue;
      await client.revision.create({
        data: {
          entityType: revision.entityType,
          entityId,
          revisionNumber: revision.revisionNumber,
          origin: revision.origin,
          summary: revision.summary,
          snapshotJson: translateSnapshotIds(revision.snapshotJson, (id) => idOf.get(id)),
          createdAt: new Date(revision.createdAt),
        },
      });
    }

    const references = await restoreReferences(client, workspace.id, plan, idOf);

    return {
      workspaceId: workspace.id,
      references,
      publications: plan.workspace.publications.length,
      nodes,
      questions,
      options,
      assets: storedAssets,
      missingAssets: [...missingAssets],
      tags: tagIdByName.size,
    };
  }, RESTORE_TRANSACTION);
}

/**
 * O prazo da transação: o padrão do Prisma é 5 s, e restaurar uma biblioteca de mil questões com
 * figuras passa disso com folga — o backup falharia justamente no acervo que mais importa. Dez
 * minutos é o teto de "algo travou", não a duração esperada.
 */
const RESTORE_TRANSACTION = { timeout: 600_000, maxWait: 10_000 } as const;

type Client = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Refaz no destino as referências do arquivo (ADR 0024): os livros compartilhados com a
 * biblioteca, as bibliotecas que ela inclui e, em cada livro dela, com quem ele é compartilhado.
 *
 * Só refaz o que acha. A biblioteca citada casa pelo slug e depois pelo nome; o livro, pelo id (o
 * mesmo banco), pelo `legacyUuid`, pelo ISBN e, por último, pelo título dentro da biblioteca de
 * origem com o mesmo nome. O que não acha vira uma linha do relatório — nunca um livro inventado.
 * A inclusão que fecharia laço também não entra.
 */
async function restoreReferences(
  client: Client,
  workspaceId: string,
  plan: ImportPlan,
  idOf: ReadonlyMap<string, string>,
): Promise<ImportReport["references"]> {
  let restored = 0;
  const missing: string[] = [];

  const libraryOf = async (ref: PortableLibraryRef): Promise<string | null> => {
    const bySlug = await client.workspace.findUnique({ where: { slug: ref.slug }, select: { id: true } });
    if (bySlug) return bySlug.id;
    const byName = await client.workspace.findFirst({ where: { name: ref.name }, select: { id: true } });
    return byName?.id ?? null;
  };

  const bookOf = async (ref: PortableBookRef): Promise<string | null> => {
    const tries = [
      { id: ref.id },
      ...(ref.legacyUuid ? [{ legacyUuid: ref.legacyUuid }] : []),
      ...(ref.isbn ? [{ isbn: ref.isbn }] : []),
      { title: ref.title, workspace: { name: ref.origin.name } },
    ];
    for (const where of tries) {
      const found = await client.publication.findFirst({ where, select: { id: true } });
      if (found) return found.id;
    }
    return null;
  };

  const share = async (publicationId: string, libraryId: string) => {
    const book = await client.publication.findUnique({
      where: { id: publicationId },
      select: { workspaceId: true },
    });
    // Compartilhar com a própria origem não é compartilhamento: o livro já está lá.
    if (!book || book.workspaceId === libraryId) return;
    await client.publicationShare.upsert({
      where: { publicationId_workspaceId: { publicationId, workspaceId: libraryId } },
      create: { publicationId, workspaceId: libraryId },
      update: {},
    });
    restored += 1;
  };

  for (const ref of plan.workspace.sharedIn ?? []) {
    const found = await bookOf(ref);
    if (found === null) missing.push(`Livro “${ref.title}” (de ${ref.origin.name})`);
    else await share(found, workspaceId);
  }

  for (const ref of plan.workspace.includes ?? []) {
    const child = await libraryOf(ref);
    if (child === null || child === workspaceId) {
      missing.push(`Biblioteca “${ref.name}”`);
      continue;
    }
    const edges = await client.workspaceInclusion.findMany({ select: { parentId: true, childId: true } });
    if (wouldCloseLoop(workspaceId, child, edges)) {
      missing.push(`Biblioteca “${ref.name}” (incluí-la faria um laço)`);
      continue;
    }
    await client.workspaceInclusion.upsert({
      where: { parentId_childId: { parentId: workspaceId, childId: child } },
      create: { parentId: workspaceId, childId: child },
      update: {},
    });
    restored += 1;
  }

  for (const publication of plan.workspace.publications) {
    const id = idOf.get(publication.id);
    if (id === undefined) continue;
    for (const ref of publication.sharedWith ?? []) {
      const library = await libraryOf(ref);
      if (library === null) missing.push(`Biblioteca “${ref.name}” (para “${publication.title}”)`);
      else await share(id, library);
    }
  }

  return { restored, missing };
}
