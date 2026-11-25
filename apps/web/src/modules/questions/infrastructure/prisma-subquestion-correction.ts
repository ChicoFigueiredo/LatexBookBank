import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { Tx } from "@infrastructure/database/sqlite/transaction";
import { generateNKeysBetween } from "@/shared/ordering/fractional-index";
import { isAnchorRole, type NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { canHaveChild } from "@modules/document-tree/domain/tree-mutations";
import { insertNode } from "@modules/document-tree/infrastructure/prisma-node-writer";
import {
  afterQuestionChanged,
  type QuestionValidation,
} from "@modules/questions/application/validate-question";
import type {
  CorrectionCandidate,
  CorrectionPlan,
  CorrectionStore,
} from "@modules/questions/application/correct-subquestions";
import { isQuestionType } from "@modules/questions/domain/question-type";
import { planQuestion } from "@modules/questions/domain/question-blueprint";
import { SUBQUESTIONS_REVIEW_TAG } from "@modules/questions/domain/subquestion-marks";
import { tagKey } from "@modules/questions/domain/tag";
import { applySubquestionMarks } from "@modules/questions/infrastructure/prisma-subquestion-marks";
import { PrismaValidationWriter } from "@modules/questions/infrastructure/prisma-validation-writer";

const PAGE = 200;

type Writable = Exclude<CorrectionPlan, { readonly action: "keep" }>;

/** Os papéis de âncora que dizem onde a questão está na página (a resposta e a solução são de outro lugar). */
const QUESTION_ROLES = new Set(["PRIMARY", "CONTINUATION"]);

/**
 * O armazenamento da correção das subquestões: lê as questões de primeiro nível ainda sem filhas e
 * escreve cada correção numa transação própria, com as mesmas peças da árvore — `insertNode` cria o
 * nó e a questão, `writeNodeAnchors` liga a âncora, `appendQuestionRevision` guarda o antes.
 *
 * O nó e a `Question` do pai continuam os mesmos (as âncoras e a história ficam nele); as filhas
 * nascem com cópias das âncoras do pai, que é a visão que elas herdam.
 */
export class PrismaSubquestionCorrection implements CorrectionStore {
  private readonly validation: QuestionValidation = new PrismaValidationWriter();
  private readonly workspaces = new Map<string, string>();

  constructor(private readonly source = "Correção das subquestões") {}

  async publicationTitle(publicationId: string): Promise<string> {
    const row = await prisma.publication.findUniqueOrThrow({ where: { id: publicationId }, select: { title: true } });
    return row.title;
  }

  async candidates(publicationId: string): Promise<readonly CorrectionCandidate[]> {
    // Em páginas: o livro de 1.400 questões, com alternativas e tags de cada uma, passa do limite de
    // parâmetros que o SQLite aceita numa consulta só.
    const rows: Awaited<ReturnType<typeof this.page>> = [];
    for (let cursor: string | null = null; ; ) {
      const page: Awaited<ReturnType<typeof this.page>> = await this.page(publicationId, cursor);
      rows.push(...page);
      if (page.length < PAGE) break;
      cursor = page[page.length - 1]?.id ?? null;
    }

    return rows.flatMap((row) => {
      const question = row.question;
      if (question === null || !isQuestionType(question.type)) return [];
      return [
        {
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
        },
      ];
    });
  }

  private page(publicationId: string, cursor: string | null) {
    return prisma.documentNode.findMany({
      where: {
        publicationId,
        kind: "QUESTION",
        deletedAt: null,
        questionId: { not: null },
        // De primeiro nível: o pai não é questão. E sem filhas — é o que torna a correção idempotente.
        OR: [{ parentId: null }, { parent: { kind: { not: "QUESTION" } } }],
        children: { none: { kind: "QUESTION", deletedAt: null } },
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
      },
    });
  }

  async apply(candidate: CorrectionCandidate, plan: Writable): Promise<void> {
    const workspaceId = await this.workspaceOf(candidate.publicationId);

    await prisma.$transaction(
      async (tx) => {
        // O motivo e as tags primeiro: a revisão guarda o estado de **antes** da correção.
        if (plan.marks !== null) {
          await applySubquestionMarks(tx, { workspaceId, questionId: candidate.questionId, marks: plan.marks, source: this.source });
        }
        if (plan.action === "restructure") await this.restructure(tx, candidate, plan);
        if (plan.marks === null || !plan.marks.tags.includes(SUBQUESTIONS_REVIEW_TAG)) {
          await this.dropReviewTag(tx, candidate.questionId);
        }
      },
      { timeout: 60_000, maxWait: 30_000 },
    );

    // Revalida o pai e as filhas depois de escrever. O veredito do "Com problema" que o divisor deu
    // é regravado por cima: a revalidação olha o texto, e o motivo da revisão não é dele.
    const children = await prisma.documentNode.findMany({
      where: { parentId: candidate.nodeId, kind: "QUESTION", deletedAt: null, questionId: { not: null } },
      select: { questionId: true },
    });
    for (const child of children) if (child.questionId) await afterQuestionChanged(this.validation, child.questionId);
    await afterQuestionChanged(this.validation, candidate.questionId);
    if (plan.marks?.invalid === true) await this.validation.setValidationStatus(candidate.questionId, "INVALID");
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

  private async restructure(
    tx: Tx,
    candidate: CorrectionCandidate,
    plan: Extract<Writable, { readonly action: "restructure" }>,
  ): Promise<void> {
    const { restructure } = plan;
    if (!canHaveChild("QUESTION", "QUESTION")) throw new Error("A árvore não aceita questão filha de questão.");

    const parent = await tx.documentNode.findUniqueOrThrow({
      where: { id: candidate.nodeId },
      select: {
        publicationId: true,
        createdByScanRunId: true,
        anchors: {
          orderBy: { sortOrder: "asc" },
          select: {
            role: true,
            sourceAnchor: {
              select: {
                sourceAssetId: true,
                pageNumber: true,
                xNormalized: true,
                yNormalized: true,
                widthNormalized: true,
                heightNormalized: true,
                sourceText: true,
                extractionMethod: true,
                extractionModel: true,
                metadataJson: true,
              },
            },
          },
        },
        question: { select: { difficulty: true } },
      },
    });
    if (parent.question === null) throw new Error(`O nó ${candidate.nodeId} não tem questão.`);

    // O pai: o mesmo nó e a mesma `Question`. O `updatedAt` avança, como em qualquer edição.
    await tx.question.update({
      where: { id: candidate.questionId },
      data: {
        ...(restructure.type === null ? {} : { type: restructure.type }),
        statementLatex: restructure.statementLatex,
        answerLatex: restructure.answerLatex,
        solutionLatex: restructure.solutionLatex,
      },
    });

    if (restructure.options !== null) {
      // As alternativas nascem como as da criação: chaves fracionárias, na ordem da letra.
      await tx.questionOption.deleteMany({ where: { questionId: candidate.questionId } });
      const blueprint = planQuestion({ type: "MULTIPLE_CHOICE", optionCount: restructure.options.length });
      for (const [index, option] of restructure.options.entries()) {
        await tx.questionOption.create({
          data: {
            questionId: candidate.questionId,
            sortKey: blueprint.optionSortKeys[index] ?? "",
            statementLatex: option.statementLatex,
            originalLatex: option.statementLatex,
            isCorrect: option.isCorrect,
          },
        });
      }
    }

    // As filhas: na ordem do rótulo, com a visão do pai (cópias das âncoras da questão).
    const inherited = parent.anchors.filter((anchor) => QUESTION_ROLES.has(anchor.role));
    const sources = inherited.length > 0 ? inherited : parent.anchors.filter((anchor) => anchor.role !== "ANSWER" && anchor.role !== "SOLUTION");
    const sortKeys = generateNKeysBetween(null, null, restructure.parts.length);

    for (const [index, part] of restructure.parts.entries()) {
      const links: NodeAnchorLink[] = [];
      for (const anchor of sources) {
        const copy = await tx.sourceAnchor.create({
          data: {
            publicationId: parent.publicationId,
            sourceAssetId: anchor.sourceAnchor.sourceAssetId,
            pageNumber: anchor.sourceAnchor.pageNumber,
            xNormalized: anchor.sourceAnchor.xNormalized,
            yNormalized: anchor.sourceAnchor.yNormalized,
            widthNormalized: anchor.sourceAnchor.widthNormalized,
            heightNormalized: anchor.sourceAnchor.heightNormalized,
            sourceText: anchor.sourceAnchor.sourceText,
            extractionMethod: anchor.sourceAnchor.extractionMethod,
            extractionModel: anchor.sourceAnchor.extractionModel,
            metadataJson: anchor.sourceAnchor.metadataJson,
          },
          select: { id: true },
        });
        links.push({ sourceAnchorId: copy.id, role: isAnchorRole(anchor.role) ? anchor.role : "CONTINUATION" });
      }

      await insertNode(tx, {
        columns: {
          publicationId: parent.publicationId,
          parentId: candidate.nodeId,
          kind: "QUESTION",
          title: null,
          originalLabel: part.originalLabel,
          // A subquestão sai da mesma importação do pai: apagar a importação a leva junto.
          createdByScanRunId: parent.createdByScanRunId,
          sortKey: sortKeys[index] ?? "",
        },
        question: {
          columns: {
            type: "DISCURSIVE",
            difficulty: parent.question.difficulty,
            statementLatex: part.statementLatex,
            answerLatex: part.answerLatex ?? "",
            solutionLatex: part.solutionLatex ?? "",
            originalLatex: part.statementLatex,
            status: "DRAFT",
            boundToParent: part.bound,
          },
          options: [],
        },
        anchors: links,
      });
    }
  }
}
