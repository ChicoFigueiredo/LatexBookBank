/**
 * O IA Hub do cerebro: um endpoint OpenAI-compatível (LiteLLM) que serve, com uma chave por
 * projeto, os modelos locais da placa e — quando o Hub tem a chave do provedor — os da nuvem.
 *
 * O `model` é o nome de uma **Capacidade** do Hub, não o de um modelo: `llm-qwen3-14b` (texto e
 * ferramentas), `llm-visao-qwen3-vl` (visão e fórmulas), `nuvem-*` (nuvem, que pode não ter chave).
 * `GET /v1/models` lista o que a chave do projeto pode usar.
 *
 * O Hub responde com códigos próprios, e cada um pede um gesto diferente:
 *
 * - `model_not_available` (404): o modelo da nuvem não tem chave no Hub. Tentar de novo não muda
 *   nada; o modelo local equivalente atende.
 * - `cloud_not_allowed`, `permission_denied` (403): o projeto não pode usar aquele modelo. Também
 *   não adianta tentar de novo.
 * - `project_paused` (503): o Hub está em modo foco. Volta sozinho: espera o `Retry-After`.
 */

/** O endereço do Hub na tailnet (o IP serve dentro e fora de contêiner). */
export const IA_HUB_BASE_URL = "http://100.82.105.82:4000/v1";

/**
 * O prazo de uma chamada ao Hub. A primeira depois de trocar de modelo carrega o modelo na placa e
 * pode levar uns 2 min; o próprio Hub espera até 1800 s.
 */
export const IA_HUB_TIMEOUT_MS = 1_800_000;

/** Quantas vezes, no máximo, uma chamada espera o Hub sair do modo foco. */
export const IA_HUB_PAUSED_RETRIES = 12;

/**
 * O host está na tailnet: 100.64.0.0/10 (o espaço de endereços do Tailscale) ou um nome `*.ts.net`.
 * É a rede da casa, e não esta máquina — nem um serviço de fora.
 */
export function isTailnetHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.endsWith(".ts.net")) return true;
  const octets = host.split(".");
  if (octets.length !== 4 || !octets.every((octet) => /^\d{1,3}$/.test(octet))) return false;
  const [first, second] = octets.map(Number);
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
}

