import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { inChunks } from "@infrastructure/database/sqlite/in-chunks";
import { listSourceAssets, type OwnedAssetRow } from "@modules/assets/infrastructure/prisma-owned-assets";
import type {
  RuntimeAsset,
  RuntimeWorkspace,
} from "@modules/portability/application/export-workspace";
import { archiveExtensionFor } from "@modules/portability/domain/portable-schema";
import type { StorageProvider } from "@/shared/ports";
import { asStorageKey } from "@/shared/ports";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Lê um workspace inteiro do banco, e busca os assets no `StorageProvider`.
 *
 * A leitura é uma consulta só, com tudo aninhado: um workspace tem centenas de nós, e uma
 * consulta por nó transformaria a exportação numa espera. O Prisma resolve o aninhamento em
 * poucas consultas, e é a diferença entre exportar em um segundo e exportar em um minuto.
 *
 * Artefatos de render **não** são exportados. Eles são cache — regeneráveis a partir do LaTeX — e
 * carregá-los faria o `.lbb` de um acervo pequeno pesar centenas de megabytes de PDF que o
 * destino recompila em segundos.
 *
 * Os arquivos vêm pelo repositório de assets (`listSourceAssets`), com o dono de cada um: a
 * questão leva os dela, o livro leva os seus — capa, PDFs fonte, figuras do scan — e qualquer
 * arquivo que uma âncora cite e não seja de questão nenhuma do livro.
 *
 * Ver spec §7 · issue #117 · #268.
 */

export interface WorkspaceExport {
  readonly workspace: RuntimeWorkspace;
  readonly assets: readonly {
    readonly sha256: string;
    readonly extension: string;
    readonly bytes: Uint8Array;
  }[];
  /** Assets que o banco declara e o storage não tem — o relatório precisa dizer. */
  readonly missingAssets: readonly string[];
}

const describe = (row: OwnedAssetRow): RuntimeAsset => ({
  sha256: row.sha256,
  kind: row.kind,
  mimeType: row.mimeType,
  originalFilename: row.originalFilename,
  width: row.width,
  height: row.height,
  metadataJson: row.metadataJson,
});

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

/**
 * `publicationIds` faz o `.lbb` de livro (ADR 0024): só aqueles livros da biblioteca, com as tags
 * que as questões deles usam e o histórico deles — sem avaliações, templates nem referências, que
 * são da biblioteca e não do livro.
 */
