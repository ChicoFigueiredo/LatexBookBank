import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  IA_HUB_BASE_URL,
  IA_HUB_PAUSED_RETRIES,
  IA_HUB_TIMEOUT_MS,
  IaHubGenerationTimeout,
  IaHubModelUnavailable,
  iaHubErrorKind,
  pausedWaitMs,
} from "@modules/agents/domain/ia-hub";
import { watchHubQueue, type HubQueueWatch } from "@infrastructure/ai/ia-hub-queue";

import { parseItemCells } from "../domain/cell";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import { CacheMissError } from "../application/agent-batches";
import type { AiUsage, CellTranscriber, TranscribeOutcome } from "../application/ports";
import type { TranscriptionTopic } from "../domain/acervo";
import { conventionAddendum } from "./transcription-instructions";
import { topicAddendum, topicKeyPart } from "./topic-addendum";
import { OUTPUT_FORMAT, SCHEMA_VERSION, unwrapItems } from "./structured-output";
import { readCache, writeCache } from "./transcription-cache";

/**
 * A IA que monta as células, sempre pelo IA Hub (ADR 0027): chat completions compatível com a OpenAI
 * na tailnet. O `model` é o nome de uma Capacidade do Hub.
 *
 * - Saída estruturada: `response_format: {type: "json_schema", json_schema: {name, strict, schema}}`.
 * - As instruções vão primeiro e estáveis (o prefixo que o provedor cacheia).
 * - O `usage` da resposta (e o `cost`, quando vem) vai para o relatório e para o cache em disco.
 *
 * A chave do projeto só viaja no cabeçalho `Authorization`: nunca entra em log, mensagem de erro nem cache.
 */

export interface HubTranscriberOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly instructions: string;
  readonly cacheDir: string | null;
  /** Só lê o cache em disco: faltando a resposta, falha em vez de chamar a IA (exportar a revisão). */
  readonly cacheOnly?: boolean;
  /** A base do IA Hub, com o `/v1`. Sem ela, a padrão da tailnet. */
  readonly baseUrl?: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  /** A fila consultada enquanto o pedido espera ("na fila (N à frente)", "carregando o modelo"). */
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

export interface HubRequest {
  readonly key: string;
  readonly ids: readonly string[];
  readonly body: Record<string, unknown>;
}

/** Os modelos que pensam gastam boa parte do teto raciocinando: 16 mil cortava o lote 9+10 e o item 18. */
export const DEFAULT_MAX_TOKENS = 32_000;
const MAX_ATTEMPTS = 3;

export class HubCellTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: HubTranscriberOptions) {
    this.model = options.model;
    this.instructionsDigest = createHash("sha256").update(options.instructions).digest("hex").slice(0, 12);
    this.doFetch = options.fetch ?? fetch;
  }

  /** O pedido e a chave dele no cache (inclui o modelo e o hash das instruções). */
  prepare(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): HubRequest {
    const ids = items.map((item) => item.id);
    const userMessage = JSON.stringify(items.map(({ hash: _hash, ...rest }) => rest));
    const system = this.options.instructions + conventionAddendum(convention) + topicAddendum(topics);
    const key = createHash("sha256")
      .update(JSON.stringify([
          // Rótulo histórico: mantém válido o cache já gravado (a chave não muda com o provedor).
          "openrouter",
          SCHEMA_VERSION,
          this.model,
          this.instructionsDigest,
          convention,
          userMessage,
          ...topicKeyPart(topics),
        ]))
      .digest("hex");
    return {
      key,
      ids,
      body: {
        model: this.model,
        max_tokens: this.options.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userMessage },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "celulas_math_derive", strict: true, schema: OUTPUT_FORMAT.schema },
        },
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
    const base = this.options.baseUrl ?? IA_HUB_BASE_URL;
    const url = `${base.replace(/\/+$/, "")}/chat/completions`;
    // O Hub segura a chamada enquanto carrega o modelo — até ~2 min na primeira depois de trocar —
    // e espera até 1800 s; responde com códigos próprios (ver ia-hub.ts).
    const timeoutMs = this.options.timeoutMs ?? IA_HUB_TIMEOUT_MS;
    let pausedWaits = 0;
    let lastProblem = "";
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response: Response;
      const stopWatching = this.options.queue ? watchHubQueue(this.options.queue, String(body["model"])) : () => undefined;
      try {
        response = await this.doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.options.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
          // O fetch do Bun corta sozinho em 5 min, antes do prazo acima e do teto do Hub (900 s); no Node, é ignorado.
          ...({ timeout: false } as object),
        });
      } catch (error) {
        stopWatching();
        lastProblem = `rede: ${error instanceof Error ? error.message : String(error)}`;
        if (attempt < MAX_ATTEMPTS) await wait(2_000 * attempt);
        continue;
      }
      stopWatching();
      if ([403, 404, 503, 504].includes(response.status)) {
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
        throw new Error("O IA Hub recusou a chave (AI_API_KEY inválida ou sem permissão). Confira o apps/web/.env.local.");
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
        throw new Error(`O IA Hub respondeu ${response.status} sem JSON: ${text.slice(0, 200)}`);
      }
      if (!response.ok || (parsed.error !== undefined && parsed.choices === undefined)) {
        throw new Error(`O IA Hub respondeu ${response.status}: ${parsed.error?.message ?? text.slice(0, 200)}`);
      }
      return parsed;
    }
    throw new Error(`O IA Hub falhou depois de ${MAX_ATTEMPTS} tentativas (${lastProblem})`);
  }
}

/** O `usage` da resposta. `prompt_tokens` inclui o que veio do cache, então ele sai da entrada. */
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
