import { Worker } from "node:worker_threads";

import { WasmEngine, type EngineCall, type EngineFunction } from "./wasm-engine";

export const DEFAULT_ENGINE_TIMEOUT_MS = 10 * 60_000;

interface Reply {
  readonly resultado?: string;
  readonly erro?: string;
  readonly reiniciar?: boolean;
}

/**
 * O motor wasm no lote (Node ou Bun): uma thread reaproveitada entre as chamadas, uma chamada por
 * vez. Passou do tempo, ou o wasm quebrou, a thread é encerrada e a próxima chamada cria outra.
 */
export function nodeWasmEngine(
  timeoutMs = DEFAULT_ENGINE_TIMEOUT_MS,
  script: URL = new URL("./wasm-node-worker.mjs", import.meta.url),
): WasmEngine {
  return new WasmEngine(nodeWasmCall(timeoutMs, script));
}

/** A chamada crua ao wasm numa thread, uma por vez: serve ao `WasmEngine` e ao `WasmNotebookEngine`. */
export function nodeWasmCall(
  timeoutMs = DEFAULT_ENGINE_TIMEOUT_MS,
  script: URL = new URL("./wasm-node-worker.mjs", import.meta.url),
): EngineCall {
  let worker: Worker | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const discard = (dead: Worker): void => {
    if (worker === dead) worker = null;
    void dead.terminate();
  };

  const send = (funcao: EngineFunction, entrada: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const current = (worker ??= new Worker(script));
      const finish = (): void => {
        clearTimeout(timer);
        current.off("message", onMessage).off("error", onError).off("exit", onExit);
        // Parada, a thread não segura o processo.
        current.unref();
      };
      const fail = (error: Error): void => {
        finish();
        discard(current);
        reject(error);
      };
      const onMessage = (reply: Reply): void => {
        if (reply.erro === undefined) {
          finish();
          resolve(reply.resultado as string);
        } else if (reply.reiniciar) {
          fail(new Error(`o motor quebrou: ${reply.erro}`));
        } else {
          finish();
          reject(new Error(`o motor recusou a entrada: ${reply.erro}`));
        }
      };
      const onError = (error: Error): void => fail(error);
      const onExit = (code: number): void => fail(new Error(`a thread do motor saiu com código ${code}`));
      const timer = setTimeout(
        () => fail(new Error(`o motor passou de ${timeoutMs / 1000} s e foi encerrado`)),
        timeoutMs,
      );
      current.ref();
      current.on("message", onMessage).on("error", onError).on("exit", onExit);
      current.postMessage({ funcao, entrada });
    });

  return (funcao, entrada) => {
    const result = queue.then(() => send(funcao, entrada));
    queue = result.catch(() => undefined);
    return result;
  };
}
