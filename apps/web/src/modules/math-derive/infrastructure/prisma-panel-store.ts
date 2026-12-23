import "server-only";

import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { prisma } from "@infrastructure/database/sqlite/client";
import type { MathDeriveCell } from "@/generated/prisma/client";

import type { EditedCell, PanelStore, Reconference, StoredPanelCell } from "../application/panel-ports";
import { isCause, type Cause, type CellLevel } from "../domain/cause";
import type { ProposedFix } from "../domain/cause-proposal";
import type { Expected } from "../domain/cell";
import type { Verdict } from "../domain/engine";
import type { PanelErrata } from "../domain/panel";
import { ruleMatchOfNotes } from "../domain/numeric-rules";

const causeOrNull = (value: string | null): Cause | null =>
  value !== null && isCause(value) ? value : null;

/** O estado da questão no Histórico, antes de uma correção de captura. */
export async function recordCaptureRevision(questionId: string, summary: string): Promise<void> {
  await prisma.$transaction((tx) =>
    appendQuestionRevision(tx, { questionId, origin: "USER", summary }),
  );
}

const itemSelect = { id: true, nodeId: true, itemKey: true, itemHash: true, itemJson: true } as const;

type ItemRow = { nodeId: string; itemKey: string; itemHash: string; itemJson: string };

function storedCell(item: ItemRow, row: MathDeriveCell): StoredPanelCell {
  const cell = JSON.parse(row.cellJson) as { latex?: unknown };
  const proposed = causeOrNull(row.proposedCause);
  return {
    id: row.id,
    itemHash: item.itemHash,
    itemJson: item.itemJson,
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
    matchedBy: row.notesJson ? ruleMatchOfNotes(JSON.parse(row.notesJson) as string[]) : null,
    parity: row.parity,
    redo: row.redoRequestedAt !== null,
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
}

const errataSelect = { chave: true, bookAnswer: true, correctAnswer: true, note: true } as const;

/** A Nota de errata da questão aberta e das subquestões dela: uma consulta, sem ler o livro. */
export async function errataOfNode(publicationId: string, nodeId: string): Promise<readonly PanelErrata[]> {
  return prisma.errataNote.findMany({
    where: {
      question: { is: { node: { is: { publicationId, OR: [{ id: nodeId }, { parentId: nodeId }] } } } },
    },
    orderBy: { chave: "asc" },
    select: errataSelect,
  });
}

export class PrismaPanelStore implements PanelStore {
  /** As células de poucos nós (a questão aberta), sem varrer o livro. */
  async cellsOf(nodeIds: readonly string[]): Promise<readonly StoredPanelCell[]> {
    const items = await prisma.mathDeriveItem.findMany({
      where: { nodeId: { in: [...nodeIds] } },
      orderBy: { itemKey: "asc" },
      select: {
        ...itemSelect,
        cells: { where: { role: { not: "texto" } }, orderBy: { position: "asc" } },
      },
    });
    return items.flatMap((item) => item.cells.map((row) => storedCell(item, row)));
  }

  async cellsOfChapter(publicationId: string, chapter: number): Promise<readonly StoredPanelCell[]> {
    const where = { publicationId, itemKey: { startsWith: `cap${String(chapter).padStart(2, "0")}-` } };
    // Duas consultas, e não `include`: o `IN` de milhares de ids passa do limite do SQLite.
    const items = await prisma.mathDeriveItem.findMany({ where, orderBy: { itemKey: "asc" }, select: itemSelect });
    const cells = await prisma.mathDeriveCell.findMany({
      where: { item: { is: where }, role: { not: "texto" } },
      orderBy: { position: "asc" },
    });
    const byItem = new Map<string, MathDeriveCell[]>();
    for (const cell of cells) byItem.set(cell.itemId, [...(byItem.get(cell.itemId) ?? []), cell]);
    return items.flatMap((item) => (byItem.get(item.id) ?? []).map((row) => storedCell(item, row)));
  }

  async transcribedNodes(publicationId: string): Promise<ReadonlyMap<string, string>> {
    const items = await prisma.mathDeriveItem.findMany({
      where: { publicationId },
      select: { nodeId: true, itemHash: true },
    });
    return new Map(items.map((item) => [item.nodeId, item.itemHash]));
  }

  async errataOfPublication(publicationId: string): Promise<readonly PanelErrata[]> {
    return prisma.errataNote.findMany({
      where: { question: { is: { node: { is: { publicationId } } } } },
      orderBy: { chave: "asc" },
      select: errataSelect,
    });
  }

  async saveReconference({ nodeId, item, cells, redo, at }: Reconference): Promise<void> {
    await prisma.$transaction(async (tx) => {
      for (const { id, result, level, suggestedCause } of cells) {
        await tx.mathDeriveCell.update({
          where: { id },
          data: {
            verdict: result.veredito,
            unicodeOutput: result.saida_unicode,
            latexOutput: result.saida_latex,
            unicodeSeal: result.selo_unicode,
            latexSeal: result.selo_latex,
            parity: result.paridade,
            notesJson: result.notas?.length ? JSON.stringify(result.notas) : null,
            comparisonNote: result.igualdade_motor ?? null,
            level,
            suggestedCause,
            redoRequestedAt: null,
            // A proposta era para uma divergência que deixou de existir.
            ...(result.veredito === "ok" && result.paridade !== false
              ? { proposedCause: null, proposedReason: null, proposedFixJson: null, proposedBy: null, proposedAt: null }
              : {}),
          },
        });
      }
      if (redo.length > 0) {
        await tx.mathDeriveCell.updateMany({ where: { id: { in: [...redo] } }, data: { redoRequestedAt: at } });
        // A Conferida falava do texto antigo; a Confirmada é de uma pessoa e fica.
        await tx.mathDeriveCell.updateMany({ where: { id: { in: [...redo] }, level: "CONFERIDA" }, data: { level: null } });
      }
      if (item !== null) {
        await tx.mathDeriveItem.update({ where: { nodeId }, data: { itemJson: item.json, itemHash: item.hash } });
      }
    });
  }

  async errataOf(nodeIds: readonly string[]): Promise<readonly PanelErrata[]> {
    return prisma.errataNote.findMany({
      where: { question: { is: { node: { is: { id: { in: [...nodeIds] } } } } } },
      orderBy: { chave: "asc" },
      select: errataSelect,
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
