import { WasmEngine, type EngineCall, type EngineFunction } from "./wasm-engine";

/** O pedaço do `Worker` que se usa: nos testes, um dublê. */
export interface EngineWorker {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export const BROWSER_ENGINE_TIMEOUT_MS = 60_000;

interface Reply {
  readonly id: number;
  readonly resultado?: string;
  readonly erro?: string;
  readonly reiniciar?: boolean;
}

/**
 * Uma chamada por vez a um Worker reaproveitado. Uma conta não se interrompe por dentro: passou do
 * tempo, ou o wasm quebrou, o Worker é encerrado e a próxima chamada cria outro.
 */
export function workerEngineCall(
  create: () => EngineWorker,
  timeoutMs = BROWSER_ENGINE_TIMEOUT_MS,
): EngineCall {
  let worker: EngineWorker | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let lastId = 0;

  const send = (funcao: EngineFunction, entrada: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const current = (worker ??= create());
      const id = ++lastId;
      const discard = (message: string): void => {
        clearTimeout(timer);
        current.terminate();
        if (worker === current) worker = null;
        reject(new Error(message));
      };
      const timer = setTimeout(
        () => discard(`o motor passou de ${timeoutMs / 1000} s e foi encerrado`),
        timeoutMs,
      );
      current.onerror = () => discard("o motor não carregou no navegador");
      current.onmessage = (event) => {
        const reply = event.data as Reply;
        if (reply.id !== id) return;
        if (reply.erro === undefined) {
          clearTimeout(timer);
          resolve(reply.resultado as string);
        } else if (reply.reiniciar) {
          discard(`o motor quebrou: ${reply.erro}`);
        } else {
          clearTimeout(timer);
          reject(new Error(`o motor recusou a entrada: ${reply.erro}`));
        }
      };
      current.postMessage({ id, funcao, entrada });
    });

  return (funcao, entrada) => {
    const result = queue.then(() => send(funcao, entrada));
    queue = result.catch(() => undefined);
    return result;
  };
}

let shared: WasmEngine | null = null;

/** O motor da página: um Worker só, criado na primeira conta. */
export function browserMathEngine(): WasmEngine {
  shared ??= new WasmEngine(
    workerEngineCall(
      () =>
        new Worker(new URL("./math-derive.worker.ts", import.meta.url), {
          type: "module",
        }) as unknown as EngineWorker,
    ),
  );
  return shared;
}
