import type { ThermalGate } from "@modules/thermal/application/thermal-guard";

import type { TranscriptionTopic } from "../domain/acervo";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import type { CellTranscriber, TranscribeOutcome } from "./ports";

/**
 * A autopausa térmica (ADR 0016) na Conferência com a placa local: antes de cada chamada à IA, espera a
 * máquina esfriar se a regra mandou pausar. O llama-server fica no ar; só a próxima chamada espera.
 */
export class ThermalGatedTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;

  constructor(
    private readonly inner: CellTranscriber,
    private readonly gate: ThermalGate,
    private readonly log: (message: string) => void = () => undefined,
    private readonly who = "conferencia",
  ) {
    this.model = inner.model;
    this.instructionsDigest = inner.instructionsDigest;
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    await this.gate.waitUntilCool({
      who: this.who,
      cancelled: () => false,
      beat: (status) => {
        if (status.paused) this.log(`autopausa térmica: esperando a máquina esfriar (${status.reason ?? "quente"})`);
      },
    });
    return this.inner.transcribe(items, convention, topics);
  }
}
