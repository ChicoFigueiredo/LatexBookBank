import { createHash } from "node:crypto";
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";

import { parseItemCells } from "../domain/cell";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import type { AiUsage, CellTranscriber, TranscribeOutcome } from "../application/ports";
import { conventionAddendum } from "./ollama-cell-transcriber";
import { readCache, writeCache } from "./transcription-cache";

/**
 * A IA que monta as células pela API da Anthropic (Haiku 5.5, decisão do dono em 07/12/2026): as
 * instruções do Math Derive vão no `system` com `cache_control` (o prefixo é estável: nada de data
 * nem id antes do item), os itens (formato 2.2) vão na mensagem do usuário, e a saída vem em JSON
 * Schema (`output_config.format`), sem texto livre para analisar.
 *
 * Nada de `temperature`, `budget_tokens` nem prefill: o modelo responde 400. O pensamento é adaptativo
 * e já vem ligado; quem regula a profundidade é o `effort`.
 *
 * As respostas ficam em cache em disco, como no Ollama, junto com o `usage` da chamada que as gerou.
 */

export type Effort = "low" | "medium" | "high";

/** O pedaço do cliente da SDK de que a Conferência precisa; o teste entrega um simulado. */
export interface AnthropicLike {
  readonly messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): PromiseLike<Anthropic.Message>;
  };
}

export interface AnthropicTranscriberOptions {
  readonly client: AnthropicLike;
  readonly model: string;
  readonly effort: Effort;
  readonly instructions: string;
  readonly cacheDir: string | null;
  readonly maxTokens?: number;
}

/**
 * O formato 2.3 em JSON Schema estrito. Toda a saída estruturada exige `additionalProperties: false`,
 * então as camadas livres do gráfico (`camadas`, `pontos`, `janela`) não cabem: o motor não as lê na
 * Conferência (a figura só é conferida por quem revisa), e Venn e flechas têm os campos próprios.
 */
const CELL_SCHEMA = {
  type: "object",
  properties: {
    papel: { type: "string", enum: ["texto", "calculo", "grafico", "venn", "flechas"] },
    markdown: { type: "string" },
    latex: { type: "string" },
    unicode: { type: "string" },
    esperado: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            tipo: { type: "string", enum: ["verdade", "valor", "expressao", "nao_proposicao"] },
            valor: { type: "string" },
            latex: { type: "string" },
          },
          required: ["tipo"],
          additionalProperties: false,
        },
      ],
    },
    origem: { type: "string" },
    suspeita: { type: "string" },
    conjuntos: { type: "array", items: { type: "string" } },
    sombrear: { type: "string" },
    de: { type: "string" },
    para: { type: "string" },
    relacao: { type: "string" },
  },
  required: ["papel"],
  additionalProperties: false,
} as const;

export const OUTPUT_FORMAT = {
  type: "json_schema",
  schema: {
    type: "object",
    properties: {
      itens: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, celulas: { type: "array", items: CELL_SCHEMA } },
          required: ["id", "celulas"],
          additionalProperties: false,
        },
      },
    },
    required: ["itens"],
    additionalProperties: false,
  },
} as const;

export const DEFAULT_MAX_TOKENS = 16_000;

export interface PreparedRequest {
  /** A chave do cache (e o `custom_id` do lote): hex de 64 caracteres. */
  readonly key: string;
  readonly ids: readonly string[];
  readonly params: Anthropic.MessageCreateParamsNonStreaming;
}

