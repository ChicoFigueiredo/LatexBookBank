import "server-only";

import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { prisma } from "@infrastructure/database/sqlite/client";

import type { EditedCell, PanelStore, StoredPanelCell } from "../application/panel-ports";
import { isCause, type Cause, type CellLevel } from "../domain/cause";
import type { ProposedFix } from "../domain/cause-proposal";
import type { Expected } from "../domain/cell";
import type { Verdict } from "../domain/engine";
import type { PanelErrata } from "../domain/panel";

const causeOrNull = (value: string | null): Cause | null =>
  value !== null && isCause(value) ? value : null;

/** O estado da questão no Histórico, antes de uma correção de captura. */
export async function recordCaptureRevision(questionId: string, summary: string): Promise<void> {
  await prisma.$transaction((tx) =>
    appendQuestionRevision(tx, { questionId, origin: "USER", summary }),
  );
}

/** As células de poucos nós (a questão aberta), sem varrer o livro. */
export class PrismaPanelStore implements PanelStore {
  async cellsOf(nodeIds: readonly string[]): Promise<readonly StoredPanelCell[]> {
    const items = await prisma.mathDeriveItem.findMany({
      where: { nodeId: { in: [...nodeIds] } },
      orderBy: { itemKey: "asc" },
      select: {
        nodeId: true,
        itemKey: true,
        itemHash: true,
        cells: { where: { role: { not: "texto" } }, orderBy: { position: "asc" } },
      },
    });
    return items.flatMap((item) =>
      item.cells.map((row): StoredPanelCell => {
        const cell = JSON.parse(row.cellJson) as { latex?: unknown };
        const proposed = causeOrNull(row.proposedCause);
        return {
          id: row.id,
          itemHash: item.itemHash,
          cellJson: row.cellJson,
          chave: row.chave,
          nodeId: item.nodeId,
          itemKey: item.itemKey,
          position: row.position,
          role: row.role,
          bookLatex: typeof cell.latex === "string" ? cell.latex : "",
          unicode: row.engineUnicode ?? "",
          latex: row.engineLatex ?? "",
          expected: row.expectedJson ? (JSON.parse(row.expectedJson) as Expected) : null,
          suspicion: row.suspicion,
          storedVerdict: row.verdict as Verdict | null,
          storedOutput: row.unicodeOutput,
          level: row.level as CellLevel | null,
          confirmedBy: row.confirmedBy,
          cause: causeOrNull(row.cause),
          causeNote: row.causeNote,
          suggestedCause: causeOrNull(row.suggestedCause),
          proposal:
            proposed === null
              ? null
              : {
                  cause: proposed,
                  reason: row.proposedReason ?? "",
                  fix: row.proposedFixJson ? (JSON.parse(row.proposedFixJson) as ProposedFix) : {},
                },
        };
      }),
    );
  }

  async errataOf(nodeIds: readonly string[]): Promise<readonly PanelErrata[]> {
    return prisma.errataNote.findMany({
      where: { question: { is: { node: { is: { id: { in: [...nodeIds] } } } } } },
      orderBy: { chave: "asc" },
      select: { chave: true, bookAnswer: true, correctAnswer: true, note: true },
    });
  }

  async saveEditedCell({ id, cellJson, result, unicode, latex }: EditedCell): Promise<void> {
    await prisma.mathDeriveCell.update({
      where: { id },
      data: {
        cellJson,
        engineUnicode: unicode,
        engineLatex: latex,
        verdict: result.veredito,
        unicodeOutput: result.saida_unicode,
        latexOutput: result.saida_latex,
        unicodeSeal: result.selo_unicode,
        latexSeal: result.selo_latex,
        parity: result.paridade,
        notesJson: result.notas.length > 0 ? JSON.stringify(result.notas) : null,
        comparisonNote: result.igualdade_motor ?? null,
        // A proposta e a sugestão falavam da fonte antiga.
        suggestedCause: null,
        proposedCause: null,
        proposedReason: null,
        proposedFixJson: null,
        proposedBy: null,
        proposedAt: null,
        redoRequestedAt: null,
      },
    });
  }
}
