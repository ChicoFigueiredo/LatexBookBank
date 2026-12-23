import type { MathCell, ParsedCells } from "../domain/cell";
import type { Cause, CellLevel } from "../domain/cause";
import type { Verdict } from "../domain/engine";
import type { MathItem, TreeRow } from "../domain/item";
import type { TranscriptionTopic } from "../domain/acervo";
import type { NumericConvention } from "../domain/numeric-convention";

/** A IA que monta as células. Hoje o Ollama local; o `model` e o `instructionsDigest` vão para o banco. */
export interface CellTranscriber {
  readonly model: string;
  /** Identifica as instruções que ela recebe: mudou o texto, mudou o digest, o cache não vale. */
  readonly instructionsDigest: string;
  /** `topics`: os assuntos do livro (Física, EDO) que acrescentam regras ao prompt; sem eles o prompt é o de sempre. */
  transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome>;
}

/** O que uma chamada à IA na nuvem gastou, em tokens (o `usage` da resposta). */
export interface AiUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** Veio da Message Batches API (metade do preço). */
  readonly batch: boolean;
  /** O custo em dólares que o provedor informou (OpenRouter: `usage.cost`); sem ele, calcula-se pela tabela de preços. */
  readonly costUsd?: number | null;
}

export interface TranscribeOutcome {
  readonly parsed: ParsedCells;
  /** `true` quando a resposta veio do cache em disco, sem chamar a IA. */
  readonly cached: boolean;
  readonly elapsedMs: number;
  /** Só a IA na nuvem informa; no cache vale o da chamada que o gerou. */
  readonly usage?: AiUsage | null;
  /** A IA recusou responder (`stop_reason: refusal`): os itens ficam marcados, sem células. */
  readonly refused?: boolean;
}

export interface LoadedPublication {
  readonly id: string;
  readonly title: string;
  readonly convention: NumericConvention;
  readonly rows: readonly TreeRow[];
}

/** O que a conferência anterior deixou numa célula e que uma pessoa marcou. */
export interface PreviousCell {
  readonly position: number;
  readonly cellJson: string;
  readonly confirmedBy: string | null;
  readonly confirmedAt: Date | null;
  readonly cause: Cause | null;
  readonly causeNote: string | null;
  readonly causeBy: string | null;
  readonly causeAt: Date | null;
  /** A proposta do ajudante e a fila de refazer: ficam enquanto a célula não muda. */
  readonly proposedCause?: string | null;
  readonly proposedReason?: string | null;
  readonly proposedFixJson?: string | null;
  readonly proposedBy?: string | null;
  readonly proposedAt?: Date | null;
  readonly redoRequestedAt?: Date | null;
}

export interface PreviousItem {
  readonly itemHash: string;
  readonly cells: readonly PreviousCell[];
}

export interface CellRecord {
  readonly position: number;
  readonly chave: string;
  readonly cell: MathCell;
  /** Só na célula de cálculo. */
  readonly engineUnicode: string | null;
  readonly engineLatex: string | null;
  readonly expectedJson: string | null;
  readonly verdict: Verdict | null;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly unicodeSeal: "V" | "F" | null;
  readonly latexSeal: "V" | "F" | null;
  readonly parity: boolean | null;
  readonly notes: readonly string[];
  readonly suspicion: string | null;
  readonly comparison: string | null;
  readonly level: CellLevel | null;
  readonly suggestedCause: Cause | null;
  /** A marca de uma pessoa, carregada da conferência anterior quando a célula não mudou. */
  readonly carried: Omit<PreviousCell, "position" | "cellJson"> | null;
}

export interface ItemRecord {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly item: MathItem;
  readonly aiModel: string;
  readonly instructionsDigest: string;
  readonly engineVersion: string;
  readonly cells: readonly CellRecord[];
}

export interface ConferenceStore {
  loadPublication(publicationId: string): Promise<LoadedPublication | null>;
  previousItems(publicationId: string): Promise<ReadonlyMap<string, PreviousItem>>;
  saveItem(record: ItemRecord): Promise<void>;
}
