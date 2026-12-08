import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { inChunks } from "@infrastructure/database/sqlite/in-chunks";
import { isAnchorRole, planNodeAnchors, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { writeNodeAnchors } from "@modules/assets/infrastructure/prisma-node-anchor-writer";
import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import {
  ApprovalConflictError,
  type ApprovalSummary,
  type ScanApprovalWriter,
} from "@modules/scan/application/approve-scan";
import type { ResolvableChild, ResolvableQuestion, ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import {
  RESOLUTION_BOOK_TAG,
  RESOLUTION_REVIEW_TAG,
  RESOLUTION_REVISION_SOURCE,
} from "@modules/scan/domain/resolution-write";

type ExecuteInput = Parameters<NonNullable<ScanApprovalWriter["executeResolutions"]>>[0];

/**
 * O que o livro de resoluções sabe do livro que ele resolve (ADR 0013): as questões de primeiro
 * nível, com o número, o capítulo, se estão na zona de exercícios e as subquestões.
 *
 * "Zona de exercícios" é o que separa o "48." do Complemento do 48 de vestibular: o item do scan
 * que deu origem ao nó diz — `EXERCISE` é do corpo do livro, `QUESTION` é da seção de vestibulares
 * (ADR 0009). Sem item de scan (a questão foi criada à mão), vale o título dos ancestrais.
 */
export async function readResolvedBook(publicationId: string): Promise<ResolvedBook | null> {
  const publication = await prisma.publication.findUnique({ where: { id: publicationId }, select: { id: true, title: true } });
  if (!publication) return null;

  const nodes = await prisma.documentNode.findMany({
    where: { publicationId, deletedAt: null },
    select: {
      id: true,
      parentId: true,
      kind: true,
      title: true,
      originalLabel: true,
      questionId: true,
      question: { select: { solutionLatex: true, answerLatex: true } },
    },
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const questionNodes = nodes.filter((node) => node.kind === "QUESTION" && node.questionId !== null);

  const scanKinds = new Map<string, string>();
  for (const ids of inChunks(questionNodes.map((node) => node.id))) {
    const rows = await prisma.scanItem.findMany({
      where: { documentNodeId: { in: ids }, kind: { in: ["EXERCISE", "QUESTION"] } },
      select: { documentNodeId: true, kind: true },
    });
    for (const row of rows) if (row.documentNodeId) scanKinds.set(row.documentNodeId, row.kind);
  }

  const ancestors = (nodeId: string) => {
    const chain: typeof nodes = [];
    let current = byId.get(nodeId)?.parentId ?? null;
    while (current !== null) {
      const node = byId.get(current);
      if (!node) break;
      chain.push(node);
      current = node.parentId;
    }
    return chain;
  };

  const childrenOf = new Map<string, ResolvableChild[]>();
  for (const node of questionNodes) {
    if (node.parentId === null || byId.get(node.parentId)?.kind !== "QUESTION") continue;
    childrenOf.set(node.parentId, [
      ...(childrenOf.get(node.parentId) ?? []),
      { nodeId: node.id, questionId: node.questionId!, label: node.originalLabel, solutionLatex: node.question?.solutionLatex ?? "", answerLatex: node.question?.answerLatex ?? "" },
    ]);
  }

  const questions: ResolvableQuestion[] = questionNodes
    .filter((node) => node.parentId === null || byId.get(node.parentId)?.kind !== "QUESTION")
    .map((node) => {
      const chain = ancestors(node.id);
      const scanKind = scanKinds.get(node.id);
      const inExercises =
        scanKind !== undefined ? scanKind === "EXERCISE" : !chain.some((ancestor) => /vestibular/i.test(ancestor.title ?? ""));
      const chapter = chain.find((ancestor) => ancestor.kind === "CHAPTER");
      // Dois níveis: a questão está num grupo ("Ejercicio N"), e o rótulo do grupo é o N da chave.
      const parent = node.parentId === null ? undefined : byId.get(node.parentId);
      const group = parent?.kind === "QUESTION_GROUP" ? parent.originalLabel : null;
      return {
        nodeId: node.id,
        questionId: node.questionId!,
        label: node.originalLabel,
        chapter: chapter?.originalLabel ?? chapter?.title ?? null,
        inExercises,
        solutionLatex: node.question?.solutionLatex ?? "",
        answerLatex: node.question?.answerLatex ?? "",
        children: childrenOf.get(node.id) ?? [],
        group,
        // Seção, grupo de exercícios e capítulo: o livro de resoluções de seções acha o grupo aqui.
        groupPath: chain.map((ancestor) => ({ kind: ancestor.kind, label: ancestor.originalLabel, title: ancestor.title })),
      };
    });

  return { publicationId, title: publication.title, questions };
}

/** O que a execução marca em cada âncora que cria, para a remoção achá-las depois. */
export const CROSS_RESOLUTION_ANCHOR = '"crossResolution":true';

const shortId = (id: string) => id.slice(0, 8);
/** A marca da execução no resumo da revisão: é por ela que a remoção acha a revisão certa. */
export const runTag = (runId: string) => `[scan ${shortId(runId)}]`;

/**
 * A aprovação cruzada, numa transação (ADR 0013): a Resolução de cada questão recebe o texto do
 * livro, com a revisão de antes, a âncora `SOLUTION` para o PDF desta execução e a tag
 * `resolucao-do-livro`. A Resposta nunca é tocada.
 */
export async function executeResolutionApproval({ run, profile, plan, now }: ExecuteInput): Promise<ApprovalSummary> {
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
        resolutionWrites: 0,
        resolutionFlagged: 0,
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
          const isParent = part.nodeId === step.nodeId;
          const flagged = isParent && step.flagged !== null;
          const marks: SubquestionMarks = {
            tags: [RESOLUTION_BOOK_TAG, ...(flagged ? [RESOLUTION_REVIEW_TAG] : [])],
            invalid: flagged,
            note: [
              `resolução do exercício ${part.label} junta à da questão ${runTag(run.id)}`,
              flagged ? `A revisar: ${step.flagged}` : null,
              ...(isParent ? step.notes : []),
            ]
              .filter((piece) => piece !== null)
              .join(". "),
          };
          // A revisão guarda a questão **antes** da escrita: é o que o Histórico restaura.
          await applySubquestionMarks(tx, {
            workspaceId: await workspaceOf(part.nodeId),
            questionId: part.questionId,
            marks,
            source: RESOLUTION_REVISION_SOURCE,
          });
          await tx.question.update({ where: { id: part.questionId }, data: { solutionLatex: part.solutionLatex } });

          const existing = await tx.documentNodeAnchor.findMany({
            where: { documentNodeId: part.nodeId },
            orderBy: { sortOrder: "asc" },
            select: { sourceAnchorId: true, role: true },
          });
          const added: NodeAnchorLink[] = [];
          for (const region of part.anchors) {
            const anchor = await tx.sourceAnchor.create({
              data: {
                // O PDF é o desta execução, e a âncora é dele — o nó que a recebe é de outro livro.
                publicationId: run.publicationId,
                sourceAssetId: run.sourceAssetId,
                pageNumber: region.pageNumber,
                xNormalized: region.box.x,
                yNormalized: region.box.y,
                widthNormalized: region.box.width,
                heightNormalized: region.box.height,
                sourceText: part.sourceText.slice(0, 20_000),
                extractionMethod,
                extractionModel: run.mathModel,
                metadataJson: JSON.stringify({
                  scanRunId: run.id,
                  itemKey: step.itemKey,
                  role: "SOLUTION",
                  crossResolution: true,
                }),
              },
              select: { id: true },
            });
            added.push({ sourceAnchorId: anchor.id, role: "SOLUTION" });
          }
          summary.anchors += added.length;
          const current = existing
            .filter((link) => isAnchorRole(link.role))
            .map((link) => ({ sourceAnchorId: link.sourceAnchorId, role: link.role as NodeAnchorLink["role"] }));
          await writeNodeAnchors(tx, part.nodeId, planNodeAnchors([...current, ...added]));

          summary.resolutionWrites++;
          if (flagged) summary.resolutionFlagged++;
        }
        // Os recortes das figuras passam a ser da questão de primeiro nível, que compõe as filhas.
        if (step.cropAssetIds.length > 0) {
          await tx.asset.updateMany({
            where: { id: { in: [...step.cropAssetIds] }, questionId: null },
            data: { questionId: step.ownerQuestionId },
          });
        }
      }

      // O que não foi escrito aparece na revisão da captura: o diagnóstico do item diz por quê.
      for (const entry of plan.skipped) {
        await tx.scanItem.updateMany({
          where: { runId: run.id, id: entry.itemId, documentNodeId: null },
          data: {
            diagnosticJson: JSON.stringify({
              status: "suspicious",
              reasons: [entry.reason],
              facts: { resolutionNotWritten: true },
            }),
          },
        });
      }

      const pending = await tx.scanItem.count({
        where: { runId: run.id, kind: "RESOLUTION", documentNodeId: null, reviewState: { not: "REJECTED" } },
      });
      if (pending === 0) await tx.scanRun.update({ where: { id: run.id }, data: { state: "APPROVED" } });

      return summary;
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
