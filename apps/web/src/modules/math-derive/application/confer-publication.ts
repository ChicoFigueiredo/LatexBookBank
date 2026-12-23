import { isCalc, isFigure, type CalcCell, type ItemCells, type MathCell } from "../domain/cell";
import { areaOfBook, topicsOfPublication, type PublicationMap } from "../domain/acervo";
import { levelOf, suggestCause } from "../domain/cause";
import type { ConferCell, EngineResult, MathEngine, Verdict } from "../domain/engine";
import { buildItems, type BuiltItem, type MathItem } from "../domain/item";
import { convertNumbers, profileOf, type NumericConvention } from "../domain/numeric-convention";
import { refusalNote, refusalReason, snapshotOf, type ReviewRefusals } from "./review";
import type {
  AiUsage,
  CellRecord,
  CellTranscriber,
  ConferenceStore,
  ItemRecord,
  LoadedPublication,
  PreviousItem,
  TranscribeOutcome,
} from "./ports";

/**
 * A Conferência do Math Derive em lote (ADR 0018): monta o item de cada trecho de teoria e de cada
 * questão, pede as células à IA local, tira o separador de milhar pela Convenção numérica do livro
 * (que também escolhe o perfil do motor), manda ao motor e grava o veredito dele. O app não compara a
 * Saída com a resposta: quem decide é a Conferência do Math Derive.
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
  /** Chamadas à IA ao mesmo tempo (padrão 1). Só faz sentido na nuvem: a placa local atende uma de cada vez. */
  readonly concurrency?: number;
  /** O que a revisão da transcrição recusou: as células saem de Conferida (nível Recusada). */
  readonly refusals?: ReviewRefusals;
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
  /** O motivo da recusa pela revisão da transcrição, quando houve. */
  readonly refused: string | null;
}

export interface AiCallUsage extends AiUsage {
  readonly items: readonly string[];
  readonly cached: boolean;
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
  /** O gasto de cada chamada à IA na nuvem (vazio se o provedor não informa o `usage`), na ordem em que foram feitas. */
  readonly aiUsage: readonly AiCallUsage[];
  readonly aiRefusals: readonly string[];
  /** As chaves das células que a revisão da transcrição recusou. */
  readonly reviewRefused: readonly string[];
  /** Os itens cuja recusa ficou de fora porque a transcrição de hoje não é a que o revisor viu. */
  readonly reviewStale: readonly string[];
  readonly engineMs: number;
  readonly model: string;
  readonly engineVersion: string;
}

export interface ConferDeps {
  readonly store: ConferenceStore;
  readonly transcriber: CellTranscriber;
  readonly engine: MathEngine;
  readonly lease?: LocalAiLease;
  /**
   * O `publicacoes.json` do Math Derive: dele vem a coleção da publicação e, da coleção, a área que o motor
   * usa para a política de função automática. Sem o mapa, ou com publicação fora dele, o motor roda sem área.
   * A área vai ao motor. À IA vão só os assuntos (Física, EDO), que acrescentam regras ao prompt; quem não é deles
   * tem o prompt, e a chave do cache, de sempre.
   */
  readonly publications?: PublicationMap;
}

/** O exercício de um item: o id sem a letra da alínea (`s10.e9a` e `s10.e9b` são o exercício `s10.e9`). */
const exerciseOf = (b: BuiltItem): string => b.item.id.replace(/(\.e\d+)[a-z]$/, "$1");

/** Exercício que classifica "as negações do exercício anterior": a regra de negação precisa do V/F dele. */
const classifiesPreviousNegations = (b: BuiltItem): boolean => {
  const text = `${b.item.enunciado_geral ?? ""} ${b.item.latex ?? ""}`.normalize("NFC");
  return /nega[çc][õo]es/i.test(text) && /anterior/i.test(text);
};

/**
 * Os itens da mesma seção juntos, em lotes pequenos: o modelo local erra mais com lote grande.
 *
 * Uma exceção, da regra de negação das instruções do Math Derive (seção 6, "Lógica"): o livro dá a
 * negação sem V/F e o exercício seguinte ("classifique as negações do exercício anterior") dá o V/F;
 * a IA só consegue usar um no outro se os dois vão na mesma chamada. Esse exercício e o anterior, inteiros,
 * formam um lote só, sem o limite de itens.
 */
