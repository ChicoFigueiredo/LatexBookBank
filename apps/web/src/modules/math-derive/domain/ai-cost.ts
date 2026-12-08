/**
 * O custo da IA na nuvem, pelo `usage` de cada chamada. Preços em dólares por milhão de tokens.
 * Escrita no cache de prompt custa 1,25x a entrada; leitura, 0,1x; a Message Batches API, metade de tudo.
 */

export interface TokenPrices {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
}

/** Haiku 5.5. Outro modelo precisa do próprio preço: não se chuta. */
export const PRICES: Readonly<Record<string, TokenPrices>> = {
  "claude-haiku-5-5": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  // Pelo OpenRouter (o custo real vem no `usage.cost`; isto serve de conferência e de estimativa).
  "anthropic/claude-haiku-5.5": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  "deepseek/deepseek-v4.1-flash-1017": { inputPerMillion: 0.02, outputPerMillion: 0.2 },
  "z-ai/glm-5.3-flash": { inputPerMillion: 0.04, outputPerMillion: 0.078 },
  "qwen/qwen4-35b-a3b": { inputPerMillion: 0.06, outputPerMillion: 0.36 },
  "qwen/qwen3.8-flash": { inputPerMillion: 0.15, outputPerMillion: 0.47 },
  "moonshotai/kimi-k3.1-pro": { inputPerMillion: 0.253, outputPerMillion: 8.1 },
};

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly batch: boolean;
  readonly costUsd?: number | null;
}

export const CACHE_WRITE_FACTOR = 1.25;
export const CACHE_READ_FACTOR = 0.1;
export const BATCH_FACTOR = 0.5;

/** Em dólares; `null` quando não se sabe o preço do modelo. */
export function costOf(model: string, usage: TokenUsage): number | null {
  if (typeof usage.costUsd === "number" && !usage.batch) return usage.costUsd;
  const price = PRICES[model];
  if (price === undefined) return null;
  const input =
    usage.inputTokens * price.inputPerMillion +
    usage.cacheWriteTokens * price.inputPerMillion * CACHE_WRITE_FACTOR +
    usage.cacheReadTokens * price.inputPerMillion * CACHE_READ_FACTOR;
  const output = usage.outputTokens * price.outputPerMillion;
  return ((input + output) / 1_000_000) * (usage.batch ? BATCH_FACTOR : 1);
}

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export const sumUsage = (usages: readonly TokenUsage[]): UsageTotals => ({
  inputTokens: usages.reduce((n, u) => n + u.inputTokens, 0),
  outputTokens: usages.reduce((n, u) => n + u.outputTokens, 0),
  cacheReadTokens: usages.reduce((n, u) => n + u.cacheReadTokens, 0),
  cacheWriteTokens: usages.reduce((n, u) => n + u.cacheWriteTokens, 0),
});
