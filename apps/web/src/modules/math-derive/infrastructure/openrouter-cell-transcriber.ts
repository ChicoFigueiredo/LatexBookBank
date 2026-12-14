import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  IA_HUB_PAUSED_RETRIES,
  IA_HUB_TIMEOUT_MS,
  IaHubGenerationTimeout,
  IaHubModelUnavailable,
  iaHubErrorKind,
  isIaHubUrl,
  pausedWaitMs,
} from "@modules/agents/domain/ia-hub";
import { watchHubQueue, type HubQueueWatch } from "@infrastructure/ai/ia-hub-queue";

import { parseItemCells } from "../domain/cell";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import { CacheMissError } from "../application/agent-batches";
import type { AiUsage, CellTranscriber, TranscribeOutcome } from "../application/ports";
import type { TranscriptionTopic } from "../domain/acervo";
import { conventionAddendum } from "./ollama-cell-transcriber";
import { topicAddendum, topicKeyPart } from "./topic-addendum";
import { OUTPUT_FORMAT, SCHEMA_VERSION, unwrapItems } from "./structured-output";
import { readCache, writeCache } from "./transcription-cache";

/**
 * A IA que monta as células pelo OpenRouter (decisão do dono em 08/12/2026, pelo custo). A API é a de
 * chat completions da OpenAI, em `https://openrouter.ai/api/v1`.
 *
 * - Saída estruturada: `response_format: {type: "json_schema", json_schema: {name, strict, schema}}`.
 * - `provider: {require_parameters: true, data_collection: "deny"}`: só roteia para quem aceita o schema
 *   e não guarda nem treina com o texto dos livros.
 * - Cache de prompt: as instruções vão primeiro e estáveis (DeepSeek e GLM cacheiam sozinhos pelo
 *   prefixo). Nos modelos `anthropic/*` o texto do system leva `cache_control: {type: "ephemeral"}`.
 * - O `usage` da resposta (inclusive `cost`, em dólares) vai para o relatório e para o cache em disco.
 *
 * A chave vem de `OPENROUTER_API_KEY` e só viaja no cabeçalho `Authorization`: nunca entra em log,
 * mensagem de erro nem cache.
 */

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_MODEL = "z-ai/glm-5.3-flash";

export interface OpenRouterTranscriberOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly instructions: string;
  readonly cacheDir: string | null;
  /** Só lê o cache em disco: faltando a resposta, falha em vez de chamar a IA (exportar a revisão). */
  readonly cacheOnly?: boolean;
  readonly baseUrl?: string;
  /**
   * Servidor OpenAI-compatível qualquer (o llama-server local): o pedido sai sem os campos do
   * OpenRouter (`provider`, `cache_control`), que outros servidores não conhecem.
   */
  readonly openaiCompatible?: boolean;
  readonly maxTokens?: number;
  /** O esforço de raciocínio que o OpenRouter repassa ao modelo (`reasoning.effort`); sem ele, o padrão do modelo. */
  readonly reasoningEffort?: "low" | "medium" | "high";
  readonly timeoutMs?: number;
  /** No IA Hub: a fila consultada enquanto o pedido espera ("na fila (N à frente)", "carregando o modelo"). */
  readonly queue?: HubQueueWatch;
  readonly fetch?: typeof fetch;
  /** Espera entre tentativas (o teste troca por uma que não espera). */
  readonly wait?: (ms: number) => Promise<void>;
}

interface ChatCompletion {
  readonly choices?: readonly {
    readonly finish_reason?: string | null;
    readonly message?: { readonly content?: string | null };
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly cost?: number | null;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number; readonly cache_write_tokens?: number } | null;
  } | null;
  readonly error?: { readonly code?: number | string; readonly message?: string };
}

export interface OpenRouterRequest {
  readonly key: string;
  readonly ids: readonly string[];
  readonly body: Record<string, unknown>;
}

/** Os modelos que pensam gastam boa parte do teto raciocinando: 16 mil cortava o lote 9+10 e o item 18. */
export const DEFAULT_MAX_TOKENS = 32_000;
const MAX_ATTEMPTS = 3;

