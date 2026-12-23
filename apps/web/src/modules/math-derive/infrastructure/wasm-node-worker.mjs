// O wasm do Math Derive numa thread à parte: uma conta não se interrompe por dentro, então quem
// estoura o tempo morre com a thread (ver `wasm-node-engine.ts`). JavaScript puro, para a thread não
// depender de quem transforma TypeScript (Bun no lote, vite nos testes).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parentPort } from "node:worker_threads";

import init, * as engine from "@chicofigueiredo/math-derive-wasm";

const wasm = createRequire(import.meta.url).resolve("@chicofigueiredo/math-derive-wasm/math_derive_wasm_bg.wasm");
await init({ module_or_path: readFileSync(wasm) });

parentPort.on("message", ({ funcao, entrada }) => {
  try {
    parentPort.postMessage({ resultado: funcao === "versao" ? engine.versao() : engine[funcao](entrada) });
  } catch (error) {
    // Um `trap` do wasm (estouro de pilha, pânico) deixa a instância inutilizada.
    parentPort.postMessage({
      erro: error instanceof Error ? error.message : String(error),
      reiniciar: error instanceof WebAssembly.RuntimeError || error instanceof RangeError,
    });
  }
});
