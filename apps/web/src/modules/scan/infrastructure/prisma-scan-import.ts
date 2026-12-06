import "server-only";

import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { prisma } from "@infrastructure/database/sqlite/client";
import { inChunks } from "@infrastructure/database/sqlite/in-chunks";
import { isAnchorRole, planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import { appendNodeRevision } from "@modules/document-tree/infrastructure/prisma-node-body";
import { removeFromBody } from "@modules/document-tree/domain/node-body";
import type { QuestionValidation } from "@modules/questions/application/validate-question";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";
import type { AppendedPieces, DetachedPieces, ScanImportStore } from "@modules/scan/application/remove-import";
import type { ImportedNode } from "@modules/scan/domain/import-removal";
import {
  RESOLUTION_BOOK_TAG,
  RESOLUTION_REVIEW_TAG,
  RESOLUTION_REVISION_SOURCE,
  type ResolutionRevertPlan,
  type WrittenResolution,
} from "@modules/scan/domain/resolution-write";
import { ANSWER_BOOK_TAG, ANSWER_REVISION_SOURCE, type AnswerRevertPlan, type WrittenAnswer } from "@modules/scan/domain/answer-write";
import { CROSS_ANSWER_ANCHOR } from "./prisma-answer-approval";
import { CROSS_RESOLUTION_ANCHOR, runTag } from "./prisma-resolution-approval";

/**
 * Os nós que uma execução criou, com os sinais de quem mexeu neles depois (D57, ADR 0006).
 *
 * Três sinais, e cada um cobre um buraco do outro:
 *
 * - a **última escrita da aprovação** no nó: a criação, ou o `approvedAt` mais novo dos itens
 *   materializados nele. Aprovar em rodadas grava corpo e âncoras em nós criados numa sessão
 *   anterior, e medido só da criação isso parecia edição à mão (#249, SPG-05).
 * - `updatedAt` do nó e da questão pega renomear, mover e reescrever, que não deixam revisão.
 * - a **revisão de origem humana** pega o que o relógio não pega: alguém gravou uma versão com a
 *   própria mão, e isso vale mesmo que nada mais tenha mudado desde então.
 */

/** Quem escreveu a revisão. `SYSTEM` e `IMPORT` são máquina; o resto é gente (ou agente a mando dela). */
const BY_HAND = ["USER", "AGENT"];

/** O item que deixou a âncora, lido do `metadataJson` que a aprovação grava. */
function itemKeyOf(metadataJson: string | null): string | null {
  if (!metadataJson) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    const key = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["itemKey"] : null;
    return typeof key === "string" ? key : null;
  } catch {
    return null;
  }
}

export class PrismaScanImport implements ScanImportStore {
  /** A revalidação é o padrão da remoção: ver `ScanImportStore.validation`. */
  readonly validation: QuestionValidation = new PrismaValidationWriter();