/** A URL aponta para um host da tailnet — o IA Hub. */
export function isIaHubUrl(baseUrl: string): boolean {
  try {
    return isTailnetHost(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export type IaHubErrorKind = "model_not_available" | "not_allowed" | "paused" | "generation_timeout";

/**
 * O que o erro do Hub quer dizer, a partir do status e do corpo.
 *
 * O Hub é um LiteLLM: o código próprio vem em `error.provider_specific_fields.code`, e às vezes só
 * no texto da mensagem. Procura-se nos dois; `null` é erro comum, tratado como sempre.
 */
export function iaHubErrorKind(status: number, body: string): IaHubErrorKind | null {
  let codes = "";
  try {
    const error = (JSON.parse(body) as { error?: Record<string, unknown> }).error ?? {};
    const specific = error["provider_specific_fields"] as Record<string, unknown> | undefined;
    codes = [error["code"], error["type"], specific?.["code"], specific?.["error"], error["message"]]
      .filter((value) => typeof value === "string")
      .join(" ");
  } catch {
    codes = body;
  }
  if (status === 404 && /model_not_available/.test(codes)) return "model_not_available";
  if (status === 403 && /cloud_not_allowed|permission_denied/.test(codes)) return "not_allowed";
  if (status === 403) return "not_allowed";
  if (status === 503 && /project_paused/.test(codes)) return "paused";
  // O teto do Hub: um chat local para em 900 s. Repetir o mesmo pedido bate no mesmo teto.
  if (status === 504 && /generation_timeout/.test(codes)) return "generation_timeout";
  return null;
}

/** As Capacidades locais do Hub que substituem um modelo da nuvem indisponível. */
export interface LocalModels {
  readonly text: string | null;
  readonly vision: string | null;
}

/** As locais padrão do Hub, quando a configuração não diz outra. */
export const IA_HUB_LOCAL_MODELS: LocalModels = { text: "llm-qwen3-14b", vision: "llm-visao-qwen3-vl" };

/**
 * O modelo local que atende no lugar de um `nuvem-*` sem chave: o de visão quando o pedido leva
 * imagem, o de texto senão. `null` quando o modelo não é da nuvem — aí não há o que trocar.
 */
export function localEquivalent(model: string, withImages: boolean, local: LocalModels = IA_HUB_LOCAL_MODELS): string | null {
  if (!model.startsWith("nuvem-")) return null;
  return (withImages ? local.vision : local.text) ?? null;
}

/** A mensagem que a pessoa vê quando o modelo da nuvem não está no Hub. */
export const modelUnavailableMessage = (model: string) => `modelo indisponível no IA Hub: ${model}`;

/** A espera pedida pelo `Retry-After` (segundos), ou 30 s quando o Hub não diz. */
export function pausedWaitMs(retryAfter: string | null): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 600) * 1000 : 30_000;
}

/** O Hub respondeu `model_not_available`: o `nuvem-*` está sem chave lá. */
export class IaHubModelUnavailable extends Error {
  constructor(readonly model: string) {
    super(modelUnavailableMessage(model));
    this.name = "IaHubModelUnavailable";
  }
}

/**
 * O modelo do OpenRouter que um `nuvem-*` do Hub serve, para chamar o OpenRouter direto enquanto o
 * Hub não tem a chave da nuvem. `null` quando não se sabe: quem chama pede `--modelo-reserva`.
 */
const OPENROUTER_OF_HUB: Readonly<Record<string, string>> = {
  "nuvem-qwen4-35b-a3b": "qwen/qwen4-35b-a3b",
  "nuvem-glm-5-3-flash": "z-ai/glm-5.3-flash",
  "nuvem-gpt-4o": "openai/gpt-4o",
  "nuvem-gpt-4o-mini": "openai/gpt-4o-mini",
  "nuvem-gemini-2-5-flash": "google/gemini-2.5-flash",
};
export const openRouterModelOf = (hubModel: string): string | null => OPENROUTER_OF_HUB[hubModel] ?? null;

/** O Hub parou a geração no teto dele (504 `generation_timeout`, 900 s): o mesmo pedido de novo bate no mesmo teto. */
export class IaHubGenerationTimeout extends Error {
  constructor(readonly model: string) {
    super(`o IA Hub parou a geração de ${model} no teto de 900 s (504 generation_timeout): mande max_tokens menor ou divida o pedido`);
    this.name = "IaHubGenerationTimeout";
  }
}

/** A fila do Hub (o miolo, porta 8010; outra chave, a do miolo do projeto). */
export const IA_HUB_QUEUE_URL = "http://100.82.105.82:8010/v1/fila";

interface QueueEntry {
  readonly model?: string;
  readonly mine?: boolean;
}

/** `GET /v1/fila`: modelos carregados, o pedido em execução, a fila em ordem e quantos estão à frente. */
export interface HubQueue {
  readonly loaded?: readonly (string | { readonly model?: string; readonly id?: string; readonly name?: string })[];
  readonly running?: QueueEntry | readonly QueueEntry[] | null;
  readonly queue?: readonly QueueEntry[];
  readonly ahead_of_you?: number;
}

/**
 * O que dizer enquanto se espera o Hub: "na fila (N à frente)", "carregando o modelo" ou "gerando".
 * `null` quando a fila não fala do nosso pedido (não há o que dizer).
 */
export function describeHubQueue(fila: HubQueue, model: string): string | null {
  const loaded = (fila.loaded ?? []).map((entry) => (typeof entry === "string" ? entry : (entry.model ?? entry.id ?? entry.name ?? "")));
  const isLoaded = loaded.some((name) => name === model || name.endsWith(model) || model.endsWith(name));
  const running = fila.running === null || fila.running === undefined ? [] : Array.isArray(fila.running) ? fila.running : [fila.running as QueueEntry];
  const queue = fila.queue ?? [];
  const mineAt = queue.findIndex((entry) => entry.mine === true);
  if (mineAt >= 0) {
    const ahead = fila.ahead_of_you ?? mineAt;
    if (ahead > 0) return `na fila (${ahead} à frente)`;
    return isLoaded ? "a seguir na fila" : "carregando o modelo";
  }
  if (running.some((entry) => entry.mine === true)) return isLoaded ? "gerando" : "carregando o modelo";
  return null;
}
