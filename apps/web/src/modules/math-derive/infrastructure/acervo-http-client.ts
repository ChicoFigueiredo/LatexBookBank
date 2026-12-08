import "server-only";

import type { AcervoClient, RegisterOutcome } from "../application/acervo-ports";
import type { AcervoRequest, AcervoResponse } from "../domain/acervo";

/**
 * O cliente HTTP do Acervo de Células (`POST /v1/registros`, `GET /healthz`).
 *
 * A chave do cliente `latexbookbank` só existe aqui, no cabeçalho `Authorization`: nenhuma mensagem,
 * erro ou relatório a carrega (o texto que volta do servidor passa por `redact` antes de sair). O
 * módulo é `server-only`: a chave nunca chega ao browser.
 *
 * Erros, como o Math Derive pediu:
 *  - rede, timeout, 5xx e 429: nova tentativa com espera exponencial, até `maxAttempts`; esgotadas,
 *    o resultado é `transient` (a célula fica pendente);
 *  - 413: devolve `too-large`, e quem chama divide o bloco;
 *  - 400, 403, 404, 422 (e qualquer outro 4xx): não repete, `refused`.
 */

export interface AcervoHttpOptions {
  /** A origem do acervo, sem barra no fim. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchFn?: typeof fetch;
  /** Tentativas por pedido, a primeira inclusa (padrão 5). */
  readonly maxAttempts?: number;
  /** A primeira espera; dobra a cada tentativa (padrão 1 s), com teto de `maxDelayMs`. */
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class AcervoHttpClient implements AcervoClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly baseUrl: string;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;
  /** Campo privado de verdade (`#`): nem serializar o cliente a mostra. */
  readonly #apiKey: string;

  constructor(options: AcervoHttpOptions) {
    if (options.apiKey.trim() === "") throw new Error("A chave do acervo está vazia.");
    this.#apiKey = options.apiKey.trim();
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleep = options.sleep ?? wait;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 5);
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  /** O texto sem a chave, e curto: o que o servidor devolveu serve de diagnóstico, não de log inteiro. */
  private redact(text: string): string {
    return text.split(this.#apiKey).join("***").replace(/\s+/g, " ").trim().slice(0, 300);
  }

  /** `GET /healthz`: o acervo está de pé? Não manda a chave. */
  async health(): Promise<{ readonly ok: boolean; readonly status: number }> {
    const response = await this.fetchFn(`${this.baseUrl}/healthz`, { signal: AbortSignal.timeout(this.timeoutMs) });
    return { ok: response.ok, status: response.status };
  }

  async register(request: AcervoRequest): Promise<RegisterOutcome> {
    const body = JSON.stringify(request);
    let lastMessage = "";
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      if (attempt > 1) await this.sleep(Math.min(this.baseDelayMs * 2 ** (attempt - 2), this.maxDelayMs));
      let response: Response;
      try {
        response = await this.fetchFn(`${this.baseUrl}/v1/registros`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.#apiKey}` },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastMessage = `rede: ${this.redact(error instanceof Error ? error.message : String(error))}`;
        continue;
      }

      if (response.ok) {
        const parsed = await this.readResponse(response);
        if (parsed !== null) return { kind: "ok", response: parsed };
        lastMessage = "o acervo respondeu algo que não é o esperado";
        continue;
      }
      if (response.status === 413) return { kind: "too-large" };
      if (response.status >= 500 || response.status === 429 || response.status === 408) {
        lastMessage = `HTTP ${response.status}`;
        continue;
      }
      // 400, 403, 404, 422 e o resto dos 4xx: o pedido está errado, repetir não adianta.
      return { kind: "refused", status: response.status, message: this.redact(await response.text().catch(() => "")) };
    }
    return { kind: "transient", message: `${lastMessage} (${this.maxAttempts} tentativas)` };
  }

  private async readResponse(response: Response): Promise<AcervoResponse | null> {
    try {
      const json: unknown = await response.json();
      if (typeof json !== "object" || json === null) return null;
      const record = json as { notebook_id?: unknown; celulas?: unknown };
      if (typeof record.notebook_id !== "string" || !Array.isArray(record.celulas)) return null;
      const celulas = record.celulas.flatMap((raw: unknown) => {
        const cell = raw as { cell_id?: unknown; versao?: unknown; versao_nova?: unknown; execucao?: unknown };
        if (typeof cell?.cell_id !== "string" || typeof cell.versao !== "number") return [];
        return [
          {
            cell_id: cell.cell_id,
            versao: cell.versao,
            versao_nova: cell.versao_nova === true,
            execucao: typeof cell.execucao === "string" ? cell.execucao : null,
          },
        ];
      });
      return { notebook_id: record.notebook_id, celulas };
    } catch {
      return null;
    }
  }
}
