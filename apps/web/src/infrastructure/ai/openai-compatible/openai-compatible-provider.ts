import "server-only";

import { appendFileSync } from "node:fs";

import {
  AiCredentialMissingError,
  AiProviderError,
  type AgentRequest,
  type AgentResult,
  type AiMessage,
  type AiModel,
  type AiModelCapabilities,
  type AiProvider,
  type AiToolCall,
} from "@/shared/ports";

import { profileForBaseUrl, type AiProfile } from "@modules/agents/domain/ai-profile";
import { watchHubQueue, type HubQueueWatch } from "@infrastructure/ai/ia-hub-queue";
import {
  IA_HUB_LOCAL_MODELS,
  IA_HUB_PAUSED_RETRIES,
  IA_HUB_TIMEOUT_MS,
  iaHubErrorKind,
  localEquivalent,
  modelUnavailableMessage,
  pausedWaitMs,
  type LocalModels,
} from "@modules/agents/domain/ia-hub";

/**
 * O provider — **um só**, com `baseURL` configurável (D3).
 *
 * OpenRouter, OpenAI, Ollama, LM Studio e qualquer endpoint compatível falam o mesmo protocolo.
 * Escrever um adaptador por serviço seria manter quatro cópias de um cliente HTTP que só diferem
 * no endereço — e a quarta ficaria para trás.
 *
 * É a implementação do port primário `AiProvider`, e por isso mora em `src/infrastructure/ai`, e
 * não dentro de `agents` (ARQ-07): o agente, a passada semântica do scan e o reconhecimento por
 * visão falam com o endpoint por aqui, e perfil, credencial, prazo e erro têm um dono só.
 *
 * ## `server-only` não é decoração
 *
 * O import no topo faz o build **falhar** se algum Client Component alcançar este módulo, mesmo
 * por engano transitivo. É o que garante o requisito da spec §5.6: a chave existe apenas no
 * servidor e nunca chega ao browser. Há teste de fronteira afirmando isso.
 */

export interface ProviderConfig {
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly defaultModel?: string;
  readonly timeoutMs?: number;
  /**
   * Corrige o perfil quando o endpoint sabe mais do que ele assume.
   *
   * O perfil declara o **conservador**, e é o certo por padrão. Mas o Ollama da máquina do Chico
   * tem treze modelos, e alguns — `qwen3-coder:30b`, `devstral` — fazem tool calling de verdade.
   * Sem esta saída, o perfil que protege o caso comum bloquearia o caso bom.
   */
  readonly capabilities?: Partial<AiModelCapabilities>;
  /**
   * Novas tentativas diante de 429/5xx/rede num endpoint **remoto** (a nuvem com pedidos em paralelo). Padrão 0:
   * o erro HTTP chega a quem chamou, como sempre; quem quer a espera a liga (`AI_RETRY_MAX`, pela composição).
   */
  readonly retryMax?: number;
  /** Campos mesclados ao corpo do pedido (`AI_EXTRA_BODY`): no OpenRouter, `provider.data_collection` e `reasoning`. */
  readonly extraBody?: Readonly<Record<string, unknown>>;
  /** Arquivo que recebe uma linha por chamada, com o custo (`AI_COST_LOG`). */
  readonly costLog?: string;
  /**
   * No IA Hub: as Capacidades locais que atendem quando um `nuvem-*` responde `model_not_available`
   * (o Hub sem a chave do provedor da nuvem). Sem elas, as padrão do Hub.
   */
  readonly localModels?: LocalModels;
  /** No IA Hub: a fila consultada enquanto o pedido espera ("na fila (N à frente)", "carregando o modelo"). */
  readonly queue?: HubQueueWatch;
}

/**
 * O IA Hub não tem o modelo da nuvem pedido (404 `model_not_available`): tentar de novo não muda
 * nada; quem chama troca pelo modelo local equivalente.
 */