export function batchesOf(
  items: readonly BuiltItem[],
  maxItems: number,
  maxChars: number,
): BuiltItem[][] {
  // O cache guarda a resposta do pedido inteiro. Exemplos e aberturas de capítulo entraram depois: em
  // pedidos próprios, os que já estavam respondidos continuam iguais.
  const later = items.filter((built) => /\.x|-s00\.intro$/.test(built.item.id));
  if (later.length > 0 && later.length < items.length) {
    const first = items.filter((built) => !later.includes(built));
    return [...batchesOf(first, maxItems, maxChars), ...batchesOf(later, maxItems, maxChars)];
  }
  // As unidades que não se separam: um item, ou o exercício das negações com o que as classifica.
  const units: BuiltItem[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    const built = items[i] as BuiltItem;
    const previous = units.at(-1);
    const sameSection = previous !== undefined && previous[0]?.item.id.split(".")[0] === built.item.id.split(".")[0];
    if (classifiesPreviousNegations(built) && sameSection) {
      // Junta ao exercício anterior inteiro: as unidades de um item só dele, que vêm logo antes.
      const key = exerciseOf(previous[0] as BuiltItem);
      const joined: BuiltItem[] = [];
      while (units.length > 0 && units.at(-1)?.length === 1 && exerciseOf((units.at(-1) as BuiltItem[])[0] as BuiltItem) === key) {
        joined.unshift(...(units.pop() as BuiltItem[]));
      }
      if (joined.length > 0) {
        units.push([...joined, built]);
        continue;
      }
    }
    // As alíneas do exercício que classifica ficam com o primeiro item dele.
    if (previous !== undefined && previous.length > 1 && sameSection && exerciseOf(built) === exerciseOf(previous.at(-1) as BuiltItem)) {
      previous.push(built);
      continue;
    }
    units.push([built]);
  }

  const batches: BuiltItem[][] = [];
  let current: BuiltItem[] = [];
  let chars = 0;
  const section = (b: BuiltItem): string => b.item.id.split(".")[0] as string;
  for (const unit of units) {
    const size = unit.reduce((n, b) => n + JSON.stringify(b.item).length, 0);
    const linked = unit.length > 1;
    const full =
      linked ||
      current.length + unit.length > maxItems ||
      (current.length > 0 && chars + size > maxChars) ||
      (current.length > 0 && section(current[0] as BuiltItem) !== section(unit[0] as BuiltItem));
    if (full && current.length > 0) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(...unit);
    chars += size;
    if (linked) {
      batches.push(current);
      current = [];
      chars = 0;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Uma célula de cálculo pronta para o motor: os números já pela Convenção numérica do livro. */
interface PreparedCell {
  readonly chave: string;
  readonly cell: CalcCell;
  readonly unicode: string;
  readonly latex: string;
  /** Números que a convenção do livro não explica: a célula não vai ao motor. */
  readonly ambiguous: readonly string[];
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
    ambiguous: [...new Set(ambiguous)],
  };
}

/** Os itens da publicação (ou do capítulo) e como eles se agrupam nas chamadas à IA. */
export async function planTranscription(
  store: Pick<ConferenceStore, "loadPublication">,
  options: Pick<ConferOptions, "publicationId" | "chapter" | "limit" | "batchItems" | "batchChars">,
): Promise<{ publication: LoadedPublication; built: BuiltItem[]; batches: BuiltItem[][] }> {
  const publication = await store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);
  let built = buildItems(publication.rows, options.chapter === undefined ? {} : { onlyChapter: options.chapter });
  if (options.limit !== undefined) built = built.slice(0, options.limit);
  return { publication, built, batches: batchesOf(built, options.batchItems ?? 4, options.batchChars ?? 5_000) };
}

/** O que a IA devolveu para os itens, e o que ela custou. */
export interface Transcribed {
  readonly cellsByItem: ReadonlyMap<string, ItemCells>;
  readonly problems: readonly string[];
  readonly aiCalls: number;
  readonly aiCached: number;
  readonly aiMs: number;
  readonly aiUsage: readonly AiCallUsage[];
  readonly aiRefusals: readonly string[];
}

/** Pede as células de cada lote à IA (ou ao cache em disco), dentro do aluguel da IA local. */
export async function transcribeBatches(
  deps: Pick<ConferDeps, "transcriber" | "lease" | "publications">,
  publication: LoadedPublication,
  batches: readonly (readonly BuiltItem[])[],
  log: (message: string) => void = () => undefined,
  concurrency = 1,
): Promise<Transcribed> {
  const topics = topicsOfPublication(deps.publications, publication.id);
  const problems: string[] = [];
  const cellsByItem = new Map<string, ItemCells>();
  let aiCalls = 0;
  let aiCached = 0;
  let aiMs = 0;

  // A IA local: tudo o que a usa fica dentro do aluguel, que pausa os outros consumidores.
  const lease = deps.lease ?? NO_LEASE;
  const aiUsage: AiCallUsage[] = [];
  const aiRefusals: string[] = [];
  const track = (items: readonly MathItem[], outcome: TranscribeOutcome): void => {
    if (outcome.usage) aiUsage.push({ ...outcome.usage, items: items.map((i) => i.id), cached: outcome.cached });
    if (outcome.refused) aiRefusals.push(...items.map((i) => i.id));
  };
  await lease.run(async () => {
    const doBatch = async (index: number, batch: readonly BuiltItem[]): Promise<void> => {
      const items = batch.map((b) => b.item);
      const outcome = await deps.transcriber.transcribe(items, publication.convention, topics);
      track(items, outcome);
      aiCalls += 1;
      if (outcome.cached) aiCached += 1;
      aiMs += outcome.elapsedMs;
      for (const found of outcome.parsed.items) cellsByItem.set(found.id, found);
      problems.push(...outcome.parsed.problems);

      // O que o lote não devolveu ganha uma segunda tentativa, sozinho.
      const missing = items.filter((item) => !cellsByItem.has(item.id));
      if (items.length > 1) {
        for (const item of missing) {
          const again = await deps.transcriber.transcribe([item], publication.convention, topics);
          track([item], again);
          aiCalls += 1;
          if (again.cached) aiCached += 1;
          aiMs += again.elapsedMs;
          for (const found of again.parsed.items) cellsByItem.set(found.id, found);
          if (!cellsByItem.has(item.id)) problems.push(...again.parsed.problems);
        }
      }
      log(`IA ${index + 1}/${batches.length}${outcome.cached ? " (cache)" : ""}: ${(outcome.elapsedMs / 1000).toFixed(1)} s`);
    };
    // Um balde de trabalhadores: cada um pega o próximo lote. Com 1, é a mesma ordem de sempre.
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < batches.length) {
        const index = next++;
        await doBatch(index, batches[index] as readonly BuiltItem[]);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, batches.length)) }, worker));
  });
  return { cellsByItem, problems, aiCalls, aiCached, aiMs, aiUsage, aiRefusals };
}

