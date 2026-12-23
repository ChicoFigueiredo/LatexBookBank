import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import { isCause, type Cause } from "../domain/cause";
import type { TreeRow } from "../domain/item";
import { conventionOf } from "../domain/numeric-convention";
import type {
  ConferenceStore,
  ItemRecord,
  LoadedPublication,
  PreviousItem,
} from "../application/ports";

/**
 * A Conferência no banco: a árvore do livro de um lado (leitura) e os itens e células do Math Derive
 * do outro. Reconferir um item **substitui** as células dele, mas carrega a confirmação e a causa que
 * uma pessoa marcou nas células que não mudaram (o chamador já decidiu isso em `carried`).
 */
export class PrismaConferenceStore implements ConferenceStore {
  async loadPublication(publicationId: string): Promise<LoadedPublication | null> {
    const publication = await prisma.publication.findUnique({
      where: { id: publicationId },
      select: { id: true, title: true, decimalSeparator: true, thousandsSeparator: true },
    });
    if (publication === null) return null;

    // Sem `include`: o Prisma monta a relação com um `IN` de todos os ids, e o SQLite recusa mais
    // parâmetros do que aceita (o mesmo erro que derrubou o resumo do livro). As questões e as
    // alternativas vêm por filtro de relação, que vira JOIN, e se juntam aqui.
    const nodes = await prisma.documentNode.findMany({
      where: { publicationId, deletedAt: null },
      select: {
        id: true,
        parentId: true,
        kind: true,
        title: true,
        originalLabel: true,
        bodyLatex: true,
        sortKey: true,
        questionId: true,
      },
    });
    const questions = await prisma.question.findMany({
      where: { node: { is: { publicationId, deletedAt: null } } },
      select: { id: true, statementLatex: true, answerLatex: true, solutionLatex: true },
    });
    const options = await prisma.questionOption.findMany({
      where: { isCorrect: true, question: { node: { is: { publicationId, deletedAt: null } } } },
      orderBy: { sortKey: "asc" },
      select: { questionId: true, statementLatex: true },
    });
    const correct = new Map<string, string[]>();
    for (const option of options) {
      if (option.statementLatex) correct.set(option.questionId, [...(correct.get(option.questionId) ?? []), option.statementLatex]);
    }
    const byQuestion = new Map(questions.map((q) => [q.id, q]));

    const rows: TreeRow[] = nodes.map((node) => {
      const question = node.questionId === null ? undefined : byQuestion.get(node.questionId);
      return {
        id: node.id,
        parentId: node.parentId,
        kind: node.kind,
        title: node.title,
        originalLabel: node.originalLabel,
        bodyLatex: node.bodyLatex,
        sortKey: node.sortKey,
        question: question
          ? {
              statementLatex: question.statementLatex,
              answerLatex: question.answerLatex,
              solutionLatex: question.solutionLatex,
              correctOptions: correct.get(question.id) ?? [],
            }
          : null,
      };
    });

    return {
      id: publication.id,
      title: publication.title,
      convention: conventionOf(publication.decimalSeparator, publication.thousandsSeparator),
      rows,
    };
  }

  async previousItems(publicationId: string): Promise<ReadonlyMap<string, PreviousItem>> {
    const items = await prisma.mathDeriveItem.findMany({
      where: { publicationId },
      select: {
        nodeId: true,
        itemHash: true,
        cells: {
          select: {
            position: true,
            cellJson: true,
            confirmedBy: true,
            confirmedAt: true,
            cause: true,
            causeNote: true,
            causeBy: true,
            causeAt: true,
            proposedCause: true,
            proposedReason: true,
            proposedFixJson: true,
            proposedBy: true,
            proposedAt: true,
            redoRequestedAt: true,
          },
        },
      },
    });
    return new Map(
      items.map((item) => [
        item.nodeId,
        {
          itemHash: item.itemHash,
          cells: item.cells.map((cell) => ({
            ...cell,
            cause: cell.cause !== null && isCause(cell.cause) ? (cell.cause as Cause) : null,
          })),
        },
      ]),
    );
  }

  async saveItem(record: ItemRecord): Promise<void> {
    const data = {
      publicationId: record.publicationId,
      itemKey: record.item.id,
      kind: record.item.tipo,
      itemJson: JSON.stringify(record.item),
      itemHash: record.item.hash,
      aiModel: record.aiModel,
      instructionsDigest: record.instructionsDigest,
      engineVersion: record.engineVersion,
      conferredAt: new Date(),
    };
    await prisma.$transaction(async (tx) => {
      const item = await tx.mathDeriveItem.upsert({
        where: { nodeId: record.nodeId },
        create: { nodeId: record.nodeId, ...data },
        update: data,
        select: { id: true },
      });
      await tx.mathDeriveCell.deleteMany({ where: { itemId: item.id } });
      await tx.mathDeriveCell.createMany({
        data: record.cells.map((cell) => ({
          itemId: item.id,
          position: cell.position,
          chave: cell.chave,
          role: cell.cell.papel,
          cellJson: JSON.stringify(cell.cell),
          engineUnicode: cell.engineUnicode,
          engineLatex: cell.engineLatex,
          expectedJson: cell.expectedJson,
          verdict: cell.verdict,
          unicodeOutput: cell.unicodeOutput,
          latexOutput: cell.latexOutput,
          unicodeSeal: cell.unicodeSeal,
          latexSeal: cell.latexSeal,
          parity: cell.parity,
          notesJson: cell.notes.length > 0 ? JSON.stringify(cell.notes) : null,
          suspicion: cell.suspicion,
          comparisonNote: cell.comparison,
          level: cell.level,
          confirmedBy: cell.carried?.confirmedBy ?? null,
          confirmedAt: cell.carried?.confirmedAt ?? null,
          cause: cell.carried?.cause ?? null,
          causeNote: cell.carried?.causeNote ?? null,
          causeBy: cell.carried?.causeBy ?? null,
          causeAt: cell.carried?.causeAt ?? null,
          suggestedCause: cell.suggestedCause,
          proposedCause: cell.carried?.proposedCause ?? null,
          proposedReason: cell.carried?.proposedReason ?? null,
          proposedFixJson: cell.carried?.proposedFixJson ?? null,
          proposedBy: cell.carried?.proposedBy ?? null,
          proposedAt: cell.carried?.proposedAt ?? null,
          redoRequestedAt: cell.carried?.redoRequestedAt ?? null,
        })),
      });
    });
  }
}