export class IaHubModelUnavailableError extends AiProviderError {
  constructor(
    readonly model: string,
    providerId: string,
  ) {
    super(modelUnavailableMessage(model), providerId);
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** Formato de mensagem que a API compatível espera. */
type WirePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

interface WireMessage {
  role: string;
  content: string | null | WirePart[];
  tool_call_id?: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
}

function toWire(message: AiMessage): WireMessage {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.result.toolCallId,
      // O erro vai como **conteúdo**, não como exceção: o modelo precisa ler que a tool falhou
      // para tentar outra coisa. Abortar aqui transformaria um erro recuperável em fim de fluxo.
      content: message.result.isError ? `ERRO: ${message.result.output}` : message.result.output,
    };
  }
  if (
    message.role === "assistant" &&
    message.toolCalls !== undefined &&
    message.toolCalls.length > 0
  ) {
    return {
      role: "assistant",
      // Mensagem que só chama ferramenta vai com `content: null`, como a API documenta.
      content: message.content === "" ? null : message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
      })),
    };
  }
  if (message.role === "user" && message.images !== undefined && message.images.length > 0) {
    return {
      role: "user",
      content: [
        { type: "text", text: message.content },
        ...message.images.map((image): WirePart => ({
          type: "image_url",
          // Data URI, não URL: o recorte pode nem estar no storage ainda — ele acabou de sair
          // do canvas —, e subir para depois mandar o endereço criaria um asset por tentativa
          // de reconhecimento, incluindo as descartadas.
          image_url: { url: `data:${image.mimeType};base64,${toBase64(image.data)}` },
        })),
      ],
    };
  }
  return { role: message.role, content: message.content };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // Em blocos: `String.fromCharCode(...bytes)` estoura a pilha com imagem de alguns megabytes.
  const CHUNK = 8_192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

/** O `model` do corpo do pedido, para a mensagem de erro (nunca o corpo inteiro: leva o recorte). */
function modelOf(body: RequestInit["body"]): string {
  if (typeof body !== "string") return "o modelo pedido";
  try {
    const model = (JSON.parse(body) as { model?: unknown }).model;
    return typeof model === "string" ? model : "o modelo pedido";
  } catch {
    return "o modelo pedido";
  }
}
const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isRemote = (baseUrl: string) =>
  !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(baseUrl);

/** Espera antes da nova tentativa: o `Retry-After`, ou 2 s dobrando até 60 s, com folga aleatória. */
function backoffMs(attempt: number, retryAfter: string | null): number {
  const asked = retryAfter === null ? Number.NaN : Number(retryAfter) * 1000;
  const base = Number.isFinite(asked) ? asked : Math.min(60_000, 2_000 * 2 ** attempt);
  return base + Math.random() * 1_000;
}

