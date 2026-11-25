import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { Tx } from "@infrastructure/database/sqlite/transaction";
import type { CorrectionCandidate, CorrectionPlan } from "@modules/questions/application/correct-subquestions";
import type { AnswerPlan, FigureMatchCandidate, FigureMatchStore } from "@modules/questions/application/match-subquestion-figures";
import { afterQuestionChanged, type QuestionValidation } from "@modules/questions/application/validate-question";
import { isQuestionType } from "@modules/questions/domain/question-type";
import { SUBQUESTIONS_REVIEW_TAG } from "@modules/questions/domain/subquestion-marks";
import { tagKey } from "@modules/questions/domain/tag";
import { PrismaSubquestionCorrection } from "@modules/questions/infrastructure/prisma-subquestion-correction";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";

const PAGE = 100;

/**
 * O armazenamento do emparelhamento das figuras: lê as questões marcadas `subquestoes-revisar`
 * (com as filhas e o motivo da última revisão) e escreve de dois jeitos.
 *
 * O enunciado ainda sem filhas se divide pelo mesmo passo da correção (`PrismaSubquestionCorrection`),
 * que cria as filhas, grava o motivo, tira a tag que já não vale e revalida. A resposta que já tem
 * filhas é regravada aqui: a resposta de cada filha e o que sobra no pai, na mesma transação do
 * motivo (a revisão guarda o estado de **antes**).
 */
export class PrismaFigureMatching implements FigureMatchStore {
  private readonly correction: PrismaSubquestionCorrection;
  private readonly validation: QuestionValidation = new PrismaValidationWriter();
  private readonly workspaces = new Map<string, string>();

  constructor(private readonly source = "Emparelhamento das figuras") {
    this.correction = new PrismaSubquestionCorrection(source);
  }

  publicationTitle(publicationId: string): Promise<string> {
    return this.correction.publicationTitle(publicationId);
  }

  async candidates(publicationId: string): Promise<readonly FigureMatchCandidate[]> {
    const rows: Awaited<ReturnType<typeof this.page>> = [];
    for (let cursor: string | null = null; ; ) {
      const page: Awaited<ReturnType<typeof this.page>> = await this.page(publicationId, cursor);
      rows.push(...page);
      if (page.length < PAGE) break;
      cursor = page[page.length - 1]?.id ?? null;
    }

    const out: FigureMatchCandidate[] = [];
    for (const row of rows) {
      const question = row.question;
      if (question === null || !isQuestionType(question.type)) continue;
      const note = await prisma.revision.findFirst({
        where: { entityType: "QUESTION", entityId: question.id, origin: "SYSTEM", summary: { contains: "A revisar:" } },
        orderBy: { revisionNumber: "desc" },
        select: { summary: true },
      });
      out.push({
        publicationId,
        nodeId: row.id,
        questionId: question.id,
        originalLabel: row.originalLabel,
        input: {
          type: question.type,
          statementLatex: question.statementLatex,
          answerLatex: question.answerLatex,
          solutionLatex: question.solutionLatex,
          options: question.options,
        },
        tags: question.tags.map((link) => link.tag.name),
        children: row.children.flatMap((child) =>
          child.question === null
            ? []
            : [{ questionId: child.question.id, originalLabel: child.originalLabel, answerLatex: child.question.answerLatex }],
        ),
        reviewNote: note?.summary ?? null,
      });
    }
    return out;
  }

  private page(publicationId: string, cursor: string | null) {
    return prisma.documentNode.findMany({
      where: {
        publicationId,
        kind: "QUESTION",
        deletedAt: null,
        questionId: { not: null },
        OR: [{ parentId: null }, { parent: { kind: { not: "QUESTION" } } }],
        question: { tags: { some: { tag: { name: SUBQUESTIONS_REVIEW_TAG } } } },
      },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor === null ? {} : { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        originalLabel: true,
        question: {
          select: {
            id: true,
            type: true,
            statementLatex: true,
            answerLatex: true,
            solutionLatex: true,
            options: { orderBy: { sortKey: "asc" }, select: { statementLatex: true, isCorrect: true } },
            tags: { select: { tag: { select: { name: true } } } },
          },
        },
        children: {
          where: { kind: "QUESTION", deletedAt: null, questionId: { not: null } },
          orderBy: { sortKey: "asc" },
          select: { originalLabel: true, question: { select: { id: true, answerLatex: true } } },
        },
      },
    });
  }

  applyRestructure(candidate: CorrectionCandidate, plan: Extract<CorrectionPlan, { readonly action: "restructure" }>): Promise<void> {
    return this.correction.apply(candidate, plan);
  }

  async applyAnswers(candidate: FigureMatchCandidate, plan: AnswerPlan): Promise<void> {
    const workspaceId = await this.workspaceOf(candidate.publicationId);

    await prisma.$transaction(
      async (tx) => {
        // O motivo primeiro: a revisão guarda o estado de **antes**.
        await applySubquestionMarks(tx, { workspaceId, questionId: candidate.questionId, marks: plan.marks, source: this.source });
        await tx.question.update({ where: { id: candidate.questionId }, data: { answerLatex: plan.parentAnswer } });
        for (const child of plan.childAnswers) {
          await tx.question.update({ where: { id: child.questionId }, data: { answerLatex: child.answerLatex } });
        }
        if (!plan.marks.tags.includes(SUBQUESTIONS_REVIEW_TAG)) await this.dropReviewTag(tx, candidate.questionId);
      },
      { timeout: 60_000, maxWait: 30_000 },
    );

    // O "Com problema" do divisor era estado derivado: a revalidação olha o texto e o apaga.
    for (const child of plan.childAnswers) await afterQuestionChanged(this.validation, child.questionId);
    await afterQuestionChanged(this.validation, candidate.questionId);
  }

  private async workspaceOf(publicationId: string): Promise<string> {
    const known = this.workspaces.get(publicationId);
    if (known !== undefined) return known;
    const row = await prisma.publication.findUniqueOrThrow({ where: { id: publicationId }, select: { workspaceId: true } });
    this.workspaces.set(publicationId, row.workspaceId);
    return row.workspaceId;
  }

  private async dropReviewTag(tx: Tx, questionId: string): Promise<void> {
    const links = await tx.questionTag.findMany({ where: { questionId }, select: { tagId: true, tag: { select: { name: true } } } });
    const stale = links.filter((link) => tagKey(link.tag.name) === tagKey(SUBQUESTIONS_REVIEW_TAG)).map((link) => link.tagId);
    if (stale.length > 0) await tx.questionTag.deleteMany({ where: { questionId, tagId: { in: stale } } });
  }
}
