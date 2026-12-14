import { describeHubQueue, type HubQueue } from "@modules/agents/domain/ia-hub";

/**
 * Enquanto um pedido espera o IA Hub, consulta a fila (`GET /v1/fila`, com a chave do miolo) e diz
 * o que está acontecendo — "na fila (N à frente)", "carregando o modelo", "gerando" — só quando
 * muda. Começa depois de `firstDelayMs` (pedido rápido não consulta nada). Uma fila que não existe
 * (404, Hub antigo) ou falha encerra a consulta em silêncio: a espera nunca depende dela.
 *
 * Devolve a função que encerra a consulta.
 */
export interface HubQueueWatch {
  readonly url: string;
  /** A chave do miolo do projeto (não a do `:4000`). Nunca vai para log nem mensagem. */
  readonly key: string;
  readonly onStatus: (status: string) => void;
}

export function watchHubQueue(
  watch: HubQueueWatch,
  model: string,
  options: { readonly firstDelayMs?: number; readonly everyMs?: number; readonly fetch?: typeof fetch } = {},
): () => void {
  const doFetch = options.fetch ?? fetch;
  let stopped = false;
  let last: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const poll = async () => {
    if (stopped) return;
    try {
      const response = await doFetch(watch.url, {
        headers: { authorization: `Bearer ${watch.key}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        stopped = true;
        return;
      }
      const status = describeHubQueue((await response.json()) as HubQueue, model);
      if (!stopped && status !== null && status !== last) {
        last = status;
        watch.onStatus(status);
      }
    } catch {
      stopped = true;
      return;
    }
    if (!stopped) timer = setTimeout(() => void poll(), options.everyMs ?? 15_000);
  };

  timer = setTimeout(() => void poll(), options.firstDelayMs ?? 10_000);
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
