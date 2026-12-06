import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { ThermalGuard } from "@modules/thermal/application/thermal-guard";
import { DEFAULT_THERMAL_CONFIG, type ThermalConfig } from "@modules/thermal/domain/thermal-policy";
import { parseNvidiaTemperature, readCpuTemperature } from "@modules/thermal/infrastructure/system-sensors";

import { FakeClock, FakeSensors } from "./support/thermal-fakes";

/**
 * O serviço da autopausa (ADR 0016): lê os sensores no máximo a cada 20 s, espera em fatias,
 * sai na hora quando cancelam, e descansa entre as chamadas. Tempo e temperatura são virtuais.
 */

const never = () => false;

function setup(curve: ConstructorParameters<typeof FakeSensors>[1], config: Partial<ThermalConfig> = {}) {
  const clock = new FakeClock();
  const sensors = new FakeSensors(clock, curve);
  const warnings: string[] = [];
  const guard = new ThermalGuard({
    config: { ...DEFAULT_THERMAL_CONFIG, ...config },
    sensors,
    clock,
    warn: (message) => warnings.push(message),
  });
  return { clock, sensors, guard, warnings };
}

/** Quente nos primeiros `hotForS` segundos de tempo virtual a partir de `t0`, frio depois. */
const hotThenCool = (t0: number, hotForS: number) => (now: number) => (now - t0 < hotForS * 1000 ? 92 : 60);

describe("a leitura dos sensores", () => {
  it("no máximo uma a cada 20 s", async () => {
    const { clock, sensors, guard } = setup({ cpu: () => 60, gpu: () => 44 });
    await guard.refresh();
    clock.advance(5_000);
    await guard.refresh();
    await guard.refresh();
    expect(sensors.reads).toBe(1);
    clock.advance(20_000);
    await guard.refresh();
    expect(sensors.reads).toBe(2);
    expect(guard.status()).toMatchObject({ cpuC: 60, gpuC: 44, paused: false });
  });

  it("dois que perguntam ao mesmo tempo leem uma vez só", async () => {
    const { sensors, guard } = setup({ cpu: () => 60 });
    await Promise.all([guard.refresh(), guard.refresh(), guard.waitUntilCool({ who: "a", cancelled: never })]);
    expect(sensors.reads).toBe(1);
  });

  it("sensor que falha ou some não pausa, e o aviso sai uma vez por sensor", async () => {
    const { clock, guard, warnings } = setup({});
    for (let i = 0; i < 12; i++) {
      await guard.refresh();
      clock.advance(25_000);
    }
    expect(guard.status().paused).toBe(false);
    expect(warnings).toEqual([
      "autopausa térmica: sem leitura da temperatura da CPU (hwmon)",
      "autopausa térmica: sem leitura da temperatura da GPU (nvidia-smi)",
    ]);
  });

  it("desligada, não lê nada e nunca espera", async () => {
    const { sensors, guard } = setup({ cpu: () => 99 }, { enabled: false });
    expect(await guard.waitUntilCool({ who: "a", cancelled: never })).toBe("clear");
    expect(sensors.reads).toBe(0);
  });
});

describe("esperar a máquina esfriar", () => {
  /** Aquece o histórico até a pausa valer (janela cheia, média acima de 85). */
  async function heatUp(ctx: ReturnType<typeof setup>) {
    for (let i = 0; i < 6; i++) {
      await ctx.guard.refresh();
      ctx.clock.advance(20_000);
    }
    await ctx.guard.refresh();
  }

  it("frio: passa direto, sem dormir", async () => {
    const ctx = setup({ cpu: () => 60, gpu: () => 44 });
    const before = ctx.clock.now();
    expect(await ctx.guard.waitUntilCool({ who: "scan:1", cancelled: never })).toBe("clear");
    expect(ctx.clock.now()).toBe(before);
  });

  it("quente: espera até esfriar e ficar 120 s estável, e volta sozinho", async () => {
    const ctx = setup({});
    const t0 = ctx.clock.now();
    ctx.sensors.set({ cpu: hotThenCool(t0, 400) });
    await heatUp(ctx);
    expect(ctx.guard.status().paused).toBe(true);

    const beats: string[] = [];
    const waited = await ctx.guard.waitUntilCool({
      who: "scan:1",
      cancelled: never,
      beat: (status) => void beats.push(status.reason ?? "?"),
    });

    expect(waited).toBe("clear");
    // Esfriou aos 400 s; mais 120 s de frio estável. O relógio virtual conta o que esperou.
    const elapsed = (ctx.clock.now() - t0) / 1000;
    expect(elapsed).toBeGreaterThanOrEqual(520);
    expect(elapsed).toBeLessThan(560);
    expect(ctx.guard.status().paused).toBe(false);
    // O batimento saiu durante a espera, com o motivo.
    expect(beats.length).toBeGreaterThan(5);
    expect(beats[0]).toMatch(/^CPU média 2 min 9\d °C$/);
  });

  it("enquanto espera, quem espera aparece como pausado; depois, não", async () => {
    const ctx = setup({});
    ctx.sensors.set({ cpu: hotThenCool(ctx.clock.now(), 300) });
    await heatUp(ctx);

    const seen: (string | null)[] = [];
    const waiting = ctx.guard.waitUntilCool({
      who: "scan:7",
      cancelled: never,
      beat: () => void seen.push(ctx.guard.pauseMessageFor("scan:7"), ctx.guard.pauseMessageFor("scan:8")),
    });
    await waiting;
    expect(seen[0]).toMatch(/^pausado pela temperatura \(CPU média 2 min 9\d °C\)$/);
    expect(seen[1]).toBeNull();
    expect(ctx.guard.pauseMessageFor("scan:7")).toBeNull();
  });

  it("cancelar durante a pausa sai na hora, sem esperar esfriar", async () => {
    const ctx = setup({});
    ctx.sensors.set({ cpu: () => 95 });
    await heatUp(ctx);
    const start = ctx.clock.now();
    let checks = 0;

    const outcome = await ctx.guard.waitUntilCool({ who: "ocr:1", cancelled: () => ++checks > 3 });

    expect(outcome).toBe("cancelled");
    // Três fatias de 1 s, e nada além disso.
    expect(ctx.clock.now() - start).toBeLessThanOrEqual(4_000);
    expect(ctx.guard.pauseMessageFor("ocr:1")).toBeNull();
  });

  it("o batimento sai a cada 20 s, para a execução não parecer interrompida", async () => {
    const ctx = setup({});
    ctx.sensors.set({ cpu: hotThenCool(ctx.clock.now(), 300) });
    await heatUp(ctx);
    const times: number[] = [];
    await ctx.guard.waitUntilCool({ who: "scan:1", cancelled: never, beat: () => void times.push(ctx.clock.now()) });
    const gaps = times.slice(1).map((time, index) => time - times[index]!);
    expect(Math.max(...gaps)).toBeLessThan(30_000);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20_000);
  });
});

