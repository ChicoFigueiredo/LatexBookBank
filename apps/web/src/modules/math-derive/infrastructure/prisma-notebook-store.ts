import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import type { NotebookStore } from "../application/generate-chapter-notebook";
import type { LoadedPublication } from "../application/ports";
import type { MathCell } from "../domain/cell";
import { isCause } from "../domain/cause";
import type { ItemSource, SourceCell } from "../domain/chapter-notebook";
import { PrismaConferenceStore } from "./prisma-conference-store";

/** A árvore do livro (a mesma da Conferência) e as células guardadas, só leitura. */
export class PrismaNotebookStore implements NotebookStore {
  loadPublication(publicationId: string): Promise<LoadedPublication | null> {
    return new PrismaConferenceStore().loadPublication(publicationId);
  }

  async loadSources(publicationId: string): Promise<ReadonlyMap<string, ItemSource>> {
    // Duas consultas, e não `include`: o `IN` de milhares de ids passa do limite do SQLite.
    const items = await prisma.mathDeriveItem.findMany({
      where: { publicationId },
      select: { id: true, nodeId: true, itemHash: true },
    });
    const cells = await prisma.mathDeriveCell.findMany({
      where: { item: { is: { publicationId } } },
      orderBy: { position: "asc" },
    });
    const byItem = new Map<string, SourceCell[]>();
    for (const row of cells) {
      const cell = JSON.parse(row.cellJson) as MathCell;
      const notes = row.notesJson ? (JSON.parse(row.notesJson) as string[]) : [];
      // Sem Saída e reprovada é a célula que nem foi ao motor: número que a convenção não explica.
      const refused =
        row.level === "RECUSADA"
          ? notes.join("; ") || "recusada pela revisão da transcrição"
          : row.verdict === "falhou" && row.unicodeOutput === null && cell.papel === "calculo"
            ? "a célula não foi ao motor na Conferência (número ambíguo)"
            : null;
      const source: SourceCell = {
        chave: row.chave,
        cell,
        ...(row.engineUnicode !== null
          ? {
              engine: {
                unicode: row.engineUnicode,
                latex: row.engineLatex ?? row.engineUnicode,
                expected: row.expectedJson ? JSON.parse(row.expectedJson) : null,
              },
            }
          : {}),
        refused,
        review: {
          confirmedBy: row.confirmedBy,
          confirmedAt: row.confirmedAt,
          cause: row.cause !== null && isCause(row.cause) ? row.cause : null,
          causeNote: row.causeNote,
          proposedCause: row.proposedCause !== null && isCause(row.proposedCause) ? row.proposedCause : null,
        },
        stored: {
          verdict: row.verdict,
          unicodeOutput: row.unicodeOutput,
          latexOutput: row.latexOutput,
          unicodeSeal: row.unicodeSeal,
          latexSeal: row.latexSeal,
          parity: row.parity,
          notes,
        },
      };
      byItem.set(row.itemId, [...(byItem.get(row.itemId) ?? []), source]);
    }
    return new Map(items.map((i) => [i.nodeId, { itemHash: i.itemHash, cells: byItem.get(i.id) ?? [] }]));
  }
}
