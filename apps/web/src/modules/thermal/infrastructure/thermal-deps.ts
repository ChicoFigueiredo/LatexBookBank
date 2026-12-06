import "server-only";

import { env, inheritedEnv } from "@/shared/config/env";
import { ThermalGuard } from "@modules/thermal/application/thermal-guard";
import {
  DEFAULT_THERMAL_CONFIG,
  thermalConfigProblems,
  type ThermalConfig,
} from "@modules/thermal/domain/thermal-policy";

import { SystemThermalSensors } from "./system-sensors";

/**
 * A autopausa térmica do processo (ADR 0016): uma só, compartilhada pelo laço do scan, pelo OCR e
 * pelas telas. No `globalThis` porque o Next carrega cada rota num módulo próprio, e o `Map` de
 * "quem está esperando" precisa ser o mesmo para o laço que espera e a rota que conta.
 */

const holder = globalThis as typeof globalThis & { __latexbookbankThermalGuard?: ThermalGuard };

/** A configuração do ambiente; valor fora da faixa volta aos padrões, e o app avisa em vez de cair. */
export function thermalConfigFromEnv(): ThermalConfig {
  const config: ThermalConfig = env().thermal;
  const problems = thermalConfigProblems(config);
  if (problems.length === 0) return config;
  console.error(`[thermal] configuração inválida (${problems.join("; ")}): valem os padrões.`);
  return { ...DEFAULT_THERMAL_CONFIG, enabled: config.enabled };
}

export function thermalGuard(): ThermalGuard {
  return (holder.__latexbookbankThermalGuard ??= new ThermalGuard({
    config: thermalConfigFromEnv(),
    sensors: new SystemThermalSensors({ env: inheritedEnv() }),
  }));
}

/** "pausado pela temperatura (…)" se `who` espera a máquina esfriar agora; senão `null`. */
export const thermalPauseOf = (who: string): string | null => thermalGuard().pauseMessageFor(who);
