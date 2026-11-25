import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { Tx } from "@infrastructure/database/sqlite/transaction";
import { afterQuestionChanged, type QuestionValidation } from "@modules/questions/application/validate-question";
import type { ResplitCandidate, ResplitStore, ResplitWrite } from "@modules/questions/application/resplit-answers";
import { SUBQUESTIONS_REVIEW_TAG } from "@modules/questions/domain/subquestion-marks";
import { tagKey } from "@modules/questions/domain/tag";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";

const PAGE = 200;

/**
 * O armazenamento da repartição das respostas: lê os pais marcados com `subquestoes-revisar` e
 * escreve cada repartição numa transação. O motivo entra na história do pai pelo mesmo caminho da
 * correção (`applySubquestionMarks`, sem tags novas), antes de escrever — a revisão guarda o antes.
 */
export class PrismaAnswerResplit implements ResplitStore {
  private readonly validation: QuestionValidation = new PrismaValidationWriter();
  private readonly workspaces = new Map<string, string>();

  constructor(private readonly source = "Correção das subquestões") {}

  async publicationTitle(publicationId: string): Promise<string> {
    return (await prisma.publication.findUniqueOrThrow({ where: { id: publicationId }, select: { title: true } })).title;
  }

  async candidates(publicationId: string): Promise<readonly ResplitCandidate[]> {
    const out: ResplitCandidate[] = [];
    for (let cursor: string | null = null; ; ) {
      const rows: Awaited<ReturnType<typeof this.page>> = await this.page(publicationId, cursor);
      for (const row of rows) {
        if (row.question === null) continue;
        const children = row.children.flatMap((child) =>
          child.question === null
            ? []
            : [{ nodeId: child.id, questionId: child.question.id, originalLabel: child.originalLabel, answerLatex: child.question.answerLatex }],
        );
        if (children.length < 2) continue;
        out.push({
          publicationId,
          nodeId: row.id,
          questionId: row.question.id,
          originalLabel: row.originalLabel,
          answerLatex: row.question.answerLatex,
          children,
        });
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length - 1]?.id ?? null;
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
        question: { tags: { some: { tag: { name: SUBQUESTIONS_REVIEW_TAG } } } },
        children: { some: { kind: "QUESTION", deletedAt: null } },
      },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor === null ? {} : { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        originalLabel: true,
        question: { select: { id: true, answerLatex: true } },
        children: {
          where: { kind: "QUESTION", deletedAt: null, questionId: { not: null } },
          orderBy: { sortKey: "asc" },
          select: { id: true, originalLabel: true, question: { select: { id: true, answerLatex: true } } },
        },
      },
    });
  }

  async apply(candidate: ResplitCandidate, write: ResplitWrite): Promise<{ readonly cleared: boolean }> {
    const workspaceId = await this.workspaceOf(candidate.publicationId);

    await prisma.$transaction(
      async (tx) => {
        // A revisão primeiro: ela guarda o pai como estava, com a resposta inteira.
        await applySubquestionMarks(tx, {
          workspaceId,
          questionId: candidate.questionId,
          marks: { tags: [], invalid: false, note: write.note },
          source: this.source,
        });
        for (const [questionId, answer] of write.answers) {
          await tx.question.update({ where: { id: questionId }, data: { answerLatex: answer } });
        }
        await tx.question.update({ where: { id: candidate.questionId }, data: { answerLatex: "" } });
      },
      { timeout: 60_000, maxWait: 30_000 },
    );

    for (const child of candidate.children) await afterQuestionChanged(this.validation, child.questionId);
    await afterQuestionChanged(this.validation, candidate.questionId);

    // Nada mais pendente: o pai e as filhas passam na validação e todas as filhas têm resposta.
    const rows = await prisma.question.findMany({
      where: { id: { in: [candidate.questionId, ...candidate.children.map((child) => child.questionId)] } },
      select: { validationStatus: true },
    });
    const clean = rows.every((row) => row.validationStatus === "VALID");
    if (clean) await prisma.$transaction((tx) => this.dropReviewTag(tx, candidate.questionId));
    return { cleared: clean };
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