describe("o descanso entre chamadas", () => {
  it("2 s por padrão, e 0 desliga", async () => {
    const ctx = setup({ cpu: () => 60 });
    const start = ctx.clock.now();
    await ctx.guard.rest(never);
    expect(ctx.clock.now() - start).toBe(2_000);

    const off = setup({ cpu: () => 60 }, { restMs: 0 });
    const t = off.clock.now();
    await off.guard.rest(never);
    expect(off.clock.now()).toBe(t);
  });

  it("cancelado, sai antes", async () => {
    const ctx = setup({ cpu: () => 60 });
    const start = ctx.clock.now();
    await ctx.guard.rest(() => true);
    expect(ctx.clock.now()).toBe(start);
  });
});

describe("os sensores desta máquina, sobre uma árvore sysfs falsa", () => {
  const root = mkdtempSync(path.join(tmpdir(), "lbb-sysfs-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function hwmon(base: string, n: number, name: string, files: Record<string, string>) {
    const dir = path.join(base, "hwmon", `hwmon${n}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "name"), `${name}\n`);
    for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), `${content}\n`);
  }

  it("k10temp: o Tctl, e não o primeiro hwmon", async () => {
    const base = path.join(root, "amd");
    hwmon(base, 0, "nvme", { temp1_input: "35000" });
    hwmon(base, 3, "k10temp", { temp1_label: "Tctl", temp1_input: "68625", temp3_label: "Tccd1", temp3_input: "50000" });
    expect(await readCpuTemperature(path.join(base, "hwmon"), path.join(base, "thermal"))).toBe(69);
  });

  it("coretemp: o Package id 0", async () => {
    const base = path.join(root, "intel");
    hwmon(base, 1, "coretemp", { temp1_label: "Package id 0", temp1_input: "71000", temp2_label: "Core 0", temp2_input: "65000" });
    expect(await readCpuTemperature(path.join(base, "hwmon"), path.join(base, "thermal"))).toBe(71);
  });

  it("sem hwmon de CPU: o maior thermal_zone x86_pkg_temp ou acpitz", async () => {
    const base = path.join(root, "zones");
    hwmon(base, 0, "nvme", { temp1_input: "35000" });
    for (const [n, type, milli] of [
      [0, "x86_pkg_temp", "58000"],
      [1, "acpitz", "61000"],
      [2, "iwlwifi", "90000"],
    ] as const) {
      const zone = path.join(base, "thermal", `thermal_zone${n}`);
      mkdirSync(zone, { recursive: true });
      writeFileSync(path.join(zone, "type"), `${type}\n`);
      writeFileSync(path.join(zone, "temp"), `${milli}\n`);
    }
    expect(await readCpuTemperature(path.join(base, "hwmon"), path.join(base, "thermal"))).toBe(61);
  });

  it("nada disso: sem sensor, e nunca lança", async () => {
    expect(await readCpuTemperature(path.join(root, "nao-existe"), path.join(root, "nao-existe"))).toBeNull();
  });

  it("nvidia-smi: arredonda, pega a maior GPU e ignora lixo", () => {
    expect(parseNvidiaTemperature("44\n")).toBe(44);
    expect(parseNvidiaTemperature("41.6\n67\n")).toBe(67);
    expect(parseNvidiaTemperature("[N/A]\n")).toBeNull();
    expect(parseNvidiaTemperature("")).toBeNull();
  });
});
