import { isCalc, type MathCell } from "../domain/cell";
import { levelOf, suggestCause } from "../domain/cause";
import type { EngineResult } from "../domain/engine";
import { buildItems, type MathItem } from "../domain/item";
import { convertNumbers } from "../domain/numeric-convention";
import { cellIsObsolete } from "../domain/reconference";
import { panelScope, type PanelDeps } from "./load-panel";
import type { ReconferredCell } from "./panel-ports";

/**
 * Reconferir a questão sem IA, depois que o texto dela mudou: o motor roda no navegador (as mesmas
 * células, com a mesma fonte) e aqui se grava o veredito. A célula cuja fórmula deixou de existir no
 * texto entra na fila de refazer; enquanto houver uma, o item continua marcado como antigo, para não
 * ir ao notebook.
 */
export interface ReconferOutcome {
  readonly updated: number;
  readonly redo: readonly string[];
}

export async function reconferQuestion(
  deps: PanelDeps,
  publicationId: string,
  nodeId: string,
  results: readonly EngineResult[],
  now: Date = new Date(),
): Promise<ReconferOutcome | null> {
  const scope = await panelScope(deps, publicationId, nodeId);
  if (scope === null) return null;
  const { convention } = scope.publication;
  const items = new Map(buildItems(scope.publication.rows).map((built) => [built.nodeId, built.item]));
  const resultOf = new Map(results.map((result) => [result.chave, result]));
  let updated = 0;
  const redone: string[] = [];

  for (const node of new Set(scope.cells.map((cell) => cell.nodeId))) {
    const stored = scope.cells.filter((cell) => cell.nodeId === node);
    const item = items.get(node);
    const before = JSON.parse((stored[0] as (typeof stored)[number]).itemJson) as MathItem;
    // O item que deixou de existir (questão excluída) não tem o que reconferir.
    if (item === undefined || item.hash === stored[0]?.itemHash) continue;

    const cells: ReconferredCell[] = [];
    const redo: string[] = [];
    for (const cell of stored) {
      if (cell.role !== "calculo") continue;
      const parsed = JSON.parse(cell.cellJson) as MathCell;
      if (!isCalc(parsed)) continue;
      if (cellIsObsolete(parsed, before, item)) {
        redo.push(cell.id);
        redone.push(cell.chave);
        continue;
      }
      // A célula com número ambíguo nunca foi ao motor: continua como estava.
      const ambiguous = [
        ...convertNumbers(parsed.unicode, convention).ambiguous,
        ...convertNumbers(parsed.latex, convention, { latex: true }).ambiguous,
      ];
      if (ambiguous.length > 0) continue;
      const result = resultOf.get(cell.chave);
      if (result === undefined) throw new ReconferError(`${cell.chave}: falta o resultado do motor`);
      cells.push({
        id: cell.id,
        result,
        level:
          cell.level === "RECUSADA" ? "RECUSADA" : levelOf(result.veredito, cell.confirmedBy),
        suggestedCause:
          suggestCause({
            verdict: result.veredito,
            cell: parsed,
            unicode: cell.unicode,
            output: result.saida_unicode ?? "",
            comparison: result.igualdade_motor ?? null,
            ambiguousNumbers: [],
            unreadable: /^(Erro|inválida)/.test(result.saida_unicode ?? ""),
          })?.cause ?? null,
      });
    }
    await deps.panel.saveReconference({
      nodeId: node,
      item: redo.length > 0 ? null : { json: JSON.stringify(item), hash: item.hash },
      cells,
      redo,
      at: now,
    });
    updated += cells.length;
  }
  return { updated, redo: redone };
}

export class ReconferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReconferError";
  }
}
