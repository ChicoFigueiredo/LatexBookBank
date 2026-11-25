import "server-only";

import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { makeTransaction } from "@infrastructure/agent/prisma-patch-applier";
import { prisma } from "@infrastructure/database/sqlite/client";
import { inChunks } from "@infrastructure/database/sqlite/in-chunks";
import { rebalanceKeys } from "@/shared/ordering/fractional-index";
import { afterQuestionChanged } from "@modules/questions/application/validate-question";
import {
  UNDO_SPLIT_SUMMARY,
  type SplitInspection,
  type UndoSplitPlan,
  type UndoSplitStore,
} from "@modules/questions/application/undo-subquestion-split";
import { SUBQUESTIONS_AUTO_TAG, SUBQUESTIONS_REVIEW_TAG } from "@modules/questions/domain/subquestion-marks";
import { parseSnapshot } from "@modules/questions/domain/revision-diff";
import { tagKey } from "@modules/questions/domain/tag";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";

/**
 * O armazenamento do "Desfazer divisão": lê a questão-pai com as filhas e escreve o desfazer numa
 * transação só — o pai restaurado, as filhas na lixeira (a mesma marca `deletedAt` do apagar nó, um
 * instante para a subárvore inteira, que é o que a lixeira agrupa), as tags tiradas e a revisão.
 */
export class PrismaUndoSubquestionSplit implements UndoSplitStore {
  async inspect(publicationId: string, questionId: string): Promise<SplitInspection | null> {
    const parent = await prisma.documentNode.findFirst({
      where: { publicationId, questionId, kind: "QUESTION", deletedAt: null },
      select: { id: true, question: { select: { tags: { select: { tag: { select: { name: true } } } } } } },
    });
    if (parent === null || parent.question === null) return null;

    const direct = await prisma.documentNode.findMany({
      where: { parentId: parent.id, kind: "QUESTION", deletedAt: null },
      select: { id: true, questionId: true, createdAt: true },
    });

    // Os descendentes, nível a nível: a árvore de subquestões é rasa, e cada nível é uma consulta.
    const subtree: { id: string; questionId: string | null }[] = [...direct];
    for (let level = direct.map((node) => node.id); level.length > 0; ) {
      const next: { id: string; questionId: string | null }[] = [];
      for (const ids of inChunks(level)) {
        next.push(
          ...(await prisma.documentNode.findMany({
            where: { parentId: { in: ids }, deletedAt: null },
            select: { id: true, questionId: true },
          })),
        );
      }
      subtree.push(...next);
      level = next.map((node) => node.id);
    }

    const childQuestionIds = subtree.flatMap((node) => (node.questionId === null ? [] : [node.questionId]));
    let editedByUser = false;
    for (const ids of inChunks(childQuestionIds)) {
      const found = await prisma.revision.findFirst({
        where: { entityType: "QUESTION", entityId: { in: ids }, origin: "USER" },
        select: { id: true },
      });
      if (found !== null) editedByUser = true;
    }

    const revisions = await prisma.revision.findMany({
      where: { entityType: "QUESTION", entityId: questionId },
      select: { revisionNumber: true, summary: true, createdAt: true, snapshotJson: true },
    });

    return {
      nodeId: parent.id,
      tags: parent.question.tags.map((link) => link.tag.name),
      childCreatedAt: direct.map((node) => node.createdAt),
      subtreeNodeIds: subtree.map((node) => node.id),
      editedByUser,
      revisions,
    };
  }

  async apply(
    _publicationId: string,
    questionId: string,
    plan: UndoSplitPlan,
  ): Promise<{ readonly revisionNumber: number }> {
    const snapshot = parseSnapshot(plan.snapshotJson);
    const fallbackKeys = rebalanceKeys(snapshot.options.length);
    const options = snapshot.options.map((option, index) => ({
      id: option.id,
      sortKey: option.sortKey ?? (fallbackKeys[index] as string),
      statementLatex: option.statementLatex,
      isCorrect: option.isCorrect,
    }));

    const revisionNumber = await prisma.$transaction(
      async (tx) => {
        // O estado de agora vai para o Histórico antes de qualquer escrita: desfazer é uma mudança
        // como outra, e quem desfez por engano precisa de como voltar.
        const written = await appendQuestionRevision(tx, {
          questionId,
          origin: "SYSTEM",
          summary: `${UNDO_SPLIT_SUMMARY} (voltou ao estado da revisão ${plan.fromRevision})`,
        });
        if (written === null) throw new Error(`A questão ${questionId} sumiu durante o desfazer.`);

        const writer = makeTransaction(tx);
        await writer.applyFields(questionId, {
          statementLatex: snapshot.statementLatex,
          solutionLatex: snapshot.solutionLatex,
          answerLatex: snapshot.answerLatex,
          complementLatex: snapshot.complementLatex,
          nickname: snapshot.nickname,
          ...(snapshot.type === undefined ? {} : { type: snapshot.type }),
        });
        await writer.restoreOptions(questionId, options);
        await writer.applyMetadata(questionId, snapshot.metadata);
        await writer.applyTags(questionId, snapshot.tags);

        // As marcas da divisão saem mesmo que o snapshot as traga.
        const links = await tx.questionTag.findMany({
          where: { questionId },
          select: { tagId: true, tag: { select: { name: true } } },
        });
        const marks = new Set([tagKey(SUBQUESTIONS_AUTO_TAG), tagKey(SUBQUESTIONS_REVIEW_TAG)]);
        const stale = links.filter((link) => marks.has(tagKey(link.tag.name))).map((link) => link.tagId);
        if (stale.length > 0) await tx.questionTag.deleteMany({ where: { questionId, tagId: { in: stale } } });

        const deletedAt = new Date();
        for (const ids of inChunks(plan.subtreeNodeIds)) {
          await tx.documentNode.updateMany({ where: { id: { in: ids } }, data: { deletedAt } });
        }

        return written;
      },
      { timeout: 60_000, maxWait: 30_000 },
    );

    await afterQuestionChanged(new PrismaValidationWriter(), questionId);
    return { revisionNumber };
  }
}
