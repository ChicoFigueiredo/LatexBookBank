import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { isAnchorRole, planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import { ApprovalConflictError, type ApprovalSummary, type ScanApprovalWriter } from "@modules/scan/application/approve-scan";
import { ANSWER_BOOK_TAG, ANSWER_REVISION_SOURCE } from "@modules/scan/domain/answer-write";

import { runTag } from "./prisma-resolution-approval";

type ExecuteInput = Parameters<NonNullable<ScanApprovalWriter["executeAnswers"]>>[0];

/** O que a execução marca em cada âncora que cria, para a remoção achá-las depois. */
export const CROSS_ANSWER_ANCHOR = '"crossAnswer":true';

/**
 * A aprovação das respostas de fim de livro, numa transação (ADR 0017): a Resposta de cada questão
 * recebe o texto do livro, com a revisão de antes, a âncora `ANSWER` para o PDF desta execução e a tag
 * `resposta-do-livro`. Só escreve onde a Resposta está vazia: o que alguém escreveu fica como está.
 */
export async function executeAnswerApproval({ run, profile, plan, now }: ExecuteInput): Promise<ApprovalSummary> {
  const extractionMethod = `scan:${profile.id}@${profile.version}`;

  return prisma.$transaction(
    async (tx) => {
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
      const workspaces = new Map<string, string>();
      const workspaceOf = async (nodeId: string): Promise<string> => {
        const known = workspaces.get(nodeId);
        if (known) return known;
        const node = await tx.documentNode.findUniqueOrThrow({
          where: { id: nodeId },
          select: { publication: { select: { workspaceId: true } } },
        });
        workspaces.set(nodeId, node.publication.workspaceId);
        return node.publication.workspaceId;
      };

      for (const step of plan.steps) {
        // Só marca item que ainda não tem nó: se algum já tem, outra aprovação gravou antes (#247).
        const marked = await tx.scanItem.updateMany({
          where: { runId: run.id, id: { in: [...step.itemIds] }, documentNodeId: null },
          data: { documentNodeId: step.nodeId, approvedAt: now, reviewState: "APPROVED" },
        });
        if (marked.count !== new Set(step.itemIds).size) throw new ApprovalConflictError();
        summary.materializedItems += step.itemIds.length;

        for (const part of step.parts) {
          // A Resposta que a questão ganhou depois do plano (outra aprovação, uma edição) não se sobrescreve.
          const current = await tx.question.findUniqueOrThrow({ where: { id: part.questionId }, select: { answerLatex: true, solutionLatex: true } });
          if ((part.field === "solution" ? current.solutionLatex : current.answerLatex).trim() !== "") continue;

          const isParent = part.nodeId === step.nodeId;
          const marks: SubquestionMarks = {
            tags: [ANSWER_BOOK_TAG],
            invalid: false,
            note: [`${part.field === "solution" ? "resolução" : "resposta"} do exercício ${part.label} do fim do livro ${runTag(run.id)}`, ...(isParent ? step.notes : [])].join(". "),
          };
          // A revisão guarda a questão **antes** da escrita: é o que o Histórico restaura.
          await applySubquestionMarks(tx, {
            workspaceId: await workspaceOf(part.nodeId),
            questionId: part.questionId,
            marks,
            source: ANSWER_REVISION_SOURCE,
          });
          await tx.question.update({
            where: { id: part.questionId },
            data: part.field === "solution" ? { solutionLatex: part.answerLatex } : { answerLatex: part.answerLatex },
          });

          const existing = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: part.nodeId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true },
          });
          const added: NodeAnchorLink[] = [];
          for (const region of step.anchors) {
            const anchor = await tx.sourceAnchor.create({
              data: {
                publicationId: run.publicationId,
                sourceAssetId: run.sourceAssetId,
                pageNumber: region.pageNumber,
                xNormalized: region.box.x,
                yNormalized: region.box.y,
                widthNormalized: region.box.width,
                heightNormalized: region.box.height,
                sourceText: step.sourceText.slice(0, 20_000),
                extractionMethod,
                extractionModel: run.mathModel,
                metadataJson: JSON.stringify({ scanRunId: run.id, itemKey: step.itemKey, role: "ANSWER", crossAnswer: true }),
              },
              select: { id: true },
            });
            added.push({ sourceAnchorId: anchor.id, role: "ANSWER" });
          }
          summary.anchors += added.length;
          const kept = existing
            .filter((link) => isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, part.nodeId, planNodeAnchors([...kept, ...added]));
          summary.answers++;
        }
        // Os recortes das figuras do comentário passam a ser da questão de primeiro nível, que compõe as filhas.
        if (step.figureAssetIds.length > 0) {
          await tx.asset.updateMany({ where: { id: { in: [...step.figureAssetIds] }, questionId: null }, data: { questionId: step.ownerQuestionId } });
        }
      }

      // O que não foi escrito aparece na revisão da captura: o diagnóstico do item diz por quê.
      for (const entry of plan.skipped) {
        await tx.scanItem.updateMany({
          where: { runId: run.id, id: entry.itemId, documentNodeId: null },
          data: {
            diagnosticJson: JSON.stringify({ status: "suspicious", reasons: [entry.reason], facts: { answerNotWritten: true } }),
          },
        });
      }

      const pending = await tx.scanItem.count({
        where: { runId: run.id, kind: "ANSWER", documentNodeId: null, reviewState: { not: "REJECTED" } },
      });
      if (pending === 0) await tx.scanRun.update({ where: { id: run.id }, data: { state: "APPROVED" } });

      return summary;
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