/** Uma linha por chamada: o custo que o OpenRouter devolve em `usage.cost`. O registro nunca derruba a leitura. */
function logCost(file: string | undefined, payload: unknown, model: string): void {
  if (file === undefined) return;
  const usage = (
    payload as { usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number } }
  )?.usage;
  if (usage === undefined) return;
  try {
    appendFileSync(
      file,
      `${JSON.stringify({ t: Date.now(), model, cost: usage.cost ?? null, pt: usage.prompt_tokens ?? null, ct: usage.completion_tokens ?? null })}\n`,
    );
  } catch {
    // o registro de custo nunca derruba a leitura
  }
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id: string;
  private readonly profile: AiProfile;
  /** O que o perfil assume, já corrigido pelo que a configuração declarou saber. */
  readonly capabilities: AiModelCapabilities;

  constructor(private readonly config: ProviderConfig) {
    this.profile = profileForBaseUrl(config.baseUrl);
    this.id = this.profile.id;
    this.capabilities = { ...this.profile.assumedCapabilities, ...config.capabilities };

    if (this.profile.requiresApiKey && !config.apiKey) {
      // Falta de credencial é erro de **configuração**, não de rede, e merece instrução em vez de
      // um 401 cru três chamadas adiante.
      throw new AiCredentialMissingError(this.profile.id, "AI_API_KEY");
    }
  }

  async listModels(): Promise<readonly AiModel[]> {
    if (!this.profile.listsModels) {
      // Endpoint que não lista não é erro: a interface pede o nome do modelo em vez de mostrar
      // um seletor vazio, que pareceria defeito.
      return [];
    }

    const response = await this.fetch("/models", { method: "GET" });
    const payload = (await response.json()) as { data?: { id?: string }[] };

    return (payload.data ?? [])
      .flatMap((entry) => (typeof entry.id === "string" ? [entry.id] : []))
      .map((id) => ({
        id,
        // As capacidades vêm do **perfil**, não do endpoint: nenhuma API compatível declara se o
        // modelo faz tool calling, e inventar a resposta seria pior que assumir o conservador.
        // Quem sabe mais corrige pela configuração.
        capabilities: this.capabilities,
      }));
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map(toWire),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
      ...(request.jsonSchema === undefined
        ? {}
        : {
            response_format: {
              type: "json_schema",
              json_schema: {
                name: request.jsonSchema.name,
                strict: true,
                schema: request.jsonSchema.schema,
              },
            },
          }),
    };

    // Tools só vão para o endpoint quando o perfil declara suporte. Mandá-las para um endpoint
    // que não as entende dá 400 em alguns e **silêncio** em outros — e o silêncio é pior, porque
    // vira uma resposta de texto onde o código espera uma chamada.
    if (request.tools !== undefined && request.tools.length > 0) {
      if (!this.capabilities.toolCalling) {
        throw new AiProviderError(
          `O perfil \`${this.profile.label}\` não declara suporte a tool calling. ` +
            "Use um modelo que suporte, ou o modo sem tools.",
          this.id,
        );
      }
      body["tools"] = request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
    }

    // Campos extras do provedor (OpenRouter: `provider.data_collection`, `reasoning`...), vindos da configuração.
    Object.assign(body, this.config.extraBody ?? {});

    const send = () =>
      this.fetch("/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(request.signal ? { signal: request.signal } : {}),
      });

    let response: Response;
    try {
      response = await send();
    } catch (error) {
      // O `nuvem-*` sem chave no Hub: avisa e pede ao modelo local equivalente, uma vez.
      if (!(error instanceof IaHubModelUnavailableError)) throw error;
      const withImages = request.messages.some(
        (message) => ((message as { images?: unknown[] }).images ?? []).length > 0,
      );
      const fallback = localEquivalent(
        error.model,
        withImages,
        this.config.localModels ?? IA_HUB_LOCAL_MODELS,
      );
      if (fallback === null || fallback === error.model) throw error;
      console.warn(`${error.message} — usando o modelo local ${fallback}`);
      body["model"] = fallback;
      response = await send();
    }

    const payload = await response.json();
    logCost(this.config.costLog, payload, String(body["model"]));
    return parseCompletion(payload, this.id);
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    const url = `${this.config.baseUrl.replace(/\/$/, "")}${path}`;

    const retryMax = isRemote(this.config.baseUrl) ? Math.max(0, this.config.retryMax ?? 0) : 0;
    const hub = this.profile.id === "ia-hub";
    // O Hub segura a chamada enquanto carrega o modelo na placa (até ~2 min na primeira depois de
    // trocar) e espera até 1800 s: o prazo daqui não pode ser menor que o dele.
    const timeoutMs = hub
      ? Math.max(this.config.timeoutMs ?? 0, IA_HUB_TIMEOUT_MS)
      : (this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let pausedWaits = 0;
    let response: Response | undefined;
    const stopWatching =
      hub && this.config.queue
        ? watchHubQueue(this.config.queue, modelOf(init.body))
        : () => undefined;
    try {
      // 429 e 5xx passageiros (nuvem com pedidos em paralelo): espera e tenta de novo. Local nunca devolve esses códigos.
      for (let attempt = 0; attempt <= retryMax; attempt++) {
        try {
          response = await fetch(url, {
            ...init,
            headers: {
              ...(init.headers ?? {}),
              ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
            },
            signal: init.signal ?? AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          if (attempt < retryMax) {
            await sleepMs(backoffMs(attempt, null));
            continue;
          }
          throw new AiProviderError(
            `Não foi possível falar com ${this.config.baseUrl}.`,
            this.id,
            error,
          );
        }
        // O modo foco do Hub (503 `project_paused`) volta sozinho: espera o `Retry-After` e tenta de
        // novo, sem gastar as tentativas do 5xx passageiro.
        if (hub && response.status === 503 && pausedWaits < IA_HUB_PAUSED_RETRIES) {
          const detail = await response
            .clone()
            .text()
            .catch(() => "");
          if (iaHubErrorKind(503, detail) === "paused") {
            pausedWaits++;
            await sleepMs(pausedWaitMs(response.headers.get("retry-after")));
            attempt--;
            continue;
          }
        }
        // O teto do Hub (504 generation_timeout): o mesmo pedido de novo bate no mesmo teto.
        if (hub && response.status === 504) {
          const detail = await response
            .clone()
            .text()
            .catch(() => "");
          if (iaHubErrorKind(504, detail) === "generation_timeout") break;
        }
        if (!RETRYABLE.has(response.status) || attempt === retryMax) break;
        await sleepMs(backoffMs(attempt, response.headers.get("retry-after")));
      }
    } finally {
      stopWatching();
    }
    if (response === undefined) throw new AiProviderError("Sem resposta.", this.id);

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      if (hub) {
        const kind = iaHubErrorKind(response.status, detail);
        const model = modelOf(init.body);
        if (kind === "model_not_available") throw new IaHubModelUnavailableError(model, this.id);
        if (kind === "not_allowed") {
          throw new AiProviderError(
            `O IA Hub recusou ${model}: o projeto não tem permissão para esse modelo (HTTP 403).`,
            this.id,
          );
        }
        if (kind === "generation_timeout") {
          throw new AiProviderError(
            `O IA Hub parou a geração de ${model} no teto de 900 s (504 generation_timeout). Peça menos (max_tokens) ou divida o pedido.`,
            this.id,
          );
        }
        if (kind === "paused") {
          throw new AiProviderError(
            "O IA Hub está em modo foco (503 project_paused) e não voltou a tempo.",
            this.id,
          );
        }
      }
      throw new AiProviderError(
        // O corpo é truncado: alguns endpoints devolvem HTML de página de erro inteiro, e jogar
        // isso na mensagem enterraria a única linha útil.
        `${this.config.baseUrl} recusou: HTTP ${response.status}. ${detail.slice(0, 300)}`.trim(),
        this.id,
      );
    }

    return response;
  }
}

