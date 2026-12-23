import type { Cause } from "../domain/cause";
import type { ProposedFix } from "../domain/cause-proposal";
import type { LoadedPublication } from "./ports";

/** A proposta do ajudante como fica guardada na célula. */
export interface StoredProposal {
  readonly cause: Cause;
  readonly reason: string;
  readonly fix: ProposedFix;
  readonly by: string;
}

/** Uma célula de cálculo (ou de figura) como o banco a guarda, com o que se sabe da causa dela. */
export interface CauseCell {
  readonly id: string;
  readonly chave: string;
  readonly nodeId: string;
  readonly questionId: string | null;
  /** O hash do item quando as células foram montadas: diferente do de hoje, a célula é velha. */
  readonly itemHash: string;
  readonly cellJson: string;
  readonly verdict: string | null;
  readonly parity: boolean | null;
  readonly suspicion: string | null;
  readonly level: string | null;
  readonly engineUnicode: string | null;
  readonly engineLatex: string | null;
  readonly expectedJson: string | null;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly comparison: string | null;
  readonly notes: readonly string[];
  readonly suggestedCause: Cause | null;
  readonly cause: Cause | null;
  readonly causeNote: string | null;
  readonly proposal: StoredProposal | null;
}

export interface CauseMark {
  readonly cause: Cause;
  readonly note: string;
  readonly by: string;
  readonly at: Date;
  /** Transcrição: a célula entra na fila de refazer. */
  readonly redo: boolean;
}

export interface ErrataNoteRecord {
  readonly questionId: string;
  readonly chave: string;
  readonly bookAnswer: string;
  readonly correctAnswer: string;
  readonly note: string;
  readonly by: string;
}

export interface CauseStore {
  loadPublication(publicationId: string): Promise<LoadedPublication | null>;
  /** As células do livro, ou de um capítulo dele, na ordem do item e da posição. */
  loadCells(publicationId: string, chapter?: number): Promise<readonly CauseCell[]>;
  saveProposal(cellId: string, proposal: StoredProposal, at: Date): Promise<void>;
  markCause(cellId: string, mark: CauseMark): Promise<void>;
  saveErrata(note: ErrataNoteRecord): Promise<void>;
}

export interface PageImage {
  readonly name: string;
  readonly png: Uint8Array;
}

/** O recorte da página de onde a questão (e a questão-pai) saiu. Nó sem âncora devolve vazio. */
export interface PageCrops {
  cropsOf(nodeId: string): Promise<readonly PageImage[]>;
}