function withEditedCells(cells: readonly MathCell[], previous: PreviousItem | undefined, hash: string): readonly MathCell[] {
  if (previous === undefined || previous.itemHash !== hash) return cells;
  return cells.map((cell, position) => {
    const kept = previous.cells.find((p) => p.position === position && p.confirmedBy !== null);
    const parsed = kept ? (JSON.parse(kept.cellJson) as MathCell & { readonly editada?: boolean }) : null;
    return parsed?.editada ? parsed : cell;
  });
}

export async function conferPublication(deps: ConferDeps, options: ConferOptions): Promise<ConferenceReport> {
  const log = options.onProgress ?? (() => undefined);
  const { publication, built, batches } = await planTranscription(deps.store, options);
  log(`${built.length} itens em "${publication.title}"${options.chapter ? `, capítulo ${options.chapter}` : ""}`);

  const { cellsByItem, problems, aiCalls, aiCached, aiMs, aiUsage, aiRefusals } = await transcribeBatches(
    deps,
    publication,
    batches,
    log,
    options.concurrency,
  );

  // Das células da IA às que vão ao motor, por capítulo: as definições valem dali para baixo.
  const chapters = new Map<number, BuiltItem[]>();
  for (const b of built) chapters.set(b.chapter, [...(chapters.get(b.chapter) ?? []), b]);

  const mapping = deps.publications?.get(publication.id);
  const area = mapping === undefined ? undefined : areaOfBook(mapping.colecao, mapping.grupo);
  const session = area === undefined ? {} : { area };
  const engineVersion = await deps.engine.version();
  const previous: ReadonlyMap<string, PreviousItem> = options.save
    ? await deps.store.previousItems(publication.id)
    : new Map();

  const details: CellReport[] = [];
  const byVerdict: Record<string, number> = {};
  const itemsWithoutCells: string[] = [];
  const reviewRefused: string[] = [];
  const reviewStale: string[] = [];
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
      const transcribed = cellsByItem.get(b.item.id);
      if (transcribed === undefined) {
        itemsWithoutCells.push(b.item.id);
        continue;
      }
      // A fonte que uma pessoa editou e confirmou vale mais que a da IA, enquanto o item não mudar.
      const found = { ...transcribed, celulas: withEditedCells(transcribed.celulas, previous.get(b.nodeId), b.item.hash) };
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

    // O motor decide o veredito. Célula com número ambíguo nem vai: é divergência de transcrição.
    const toEngine: ConferCell[] = slots.flatMap((slot): ConferCell[] => {
      if (slot.prepared !== null) {
        if (slot.prepared.ambiguous.length > 0) return [];
        const calcCell = slot.prepared.cell;
        return [
          {
            tipo: "calculo",
            chave: slot.chave,
            item: slot.built.item.id,
            fonte: slot.prepared.unicode,
            latex: slot.prepared.latex,
            esperado: calcCell.esperado,
            livro_suspeito: calcCell.suspeita !== undefined,
            suspeita: calcCell.suspeita ?? null,
          },
        ];
      }
      if (isFigure(slot.cell)) return [{ ...slot.cell, tipo: "figura", chave: slot.chave, papel: slot.cell.papel }];
      return [];
    });
    const started = Date.now();
    const judged: ReadonlyMap<string, EngineResult> = await deps.engine.confer(
      `${publication.title} — capítulo ${chapter}`,
      profileOf(publication.convention),
      toEngine,
      session,
    );
    engineMs += Date.now() - started;
    log(`motor: capítulo ${chapter}, ${judged.size} células em ${((Date.now() - started) / 1000).toFixed(1)} s`);

    const bySlotItem = new Map<string, Slot[]>();
    for (const slot of slots) bySlotItem.set(slot.built.item.id, [...(bySlotItem.get(slot.built.item.id) ?? []), slot]);

    for (const [itemId, itemSlots] of bySlotItem) {
      const first = (itemSlots[0] as Slot).built;
      const refusal = options.refusals?.get(itemId);
      const stale =
        refusal?.snapshot != null && refusal.snapshot !== snapshotOf(cellsByItem.get(itemId)?.celulas ?? []);
      if (stale) reviewStale.push(itemId);
      const previousItem = previous.get(first.nodeId);
      const sameItem = previousItem !== undefined && previousItem.itemHash === first.item.hash;
      const records: CellRecord[] = itemSlots.map((slot) => {
        const judgment: EngineResult | undefined = judged.get(slot.chave);
        const calc = slot.prepared;
        const carried = sameItem
          ? previousItem.cells.find((p) => p.position === slot.position && p.cellJson === JSON.stringify(slot.cell))
          : undefined;
        // Uma pessoa que confirmou vale mais que o revisor: a recusa não mexe na Confirmada.
        const refusedReason = stale || carried?.confirmedBy ? null : refusalReason(refusal, slot.position, slot.cell);
        if (refusedReason !== null) reviewRefused.push(slot.chave);
        const verdict: Verdict | null = calc
          ? (judgment?.veredito ?? "falhou")
          : isFigure(slot.cell)
            ? (judgment?.veredito ?? "figura")
            : null;
        const suggestion =
          calc !== null
            ? suggestCause({
                verdict: verdict ?? "falhou",
                cell: calc.cell,
                unicode: calc.unicode,
                output: judgment?.saida_unicode ?? "",
                comparison: judgment?.igualdade_motor ?? null,
                ambiguousNumbers: calc.ambiguous,
                unreadable: /^(Erro|inválida)/.test(judgment?.saida_unicode ?? ""),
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
            parity: judgment?.paridade ?? null,
            unicode: calc.unicode,
            esperado: calc.cell.esperado ? JSON.stringify(calc.cell.esperado) : null,
            output: judgment?.saida_unicode ?? null,
            comparison: judgment?.igualdade_motor ?? null,
            suggestedCause: suggestion?.cause ?? null,
            origin: calc.cell.origem,
            refused: refusedReason,
          });
        } else if (isFigure(slot.cell)) {
          byVerdict["figura"] = (byVerdict["figura"] ?? 0) + 1;
        }
        cellCount += 1;
        return {
          position: slot.position,
          chave: slot.chave,
          cell: slot.cell,
          engineUnicode: calc?.unicode ?? null,
          engineLatex: calc?.latex ?? null,
          expectedJson: calc?.cell.esperado ? JSON.stringify(calc.cell.esperado) : null,
          verdict,
          unicodeOutput: judgment?.saida_unicode ?? null,
          latexOutput: judgment?.saida_latex ?? null,
          unicodeSeal: judgment?.selo_unicode ?? null,
          latexSeal: judgment?.selo_latex ?? null,
          parity: judgment?.paridade ?? null,
          notes: [...(judgment?.notas ?? []), ...(refusedReason !== null ? [refusalNote(refusedReason)] : [])],
          suspicion: calc?.cell.suspeita ?? null,
          comparison: judgment?.igualdade_motor ?? null,
          level: refusedReason !== null ? "RECUSADA" : levelOf(verdict, carried?.confirmedBy ?? null),
          suggestedCause: suggestion?.cause ?? null,
          carried: carried
            ? {
                confirmedBy: carried.confirmedBy,
                confirmedAt: carried.confirmedAt,
                cause: carried.cause,
                causeNote: carried.causeNote,
                causeBy: carried.causeBy,
                causeAt: carried.causeAt,
                proposedCause: carried.proposedCause ?? null,
                proposedReason: carried.proposedReason ?? null,
                proposedFixJson: carried.proposedFixJson ?? null,
                proposedBy: carried.proposedBy ?? null,
                proposedAt: carried.proposedAt ?? null,
                redoRequestedAt: carried.redoRequestedAt ?? null,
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
    aiUsage,
    aiRefusals,
    reviewRefused,
    reviewStale,
    engineMs,
    model: deps.transcriber.model,
    engineVersion,
  };
}

export type { MathItem };
