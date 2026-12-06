import type { ThermalClock, ThermalSensors } from "@modules/thermal/application/thermal-guard";

/**
 * Relógio e sensores falsos da autopausa térmica: o tempo é virtual (dormir só o adianta), e a
 * temperatura é uma função dele. Nada aqui lê sensor de verdade nem esquenta a máquina.
 */

export class FakeClock implements ThermalClock {
  constructor(public time = 1_000_000) {}
  now(): number {
    return this.time;
  }
  async sleep(ms: number): Promise<void> {
    this.time += ms;
  }
  advance(ms: number): void {
    this.time += ms;
  }
}

export interface TemperatureCurve {
  readonly cpu?: (now: number) => number | null;
  readonly gpu?: (now: number) => number | null;
}

/** Sensores cuja leitura vem de uma curva no tempo virtual; sem curva, "sem sensor". */
export class FakeSensors implements ThermalSensors {
  reads = 0;
  constructor(
    private readonly clock: ThermalClock,
    private curve: TemperatureCurve,
  ) {}
  set(curve: TemperatureCurve): void {
    this.curve = curve;
  }
  async cpu(): Promise<number | null> {
    this.reads++;
    return this.curve.cpu?.(this.clock.now()) ?? null;
  }
  async gpu(): Promise<number | null> {
    return this.curve.gpu?.(this.clock.now()) ?? null;
  }
}
