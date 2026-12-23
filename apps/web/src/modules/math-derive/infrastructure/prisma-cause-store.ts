import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import type { CauseCell, CauseMark, CauseStore, ErrataNoteRecord, StoredProposal } from "../application/cause-ports";
import type { LoadedPublication } from "../application/ports";
import { isCause, type Cause } from "../domain/cause";
import type { ProposedFix } from "../domain/cause-proposal";
import { PrismaConferenceStore } from "./prisma-conference-store";

const causeOrNull = (value: string | null): Cause | null => (value !== null && isCause(value) ? value : null);

export class PrismaCauseStore implements CauseStore {
  loadPublication(publicationId: string): Promise<LoadedPublication | null> {
    return new PrismaConferenceStore().loadPublication(publicationId);
  }

  async loadCells(publicationId: string, chapter?: number): Promise<readonly CauseCell[]> {
    const itemWhere = {
      publicationId,
      ...(chapter === undefined ? {} : { itemKey: { startsWith: `cap${String(chapter).padStart(2, "0")}-` } }),
    };
    // Duas consultas, e não `include`: o `IN` de milhares de ids passa do limite do SQLite.
    const items = await prisma.mathDeriveItem.findMany({
      where: itemWhere,
      orderBy: { itemKey: "asc" },
      select: { id: true, nodeId: true, itemHash: true },
    });
    const cells = await prisma.mathDeriveCell.findMany({
      where: { item: { is: itemWhere }, role: { not: "texto" } },
      orderBy: { position: "asc" },
    });
    const questions = await prisma.documentNode.findMany({
      where: { publicationId, deletedAt: null, questionId: { not: null } },
      select: { id: true, questionId: true },
    });
    const questionByNode = new Map(questions.map((n) => [n.id, n.questionId]));
    const byItem = new Map<string, typeof cells>();
    for (const cell of cells) byItem.set(cell.itemId, [...(byItem.get(cell.itemId) ?? []), cell]);

    return items.flatMap((item) =>
      (byItem.get(item.id) ?? []).map((row): CauseCell => {
        const proposed = causeOrNull(row.proposedCause);
        return {
          id: row.id,
          chave: row.chave,
          nodeId: item.nodeId,
          questionId: questionByNode.get(item.nodeId) ?? null,
          itemHash: item.itemHash,
          cellJson: row.cellJson,
          verdict: row.verdict,
          parity: row.parity,
          suspicion: row.suspicion,
          level: row.level,
          engineUnicode: row.engineUnicode,
          engineLatex: row.engineLatex,
          expectedJson: row.expectedJson,
          unicodeOutput: row.unicodeOutput,
          latexOutput: row.latexOutput,
          comparison: row.comparisonNote,
          notes: row.notesJson ? (JSON.parse(row.notesJson) as string[]) : [],
          suggestedCause: causeOrNull(row.suggestedCause),
          cause: causeOrNull(row.cause),
          causeNote: row.causeNote,
          proposal:
            proposed === null
              ? null
              : {
                  cause: proposed,
                  reason: row.proposedReason ?? "",
                  fix: row.proposedFixJson ? (JSON.parse(row.proposedFixJson) as ProposedFix) : {},
                  by: row.proposedBy ?? "",
                },
        };
      }),
    );
  }

  async saveProposal(cellId: string, proposal: StoredProposal, at: Date): Promise<void> {
    await prisma.mathDeriveCell.update({
      where: { id: cellId },
      data: {
        proposedCause: proposal.cause,
        proposedReason: proposal.reason,
        proposedFixJson: JSON.stringify(proposal.fix),
        proposedBy: proposal.by,
        proposedAt: at,
      },
    });
  }

  async markCause(cellId: string, mark: CauseMark): Promise<void> {
    await prisma.mathDeriveCell.update({
      where: { id: cellId },
      data: {
        cause: mark.cause,
        causeNote: mark.note || null,
        causeBy: mark.by,
        causeAt: mark.at,
        redoRequestedAt: mark.redo ? mark.at : null,
      },
    });
  }

  async saveErrata(note: ErrataNoteRecord): Promise<void> {
    const data = { bookAnswer: note.bookAnswer, correctAnswer: note.correctAnswer, note: note.note, createdBy: note.by };
    await prisma.errataNote.upsert({
      where: { questionId_chave: { questionId: note.questionId, chave: note.chave } },
      create: { questionId: note.questionId, chave: note.chave, ...data },
      update: data,
    });
  }
}
