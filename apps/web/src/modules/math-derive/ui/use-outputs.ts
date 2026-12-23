"use client";

import { useEffect, useState } from "react";

import type { EngineResult, MathEngine } from "../domain/engine";
import { enginePlan, type PanelData } from "../domain/panel";

/** A Saída de cada célula, rodada no navegador: uma sessão por item, como na Conferência. */
export function useOutputs(
  engine: MathEngine,
  data: PanelData | null,
): ReadonlyMap<string, EngineResult | string> {
  const [outputs, setOutputs] = useState<ReadonlyMap<string, EngineResult | string>>(new Map());

  useEffect(() => {
    if (data === null) return;
    let cancelled = false;
    void (async () => {
      for (const itemKey of new Set(data.cells.map((cell) => cell.itemKey))) {
        const { cells } = enginePlan(data, itemKey);
        let found: [string, EngineResult | string][];
        try {
          const results = await engine.confer(
            data.title,
            data.profile,
            cells,
            data.area ? { area: data.area } : {},
          );
          found = cells.map((cell) => [
            cell.chave,
            results.get(cell.chave) ?? "o motor não respondeu",
          ]);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          found = cells.map((cell) => [cell.chave, message]);
        }
        if (cancelled) return;
        setOutputs((current) => new Map([...current, ...found]));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engine, data]);

  return outputs;
}
