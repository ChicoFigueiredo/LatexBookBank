import type Anthropic from "@anthropic-ai/sdk";

import { interpretMessage, type PreparedRequest } from "./anthropic-cell-transcriber";
import { readCache, writeCache } from "./transcription-cache";

/**
 * O lote grande pela Message Batches API: 50% mais barato, sem pressa (a maioria termina em 1 hora,
 * no máximo 24). Os pedidos são os mesmos da chamada direta e as respostas caem no **mesmo cache em
 * disco**, pela mesma chave: depois de coletar, rodar a Conferência de novo lê tudo do cache, sem
 * chamar a IA (o que o lote não devolveu é pedido direto, um a um).
 *
 *   1. `submitBatches`: manda os pedidos que o cache ainda não tem, e devolve os ids dos lotes;
 *   2. `collectBatch`: espera o lote terminar e grava as respostas no cache.
 */

/** O pedaço do cliente da SDK que o lote usa. */
export interface AnthropicBatchLike {
  readonly messages: {
    readonly batches: {
      create(params: Anthropic.Messages.Batches.BatchCreateParams): PromiseLike<Anthropic.Messages.MessageBatch>;
      retrieve(id: string): PromiseLike<Anthropic.Messages.MessageBatch>;
      results(id: string): PromiseLike<AsyncIterable<Anthropic.Messages.MessageBatchIndividualResponse>>;
    };
  };
}

/** Um lote leva até 100 mil pedidos e 256 MB; ficamos bem abaixo, para o lote voltar mais depressa. */
export const MAX_REQUESTS_PER_BATCH = 5_000;

export interface SubmitResult {
  readonly batchIds: readonly string[];
  readonly submitted: number;
  readonly alreadyCached: number;
}

export async function submitBatches(
  client: AnthropicBatchLike,
  requests: readonly PreparedRequest[],
  cachePathOf: (key: string) => string | null,
  log: (message: string) => void = () => undefined,
): Promise<SubmitResult> {
  const pending: PreparedRequest[] = [];
  let alreadyCached = 0;
  const seen = new Set<string>();
  for (const request of requests) {
    if (seen.has(request.key)) continue;
    seen.add(request.key);
    const path = cachePathOf(request.key);
    if (path !== null && (await readCache(path)) !== null) alreadyCached += 1;
    else pending.push(request);
  }

  const batchIds: string[] = [];
  for (let start = 0; start < pending.length; start += MAX_REQUESTS_PER_BATCH) {
    const chunk = pending.slice(start, start + MAX_REQUESTS_PER_BATCH);
    const batch = await client.messages.batches.create({
      requests: chunk.map((request) => ({ custom_id: request.key, params: request.params })),
    });
    batchIds.push(batch.id);
    log(`lote ${batch.id}: ${chunk.length} pedidos (${batch.processing_status})`);
  }
  return { batchIds, submitted: pending.length, alreadyCached };
}

export interface CollectResult {
  readonly status: string;
  readonly saved: number;
  readonly refused: number;
  readonly failed: number;
}

/**
 * Espera o lote terminar (consulta de tempos em tempos) e grava no cache o que deu certo. `requests`
 * diz, por chave, quais itens cada resposta cobre, para o parse conferir os ids.
 */
export async function collectBatch(
  client: AnthropicBatchLike,
  batchId: string,
  requests: ReadonlyMap<string, PreparedRequest>,
  model: string,
  cachePathOf: (key: string) => string | null,
  options: { readonly pollMs?: number; readonly wait?: (ms: number) => Promise<void>; readonly log?: (message: string) => void } = {},
): Promise<CollectResult> {
  const log = options.log ?? (() => undefined);
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = options.pollMs ?? 60_000;

  let batch = await client.messages.batches.retrieve(batchId);
  while (batch.processing_status !== "ended") {
    log(`lote ${batchId}: ${batch.processing_status}, ${batch.request_counts.processing} em andamento`);
    await wait(pollMs);
    batch = await client.messages.batches.retrieve(batchId);
  }

  let saved = 0;
  let refused = 0;
  let failed = 0;
  for await (const entry of await client.messages.batches.results(batchId)) {
    const request = requests.get(entry.custom_id);
    if (entry.result.type !== "succeeded" || request === undefined) {
      failed += 1;
      continue;
    }
    const { outcome, response } = interpretMessage(entry.result.message, request.ids, { batch: true, elapsedMs: 0 });
    if (outcome.refused) refused += 1;
    const path = cachePathOf(request.key);
    if (path !== null && response !== null && outcome.parsed.items.length > 0) {
      await writeCache(path, { model, ids: request.ids, response, elapsedMs: 0, usage: outcome.usage ?? null });
      saved += 1;
    } else if (!outcome.refused) {
      failed += 1;
    }
  }
  return { status: batch.processing_status, saved, refused, failed };
}
