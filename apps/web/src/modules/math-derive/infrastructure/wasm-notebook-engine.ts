import type { NotebookEngine } from "../application/generate-chapter-notebook";
import type { ConferenceInput } from "../domain/chapter-notebook";
import type { EngineResult } from "../domain/engine";
import { judgedByRules, readable, type EngineCall } from "./wasm-engine";

/**
 * A porta do notebook pelo pacote wasm do Math Derive (ADR 0027): `conferirCelulas` devolve os
 * resultados e o `.ipynb` do capítulo, os mesmos dois que o `rodada_livro --conferir` dava.
 */
export class WasmNotebookEngine implements NotebookEngine {
  constructor(private readonly call: EngineCall) {}

  version(): Promise<string> {
    return this.call("versao", "");
  }

  async run(input: ConferenceInput): Promise<{ results: EngineResult[]; ipynb: string }> {
    const engineInput = { ...input, celulas: input.celulas.map(readable) };
    const output = JSON.parse(await this.call("conferirCelulas", JSON.stringify(engineInput))) as {
      resultados: EngineResult[];
      ipynb: string;
    };
    return { results: judgedByRules(input.celulas, output.resultados), ipynb: output.ipynb };
  }
}
