/**
 * O wasm do Math Derive num Web Worker do navegador, com o protocolo do `exemplo-worker.js` do
 * pacote: recebe `{id, funcao, entrada}` e responde `{id, resultado}` ou `{id, erro, reiniciar}`. O
 * wasm sai do próprio app (o empacotador resolve o `new URL` do `init`), nunca de um CDN.
 */
import init, { conferirCelulas, rodarCelulas, versao } from "@chicofigueiredo/math-derive-wasm";

interface Request {
  readonly id: number;
  readonly funcao: "conferirCelulas" | "rodarCelulas" | "versao";
  readonly entrada: string;
}

const ready = init();

self.addEventListener("message", async (event: MessageEvent<Request>) => {
  const { id, funcao, entrada } = event.data;
  try {
    await ready;
    const resultado =
      funcao === "versao"
        ? versao()
        : funcao === "conferirCelulas"
          ? conferirCelulas(entrada)
          : rodarCelulas(entrada);
    self.postMessage({ id, resultado });
  } catch (error) {
    // Um `trap` do wasm deixa a instância inutilizada: a página cria outro Worker.
    self.postMessage({
      id,
      erro: error instanceof Error ? error.message : String(error),
      reiniciar: error instanceof WebAssembly.RuntimeError || error instanceof RangeError,
    });
  }
});
