import type { EngineResult, MathEngine } from "../domain/engine";
import { enginePlan, type PanelCell, type PanelData } from "../domain/panel";
import type { MarkRequest } from "./panel-client";

/**
 * Roda no navegador as células da questão (e das subquestões), uma sessão por item, para o servidor
 * gravar.
 */
export async function runCells(engine: MathEngine, data: PanelData): Promise<EngineResult[]> {
  const results: EngineResult[] = [];
  for (const itemKey of new Set(data.cells.filter((c) => c.role === "calculo").map((c) => c.itemKey))) {
    const { cells } = enginePlan(data, itemKey);
    const found = await engine.confer(data.title, data.profile, cells, data.area ? { area: data.area } : {});
    results.push(...found.values());
  }
  return results;
}

/** Quantas das células escolhidas teriam o texto da questão reescrito pela causa captura. */
export const textRewrites = (cells: readonly PanelCell[], request: MarkRequest): number =>
  cells.filter(
    (cell) =>
      request.keys.includes(cell.chave) &&
      cell.proposal?.cause === "CAPTURA" &&
      cell.proposal.fix.textoCorrigido !== undefined &&
      (request.cause === undefined || request.cause === "CAPTURA"),
  ).length;

export const rewriteQuestion = (count: number): boolean =>
  window.confirm(`A causa captura reescreve o texto da questão em ${count} célula(s). Reescrever?`);

export const reconferMessage = (done: { updated: number; redo: readonly string[] }): string =>
  [
    `${done.updated} célula(s) reconferida(s).`,
    ...(done.redo.length > 0 ? [`Na fila de refazer: ${done.redo.join(", ")}.`] : []),
  ].join(" ");
