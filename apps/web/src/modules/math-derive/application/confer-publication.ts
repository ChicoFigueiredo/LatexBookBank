import { isCalc, isFigure, type CalcCell, type ItemCells, type MathCell } from "../domain/cell";
import { levelOf, suggestCause } from "../domain/cause";
import type { Verdict } from "../domain/comparison";
import type { MathEngine } from "../domain/engine";
import { buildItems, type BuiltItem, type MathItem } from "../domain/item";
import { convertNumbers, type NumericConvention } from "../domain/numeric-convention";
import { judgeCells, type CellJudgment, type PreparedCell } from "./judge-cells";
import type {
  CellRecord,
  CellTranscriber,
  ConferenceStore,
  ItemRecord,
  PreviousItem,
} from "./ports";

/**
 * A Conferência do Math Derive em lote (ADR 0018): monta o item de cada trecho de teoria e de cada
 * questão, pede as células à IA local, traduz os números pela Convenção numérica do livro, roda no
 * motor, compara com a resposta do livro e grava.
 *
 * Células Conferidas, e só elas: a Saída bateu, ninguém olhou. Confirmar é de uma pessoa (a fase 2).
 */

/** Quem usa a IA local por um tempo: pausa os outros consumidores e os devolve depois. */
export interface LocalAiLease {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export const NO_LEASE: LocalAiLease = { run: (work) => work() };

export interface ConferOptions {
  readonly publicationId: string;
  /** O número do capítulo no livro (`1` é o "I"). Sem ele, o livro inteiro. */
  readonly chapter?: number;
  /** `false` calcula e relata sem gravar nada. */
  readonly save: boolean;
  /** Itens por chamada à IA, e o teto de caracteres de enunciado por chamada. */
  readonly batchItems?: number;
  readonly batchChars?: number;
  /** Só os `n` primeiros itens (para ensaio rápido). */
  readonly limit?: number;
  readonly onProgress?: (message: string) => void;
}

export interface CellReport {
  readonly chave: string;
  readonly itemId: string;
  readonly role: string;
  readonly verdict: Verdict | null;
  readonly parity: boolean | null;
  readonly unicode: string | null;
  readonly esperado: string | null;
  readonly output: string | null;
  readonly comparison: string | null;
  readonly suggestedCause: string | null;
  readonly origin: string;
}

export interface ConferenceReport {
  readonly publicationTitle: string;
  readonly items: number;
  readonly itemsWithoutCells: readonly string[];
  readonly cells: number;
  readonly calcCells: number;
  readonly byVerdict: Readonly<Record<string, number>>;
  readonly details: readonly CellReport[];
  readonly problems: readonly string[];
  readonly aiCalls: number;
  readonly aiCached: number;
  readonly aiMs: number;
  readonly engineMs: number;
  readonly model: string;
  readonly engineVersion: string;
}

export interface ConferDeps {
  readonly store: ConferenceStore;
  readonly transcriber: CellTranscriber;
  readonly engine: MathEngine;
  readonly lease?: LocalAiLease;
}

/** Os itens da mesma seção juntos, em lotes pequenos: o modelo local erra mais com lote grande. */
export function batchesOf(
  items: readonly BuiltItem[],
  maxItems: number,
  maxChars: number,
): BuiltItem[][] {
  const batches: BuiltItem[][] = [];
  let current: BuiltItem[] = [];
  let chars = 0;
  const section = (b: BuiltItem): string => b.item.id.split(".")[0] as string;
  for (const built of items) {
    const size = JSON.stringify(built.item).length;
    const full =
      current.length >= maxItems ||
      (current.length > 0 && chars + size > maxChars) ||
      (current.length > 0 && section(current[0] as BuiltItem) !== section(built));
    if (full) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(built);
    chars += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function prepare(
  chave: string,
  cell: CalcCell,
  convention: NumericConvention,
): PreparedCell {
  const unicode = convertNumbers(cell.unicode, convention);
  const latex = convertNumbers(cell.latex, convention, { latex: true });
  const expected = cell.esperado;
  const expectedValue = expected && "valor" in expected && expected.tipo !== "verdade" ? expected : null;
  const expectedConverted = expectedValue ? convertNumbers(expectedValue.valor, convention) : null;
  const expectedLatex = expectedValue?.latex ? convertNumbers(expectedValue.latex, convention, { latex: true }) : null;
  const ambiguous = [
    ...unicode.ambiguous,
    ...latex.ambiguous,
    ...(expectedConverted?.ambiguous ?? []),
    ...(expectedLatex?.ambiguous ?? []),
  ];
  const converted: CalcCell = {
    ...cell,
    unicode: unicode.text,
    latex: latex.text,
    esperado:
      expected && expectedValue && expectedConverted
        ? {
            tipo: expectedValue.tipo as "valor" | "expressao",
            valor: expectedConverted.text,
            ...(expectedLatex ? { latex: expectedLatex.text } : {}),
          }
        : expected,
  };
  return {
    chave,
    cell: converted,
    unicode: unicode.text,
    latex: latex.text,
    expectedSource: expectedConverted ? expectedConverted.text : null,
    ambiguous: [...new Set(ambiguous)],
  };
}

export async function conferPublication(deps: ConferDeps, options: ConferOptions): Promise<ConferenceReport> {
  const log = options.onProgress ?? (() => undefined);
  const publication = await deps.store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);

  let built = buildItems(publication.rows, options.chapter === undefined ? {} : { onlyChapter: options.chapter });
  if (options.limit !== undefined) built = built.slice(0, options.limit);
  log(`${built.length} itens em "${publication.title}"${options.chapter ? `, capítulo ${options.chapter}` : ""}`);

  const problems: string[] = [];
  const cellsByItem = new Map<string, ItemCells>();
  let aiCalls = 0;
  let aiCached = 0;
  let aiMs = 0;

  // A IA local: tudo o que a usa fica dentro do aluguel, que pausa os outros consumidores.
  const lease = deps.lease ?? NO_LEASE;
  const batches = batchesOf(built, options.batchItems ?? 4, options.batchChars ?? 5_000);
  await lease.run(async () => {
    for (const [index, batch] of batches.entries()) {
      const items = batch.map((b) => b.item);
      const outcome = await deps.transcriber.transcribe(items, publication.convention);
      aiCalls += 1;
      if (outcome.cached) aiCached += 1;
      aiMs += outcome.elapsedMs;
      for (const found of outcome.parsed.items) cellsByItem.set(found.id, found);
      problems.push(...outcome.parsed.problems);

      // O que o lote não devolveu ganha uma segunda tentativa, sozinho.
      const missing = items.filter((item) => !cellsByItem.has(item.id));
      if (items.length > 1) {
        for (const item of missing) {
          const again = await deps.transcriber.transcribe([item], publication.convention);
          aiCalls += 1;
          if (again.cached) aiCached += 1;
          aiMs += again.elapsedMs;
          for (const found of again.parsed.items) cellsByItem.set(found.id, found);
          if (!cellsByItem.has(item.id)) problems.push(...again.parsed.problems);
        }
      }
      log(`IA ${index + 1}/${batches.length}${outcome.cached ? " (cache)" : ""}: ${(outcome.elapsedMs / 1000).toFixed(1)} s`);
    }
  });

  // Das células da IA às que vão ao motor, por capítulo: as definições valem dali para baixo.
  const chapters = new Map<number, BuiltItem[]>();
  for (const b of built) chapters.set(b.chapter, [...(chapters.get(b.chapter) ?? []), b]);

  const engineVersion = await deps.engine.version();
  const previous: ReadonlyMap<string, PreviousItem> = options.save
    ? await deps.store.previousItems(publication.id)
    : new Map();

  const details: CellReport[] = [];
  const byVerdict: Record<string, number> = {};
  const itemsWithoutCells: string[] = [];
  let cellCount = 0;
  let calcCount = 0;
  let engineMs = 0;

  for (const [chapter, chapterItems] of chapters) {
    interface Slot {
      readonly built: BuiltItem;
      readonly position: number;
      readonly cell: MathCell;
      readonly chave: string;
      readonly prepared: PreparedCell | null;
    }
    const slots: Slot[] = [];
    for (const b of chapterItems) {
      const found = cellsByItem.get(b.item.id);
      if (found === undefined) {
        itemsWithoutCells.push(b.item.id);
        continue;
      }
      let calc = 0;
      let figures = 0;
      found.celulas.forEach((cell, position) => {
        if (isCalc(cell)) {
          calc += 1;
          const chave = `${b.item.id}#${calc}`;
          slots.push({ built: b, position, cell, chave, prepared: prepare(chave, cell, publication.convention) });
        } else if (isFigure(cell)) {
          figures += 1;
          slots.push({ built: b, position, cell, chave: `${b.item.id}#fig${figures}`, prepared: null });
        } else {
          slots.push({ built: b, position, cell, chave: `${b.item.id}#t${position}`, prepared: null });
        }
      });
    }

    const started = Date.now();
    const judged = await judgeCells(
      deps.engine,
      `${publication.title} — capítulo ${chapter}`,
      slots.flatMap((s) => (s.prepared ? [s.prepared] : [])),
    );
    engineMs += Date.now() - started;
    log(`motor: capítulo ${chapter}, ${judged.size} células de cálculo em ${((Date.now() - started) / 1000).toFixed(1)} s`);

    const bySlotItem = new Map<string, Slot[]>();
    for (const slot of slots) bySlotItem.set(slot.built.item.id, [...(bySlotItem.get(slot.built.item.id) ?? []), slot]);

    for (const [itemId, itemSlots] of bySlotItem) {
      const first = (itemSlots[0] as Slot).built;
      const previousItem = previous.get(first.nodeId);
      const sameItem = previousItem !== undefined && previousItem.itemHash === first.item.hash;
      const records: CellRecord[] = itemSlots.map((slot) => {
        const judgment: CellJudgment | undefined = slot.prepared ? judged.get(slot.chave) : undefined;
        const calc = slot.prepared;
        const carried = sameItem
          ? previousItem.cells.find((p) => p.position === slot.position && p.cellJson === JSON.stringify(slot.cell))
          : undefined;
        const verdict: Verdict | null = calc ? (judgment?.verdict ?? "falhou") : isFigure(slot.cell) ? "figura" : null;
        const suggestion =
          calc && judgment
            ? suggestCause({
                verdict: judgment.verdict,
                cell: calc.cell,
                unicode: calc.unicode,
                output: judgment.unicodeOutput ?? "",
                comparison: judgment.comparison,
                ambiguousNumbers: calc.ambiguous,
                line: judgment.line,
              })
            : null;
        if (calc) {
          calcCount += 1;
          byVerdict[verdict as string] = (byVerdict[verdict as string] ?? 0) + 1;
          details.push({
            chave: slot.chave,
            itemId,
            role: slot.cell.papel,
            verdict,
            parity: judgment?.parity ?? null,
            unicode: calc.unicode,
            esperado: calc.cell.esperado ? JSON.stringify(calc.cell.esperado) : null,
            output: judgment?.unicodeOutput ?? null,
            comparison: judgment?.comparison ?? null,
            suggestedCause: suggestion?.cause ?? null,
            origin: calc.cell.origem,
          });
        } else if (isFigure(slot.cell)) {
          byVerdict["figura"] = (byVerdict["figura"] ?? 0) + 1;
        }
        cellCount += 1;
        const confirmedBy = carried?.confirmedBy ?? null;
        return {
          position: slot.position,
          chave: slot.chave,
          cell: slot.cell,
          engineUnicode: calc?.unicode ?? null,
          engineLatex: calc?.latex ?? null,
          expectedJson: calc?.cell.esperado ? JSON.stringify(calc.cell.esperado) : null,
          verdict,
          unicodeOutput: judgment?.unicodeOutput ?? null,
          latexOutput: judgment?.latexOutput ?? null,
          unicodeSeal: judgment?.unicodeSeal ?? null,
          latexSeal: judgment?.latexSeal ?? null,
          parity: judgment?.parity ?? null,
          notes: judgment?.notes ?? [],
          suspicion: calc?.cell.suspeita ?? null,
          comparison: judgment?.comparison ?? null,
          level: levelOf(verdict, confirmedBy),
          suggestedCause: suggestion?.cause ?? null,
          carried: carried
            ? {
                confirmedBy: carried.confirmedBy,
                confirmedAt: carried.confirmedAt,
                cause: carried.cause,
                causeNote: carried.causeNote,
                causeBy: carried.causeBy,
                causeAt: carried.causeAt,
              }
            : null,
        };
      });
      if (options.save) {
        const record: ItemRecord = {
          publicationId: publication.id,
          nodeId: first.nodeId,
          item: first.item,
          aiModel: deps.transcriber.model,
          instructionsDigest: deps.transcriber.instructionsDigest,
          engineVersion,
          cells: records,
        };
        await deps.store.saveItem(record);
      }
    }
  }

  return {
    publicationTitle: publication.title,
    items: built.length,
    itemsWithoutCells,
    cells: cellCount,
    calcCells: calcCount,
    byVerdict,
    details,
    problems,
    aiCalls,
    aiCached,
    aiMs,
    engineMs,
    model: deps.transcriber.model,
    engineVersion,
  };
}

export type { MathItem };