/**
 * Lê a resposta no formato compatível.
 *
 * Exportada para o teste de contrato: as respostas gravadas são exercitadas aqui, sem rede, o que
 * é o único jeito de cobrir os formatos dos quatro perfis sem depender de quatro serviços.
 */
export function parseCompletion(payload: unknown, providerId: string): AgentResult {
  const choice = (payload as { choices?: unknown[] })?.choices?.[0] as
    | {
        message?: {
          content?: string | null;
          tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
        };
        finish_reason?: string;
      }
    | undefined;

  if (choice === undefined) {
    throw new AiProviderError("A resposta não trouxe nenhuma escolha.", providerId);
  }

  const toolCalls: AiToolCall[] = (choice.message?.tool_calls ?? []).flatMap((call) => {
    const name = call.function?.name;
    if (typeof name !== "string") return [];

    let input: unknown = {};
    try {
      input = JSON.parse(call.function?.arguments ?? "{}");
    } catch {
      // Argumento que não é JSON é coisa que modelo faz. Vira objeto vazio, e a validação de
      // input da tool recusa com mensagem — melhor que derrubar o turno inteiro.
      input = {};
    }

    return [{ id: call.id ?? name, name, input }];
  });

  const usage = (payload as { usage?: { prompt_tokens?: number; completion_tokens?: number } })
    ?.usage;

  return {
    text: choice.message?.content ?? "",
    toolCalls,
    ...(usage
      ? {
          usage: {
            ...(usage.prompt_tokens === undefined ? {} : { inputTokens: usage.prompt_tokens }),
            ...(usage.completion_tokens === undefined
              ? {}
              : { outputTokens: usage.completion_tokens }),
          },
        }
      : {}),
    stopReason: mapStopReason(choice.finish_reason, toolCalls.length > 0),
  };
}

function mapStopReason(
  reason: string | undefined,
  hasToolCalls: boolean,
): NonNullable<AgentResult["stopReason"]> {
  if (reason === "tool_calls" || hasToolCalls) return "tool_use";
  if (reason === "length") return "max_tokens";
  return "end";
}
