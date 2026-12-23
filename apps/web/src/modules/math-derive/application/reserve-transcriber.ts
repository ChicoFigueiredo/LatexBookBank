import { IaHubModelUnavailable } from "@modules/agents/domain/ia-hub";

import type { TranscriptionTopic } from "../domain/acervo";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import type { CellTranscriber, TranscribeOutcome } from "./ports";

/**
 * A transcrição pelo IA Hub, com uma reserva para quando o Hub não tem o modelo da nuvem.
 *
 * Enquanto o Hub não tiver a chave da nuvem, um `nuvem-*` responde 404 `model_not_available`;
 * tentar de novo não muda nada. Na primeira vez, avisa e passa a usar a reserva (uma Capacidade
 * local do Hub) até o fim da rodada — sem gastar uma chamada ao Hub por lote para ouvir o mesmo 404.
 */
export class ReserveCellTranscriber implements CellTranscriber {
  private useReserve = false;

  constructor(
    private readonly primary: CellTranscriber,
    private readonly reserve: CellTranscriber,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  get model(): string {
    return (this.useReserve ? this.reserve : this.primary).model;
  }

  get instructionsDigest(): string {
    return (this.useReserve ? this.reserve : this.primary).instructionsDigest;
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    if (!this.useReserve) {
      try {
        return await this.primary.transcribe(items, convention, topics);
      } catch (error) {
        if (!(error instanceof IaHubModelUnavailable)) throw error;
        this.useReserve = true;
        this.log(`${error.message} — usando a reserva (${this.reserve.model}) até o fim da rodada`);
      }
    }
    return this.reserve.transcribe(items, convention, topics);
  }
}
