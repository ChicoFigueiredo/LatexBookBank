import {
  INITIAL_THERMAL_STATE,
  evaluate,
  readingIsDue,
  recordReading,
  thermalPauseMessage,
  thermalStatusOf,
  type ThermalConfig,
  type ThermalState,
  type ThermalStatus,
} from "@modules/thermal/domain/thermal-policy";

/**
 * A autopausa térmica como serviço (ADR 0016): lê os sensores no máximo a cada 20 s, aplica a
 * regra pura e deixa o trabalho pesado esperar enquanto a máquina está quente.
 *
 * Não há vigia em segundo plano. Quem vai fazer trabalho pesado pergunta antes — `waitUntilCool` —,
 * e a própria pergunta lê os sensores quando está na hora. Sem trabalho, ninguém consulta e nada
 * é lido: a regra só existe para proteger o que o app está fazendo.
 */

/** Os sensores. Trocáveis: hwmon e `nvidia-smi` no app, leituras falsas nos testes. */
export interface ThermalSensors {
  /** °C da CPU, ou `null` sem sensor. */
  cpu(): Promise<number | null>;
  /** °C da GPU, ou `null` sem sensor. */
  gpu(): Promise<number | null>;
}

export interface ThermalClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: ThermalClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface WaitOptions {
  /** Quem espera (`scan:<id>`, `ocr:<id>`): a tela de cada um mostra só a pausa dele. */
  readonly who: string;
  /** Conferido a cada fatia da espera: `true` sai na hora, com `"cancelled"`. */
  readonly cancelled: () => boolean | Promise<boolean>;
  /** Chamado de tempos em tempos durante a espera (o batimento da execução, que não pode parecer morta). */
  readonly beat?: (status: ThermalStatus) => void | Promise<void>;
}

/**
 * A porta que scan e OCR enxergam. Quem não a recebe não espera nada — o comportamento de antes.
 */
export interface ThermalGate {
  /** Volta quando a máquina pode trabalhar (`"clear"`), ou quando quem espera foi cancelado. */
  waitUntilCool(options: WaitOptions): Promise<"clear" | "cancelled">;
  /** O descanso curto entre duas chamadas à IA. Nunca falha; sai antes se cancelado. */
  rest(cancelled: () => boolean | Promise<boolean>): Promise<void>;
}

export interface ThermalGuardOptions {
  readonly config: ThermalConfig;
  readonly sensors: ThermalSensors;
  readonly clock?: ThermalClock;
  /** Uma fatia da espera, em ms: de quanto em quanto tempo confere o cancelamento. */
  readonly sliceMs?: number;
  /** De quanto em quanto tempo bate o coração de quem espera. */
  readonly beatMs?: number;
  /** Aviso de sensor ausente; sai uma vez por sensor. */
  readonly warn?: (message: string) => void;
}

const DEFAULT_SLICE_MS = 1_000;
/** Bem abaixo dos 90 s de `HEARTBEAT_TIMEOUT_MS` do scan. */
const DEFAULT_BEAT_MS = 20_000;
const REST_SLICE_MS = 250;

export class ThermalGuard implements ThermalGate {
  private state: ThermalState = INITIAL_THERMAL_STATE;
  private reading: Promise<void> | null = null;
  private readonly waiting = new Map<string, number>();
  private warnedCpu = false;
  private warnedGpu = false;

  private readonly config: ThermalConfig;
  private readonly sensors: ThermalSensors;
  private readonly clock: ThermalClock;
  private readonly sliceMs: number;
  private readonly beatMs: number;
  private readonly warn: (message: string) => void;

  constructor(options: ThermalGuardOptions) {
    this.config = options.config;
    this.sensors = options.sensors;
    this.clock = options.clock ?? systemClock;
    this.sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
    this.beatMs = options.beatMs ?? DEFAULT_BEAT_MS;
    this.warn = options.warn ?? ((message) => console.warn(message));
  }

  /** A foto de agora, sem ler nada. */
  status(): ThermalStatus {
    return thermalStatusOf(this.state, this.config, this.clock.now());
  }

  /** Lê os sensores se passaram 20 s da última leitura, e reavalia a regra. */
  async refresh(): Promise<ThermalStatus> {
    if (!this.config.enabled) return this.status();
    const now = this.clock.now();
    if (readingIsDue(this.state, now)) {
      // Uma leitura por vez: dois que esperam ao mesmo tempo não disparam dois `nvidia-smi`.
      this.reading ??= this.read().finally(() => {
        this.reading = null;
      });
      await this.reading;
    } else {
      this.state = evaluate(this.state, now, this.config);
    }
    return this.status();
  }

  private async read(): Promise<void> {
    const [cpuC, gpuC] = await Promise.all([
      this.sensors.cpu().catch(() => null),
      this.sensors.gpu().catch(() => null),
    ]);
    if (cpuC === null && !this.warnedCpu) {
      this.warnedCpu = true;
      this.warn("autopausa térmica: sem leitura da temperatura da CPU (hwmon)");
    }
    if (gpuC === null && !this.warnedGpu) {
      this.warnedGpu = true;
      this.warn("autopausa térmica: sem leitura da temperatura da GPU (nvidia-smi)");
    }
    this.state = recordReading(this.state, { cpuC, gpuC }, this.clock.now(), this.config);
  }

  async waitUntilCool(options: WaitOptions): Promise<"clear" | "cancelled"> {
    await this.refresh();
    if (!this.state.paused || !this.config.enabled) return "clear";

    this.waiting.set(options.who, (this.waiting.get(options.who) ?? 0) + 1);
    try {
      let lastBeat = Number.NEGATIVE_INFINITY;
      for (;;) {
        if (await options.cancelled()) return "cancelled";
        const now = this.clock.now();
        if (options.beat && now - lastBeat >= this.beatMs) {
          lastBeat = now;
          await options.beat(this.status());
        }
        await this.clock.sleep(this.sliceMs);
        await this.refresh();
        if (!this.state.paused) return (await options.cancelled()) ? "cancelled" : "clear";
      }
    } finally {
      const left = (this.waiting.get(options.who) ?? 1) - 1;
      if (left <= 0) this.waiting.delete(options.who);
      else this.waiting.set(options.who, left);
    }
  }

  async rest(cancelled: () => boolean | Promise<boolean>): Promise<void> {
    if (!this.config.enabled) return;
    let left = this.config.restMs;
    while (left > 0) {
      if (await cancelled()) return;
      const slice = Math.min(left, REST_SLICE_MS);
      await this.clock.sleep(slice);
      left -= slice;
    }
  }

  /**
   * "pausado pela temperatura (CPU média 2 min 87 °C)" se `who` está esperando agora, senão `null`.
   * Quem não está esperando não está pausado, mesmo que a última leitura tenha sido quente.
   */
  pauseMessageFor(who: string): string | null {
    const reason = this.state.reason;
    return this.waiting.has(who) && this.state.paused && reason !== null ? thermalPauseMessage(reason) : null;
  }
}