  async listCreatedNodes(runId: string): Promise<readonly ImportedNode[]> {
    const nodes = await prisma.documentNode.findMany({
      where: { createdByScanRunId: runId, deletedAt: null },
      select: {
        id: true,
        parentId: true,
        kind: true,
        title: true,
        originalLabel: true,
        createdAt: true,
        updatedAt: true,
        questionId: true,
        question: { select: { status: true, updatedAt: true } },
      },
      // Pais antes dos filhos: é a ordem que o plano usa para preservar quem segura quem.
      orderBy: [{ createdAt: "asc" }, { sortKey: "asc" }],
    });
    if (nodes.length === 0) return [];

    /*
      Os filhos que não são desta importação.

      Sem esta consulta, um capítulo criado pelo scan iria para a lixeira levando junto a seção que
      a pessoa pendurou nele — ou pior, deixando-a viva e órfã, que a árvore promove à raiz.
    */
    // Em pedaços: um livro inteiro passa do limite de parâmetros do SQLite (`in-chunks.ts`).
    const outside = (
      await Promise.all(
        inChunks(nodes.map((node) => node.id)).map((parentIds) =>
          prisma.documentNode.findMany({
            where: {
              parentId: { in: parentIds },
              deletedAt: null,
              OR: [{ createdByScanRunId: null }, { createdByScanRunId: { not: runId } }],
            },
            select: { parentId: true },
            distinct: ["parentId"],
          }),
        ),
      )
    ).flat();
    const withOutside = new Set(outside.map((row) => row.parentId).filter((id): id is string => id !== null));

    const ids = [
      ...nodes.map((node) => node.id),
      ...nodes.flatMap((node) => (node.questionId ? [node.questionId] : [])),
    ];
    const revisions = (
      await Promise.all(
        inChunks(ids).map((entityIds) =>
          prisma.revision.findMany({
            where: { entityId: { in: entityIds }, origin: { in: BY_HAND } },
            select: { entityId: true },
          }),
        ),
      )
    ).flat();
    const touched = new Set(revisions.map((revision) => revision.entityId));

    const nodeIds = nodes.map((node) => node.id);
    // A aprovação seguinte marca os itens com o instante dela: é a régua da edição (SPG-05).
    const lastWrite = new Map<string, Date>();
    for (const ids of inChunks(nodeIds)) {
      const rows = await prisma.scanItem.groupBy({
        by: ["documentNodeId"],
        where: { documentNodeId: { in: ids }, approvedAt: { not: null } },
        _max: { approvedAt: true },
      });
      for (const row of rows) {
        if (row.documentNodeId && row._max.approvedAt) lastWrite.set(row.documentNodeId, row._max.approvedAt);
      }
    }
    // As figuras do corpo: âncora de ilustração com recorte (SPG-12).
    const figures = new Map<string, number>();
    for (const ids of inChunks(nodeIds)) {
      const rows = await prisma.documentNodeAnchor.groupBy({
        by: ["documentNodeId"],
        where: { documentNodeId: { in: ids }, role: "ILLUSTRATION", sourceAnchor: { cropAssetId: { not: null } } },
        _count: { _all: true },
      });
      for (const row of rows) figures.set(row.documentNodeId, row._count._all);
    }
    const approvedAt = (node: { id: string; createdAt: Date }) => {
      const written = lastWrite.get(node.id);
      return written && written > node.createdAt ? written : node.createdAt;
    };

    return nodes.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      kind: node.kind,
      title: node.title,
      originalLabel: node.originalLabel,
      approvedAt: approvedAt(node),
      updatedAt: node.updatedAt,
      question: node.question ? { status: node.question.status, updatedAt: node.question.updatedAt } : null,
      editedByHand: touched.has(node.id) || (node.questionId !== null && touched.has(node.questionId)),
      hasOutsideChildren: withOutside.has(node.id),
      figures: figures.get(node.id) ?? 0,
    }));
  }

  /*
    O que a execução acrescentou a nós que ela não criou (#249, CAP-09): o capítulo que já
    existia e foi reaproveitado, a questão de outra importação que recebeu a figura.

    Cada trecho acrescentado deixou âncoras com a execução e o item no `metadataJson`
    (`prisma-scan-approval.ts`) — o item que entrou como *já no acervo* não deixou nenhuma, e
    por isso não tira o texto de ninguém.
  */
  async listAppendedPieces(runId: string): Promise<readonly AppendedPieces[]> {
    const links = await prisma.documentNodeAnchor.findMany({
      where: {
        // A âncora da resolução do livro de resoluções não é trecho de corpo: quem a desfaz é
        // `revertResolutions`, que também devolve a Resolução ao que era.
        sourceAnchor: {
          AND: [
            { metadataJson: { contains: `"scanRunId":${JSON.stringify(runId)}` } },
            { NOT: { metadataJson: { contains: CROSS_RESOLUTION_ANCHOR } } },
            // Nem a da resposta do fim do livro: quem a desfaz é `revertAnswers`.
            { NOT: { metadataJson: { contains: CROSS_ANSWER_ANCHOR } } },
          ],
        },
        documentNode: {
          deletedAt: null,
          OR: [{ createdByScanRunId: null }, { createdByScanRunId: { not: runId } }],
        },
      },
      orderBy: { sortOrder: "asc" },
      select: { documentNodeId: true, sourceAnchorId: true, sourceAnchor: { select: { metadataJson: true } } },
    });

    const byNode = new Map<string, { itemKeys: string[]; anchorIds: string[] }>();
    for (const link of links) {
      const entry = byNode.get(link.documentNodeId) ?? { itemKeys: [], anchorIds: [] };
      const itemKey = itemKeyOf(link.sourceAnchor.metadataJson);
      if (itemKey !== null && !entry.itemKeys.includes(itemKey)) entry.itemKeys.push(itemKey);
      entry.anchorIds.push(link.sourceAnchorId);
      byNode.set(link.documentNodeId, entry);
    }
    return [...byNode].map(([nodeId, entry]) => ({ nodeId, ...entry }));
  }

  /**
   * Tira de cada nó os trechos e as âncoras que a importação pôs ali, numa transação: o corpo (ou
   * o enunciado, quando o nó é de questão) volta a ser o que era, com o estado anterior no
   * histórico, e a âncora que ficou sem dono sai.
   *
   * Devolve as questões cujo enunciado mudou: revalidá-las é do caso de uso (D65), depois de a
   * transação fechar.
   */
  async detachPieces(entries: readonly DetachedPieces[]): Promise<readonly string[]> {
    if (entries.length === 0) return [];
    const changedQuestions: string[] = [];
    await prisma.$transaction(
      async (tx) => {
        for (const entry of entries) {
          const node = await tx.documentNode.findUniqueOrThrow({
            where: { id: entry.nodeId },
            select: { title: true, bodyLatex: true, question: { select: { id: true, statementLatex: true } } },
          });

          if (node.question) {
            const statementLatex = removeFromBody(node.question.statementLatex, entry.pieces);
            if (statementLatex !== node.question.statementLatex) {
              // A questão não é desta importação: o enunciado de antes fica no Histórico dela (B5).
              await appendQuestionRevision(tx, {
                questionId: node.question.id,
                origin: "SYSTEM",
                summary: "enunciado do scan retirado com a importação",
              });
              await tx.question.update({ where: { id: node.question.id }, data: { statementLatex } });
              changedQuestions.push(node.question.id);
            }
          } else {
            const bodyLatex = removeFromBody(node.bodyLatex, entry.pieces);
            if (bodyLatex !== node.bodyLatex) {
              await appendNodeRevision(tx, {
                nodeId: entry.nodeId,
                origin: "SYSTEM",
                summary: "corpo do scan retirado com a importação",
                snapshot: node,
              });
              await tx.documentNode.update({ where: { id: entry.nodeId }, data: { bodyLatex } });
            }
          }

          const leaving = new Set(entry.anchorIds);
          const links = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: entry.nodeId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true },
          });
          const staying = links
            .filter((link) => !leaving.has(link.sourceAnchorId) && isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, entry.nodeId, planNodeAnchors(staying));
          // A âncora do trecho não serve a mais ninguém: sem ela, a reimportação não acha "já no acervo".
          await tx.sourceAnchor.deleteMany({
            where: {
              id: { in: [...leaving] },
              nodeAnchors: { none: {} },
              nodes: { none: {} },
              questions: { none: {} },
            },
          });
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return changedQuestions;
  }

  /*
    As questões em que a execução escreveu a Resolução (ADR 0013): as âncoras `SOLUTION` que ela
    deixou, e o que mexeu na questão depois.

    "Editada depois" é a revisão de pessoa (ou de agente a mando dela) com número maior que o da
    revisão que a aprovação gravou — a história guarda o estado **anterior** a cada gravação, então
    a edição de hoje deixa uma revisão `USER` com número maior que a de ontem. Sem a revisão da
    aprovação (alguém a apagou), vale a data da âncora.
  */
  async listResolutionWrites(runId: string): Promise<readonly WrittenResolution[]> {
    const links = await prisma.documentNodeAnchor.findMany({
      where: {
        role: "SOLUTION",
        documentNode: { deletedAt: null, questionId: { not: null } },
        sourceAnchor: {
          AND: [
            { metadataJson: { contains: `"scanRunId":${JSON.stringify(runId)}` } },
            { metadataJson: { contains: CROSS_RESOLUTION_ANCHOR } },
          ],
        },
      },
      select: {
        documentNodeId: true,
        sourceAnchor: { select: { createdAt: true } },
        documentNode: {
          select: {
            originalLabel: true,
            questionId: true,
            question: { select: { solutionLatex: true } },
            parent: { select: { originalLabel: true, kind: true } },
          },
        },
      },
    });

    const byNode = new Map<string, { link: (typeof links)[number]; createdAt: Date }>();
    for (const link of links) {
      const known = byNode.get(link.documentNodeId);
      if (!known || link.sourceAnchor.createdAt < known.createdAt) {
        byNode.set(link.documentNodeId, { link, createdAt: link.sourceAnchor.createdAt });
      }
    }

    const written: WrittenResolution[] = [];
    for (const [nodeId, { link, createdAt }] of byNode) {
      const node = link.documentNode;
      const questionId = node.questionId;
      if (questionId === null) continue;

      const revisions = await prisma.revision.findMany({
        where: { entityType: "QUESTION", entityId: questionId },
        select: { revisionNumber: true, origin: true, summary: true, createdAt: true },
      });
      const ours = revisions
        .filter(
          (revision) =>
            revision.origin === "SYSTEM" &&
            revision.summary.startsWith(RESOLUTION_REVISION_SOURCE) &&
            revision.summary.includes(runTag(runId)),
        )
        .sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
      const editedAfter = revisions.some(
        (revision) =>
          BY_HAND.includes(revision.origin) &&
          (ours ? revision.revisionNumber > ours.revisionNumber : revision.createdAt > createdAt),
      );

      const own = node.originalLabel ?? "";
      const label = node.parent?.kind === "QUESTION" ? `${node.parent.originalLabel ?? ""} ${own}`.trim() : own;
      written.push({ questionId, nodeId, label, solutionLatex: node.question?.solutionLatex ?? "", editedAfter });
    }
    return written;
  }

  /**
   * Desfaz a escrita nas questões que a remoção liberou: a Resolução volta ao que era (a revisão
   * de antes fica no Histórico), as âncoras `SOLUTION` desta execução saem, e as tags também.
   * Devolve as questões mudadas: revalidá-las é do caso de uso, depois da transação.
   */
  async revertResolutions(runId: string, reverts: ResolutionRevertPlan["revert"]): Promise<readonly string[]> {
    if (reverts.length === 0) return [];
    const changed: string[] = [];
    await prisma.$transaction(
      async (tx) => {
        for (const entry of reverts) {
          const question = await tx.question.findUnique({ where: { id: entry.questionId }, select: { solutionLatex: true } });
          if (!question) continue;
          if (question.solutionLatex !== entry.solutionLatex) {
            await appendQuestionRevision(tx, {
              questionId: entry.questionId,
              origin: "SYSTEM",
              summary: `${RESOLUTION_REVISION_SOURCE}: trecho retirado com a importação ${runTag(runId)}`,
            });
            await tx.question.update({ where: { id: entry.questionId }, data: { solutionLatex: entry.solutionLatex } });
          }

          const links = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: entry.nodeId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true, sourceAnchor: { select: { metadataJson: true } } },
          });
          const leaving = links.filter(
            (link) =>
              link.role === "SOLUTION" &&
              (link.sourceAnchor.metadataJson ?? "").includes(`"scanRunId":${JSON.stringify(runId)}`) &&
              (link.sourceAnchor.metadataJson ?? "").includes(CROSS_RESOLUTION_ANCHOR),
          );
          const leavingIds = new Set(leaving.map((link) => link.sourceAnchorId));
          const staying = links
            .filter((link) => !leavingIds.has(link.sourceAnchorId) && isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, entry.nodeId, planNodeAnchors(staying));
          await tx.sourceAnchor.deleteMany({
            where: { id: { in: [...leavingIds] }, nodeAnchors: { none: {} }, nodes: { none: {} }, questions: { none: {} } },
          });

          await tx.questionTag.deleteMany({
            where: { questionId: entry.questionId, tag: { name: { in: [RESOLUTION_BOOK_TAG, RESOLUTION_REVIEW_TAG] } } },
          });
          changed.push(entry.questionId);
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return changed;
  }

  /*
    As questões em que a execução escreveu a Resposta do fim do livro (ADR 0017): as âncoras `ANSWER` que
    ela deixou, e o que mexeu na questão depois. "Editada depois" é a revisão de pessoa com número maior
    que o da revisão que a aprovação gravou — a mesma regra da Resolução.
  */
  async listAnswerWrites(runId: string): Promise<readonly WrittenAnswer[]> {
    const links = await prisma.documentNodeAnchor.findMany({
      where: {
        role: "ANSWER",
        documentNode: { deletedAt: null, questionId: { not: null } },
        sourceAnchor: {
          AND: [
            { metadataJson: { contains: `"scanRunId":${JSON.stringify(runId)}` } },
            { metadataJson: { contains: CROSS_ANSWER_ANCHOR } },
          ],
        },
      },
      select: {
        documentNodeId: true,
        sourceAnchor: { select: { createdAt: true } },
        documentNode: { select: { originalLabel: true, questionId: true, parent: { select: { originalLabel: true, kind: true } } } },
      },
    });

    const byNode = new Map<string, { node: (typeof links)[number]["documentNode"]; createdAt: Date }>();
    for (const link of links) {
      const known = byNode.get(link.documentNodeId);
      if (!known || link.sourceAnchor.createdAt < known.createdAt) byNode.set(link.documentNodeId, { node: link.documentNode, createdAt: link.sourceAnchor.createdAt });
    }

    const written: WrittenAnswer[] = [];
    for (const [nodeId, { node, createdAt }] of byNode) {
      const questionId = node.questionId;
      if (questionId === null) continue;
      const revisions = await prisma.revision.findMany({
        where: { entityType: "QUESTION", entityId: questionId },
        select: { revisionNumber: true, origin: true, summary: true, createdAt: true },
      });
      const ours = revisions
        .filter((revision) => revision.origin === "SYSTEM" && revision.summary.startsWith(ANSWER_REVISION_SOURCE) && revision.summary.includes(runTag(runId)))
        .sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
      const editedAfter = revisions.some(
        (revision) => BY_HAND.includes(revision.origin) && (ours ? revision.revisionNumber > ours.revisionNumber : revision.createdAt > createdAt),
      );
      const own = node.originalLabel ?? "";
      const label = node.parent?.kind === "QUESTION" ? `${node.parent.originalLabel ?? ""} ${own}`.trim() : own;
      written.push({ questionId, nodeId, label, editedAfter });
    }
    return written;
  }

  /**
   * Desfaz a escrita nas questões que a remoção liberou: a Resposta volta a ficar vazia (a revisão de antes
   * fica no Histórico), as âncoras `ANSWER` desta execução saem, e a tag também.
   */
  async revertAnswers(runId: string, reverts: AnswerRevertPlan["revert"]): Promise<readonly string[]> {
    if (reverts.length === 0) return [];
    const changed: string[] = [];
    await prisma.$transaction(
      async (tx) => {
        for (const entry of reverts) {
          const question = await tx.question.findUnique({ where: { id: entry.questionId }, select: { answerLatex: true } });
          if (!question) continue;
          if (question.answerLatex !== "") {
            await appendQuestionRevision(tx, {
              questionId: entry.questionId,
              origin: "SYSTEM",
              summary: `${ANSWER_REVISION_SOURCE}: resposta retirada com a importação ${runTag(runId)}`,
            });
            await tx.question.update({ where: { id: entry.questionId }, data: { answerLatex: "" } });
          }
          const links = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: entry.nodeId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true, sourceAnchor: { select: { metadataJson: true } } },
          });
          const leaving = links.filter(
            (link) =>
              link.role === "ANSWER" &&
              (link.sourceAnchor.metadataJson ?? "").includes(`"scanRunId":${JSON.stringify(runId)}`) &&
              (link.sourceAnchor.metadataJson ?? "").includes(CROSS_ANSWER_ANCHOR),
          );
          const leavingIds = new Set(leaving.map((link) => link.sourceAnchorId));
          const staying = links
            .filter((link) => !leavingIds.has(link.sourceAnchorId) && isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, entry.nodeId, planNodeAnchors(staying));
          await tx.sourceAnchor.deleteMany({
            where: { id: { in: [...leavingIds] }, nodeAnchors: { none: {} }, nodes: { none: {} }, questions: { none: {} } },
          });
          await tx.questionTag.deleteMany({ where: { questionId: entry.questionId, tag: { name: ANSWER_BOOK_TAG } } });
          changed.push(entry.questionId);
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return changed;
  }

  /**
   * Exclusão lógica, como qualquer nó apagado na árvore: reversível enquanto a lixeira não for
   * esvaziada. Numa transação só — apagar metade de uma importação seria pior que não apagar —, em
   * pedaços que o SQLite aceita, e com o mesmo instante em todos (a lixeira agrupa por ele).
   */
  async sendToTrash(nodeIds: readonly string[]): Promise<void> {
    if (nodeIds.length === 0) return;
    const deletedAt = new Date();
    await prisma.$transaction(async (tx) => {
      for (const ids of inChunks(nodeIds)) {
        await tx.documentNode.updateMany({ where: { id: { in: ids } }, data: { deletedAt } });
      }
    });
  }
}