export class OpenRouterCellTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: OpenRouterTranscriberOptions) {
    this.model = options.model;
    this.instructionsDigest = createHash("sha256").update(options.instructions).digest("hex").slice(0, 12);
    this.doFetch = options.fetch ?? fetch;
  }

  /** O pedido e a chave dele no cache (inclui o modelo e o hash das instruções). */
  prepare(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): OpenRouterRequest {
    const ids = items.map((item) => item.id);
    const userMessage = JSON.stringify(items.map(({ hash: _hash, ...rest }) => rest));
    const system = this.options.instructions + conventionAddendum(convention, "itens") + topicAddendum(topics);
    const key = createHash("sha256")
      .update(JSON.stringify([
          "openrouter",
          SCHEMA_VERSION,
          this.model,
          ...(this.options.reasoningEffort ? [`reasoning:${this.options.reasoningEffort}`] : []),
          this.instructionsDigest,
          convention,
          userMessage,
          ...topicKeyPart(topics),
        ]))
      .digest("hex");
    const systemContent = !this.options.openaiCompatible && /^anthropic\//.test(this.model)
      ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
      : system;
    return {
      key,
      ids,
      body: {
        model: this.model,
        max_tokens: this.options.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: [
          { role: "system", content: systemContent },
          { role: "user", content: userMessage },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "celulas_math_derive", strict: true, schema: OUTPUT_FORMAT.schema },
        },
        ...(this.options.reasoningEffort ? { reasoning: { effort: this.options.reasoningEffort } } : {}),
        ...(this.options.openaiCompatible ? {} : { provider: { require_parameters: true, data_collection: "deny" } }),
      },
    };
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    const request = this.prepare(items, convention, topics);
    const cachePath = this.options.cacheDir === null ? null : join(this.options.cacheDir, `${request.key}.json`);
    if (cachePath !== null) {
      const hit = await readCache(cachePath);
      if (hit !== null) {
        return { parsed: parseItemCells(hit.response, request.ids), cached: true, elapsedMs: hit.elapsedMs, usage: hit.usage };
      }
    }

    if (this.options.cacheOnly) {
      throw new CacheMissError(request.ids, request.key);
    }

    const started = Date.now();
    const completion = await this.send(request.body);
    const elapsedMs = Date.now() - started;
    const usage = usageOf(completion);
    const choice = completion.choices?.[0];
    const base = { cached: false, elapsedMs, usage } as const;
    const failed = (problem: string, refused: boolean): TranscribeOutcome => ({
      ...base,
      parsed: { items: [], problems: request.ids.map((id) => `${id}: ${problem}`) },
      ...(refused ? { refused: true } : {}),
    });

    if (choice?.finish_reason === "content_filter") return failed("a IA recusou responder (content_filter)", true);
    if (choice?.finish_reason === "length") return failed("a resposta da IA foi cortada (length)", false);
    if (choice?.finish_reason === "error") return failed("o provedor devolveu erro (finish_reason: error)", false);

    const response = unwrapItems(choice?.message?.content ?? "");
    const parsed = parseItemCells(response, request.ids);
    // Só o que deu certo vira cache: resposta sem item aproveitável tem de ser pedida de novo.
    if (cachePath !== null && parsed.items.length > 0) {
      await writeCache(cachePath, { model: this.model, ids: request.ids, response, elapsedMs, usage });
    }
    return { ...base, parsed };
  }

  /** Uma chamada, com novas tentativas para limite de taxa, erro do provedor e rede. */
  private async send(body: Record<string, unknown>): Promise<ChatCompletion> {
    const wait = this.options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const base = this.options.baseUrl ?? OPENROUTER_BASE_URL;
    const url = `${base.replace(/\/+$/, "")}/chat/completions`;
    // O IA Hub (na tailnet) segura a chamada enquanto carrega o modelo — até ~2 min na primeira
    // depois de trocar — e espera até 1800 s; responde com códigos próprios (ver ia-hub.ts).
    const hub = isIaHubUrl(base);
    const timeoutMs = this.options.timeoutMs ?? (hub ? IA_HUB_TIMEOUT_MS : 10 * 60_000);
    let pausedWaits = 0;
    let lastProblem = "";
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response: Response;
      const stopWatching = hub && this.options.queue ? watchHubQueue(this.options.queue, String(body["model"])) : () => undefined;
      try {
        response = await this.doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.options.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        stopWatching();
        lastProblem = `rede: ${error instanceof Error ? error.message : String(error)}`;
        if (attempt < MAX_ATTEMPTS) await wait(2_000 * attempt);
        continue;
      }
      stopWatching();
      if (hub && (response.status === 403 || response.status === 404 || response.status === 503 || response.status === 504)) {
        const text = await response.clone().text().catch(() => "");
        const kind = iaHubErrorKind(response.status, text);
        // O teto do Hub (900 s): o mesmo pedido de novo bate no mesmo teto; quem chama divide o lote.
        if (kind === "generation_timeout") throw new IaHubGenerationTimeout(String(body["model"]));
        if (kind === "model_not_available") throw new IaHubModelUnavailable(String(body["model"]));
        if (kind === "not_allowed") {
          throw new Error(`O IA Hub recusou ${String(body["model"])}: o projeto não tem permissão para esse modelo (HTTP 403).`);
        }
        if (kind === "paused" && pausedWaits < IA_HUB_PAUSED_RETRIES) {
          pausedWaits += 1;
          await wait(pausedWaitMs(response.headers.get("retry-after")));
          attempt -= 1;
          continue;
        }
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          "O OpenRouter recusou a chave (OPENROUTER_API_KEY inválida ou sem permissão). Confira o apps/web/.env.local.",
        );
      }
      if (response.status === 402) {
        throw new Error("O OpenRouter respondeu 402: sem crédito na conta. Recarregue em openrouter.ai/credits.");
      }
      const text = await response.text();
      if (response.status === 429 || response.status >= 500) {
        lastProblem = `HTTP ${response.status}: ${text.slice(0, 200)}`;
        if (attempt < MAX_ATTEMPTS) await wait(2_000 * attempt);
        continue;
      }
      let parsed: ChatCompletion;
      try {
        parsed = JSON.parse(text) as ChatCompletion;
      } catch {
        throw new Error(`OpenRouter respondeu ${response.status} sem JSON: ${text.slice(0, 200)}`);
      }
      if (!response.ok || (parsed.error !== undefined && parsed.choices === undefined)) {
        throw new Error(`OpenRouter respondeu ${response.status}: ${parsed.error?.message ?? text.slice(0, 200)}`);
      }
      return parsed;
    }
    throw new Error(`OpenRouter falhou depois de ${MAX_ATTEMPTS} tentativas (${lastProblem})`);
  }
}

/** O `usage` do OpenRouter. `prompt_tokens` inclui o que veio do cache, então ele sai da entrada. */
export function usageOf(completion: ChatCompletion): AiUsage | null {
  const u = completion.usage;
  if (u === undefined || u === null) return null;
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  const written = u.prompt_tokens_details?.cache_write_tokens ?? 0;
  return {
    inputTokens: Math.max(0, (u.prompt_tokens ?? 0) - cached - written),
    outputTokens: u.completion_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
    batch: false,
    ...(typeof u.cost === "number" ? { costUsd: u.cost } : {}),
  };
}