export async function readWorkspaceForExport(
  workspaceId: string,
  storage: StorageProvider,
  options: { readonly publicationIds?: readonly string[] } = {},
): Promise<WorkspaceExport | null> {
  const book = options.publicationIds !== undefined;
  const row = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      // As referências (ADR 0024): os livros compartilhados com esta biblioteca e as que ela inclui.
      sharedPublications: {
        select: {
          publication: {
            select: {
              id: true,
              title: true,
              isbn: true,
              legacyUuid: true,
              workspace: { select: { slug: true, name: true } },
            },
          },
        },
      },
      inclusions: { select: { child: { select: { slug: true, name: true } } } },
      name: true,
      slug: true,
      description: true,
      legacyId: true,
      legacySourcePath: true,
      tags: { select: { name: true, kind: true } },
      templates: {
        orderBy: { name: "asc" },
        select: { name: true, audience: true, preambleLatex: true, optionsJson: true },
      },
      assessments: {
        orderBy: [{ createdAt: "asc" }, { title: "asc" }],
        select: {
          title: true,
          subtitle: true,
          notes: true,
          sections: {
            orderBy: { sortKey: "asc" },
            select: {
              title: true,
              sortKey: true,
              items: {
                orderBy: { sortKey: "asc" },
                select: {
                  questionId: true,
                  sortKey: true,
                  points: true,
                  pinnedLastOptionIdsJson: true,
                  subquestions: {
                    orderBy: { subquestionId: "asc" },
                    select: { subquestionId: true, included: true, points: true },
                  },
                },
              },
            },
          },
          variants: {
            orderBy: { label: "asc" },
            select: {
              label: true,
              seed: true,
              shuffleQuestions: true,
              shuffleOptions: true,
              shuffleSubquestions: true,
              createdAt: true,
              questions: {
                orderBy: { position: "asc" },
                select: {
                  questionId: true,
                  position: true,
                  options: {
                    orderBy: { position: "asc" },
                    select: { optionId: true, displayedLabel: true, position: true },
                  },
                  subquestions: {
                    orderBy: [{ parentQuestionId: "asc" }, { position: "asc" }],
                    select: {
                      parentQuestionId: true,
                      subquestionId: true,
                      displayedLabel: true,
                      position: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
      publications: {
        ...(book ? { where: { id: { in: [...(options.publicationIds ?? [])] } } } : {}),
        orderBy: [{ createdAt: "asc" }, { title: "asc" }],
        select: {
          id: true,
          title: true,
          shares: { select: { workspace: { select: { slug: true, name: true } } } },
          subtitle: true,
          publisher: true,
          nickname: true,
          isbn: true,
          otherIdentifier: true,
          edition: true,
          editionYear: true,
          decimalSeparator: true,
          thousandsSeparator: true,
          publicationDate: true,
          language: true,
          series: true,
          volume: true,
          notes: true,
          captureProfileId: true,
          resolvesPublicationId: true,
          authors: { orderBy: { position: "asc" }, select: { author: { select: { name: true } } } },
          legacyId: true,
          legacyUuid: true,
          legacyUpdatedAt: true,
          metadataJson: true,
          coverAssetId: true,
          sourcePdfAssetId: true,
        },
      },
    },
  });
  if (!row) return null;

  // A lixeira também: excluir tira das telas, não do acervo (v3). Os nós vêm à parte, livro a livro
  // e em fatias: num `select` aninhado, o Prisma pedia as âncoras e as questões de todos os nós de
  // uma vez, e um livro de 3 mil nós passava do limite de parâmetros do SQLite.
  const publications = [];
  for (const publication of row.publications) {
    publications.push({ ...publication, nodes: await loadNodes(publication.id) });
  }

  // Os ids que o livro cita por ponteiro: capa, PDF fonte e os arquivos das âncoras.
  const cited = publications.flatMap((publication) => [
    publication.coverAssetId,
    publication.sourcePdfAssetId,
    ...publication.nodes.flatMap((node) =>
      node.anchors.flatMap(({ sourceAnchor }) => [sourceAnchor.sourceAssetId, sourceAnchor.cropAssetId]),
    ),
  ]);
  const rows = await listSourceAssets(
    workspaceId,
    cited.filter((id): id is string => id !== null),
  );
  const byId = new Map(rows.map((asset) => [asset.id, asset]));

  const byQuestion = new Map<string, OwnedAssetRow[]>();
  const byPublication = new Map<string, OwnedAssetRow[]>();
  for (const asset of rows) {
    if (asset.questionId !== null) {
      byQuestion.set(asset.questionId, [...(byQuestion.get(asset.questionId) ?? []), asset]);
    } else if (asset.publicationId !== null) {
      byPublication.set(asset.publicationId, [...(byPublication.get(asset.publicationId) ?? []), asset]);
    }
  }

  // Os bytes viajam uma vez por hash, seja quem for o dono.
  const wanted = new Map<string, OwnedAssetRow>();
  const shaOf = (id: string | null): string | null => {
    const asset = id === null ? undefined : byId.get(id);
    return asset ? asset.sha256 : null;
  };

  // O histórico de tudo o que o arquivo leva. `Revision` não tem `workspaceId`: chega-se a ela
  // pelo id da entidade, e só a entidade exportada tem para onde voltar.
  const entityIds = publications.flatMap((publication) => [
    publication.id,
    ...publication.nodes.flatMap((node) => [
      node.id,
      ...(node.question === null ? [] : [node.question.id, ...node.question.options.map((option) => option.id)]),
    ]),
  ]);
  const revisions = [];
  for (const ids of inChunks(entityIds)) {
    revisions.push(
      ...(await prisma.revision.findMany({
        where: { entityId: { in: ids } },
        select: {
          entityType: true,
          entityId: true,
          revisionNumber: true,
          origin: true,
          summary: true,
          snapshotJson: true,
          createdAt: true,
        },
      })),
    );
  }

  // No `.lbb` de livro, só as tags que as questões dele usam: as outras são da biblioteca.
  const usedTags = new Set(
    publications.flatMap((publication) =>
      publication.nodes.flatMap((node) => node.question?.tags.map((link) => link.tag.name) ?? []),
    ),
  );

  const workspace: RuntimeWorkspace = {
    name: row.name,
    slug: row.slug,
    description: row.description,
    legacyId: row.legacyId,
    legacySourcePath: row.legacySourcePath,
    tags: book ? row.tags.filter((tag) => usedTags.has(tag.name)) : row.tags,
    templates: book ? [] : row.templates,
    sharedIn: book
      ? []
      : row.sharedPublications.map(({ publication }) => ({
          id: publication.id,
          title: publication.title,
          isbn: publication.isbn,
          legacyUuid: publication.legacyUuid,
          origin: publication.workspace,
        })),
    includes: book ? [] : row.inclusions.map((inclusion) => inclusion.child),
    revisions: revisions.map((revision) => ({ ...revision, createdAt: revision.createdAt.toISOString() })),
    assessments: (book ? [] : row.assessments).map((assessment) => ({
      title: assessment.title,
      subtitle: assessment.subtitle,
      notes: assessment.notes,
      sections: assessment.sections.map((section) => ({
        title: section.title,
        sortKey: section.sortKey,
        items: section.items.map((item) => ({
          questionId: item.questionId,
          sortKey: item.sortKey,
          points: item.points,
          pinnedLastOptionIds: parseIds(item.pinnedLastOptionIdsJson),
          subquestions: item.subquestions.map((entry) => ({
            questionId: entry.subquestionId,
            included: entry.included,
            points: entry.points,
          })),
        })),
      })),
      variants: assessment.variants.map((variant) => ({
        ...variant,
        createdAt: variant.createdAt.toISOString(),
      })),
    })),
    publications: publications.map((publication) => {
      // Os arquivos das questões deste livro; o que o livro citar e não estiver aqui é dele.
      const questionAssets = new Map<string, readonly OwnedAssetRow[]>();
      const inQuestions = new Set<string>();
      for (const node of publication.nodes) {
        if (node.question === null) continue;
        const own = byQuestion.get(node.question.id) ?? [];
        questionAssets.set(node.question.id, own);
        for (const asset of own) inQuestions.add(asset.sha256);
      }

      const own = new Map<string, OwnedAssetRow>();
      for (const asset of byPublication.get(publication.id) ?? []) {
        if (!own.has(asset.sha256)) own.set(asset.sha256, asset);
      }
      const pointed = [
        publication.coverAssetId,
        publication.sourcePdfAssetId,
        ...publication.nodes.flatMap((node) =>
          node.anchors.flatMap(({ sourceAnchor }) => [sourceAnchor.sourceAssetId, sourceAnchor.cropAssetId]),
        ),
      ];
      for (const id of pointed) {
        const asset = id === null ? undefined : byId.get(id);
        if (asset && !own.has(asset.sha256) && !inQuestions.has(asset.sha256)) own.set(asset.sha256, asset);
      }

      for (const asset of [...own.values(), ...[...questionAssets.values()].flat()]) {
        if (!wanted.has(asset.sha256)) wanted.set(asset.sha256, asset);
      }

      return {
        id: publication.id,
        title: publication.title,
        subtitle: publication.subtitle,
        publisher: publication.publisher,
        nickname: publication.nickname,
        isbn: publication.isbn,
        otherIdentifier: publication.otherIdentifier,
        edition: publication.edition,
        editionYear: publication.editionYear,
        decimalSeparator: publication.decimalSeparator,
        thousandsSeparator: publication.thousandsSeparator,
        publicationDate: iso(publication.publicationDate),
        language: publication.language,
        series: publication.series,
        volume: publication.volume,
        notes: publication.notes,
        authors: publication.authors.map((entry) => entry.author.name),
        captureProfileId: publication.captureProfileId,
        resolvesPublicationId: publication.resolvesPublicationId,
        sharedWith: book ? [] : publication.shares.map((share) => share.workspace),
        legacyId: publication.legacyId,
        legacyUuid: publication.legacyUuid,
        legacyUpdatedAt: iso(publication.legacyUpdatedAt),
        metadataJson: publication.metadataJson,
        assets: [...own.values()].map(describe),
        coverAssetSha256: shaOf(publication.coverAssetId),
        sourcePdfAssetSha256: shaOf(publication.sourcePdfAssetId),
        nodes: publication.nodes.map((node) => {
          const anchors = node.anchors.flatMap(({ role, sourceAnchor: anchor }) => {
            const sha256 = shaOf(anchor.sourceAssetId);
            // Âncora cujo PDF não existe mais em linha nenhuma: não há o que apontar no destino.
            if (sha256 === null) return [];
            return [
              {
                sha256,
                cropSha256: shaOf(anchor.cropAssetId),
                pageNumber: anchor.pageNumber,
                box: {
                  x: anchor.xNormalized,
                  y: anchor.yNormalized,
                  width: anchor.widthNormalized,
                  height: anchor.heightNormalized,
                },
                rotation: anchor.rotation,
                role,
                sourceText: anchor.sourceText,
                extractionMethod: anchor.extractionMethod,
                extractionModel: anchor.extractionModel,
                metadataJson: anchor.metadataJson,
              },
            ];
          });

          return {
              id: node.id,
              parentId: node.parentId,
              kind: node.kind,
              title: node.title,
              slug: node.slug,
              sortKey: node.sortKey,
              numberingStyle: node.numberingStyle,
              originalLabel: node.originalLabel,
              legacyId: node.legacyId,
              deletedAt: iso(node.deletedAt),
              bodyLatex: node.bodyLatex,
              anchors,
              question:
                node.question === null
                  ? null
                  : {
                      ...node.question,
                      tags: node.question.tags.map((link) => link.tag.name),
                      assets: dedupe(questionAssets.get(node.question.id) ?? []).map(describe),
                    },
          };
        }),
      };
    }),
  };

  const assets: { sha256: string; extension: string; bytes: Uint8Array }[] = [];
  const missingAssets: string[] = [];

  for (const [sha256, { storageKey, mimeType }] of wanted) {
    try {
      const stored = await storage.get(asStorageKey(storageKey));
      assets.push({ sha256, extension: archiveExtensionFor(mimeType), bytes: stored.content });
    } catch {
      // Asset que o banco declara e o storage não tem: o export **continua** e reporta. Abortar
      // por uma figura ausente impediria exportar um acervo inteiro por causa de um arquivo que
      // já estava perdido antes.
      missingAssets.push(sha256);
    }
  }

  return { workspace, assets, missingAssets };
}

/** A mesma linha duas vezes para o mesmo dono (dado antigo) é um arquivo só no formato. */
function dedupe(rows: readonly OwnedAssetRow[]): readonly OwnedAssetRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.sha256}:${row.kind}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** O JSON da coluna, como o repositório de avaliações o lê: malformado vira lista vazia. */
function parseIds(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * O que vai no `.lbb` de um livro (ADR 0024): o livro e, se pedido, o par — o livro que ele resolve
 * e os que o resolvem —, desde que da mesma biblioteca de origem. O par mora junto (PR 1), então
 * de origem diferente só sobra dado antigo, e esse fica de fora em vez de arrastar outra biblioteca.
 * `null` quando o livro não existe.
 */
export async function bookExportScope(
  publicationId: string,
  withPair: boolean,
): Promise<{ readonly workspaceId: string; readonly title: string; readonly publicationIds: readonly string[] } | null> {
  const book = await prisma.publication.findUnique({
    where: { id: publicationId },
    select: {
      id: true,
      title: true,
      workspaceId: true,
      resolvesPublication: { select: { id: true, workspaceId: true } },
      resolutionBooks: { select: { id: true, workspaceId: true } },
    },
  });
  if (!book) return null;
  const pair = withPair
    ? [...(book.resolvesPublication ? [book.resolvesPublication] : []), ...book.resolutionBooks]
        .filter((other) => other.workspaceId === book.workspaceId)
        .map((other) => other.id)
    : [];
  return { workspaceId: book.workspaceId, title: book.title, publicationIds: [book.id, ...pair] };
}

/** O nó com âncoras, questão, tags e alternativas — carregado em fatias por `loadNodes`. */
const NODE_SELECT = {
  id: true,
  parentId: true,
  kind: true,
  title: true,
  slug: true,
  sortKey: true,
  numberingStyle: true,
  originalLabel: true,
  legacyId: true,
  deletedAt: true,
  bodyLatex: true,
  anchors: {
    orderBy: { sortOrder: "asc" },
    select: {
      role: true,
      sourceAnchor: {
        select: {
          pageNumber: true,
          xNormalized: true,
          yNormalized: true,
          widthNormalized: true,
          heightNormalized: true,
          rotation: true,
          sourceText: true,
          extractionMethod: true,
          extractionModel: true,
          metadataJson: true,
          sourceAssetId: true,
          cropAssetId: true,
        },
      },
    },
  },
  question: {
    select: {
      id: true,
      type: true,
      nickname: true,
      statementLatex: true,
      solutionLatex: true,
      answerLatex: true,
      complementLatex: true,
      originalLatex: true,
      instructionsLatex: true,
      shuffleSubquestions: true,
      boundToParent: true,
      difficulty: true,
      year: true,
      board: true,
      institution: true,
      role: true,
      roleLevel: true,
      publisher: true,
      videoUrl: true,
      status: true,
      validationStatus: true,
      legacyId: true,
      tags: { select: { tag: { select: { name: true } } } },
      errataNotes: {
        orderBy: { chave: "asc" },
        select: { chave: true, bookAnswer: true, correctAnswer: true, note: true, createdBy: true },
      },
      options: {
        orderBy: { sortKey: "asc" },
        select: {
          id: true,
          sortKey: true,
          statementLatex: true,
          solutionLatex: true,
          originalLatex: true,
          isCorrect: true,
          weight: true,
          legacyId: true,
          legacyMarcacao: true,
        },
      },
    },
  },
} as const satisfies Prisma.DocumentNodeSelect;

/** Os nós de um livro em ordem, com o que o arquivo leva de cada um, `IN_LIST_LIMIT` por consulta. */
async function loadNodes(publicationId: string) {
  const order = await prisma.documentNode.findMany({
    where: { publicationId },
    orderBy: { sortKey: "asc" },
    select: { id: true },
  });
  const byId = new Map<string, Prisma.DocumentNodeGetPayload<{ select: typeof NODE_SELECT }>>();
  for (const ids of inChunks(order.map((node) => node.id))) {
    for (const node of await prisma.documentNode.findMany({ where: { id: { in: ids } }, select: NODE_SELECT })) {
      byId.set(node.id, node);
    }
  }
  return order.flatMap((node) => byId.get(node.id) ?? []);
}
