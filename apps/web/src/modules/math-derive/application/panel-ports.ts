import type { EngineResult } from "../domain/engine";
import type { PanelCell, PanelErrata } from "../domain/panel";

/** A célula como o banco a guarda, antes de saber se o item dela mudou. */
export type StoredPanelCell = Omit<PanelCell, "bookAnswer" | "stale"> & {
  readonly id: string;
  readonly itemHash: string;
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

export interface PanelStore {
  cellsOf(nodeIds: readonly string[]): Promise<readonly StoredPanelCell[]>;
  errataOf(nodeIds: readonly string[]): Promise<readonly PanelErrata[]>;
  saveEditedCell(edited: EditedCell): Promise<void>;
}
