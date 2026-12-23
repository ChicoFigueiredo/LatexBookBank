import type { Cause, CellLevel } from "../domain/cause";
import type { EngineResult } from "../domain/engine";
import type { PanelCell, PanelErrata } from "../domain/panel";

/** A célula como o banco a guarda, antes de saber se o item dela mudou. */
export type StoredPanelCell = Omit<PanelCell, "bookAnswer" | "stale"> & {
  readonly id: string;
  readonly itemHash: string;
  /** O item como a IA o leu, em JSON. */
  readonly itemJson: string;
  /** A célula 2.3 inteira, em JSON. */
  readonly cellJson: string;
};

/** A fonte editada e o que o motor respondeu a ela. */
export interface EditedCell {
  readonly id: string;
  readonly cellJson: string;
  readonly result: EngineResult;
  readonly unicode: string;
  readonly latex: string;
}

/** A questão relida depois de uma correção, sem IA: o item de hoje e o que cada célula deu. */
export interface Reconference {
  readonly nodeId: string;
  /** `null`: há célula na fila de refazer, e o item continua o antigo. */
  readonly item: { readonly json: string; readonly hash: string } | null;
  readonly cells: readonly ReconferredCell[];
  readonly redo: readonly string[];
  readonly at: Date;
}

export interface ReconferredCell {
  readonly id: string;
  readonly result: EngineResult;
  readonly level: CellLevel | null;
  readonly suggestedCause: Cause | null;
}

export interface PanelStore {
  cellsOf(nodeIds: readonly string[]): Promise<readonly StoredPanelCell[]>;
  /** As células de um capítulo, na ordem do item e da posição. */
  cellsOfChapter(publicationId: string, chapter: number): Promise<readonly StoredPanelCell[]>;
  /** Os nós do livro que já passaram pela transcrição, com ou sem célula de conta. */
  transcribedNodes(publicationId: string): Promise<ReadonlyMap<string, string>>;
  errataOf(nodeIds: readonly string[]): Promise<readonly PanelErrata[]>;
  errataOfPublication(publicationId: string): Promise<readonly PanelErrata[]>;
  saveEditedCell(edited: EditedCell): Promise<void>;
  saveReconference(reconference: Reconference): Promise<void>;
}
