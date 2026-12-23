import type {
  ConferCell,
  EngineProfile,
  EngineResult,
  EngineSession,
  MathEngine,
  RunCell,
  RunOutcome,
} from "../domain/engine";

/** As funções do `@chicofigueiredo/math-derive-wasm` que o LBB usa; todas recebem e devolvem texto. */
export type EngineFunction = "conferirCelulas" | "rodarCelulas" | "versao";

/**
 * Como chegar ao wasm: no lote, um `worker_threads` (`wasm-node-engine.ts`); no navegador, um Web
 * Worker com o protocolo do `exemplo-worker.js` do pacote. Este adaptador não sabe de nenhum dos dois.
 */
export type EngineCall = (funcao: EngineFunction, entrada: string) => Promise<string>;

/**
 * O motor pelo pacote wasm do Math Derive (ADR 0027). O veredito é o do próprio `conferirCelulas`:
 * o LBB só monta a entrada (formatos 4.2 e 4.2.1) e lê a saída.
 */
export class WasmEngine implements MathEngine {
  constructor(private readonly call: EngineCall) {}

  version(): Promise<string> {
    return this.call("versao", "");
  }

  async confer(
    title: string,
    profile: EngineProfile,
    cells: readonly ConferCell[],
    session: EngineSession = {},
  ): Promise<ReadonlyMap<string, EngineResult>> {
    if (cells.length === 0) return new Map();
    const output = await this.call("conferirCelulas", inputOf(title, profile, cells, session));
    const { resultados } = JSON.parse(output) as { resultados: readonly EngineResult[] };
    return new Map(resultados.map((result) => [result.chave, result]));
  }

  async run(
    title: string,
    profile: EngineProfile,
    cells: readonly RunCell[],
    session: EngineSession = {},
  ): Promise<RunOutcome> {
    return JSON.parse(await this.call("rodarCelulas", inputOf(title, profile, cells, session))) as RunOutcome;
  }
}

// `area` só entra quando a publicação a tem: sem ela o motor usa a política padrão dele.
const inputOf = (title: string, profile: EngineProfile, cells: readonly unknown[], session: EngineSession): string =>
  JSON.stringify({
    formato: 1,
    titulo: title,
    perfil: profile,
    ...(session.area !== undefined ? { area: session.area } : {}),
    celulas: cells,
  });
