import { IaHubGenerationTimeout } from "@modules/agents/domain/ia-hub";

import type { TranscriptionTopic } from "../domain/acervo";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import type { AiUsage, CellTranscriber, TranscribeOutcome } from "./ports";

/**
 * O lote que o IA Hub não termina no teto dele (504 `generation_timeout`, 900 s) é dividido ao meio,
 * e cada metade vai de novo — o mesmo pedido repetido bateria no mesmo teto. Um item sozinho que
 * ainda estoura não tem como encolher: o erro chega a quem chamou.
 */
export class SplittingCellTranscriber implements CellTranscriber {
  constructor(
    private readonly inner: CellTranscriber,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  get model(): string {
    return this.inner.model;
  }

  get instructionsDigest(): string {
    return this.inner.instructionsDigest;
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    try {
      return await this.inner.transcribe(items, convention, topics);
    } catch (error) {
      if (!(error instanceof IaHubGenerationTimeout) || items.length < 2) throw error;
      const half = Math.ceil(items.length / 2);
      this.log(`${error.message} — dividindo o lote de ${items.length} em ${half} + ${items.length - half}`);
      const first = await this.transcribe(items.slice(0, half), convention, topics);
      const second = await this.transcribe(items.slice(half), convention, topics);
      return {
        parsed: { items: [...first.parsed.items, ...second.parsed.items], problems: [...first.parsed.problems, ...second.parsed.problems] },
        cached: first.cached && second.cached,
        elapsedMs: first.elapsedMs + second.elapsedMs,
        usage: sumUsage(first.usage, second.usage),
        ...(first.refused || second.refused ? { refused: true } : {}),
      };
    }
  }
}

function sumUsage(a: AiUsage | null | undefined, b: AiUsage | null | undefined): AiUsage | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    batch: a.batch && b.batch,
    ...(a.costUsd == null && b.costUsd == null ? {} : { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) }),
  };
}
