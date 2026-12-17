import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { isAnchorRole, planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import { generateKeyBetween } from "@/shared/ordering/fractional-index";
import { BODY_FROM_SCAN, insertIntoBody } from "@modules/document-tree/domain/node-body";
import { isNodeKind } from "@modules/document-tree/domain/node-kind";
import { appendNodeRevision } from "@modules/document-tree/infrastructure/prisma-node-body";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import { planQuestion } from "@modules/questions/domain/question-blueprint";
import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import {
  ApprovalConflictError,
  type ApprovalContext,
  type ApprovalSummary,
  type ScanApprovalWriter,
} from "@modules/scan/application/approve-scan";
import type { NodeRef } from "@modules/scan/domain/approval-plan";
import { executeAnswerApproval } from "./prisma-answer-approval";
import { executeResolutionApproval, readResolvedBook } from "./prisma-resolution-approval";
import type { ProposedRegion } from "@modules/scan/domain/proposal";

type ExecuteInput = Parameters<ScanApprovalWriter["execute"]>[0];

/**
 * A aprovação gravada (D53), numa transação: nós, questões, âncoras, ligações, corpos e a marca em
 * cada item. As âncoras nascem aqui, e só aqui (D51) — com o método `scan:<perfil>@<versão>` e o
 * texto lido, para a aba Origem responder de onde e como.
 */
export class PrismaScanApproval implements ScanApprovalWriter {
  /**
   * `replaceExisting`: a carga desta aprovação entra **no lugar** da que a publicação já tem (a recaptura de um livro com o perfil
   * novo). O plano é feito como numa publicação vazia (não reaproveita capítulo nem seção da carga antiga), e a transação da
   * aprovação põe os nós vivos antigos na lixeira (`deletedAt`) antes de gravar os novos: ou entram os dois lados, ou nenhum.
   * Não apaga nada; a lixeira do app devolve. Vale só para o livro (`execute`), não para as respostas do fim do livro.
   */
  constructor(private readonly options: { readonly replaceExisting?: boolean } = {}) {}

  async readContext(publicationId: string, sourceAssetId: string): Promise<ApprovalContext> {
    if (this.options.replaceExisting === true) {
      const publication = await prisma.publication.findUnique({ where: { id: publicationId }, select: { resolvesPublicationId: true } });
      const resolved = publication?.resolvesPublicationId ? await readResolvedBook(publication.resolvesPublicationId) : null;
      return { ...(resolved ? { resolved } : {}), nodes: [], anchors: [] };
    }
    const [nodes, links] = await Promise.all([
      prisma.documentNode.findMany({
        where: { publicationId, deletedAt: null },
        select: { id: true, parentId: true, kind: true, title: true, originalLabel: true },
      }),
      prisma.documentNodeAnchor.findMany({
        where: {
          documentNode: { publicationId, deletedAt: null },
          sourceAnchor: { sourceAssetId },
        },
        select: {
          documentNodeId: true,
          role: true,
          sourceAnchor: {
            select: {
              pageNumber: true,
              xNormalized: true,
              yNormalized: true,
              widthNormalized: true,
              heightNormalized: true,
              cropAssetId: true,
            },
          },
        },
      }),
    ]);

    // O livro de resoluções diz qual livro resolve (ADR 0013); as questões dele são o destino.
    const publication = await prisma.publication.findUnique({
      where: { id: publicationId },
      select: { resolvesPublicationId: true },
    });
    const resolved = publication?.resolvesPublicationId ? await readResolvedBook(publication.resolvesPublicationId) : null;

    return {
      ...(resolved ? { resolved } : {}),
      nodes: nodes.map((node) => ({ ...node, kind: isNodeKind(node.kind) ? node.kind : "CONTENT" })),
      anchors: links.map((link) => ({
        nodeId: link.documentNodeId,
        role: link.role,
        cropped: link.sourceAnchor.cropAssetId !== null,
        pageNumber: link.sourceAnchor.pageNumber,
        box: {
          x: link.sourceAnchor.xNormalized,
          y: link.sourceAnchor.yNormalized,
          width: link.sourceAnchor.widthNormalized,
          height: link.sourceAnchor.heightNormalized,
        },
      })),
    };
  }

  /** O livro da própria publicação, com as questões já aprovadas: o destino das respostas do fim do livro (ADR 0017). */
  readBook(publicationId: string) {
    return readResolvedBook(publicationId);
  }

  /** A aprovação das respostas do fim do livro: escreve a Resposta das questões do mesmo livro (ADR 0017). */
  executeAnswers(input: Parameters<NonNullable<ScanApprovalWriter["executeAnswers"]>>[0]): Promise<ApprovalSummary> {
    return executeAnswerApproval(input);
  }

  /** A aprovação do livro de resoluções: escreve nas questões de outra publicação (ADR 0013). */
  executeResolutions(input: Parameters<NonNullable<ScanApprovalWriter["executeResolutions"]>>[0]): Promise<ApprovalSummary> {
    return executeResolutionApproval(input);
  }

  async execute({ run, profile, plan, items, now }: ExecuteInput): Promise<ApprovalSummary> {
    const extractionMethod = `scan:${profile.id}@${profile.version}`;

    return prisma.$transaction(
      async (tx) => {
        if (this.options.replaceExisting === true) {
          await tx.documentNode.updateMany({ where: { publicationId: run.publicationId, deletedAt: null }, data: { deletedAt: now } });
        }
        const planned = new Map<string, string>();
        /** Os nós de questão criados aqui: o filho de um deles é subquestão. */
        const questionNodeIds = new Set<string>();
        /** As chaves dos irmãos de cada pai, em ordem — as do banco e as que esta aprovação criou. */
        const siblingKeys = new Map<string | null, string[]>();
        /** Pai e chave de cada nó criado aqui: o vizinho de um nó novo pode ser outro nó novo. */
        const createdAt = new Map<string, { parentId: string | null; sortKey: string }>();
        /** As questões-pai que o divisor mexeu: tag e motivo entram no fim, com a resposta já gravada. */
        const marked: { questionId: string; marks: SubquestionMarks }[] = [];
        const summary = {
          createdNodes: 0,
          createdQuestions: 0,
          reusedNodes: 0,
          bodyAppends: 0,
          statementAppends: 0,
          answers: 0,
          subquestions: 0,
          flaggedQuestions: 0,
          anchors: 0,
          alreadyInCollection: 0,
          materializedItems: 0,
        };

        const resolve = (ref: NodeRef): string | null => {
          if (ref.type === "root") return null;
          if (ref.type === "existing") return ref.id;
          const id = planned.get(ref.ref);
          if (!id) throw new Error(`Plano fora de ordem: ${ref.ref} ainda não foi criado.`);
          return id;
        };

        const siblingsOf = async (parentId: string | null): Promise<string[]> => {
          let keys = siblingKeys.get(parentId);
          if (!keys) {
            const rows = await tx.documentNode.findMany({
              where: { publicationId: run.publicationId, parentId, deletedAt: null },
              orderBy: { sortKey: "asc" },
              select: { sortKey: true },
            });
            keys = rows.map((row) => row.sortKey);
            siblingKeys.set(parentId, keys);
          }
          return keys;
        };

        const placementOf = async (ref: NodeRef | null) => {
          if (!ref || ref.type === "root") return null;
          if (ref.type === "planned") {
            const id = planned.get(ref.ref);
            return id ? (createdAt.get(id) ?? null) : null;
          }
          return tx.documentNode.findFirst({
            where: { id: ref.id, deletedAt: null },
            select: { parentId: true, sortKey: true },
          });
        };

        /*
          A chave do nó novo entre os irmãos, na ordem do livro (#248, CAP-04).

          Logo depois do vizinho que o precede no livro, e antes do irmão que vem em seguida; sem
          ele, logo antes do que o segue. Vizinho que mudou de pai no editor não serve de régua: aí,
          e sem vizinho nenhum, o nó vai para o fim, como sempre foi.
        */
        const nextKey = async (
          parentId: string | null,
          placeAfter: NodeRef | null,
          placeBefore: NodeRef | null,
        ): Promise<string> => {
          const keys = await siblingsOf(parentId);
          const after = await placementOf(placeAfter);
          const before = await placementOf(placeBefore);
          let low: string | null;
          let high: string | null;
          if (after && after.parentId === parentId) {
            low = after.sortKey;
            high = keys.find((key) => key > after.sortKey) ?? null;
          } else if (before && before.parentId === parentId) {
            high = before.sortKey;
            low = [...keys].reverse().find((key) => key < before.sortKey) ?? null;
          } else {
            low = keys.at(-1) ?? null;
            high = null;
          }
          const key = generateKeyBetween(low, high);
          const at = keys.findIndex((existing) => existing > key);
          keys.splice(at === -1 ? keys.length : at, 0, key);
          return key;
        };

        const createAnchors = async (
          regions: readonly ProposedRegion[],
          sourceText: string,
          itemKey: string,
          cropAssetId: string | null = null,
        ) => {
          const links: NodeAnchorLink[] = [];
          for (const region of regions) {
            const anchor = await tx.sourceAnchor.create({
              data: {
                publicationId: run.publicationId,
                sourceAssetId: run.sourceAssetId,
                pageNumber: region.pageNumber,
                xNormalized: region.box.x,
                yNormalized: region.box.y,
                widthNormalized: region.box.width,
                heightNormalized: region.box.height,
                sourceText: sourceText.slice(0, 20_000),
                extractionMethod,
                extractionModel: run.mathModel,
                metadataJson: JSON.stringify({ scanRunId: run.id, itemKey, role: region.role }),
                // A figura tem arquivo: a âncora guarda qual, que é para o que este campo existe.
                ...(cropAssetId ? { cropAssetId } : {}),
              },
              select: { id: true },
            });
            links.push({ sourceAnchorId: anchor.id, role: isAnchorRole(region.role) ? region.role : "CONTINUATION" });
          }
          summary.anchors += links.length;
          return links;
        };

        // Só marca item que ainda não tem nó: se algum já tem, outra aprovação da mesma proposta
        // gravou depois da leitura que deu este plano, e a transação inteira volta (#247).
        const mark = async (itemIds: readonly string[], nodeId: string) => {
          const marked = await tx.scanItem.updateMany({
            where: { runId: run.id, id: { in: [...itemIds] }, documentNodeId: null },
            data: { documentNodeId: nodeId, approvedAt: now, reviewState: "APPROVED" },
          });
          if (marked.count !== new Set(itemIds).size) throw new ApprovalConflictError();
          summary.materializedItems += itemIds.length;
        };

        const itemKeyOf = (id: string) => items.find((item) => item.id === id)?.key ?? id;

        /** As âncoras do trecho somadas às que o nó já tem, na ordem — a principal continua a dele. */
        const appendAnchors = async (
          targetId: string,
          step: { readonly anchors: readonly ProposedRegion[]; readonly sourceText: string; readonly itemIds: readonly string[]; readonly cropAssetId: string | null },
        ) => {
          const existing = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: targetId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true },
          });
          const added = await createAnchors(step.anchors, step.sourceText, itemKeyOf(step.itemIds[0] ?? ""), step.cropAssetId);
          const current = existing
            .filter((link) => isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, targetId, planNodeAnchors([...current, ...added]));
        };

        for (const step of plan.steps) {
          switch (step.type) {
            case "reuseNode":
              summary.reusedNodes++;
              await mark(step.itemIds, step.nodeId);
              break;

            case "alreadyInCollection":
              summary.alreadyInCollection++;
              await mark(step.itemIds, step.nodeId);
              break;

            case "createNode": {
              const parentId = resolve(step.parent);
              const blueprint = step.question
                ? planQuestion({
                    type: step.question.type,
                    optionCount: step.question.options.length > 0 ? step.question.options.length : undefined,
                  })
                : null;
              const sortKey = await nextKey(parentId, step.placeAfter, step.placeBefore);
              const links = await createAnchors(step.anchors, step.sourceText, itemKeyOf(step.ref));

              const node = await insertNode(tx, {
                columns: {
                  publicationId: run.publicationId,
                  parentId,
                  kind: step.kind,
                  title: step.title,
                  originalLabel: step.originalLabel,
                  // O exemplo nasce com o texto dentro (D56); os outros nós nascem vazios.
                  ...(step.body !== null ? { bodyLatex: step.body } : {}),
                  // Quem criou este nó (D57): é por aqui que a importação inteira é encontrada
                  // quando alguém quiser reimportar o livro.
                  createdByScanRunId: run.id,
                  sortKey,
                },
                question:
                  step.question && blueprint
                    ? {
                        columns: {
                          type: blueprint.type,
                          difficulty: blueprint.difficulty,
                          statementLatex: step.question.statementLatex,
                          // A resolução impressa, quando o livro a traz junto do enunciado.
                          solutionLatex: step.question.solutionLatex,
                          originalLatex: step.question.originalLatex,
                          // `DRAFT` com âncora de LaTeX não conferido: é o *a revisar* da D40.
                          status: "DRAFT",
                          // A subquestão que as alternativas do pai citam (ADR 0012).
                          boundToParent: step.question.boundToParent,
                          // "Com problema" é a validação inválida: o filtro da árvore lê esta coluna
                          // (`hasProblem`). O divisor achou partes e não soube separá-las.
                          ...(step.question.flagged === null ? {} : { validationStatus: "INVALID" }),
                        },
                        options: blueprint.optionSortKeys.map((optionKey, index) => ({
                          sortKey: optionKey,
                          statementLatex: step.question?.options[index] ?? "",
                          isCorrect: false,
                        })),
                      }
                    : null,
                anchors: links,
              });
              if (node.questionId) summary.createdQuestions++;
              if (step.question?.flagged) summary.flaggedQuestions++;
              // A filha de uma questão criada nesta aprovação: a subquestão que o divisor separou.
              if (step.question && parentId !== null && questionNodeIds.has(parentId)) summary.subquestions++;
              if (node.questionId) questionNodeIds.add(node.nodeId);
              if (node.questionId && step.question?.marks) marked.push({ questionId: node.questionId, marks: step.question.marks });
              planned.set(step.ref, node.nodeId);
              createdAt.set(node.nodeId, { parentId, sortKey: node.sortKey });
              summary.createdNodes++;

              await mark(step.itemIds, node.nodeId);
              break;
            }

            case "appendBody": {
              const targetId = resolve(step.target);
              if (!targetId) break;
              const target = await tx.documentNode.findUniqueOrThrow({
                where: { id: targetId },
                select: { bodyLatex: true, title: true },
              });

              await appendNodeRevision(tx, {
                nodeId: targetId,
                origin: "SYSTEM",
                summary: BODY_FROM_SCAN,
                snapshot: target,
              });
              await tx.documentNode.update({
                where: { id: targetId },
                data: { bodyLatex: insertIntoBody(target.bodyLatex, step.latex, step.followedBy) },
              });

              await appendAnchors(targetId, step);
              summary.bodyAppends++;
              await mark(step.itemIds, targetId);
              break;
            }

            case "appendStatement": {
              // A figura do exercício ou da questão (#246): vai ao enunciado, e o arquivo passa a ser
              // da questão — é por `questionId` que o render dela acha os assets.
              const targetId = resolve(step.target);
              if (!targetId) break;
              const node = await tx.documentNode.findUniqueOrThrow({
                where: { id: targetId },
                select: { question: { select: { id: true, statementLatex: true } } },
              });
              if (!node.question) throw new Error(`O nó ${targetId} não tem questão para receber o enunciado.`);

              await tx.question.update({
                where: { id: node.question.id },
                data: { statementLatex: insertIntoBody(node.question.statementLatex, step.latex, step.followedBy) },
              });
              if (step.cropAssetId) {
                // A figura da subquestão é do pai, que compõe as filhas ao compilar; a âncora que
                // `appendAnchors` grava abaixo leva o arquivo também à compilação da filha.
                const ownerId = step.assetsTo ? resolve(step.assetsTo) : null;
                const owner = ownerId
                  ? await tx.documentNode.findUnique({ where: { id: ownerId }, select: { questionId: true } })
                  : null;
                // Só o recorte ainda sem dono: uma linha que já é de outra questão continua dela.
                await tx.asset.updateMany({
                  where: { id: step.cropAssetId, questionId: null },
                  data: { questionId: owner?.questionId ?? node.question.id },
                });
              }
              await appendAnchors(targetId, step);
              summary.statementAppends++;
              await mark(step.itemIds, targetId);
              break;
            }

            case "setAnswer": {
              // A resposta do livro (D77): a letra marca a alternativa; o resto vai à Resposta.
              const targetId = resolve(step.target);
              if (!targetId) break;
              const node = await tx.documentNode.findUniqueOrThrow({
                where: { id: targetId },
                select: {
                  question: {
                    select: { id: true, options: { orderBy: { sortKey: "asc" }, select: { id: true } } },
                  },
                },
              });
              if (!node.question) throw new Error(`O nó ${targetId} não tem questão para receber a resposta.`);
              const questionId = node.question.id;

              const option =
                step.correctLetter === null ? undefined : node.question.options[step.correctLetter.charCodeAt(0) - 97];
              // A questão dividida: a resposta de cada filha vai à filha do mesmo rótulo. Faltando
              // alguma (a questão entrou antes do divisor), a resposta inteira fica no pai.
              const children =
                step.parts.length === 0
                  ? []
                  : await tx.documentNode.findMany({
                      where: { parentId: targetId, kind: "QUESTION", deletedAt: null, questionId: { not: null } },
                      select: { originalLabel: true, questionId: true },
                    });
              const childOf = new Map(children.map((child) => [child.originalLabel, child.questionId]));
              const distributed = step.parts.length > 0 && step.parts.every((part) => childOf.get(part.label));
              if (option) {
                // Uma correta só: a resposta do livro é o gabarito inteiro da questão.
                await tx.questionOption.updateMany({ where: { questionId }, data: { isCorrect: false } });
                await tx.questionOption.update({ where: { id: option.id }, data: { isCorrect: true } });
              } else if (distributed) {
                for (const part of step.parts) {
                  await tx.question.update({
                    where: { id: childOf.get(part.label) ?? "" },
                    data: { answerLatex: part.answerLatex },
                  });
                }
                await tx.question.update({ where: { id: questionId }, data: { answerLatex: step.parentAnswerLatex } });
              } else {
                // Sem a alternativa da letra — a questão rebaixada a discursiva —, a letra é a resposta.
                await tx.question.update({
                  where: { id: questionId },
                  data: { answerLatex: step.correctLetter ?? step.answerLatex },
                });
              }
              if (step.cropAssetIds.length > 0) {
                await tx.asset.updateMany({
                  where: { id: { in: [...step.cropAssetIds] }, questionId: null },
                  data: { questionId },
                });
              }
              await appendAnchors(targetId, { ...step, cropAssetId: null });
              summary.answers++;
              await mark(step.itemIds, targetId);
              break;
            }
          }
        }

        if (marked.length > 0) {
          const { workspaceId } = await tx.publication.findUniqueOrThrow({
            where: { id: run.publicationId },
            select: { workspaceId: true },
          });
          for (const { questionId, marks } of marked) {
            await applySubquestionMarks(tx, { workspaceId, questionId, marks, source: "Aprovação do scan" });
          }
        }

        const pending = await tx.scanItem.count({
          where: { runId: run.id, documentNodeId: null, reviewState: { not: "REJECTED" } },
        });
        if (pending === 0) await tx.scanRun.update({ where: { id: run.id }, data: { state: "APPROVED" } });

        return summary;
      },
      // Um livro inteiro são centenas de escritas; o padrão de 5 s do Prisma é para requisição.
      { timeout: 120_000, maxWait: 10_000 },
    );
  }
}

