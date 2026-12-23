import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";

import { isCause, type Cause } from "../domain/cause";
import type { Verdict } from "../domain/engine";
import { chapterName, chapterNumber, chapterNumbers } from "../domain/item";
import type { AcervoCellSource } from "../domain/acervo";
import type {
  AcervoStore,
  ConfirmCellsInput,
  EnvioErrorKind,
  EnvioState,
  PublicationInfo,
  QueueEntry,
  QueueFilter,
  QueueRow,
  QueueScope,
  SentRecord,
} from "../application/acervo-ports";

/**
 * A fila de saída para o Acervo de Células no banco (`math_derive_acervo_envios`) e a leitura das
 * células elegíveis (de cálculo, com nível Conferida ou Confirmada).
 *
 * O estado de envio fica amarrado ao `cellId` do acervo, e não à linha de `math_derive_cells`:
 * reconferir um item apaga e recria as células, e a fila tem de sobreviver a isso.
 */

/** O SQLite recusa mais parâmetros do que aceita: toda lista de ids vai em pedaços. */
const CHUNK = 400;

function chunks<T>(list: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** A fórmula como a IA a devolveu, quando o motor não gravou a convertida. */
function fromCellJson(cellJson: string, field: "unicode" | "latex"): string | null {
  try {
    const value = (JSON.parse(cellJson) as Record<string, unknown>)[field];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

export class PrismaAcervoStore implements AcervoStore {
  async eligibleCells(scope: QueueScope): Promise<readonly AcervoCellSource[]> {
    const items = await prisma.mathDeriveItem.findMany({
      where: { publicationId: scope.publicationId, ...(scope.nodeId !== undefined ? { nodeId: scope.nodeId } : {}) },
      select: { id: true, nodeId: true, publicationId: true, engineVersion: true, conferredAt: true },
    });
    if (items.length === 0) return [];
    const byItem = new Map(items.map((item) => [item.id, item]));

    // O filtro de relação vira JOIN; uma lista de ids de milhares de itens estouraria o SQLite.
    const cells = await prisma.mathDeriveCell.findMany({
      where: {
        role: "calculo",
        level: { not: null },
        item:
          scope.nodeId !== undefined
            ? { is: { publicationId: scope.publicationId, nodeId: scope.nodeId } }
            : { is: { publicationId: scope.publicationId } },
        ...(scope.chapter !== undefined
          ? { chave: { startsWith: `cap${String(scope.chapter).padStart(2, "0")}-` } }
          : {}),
      },
      orderBy: [{ chave: "asc" }],
      select: {
        itemId: true,
        position: true,
        chave: true,
        cellJson: true,
        engineUnicode: true,
        engineLatex: true,
        expectedJson: true,
        verdict: true,
        unicodeOutput: true,
        latexOutput: true,
        unicodeSeal: true,
        latexSeal: true,
        parity: true,
        cause: true,
        confirmedBy: true,
        confirmedAt: true,
      },
    });
    return cells.flatMap((cell): AcervoCellSource[] => {
      const item = byItem.get(cell.itemId);
      if (item === undefined) return [];
      return [
        {
          publicationId: item.publicationId,
          nodeId: item.nodeId,
          chave: cell.chave,
          position: cell.position,
          entrada: cell.engineUnicode ?? fromCellJson(cell.cellJson, "unicode") ?? "",
          latex: cell.engineLatex ?? fromCellJson(cell.cellJson, "latex"),
          expectedJson: cell.expectedJson,
          verdict: cell.verdict as Verdict | null,
          unicodeOutput: cell.unicodeOutput,
          latexOutput: cell.latexOutput,
          unicodeSeal: cell.unicodeSeal,
          latexSeal: cell.latexSeal,
          parity: cell.parity,
          cause: cell.cause !== null && isCause(cell.cause) ? (cell.cause as Cause) : null,
          confirmedBy: cell.confirmedBy,
          confirmedAt: cell.confirmedAt,
          conferredAt: item.conferredAt,
          engineVersion: item.engineVersion,
        },
      ];
    });
  }

  async reconcile(publicationId: string, entries: readonly QueueEntry[]): Promise<number> {
    const existing = new Map<string, { id: string; payloadHash: string; state: string }>();
    for (const part of chunks(entries.map((e) => e.cellId))) {
      const rows = await prisma.mathDeriveAcervoEnvio.findMany({
        where: { publicationId, cellId: { in: part } },
        select: { id: true, cellId: true, payloadHash: true, state: true },
      });
      for (const row of rows) existing.set(row.cellId, row);
    }

    const created: QueueEntry[] = [];
    const changed: QueueEntry[] = [];
    for (const entry of entries) {
      const row = existing.get(entry.cellId);
      if (row === undefined) created.push(entry);
      else if (row.payloadHash !== entry.payloadHash) changed.push(entry);
    }

    const stateOf = (entry: QueueEntry): { state: EnvioState; errorKind: EnvioErrorKind | null; lastError: string | null } =>
      entry.invalid !== undefined
        ? { state: "ERRO", errorKind: "INVALIDO", lastError: entry.invalid }
        : { state: "PENDENTE", errorKind: null, lastError: null };

    for (const part of chunks(created, 200)) {
      await prisma.mathDeriveAcervoEnvio.createMany({
        data: part.map((entry) => ({
          publicationId,
          cellId: entry.cellId,
          nodeId: entry.nodeId,
          chave: entry.chave,
          chapter: entry.chapter,
          payloadHash: entry.payloadHash,
          ...stateOf(entry),
        })),
      });
    }
    for (const part of chunks(changed, 100)) {
      await prisma.$transaction(
        part.map((entry) =>
          prisma.mathDeriveAcervoEnvio.update({
            where: { publicationId_cellId: { publicationId, cellId: entry.cellId } },
            data: { nodeId: entry.nodeId, chapter: entry.chapter, payloadHash: entry.payloadHash, attempts: 0, ...stateOf(entry) },
          }),
        ),
      );
    }
    return [...created, ...changed].filter((entry) => entry.invalid === undefined).length;
  }

  private queueWhere(filter: QueueFilter) {
    const retriable: EnvioErrorKind[] = filter.includeRefused ? ["SEM_MAPEAMENTO", "RECUSADO"] : ["SEM_MAPEAMENTO"];
    return {
      OR: [{ state: "PENDENTE" }, { state: "ERRO", errorKind: { in: retriable } }],
      ...(filter.nodeId !== undefined ? { nodeId: filter.nodeId } : {}),
      ...(filter.chapter !== undefined ? { chapter: filter.chapter } : {}),
    };
  }

  async queue(filter: QueueFilter): Promise<readonly QueueRow[]> {
    const rows = await prisma.mathDeriveAcervoEnvio.findMany({
      where: { publicationId: filter.publicationId, ...this.queueWhere(filter) },
      orderBy: { chave: "asc" },
      select: { cellId: true, nodeId: true, chave: true, chapter: true, state: true, errorKind: true, payloadHash: true },
    });
    return rows.map((row) => ({ ...row, state: row.state as EnvioState, errorKind: row.errorKind as EnvioErrorKind | null }));
  }

  async publicationsWithQueue(includeRefused: boolean): Promise<readonly string[]> {
    const groups = await prisma.mathDeriveAcervoEnvio.groupBy({
      by: ["publicationId"],
      where: this.queueWhere({ publicationId: "", includeRefused }),
    });
    return groups.map((g) => g.publicationId);
  }

  async publicationInfo(publicationId: string): Promise<PublicationInfo | null> {
    const publication = await prisma.publication.findUnique({ where: { id: publicationId }, select: { title: true } });
    if (publication === null) return null;
    const chapters = await prisma.documentNode.findMany({
      where: { publicationId, kind: "CHAPTER", deletedAt: null },
      select: { id: true, kind: true, originalLabel: true, title: true, sortKey: true },
    });
    const numbers = chapterNumbers(chapters);
    const titles = new Map<number, string>();
    for (const chapter of chapters) {
      const number = numbers.get(chapter.id);
      if (number === undefined) continue;
      const own = chapterNumber(chapter.originalLabel) !== null;
      titles.set(number, own ? chapterName(chapter).replace("Capítulo", "Cap.") : chapterName(chapter));
    }
    return { title: publication.title, chapterTitles: titles };
  }

  async markSent(publicationId: string, records: readonly SentRecord[]): Promise<void> {
    const now = new Date();
    for (const part of chunks(records, 100)) {
      await prisma.$transaction(
        part.map((record) =>
          prisma.mathDeriveAcervoEnvio.update({
            where: { publicationId_cellId: { publicationId, cellId: record.cellId } },
            data: {
              state: "ENVIADA",
              errorKind: null,
              lastError: null,
              attempts: { increment: 1 },
              sentHash: record.hash,
              sentAt: now,
              notebookId: record.notebookId,
              versao: record.versao,
              versaoNova: record.versaoNova,
              execucao: record.execucao,
            },
          }),
        ),
      );
    }
  }

  async markError(publicationId: string, cellIds: readonly string[], kind: EnvioErrorKind, message: string): Promise<void> {
    for (const part of chunks(cellIds)) {
      await prisma.mathDeriveAcervoEnvio.updateMany({
        where: { publicationId, cellId: { in: part } },
        data: { state: "ERRO", errorKind: kind, lastError: message.slice(0, 500), attempts: { increment: 1 } },
      });
    }
  }

  async markRetry(publicationId: string, cellIds: readonly string[], message: string): Promise<void> {
    for (const part of chunks(cellIds)) {
      await prisma.mathDeriveAcervoEnvio.updateMany({
        where: { publicationId, cellId: { in: part } },
        data: { state: "PENDENTE", errorKind: null, lastError: message.slice(0, 500), attempts: { increment: 1 } },
      });
    }
  }

  async confirmCells(input: ConfirmCellsInput) {
    const item = await prisma.mathDeriveItem.findUnique({
      where: { nodeId: input.nodeId },
      select: { id: true, publicationId: true },
    });
    if (item === null) return null;
    const result = await prisma.mathDeriveCell.updateMany({
      where: {
        itemId: item.id,
        role: "calculo",
        ...(input.positions !== undefined ? { position: { in: [...input.positions] } } : {}),
      },
      data: { confirmedBy: input.by, confirmedAt: input.at, level: "CONFIRMADA" },
    });
    return { publicationId: item.publicationId, confirmed: result.count };
  }
}