export class AnthropicCellTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;

  constructor(private readonly options: AnthropicTranscriberOptions) {
    this.model = options.model;
    this.instructionsDigest = createHash("sha256").update(options.instructions).digest("hex").slice(0, 12);
  }

  /** O pedido à API e a chave dele: é o mesmo para a chamada direta e para o lote. */
  prepare(items: readonly MathItem[], convention: NumericConvention): PreparedRequest {
    const ids = items.map((item) => item.id);
    const userMessage = JSON.stringify(items.map(({ hash: _hash, ...rest }) => rest));
    const system = this.options.instructions + conventionAddendum(convention, "itens");
    const key = createHash("sha256")
      .update(JSON.stringify(["anthropic", this.model, this.options.effort, this.instructionsDigest, convention, userMessage]))
      .digest("hex");
    return {
      key,
      ids,
      params: {
        model: this.model,
        max_tokens: this.options.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: userMessage }],
        output_config: { effort: this.options.effort, format: OUTPUT_FORMAT },
      },
    };
  }

  cachePathOf(key: string): string | null {
    return this.options.cacheDir === null ? null : join(this.options.cacheDir, `${key}.json`);
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention): Promise<TranscribeOutcome> {
    const request = this.prepare(items, convention);
    const cachePath = this.cachePathOf(request.key);
    if (cachePath !== null) {
      const hit = await readCache(cachePath);
      if (hit !== null) {
        return { parsed: parseItemCells(hit.response, request.ids), cached: true, elapsedMs: hit.elapsedMs, usage: hit.usage };
      }
    }

    const started = Date.now();
    let message: Anthropic.Message;
    try {
      message = await this.options.client.messages.create(request.params);
    } catch (error) {
      throw explainError(error);
    }
    const elapsedMs = Date.now() - started;
    const outcome = interpretMessage(message, request.ids, { batch: false, elapsedMs });

    // Só o que deu certo vira cache: recusa e resposta cortada têm de ser pedidas de novo.
    if (cachePath !== null && outcome.response !== null && outcome.outcome.parsed.items.length > 0) {
      await writeCache(cachePath, {
        model: this.model,
        ids: request.ids,
        response: outcome.response,
        elapsedMs,
        usage: outcome.outcome.usage ?? null,
      });
    }
    return outcome.outcome;
  }
}

export function usageOf(message: Pick<Anthropic.Message, "usage">, batch: boolean): AiUsage {
  const u = message.usage;
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    batch,
  };
}

/**
 * Da resposta da API ao que a Conferência usa: o array de células (do objeto `{itens}`) e o gasto.
 * A recusa (`stop_reason: "refusal"`) e o corte por tamanho viram problema dos itens, sem células.
 */
export function interpretMessage(
  message: Anthropic.Message,
  ids: readonly string[],
  context: { readonly batch: boolean; readonly elapsedMs: number },
): { outcome: TranscribeOutcome; response: string | null } {
  const usage = usageOf(message, context.batch);
  const base = { cached: false, elapsedMs: context.elapsedMs, usage } as const;
  const failed = (problem: string, refused: boolean) => ({
    outcome: {
      ...base,
      parsed: { items: [], problems: ids.map((id) => `${id}: ${problem}`) },
      ...(refused ? { refused: true } : {}),
    } satisfies TranscribeOutcome,
    response: null,
  });

  if (message.stop_reason === "refusal") {
    const details = message.stop_details;
    const why = details?.category ? ` (${details.category})` : "";
    return failed(`a IA recusou responder${why}`, true);
  }
  if (message.stop_reason === "max_tokens") return failed("a resposta da IA foi cortada (max_tokens)", false);

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
  let array = text;
  try {
    const parsed = JSON.parse(text) as { itens?: unknown };
    if (Array.isArray(parsed.itens)) array = JSON.stringify(parsed.itens);
  } catch {
    // não é JSON: o parseItemCells reporta
  }
  return { outcome: { ...base, parsed: parseItemCells(array, ids) }, response: array };
}

/** A falta de credencial é o erro mais provável na primeira vez: diga o que fazer. */
export function explainError(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);
  if (/authentication|api[_ -]?key|credential|x-api-key|401/i.test(text)) {
    return new Error(
      "Sem credencial da Anthropic: defina ANTHROPIC_API_KEY (ou ANTHROPIC_AUTH_TOKEN) ou rode `ant auth login`. " +
        `Detalhe: ${text.slice(0, 200)}`,
    );
  }
  return error instanceof Error ? error : new Error(text);
}
