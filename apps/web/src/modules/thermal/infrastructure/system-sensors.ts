import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import type { ThermalSensors } from "@modules/thermal/application/thermal-guard";

/**
 * Os sensores desta máquina (ADR 0016): hwmon do Linux para a CPU e `nvidia-smi` para a GPU. Só
 * lê — nenhum deles escreve em lugar nenhum nem esquenta nada.
 */

const NVIDIA_TIMEOUT_MS = 15_000;

const text = async (file: string): Promise<string | null> => {
  try {
    return (await readFile(file, "utf8")).trim();
  } catch {
    return null;
  }
};

/** Milésimos de grau do sysfs para °C inteiros. Zero ou ilegível: `null`. */
async function millidegrees(file: string): Promise<number | null> {
  const raw = await text(file);
  const value = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.round(value / 1000) : null;
}

async function subdirs(root: string, prefix: string): Promise<string[]> {
  try {
    return (await readdir(root))
      .filter((name) => name.startsWith(prefix))
      .sort()
      .map((name) => path.join(root, name));
  } catch {
    return [];
  }
}

/** No hwmon `dir`, a entrada `temp*_input` cujo `temp*_label` é `label`. */
async function labelled(dir: string, label: string): Promise<number | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  for (const name of names) {
    const match = /^temp(\d+)_label$/.exec(name);
    if (match && (await text(path.join(dir, name))) === label) {
      return millidegrees(path.join(dir, `temp${match[1]}_input`));
    }
  }
  return null;
}

/**
 * A temperatura da CPU: `k10temp` (Tctl), senão `coretemp` (Package id 0), senão o maior
 * `thermal_zone*` do tipo `x86_pkg_temp` ou `acpitz`. A mesma ordem do dag.
 */
export async function readCpuTemperature(
  hwmonDir = "/sys/class/hwmon",
  thermalDir = "/sys/class/thermal",
): Promise<number | null> {
  const byName = async (wanted: string) => {
    const found: string[] = [];
    for (const dir of await subdirs(hwmonDir, "hwmon")) {
      if ((await text(path.join(dir, "name"))) === wanted) found.push(dir);
    }
    return found;
  };

  for (const dir of await byName("k10temp")) {
    const c = (await labelled(dir, "Tctl")) ?? (await millidegrees(path.join(dir, "temp1_input")));
    if (c !== null) return c;
  }
  for (const dir of await byName("coretemp")) {
    const c = await labelled(dir, "Package id 0");
    if (c !== null) return c;
  }

  const zones: number[] = [];
  for (const zone of await subdirs(thermalDir, "thermal_zone")) {
    const type = await text(path.join(zone, "type"));
    if (type !== "x86_pkg_temp" && type !== "acpitz") continue;
    const c = await millidegrees(path.join(zone, "temp"));
    if (c !== null) zones.push(c);
  }
  return zones.length === 0 ? null : Math.max(...zones);
}

/**
 * A maior temperatura entre as GPUs (uma por linha), arredondada. Alguns drivers devolvem decimais
 * (`41.21`). `null` se nada legível.
 */
export function parseNvidiaTemperature(output: string): number | null {
  const values = output
    .split("\n")
    .map((line) => Number.parseFloat(line.trim()))
    .filter((value) => Number.isFinite(value) && value > 0)
    .map((value) => Math.round(value));
  return values.length === 0 ? null : Math.max(...values);
}

export function readGpuTemperature(env?: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"],
      { timeout: NVIDIA_TIMEOUT_MS, ...(env ? { env } : {}), windowsHide: true },
      (error, stdout) => resolve(error ? null : parseNvidiaTemperature(String(stdout))),
    );
  });
}

export interface SystemSensorsOptions {
  /** O ambiente do `nvidia-smi` (sem o `.node` do Console Ninja no `LD_PRELOAD`: ver `inheritedEnv`). */
  readonly env?: NodeJS.ProcessEnv;
  readonly hwmonDir?: string;
  readonly thermalDir?: string;
}

export class SystemThermalSensors implements ThermalSensors {
  constructor(private readonly options: SystemSensorsOptions = {}) {}

  cpu(): Promise<number | null> {
    return readCpuTemperature(this.options.hwmonDir, this.options.thermalDir);
  }

  gpu(): Promise<number | null> {
    return readGpuTemperature(this.options.env);
  }
}
