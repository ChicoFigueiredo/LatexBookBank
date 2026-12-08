import type { MathCell, ParsedCells } from "../domain/cell";
import type { Cause, CellLevel } from "../domain/cause";
import type { Verdict } from "../domain/comparison";
import type { MathItem, TreeRow } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";

/** A IA que monta as células. Hoje o Ollama local; o `model` e o `instructionsDigest` vão para o banco. */
export interface CellTranscriber {
  readonly model: string;
  /** Identifica as instruções que ela recebe: mudou o texto, mudou o digest, o cache não vale. */
  readonly instructionsDigest: string;
  transcribe(items: readonly MathItem[], convention: NumericConvention): Promise<TranscribeOutcome>;
}

export interface TranscribeOutcome {
  readonly parsed: ParsedCells;
  /** `true` quando a resposta veio do cache em disco, sem chamar a IA. */
  readonly cached: boolean;
  readonly elapsedMs: number;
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
