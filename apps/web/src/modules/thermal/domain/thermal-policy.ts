/**
 * A regra da autopausa térmica, pura (ADR 0016).
 *
 * As mesmas regras e os mesmos números da autopausa do dag (ADR 0013 do acervo-digital), que o
 * dono já validou em produção:
 *
 * - **Pausa** quando a MÉDIA das leituras da janela (2 min) da CPU **ou** da GPU, cada uma por si,
 *   fica estritamente ACIMA do limite (85 °C). A janela precisa estar cheia: uma partida a frio,
 *   com uma leitura só, não pausa; e um pico isolado também não, porque a média o dilui.
 * - **Retoma** só quando as duas temperaturas, lidas na hora (não a média), ficam em 75 °C ou menos
 *   por 120 s seguidos. A folga entre 85 e 75 é a histerese: sem ela a regra liga e desliga a cada
 *   pico.
 * - **Sensor ausente nunca pausa** e não impede a retomada.
 *
 * Nada aqui lê relógio, disco ou processo: o estado entra, o estado sai. Quem lê os sensores e
 * dorme é `application/thermal-guard.ts`.
 */

export interface ThermalConfig {
  /** `false` desliga tudo: nada pausa, e o descanso entre chamadas some. */
  readonly enabled: boolean;
  /** Pausa quando a média da janela passa disto (estritamente). */
  readonly pauseAboveC: number;
  /** Só retoma com as duas temperaturas nisto ou abaixo. */
  readonly resumeAtOrBelowC: number;
  /** Tamanho da janela da média, em segundos. */
  readonly windowS: number;
  /** Quanto tempo seguido abaixo de `resumeAtOrBelowC` antes de retomar, em segundos. */
  readonly stabilityS: number;
  /** Descanso entre duas chamadas à IA, em ms. 0 desliga. */
  readonly restMs: number;
}

export const DEFAULT_THERMAL_CONFIG: ThermalConfig = {
  enabled: true,
  pauseAboveC: 85,
  resumeAtOrBelowC: 75,
  windowS: 120,
  stabilityS: 120,
  restMs: 2000,
};

/** Intervalo mínimo entre duas leituras dos sensores: o `nvidia-smi` custa um processo. */
export const READ_INTERVAL_MS = 20_000;

/** Os limites que a configuração aceita (as faixas do dag). */
export const THERMAL_LIMITS = {
  windowS: { min: 20, max: 1800 },
  stabilityS: { min: 0, max: 1800 },
  restMs: { min: 0, max: 60_000 },
} as const;

/** O que está errado na configuração, em português; vazio quando está certa. */
export function thermalConfigProblems(config: ThermalConfig): string[] {
  const problems: string[] = [];
  const { windowS, stabilityS, restMs } = THERMAL_LIMITS;
  if (!Number.isFinite(config.pauseAboveC) || config.pauseAboveC <= 0) {
    problems.push("o limite de pausa precisa ser positivo");
  }
  if (config.resumeAtOrBelowC >= config.pauseAboveC) {
    problems.push("a temperatura de retomada precisa ser menor que a de pausa (sem folga a regra liga e desliga sozinha)");
  }
  if (config.windowS < windowS.min || config.windowS > windowS.max) {
    problems.push(`a janela da média vai de ${windowS.min} a ${windowS.max} s`);
  }
  if (config.stabilityS < stabilityS.min || config.stabilityS > stabilityS.max) {
    problems.push(`a estabilidade da retomada vai de ${stabilityS.min} a ${stabilityS.max} s`);
  }
  if (config.restMs < restMs.min || config.restMs > restMs.max) {
    problems.push(`o descanso entre chamadas vai de ${restMs.min} a ${restMs.max} ms`);
  }
  return problems;
}

/** Uma leitura dos sensores. `null`: sem sensor, ou a leitura falhou. */
export interface ThermalReading {
  readonly cpuC: number | null;
  readonly gpuC: number | null;
}

export interface ThermalSample {
  readonly at: number;
  readonly c: number;
}

export interface ThermalState {
  readonly lastReadAt: number | null;
  /** As últimas temperaturas lidas. */
  readonly cpuC: number | null;
  readonly gpuC: number | null;
  /** As leituras dentro da janela, da mais velha para a mais nova. Leitura nula não entra. */
  readonly cpuWindow: readonly ThermalSample[];
  readonly gpuWindow: readonly ThermalSample[];
  /** Desde quando as duas temperaturas estão em `resumeAtOrBelowC` ou menos, enquanto pausado. */
  readonly coolSince: number | null;
  readonly paused: boolean;
  readonly pausedSince: number | null;
  /** "CPU média 2 min 87 °C" — por que pausou; `null` quando não está pausado. */
  readonly reason: string | null;
}

export const INITIAL_THERMAL_STATE: ThermalState = {
  lastReadAt: null,
  cpuC: null,
  gpuC: null,
  cpuWindow: [],
  gpuWindow: [],
  coolSince: null,
  paused: false,
  pausedSince: null,
  reason: null,
};

/** Passou tempo para ler de novo? */
export const readingIsDue = (state: ThermalState, now: number): boolean =>
  state.lastReadAt === null || now - state.lastReadAt >= READ_INTERVAL_MS;

const inWindow = (window: readonly ThermalSample[], now: number, windowMs: number): ThermalSample[] =>
  window.filter((sample) => now - sample.at <= windowMs);

/** Média da janela, em °C com decimais. `null` se vazia. */
export function windowAverage(window: readonly ThermalSample[]): number | null {
  if (window.length === 0) return null;
  return window.reduce((sum, sample) => sum + sample.c, 0) / window.length;
}

/**
 * A janela cobre quase todo o tempo pedido? A leitura mais velha tem de ter, no mínimo, a janela
 * menos um intervalo de leitura de idade — senão uma partida a frio pausaria com uma leitura só.
 */
export function windowIsFilled(window: readonly ThermalSample[], now: number, windowMs: number): boolean {
  const oldest = window[0];
  return oldest !== undefined && now - oldest.at >= windowMs - READ_INTERVAL_MS;
}

/** "2 min", "90 s" ou "2 min 30 s". */
export function windowLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${rest} s`;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** Guarda uma leitura nova (descartando o que saiu da janela) e reavalia a regra. */
export function recordReading(
  state: ThermalState,
  reading: ThermalReading,
  now: number,
  config: ThermalConfig,
): ThermalState {
  const windowMs = config.windowS * 1000;
  const push = (window: readonly ThermalSample[], c: number | null) =>
    c === null ? window : [...window, { at: now, c }];
  return evaluate(
    {
      ...state,
      lastReadAt: now,
      cpuC: reading.cpuC,
      gpuC: reading.gpuC,
      cpuWindow: inWindow(push(state.cpuWindow, reading.cpuC), now, windowMs),
      gpuWindow: inWindow(push(state.gpuWindow, reading.gpuC), now, windowMs),
    },
    now,
    config,
  );
}

/** Pausa se a média está quente; retoma se esfriou e ficou estável. Sem leitura nova, só reavalia. */
export function evaluate(state: ThermalState, now: number, config: ThermalConfig): ThermalState {
  if (!config.enabled) {
    return state.paused || state.coolSince !== null
      ? { ...state, paused: false, pausedSince: null, reason: null, coolSince: null }
      : state;
  }

  const windowMs = config.windowS * 1000;
  const cpuWindow = inWindow(state.cpuWindow, now, windowMs);
  const gpuWindow = inWindow(state.gpuWindow, now, windowMs);

  const hot = (window: readonly ThermalSample[]): number | null => {
    if (!windowIsFilled(window, now, windowMs)) return null;
    const average = windowAverage(window);
    return average !== null && average > config.pauseAboveC ? average : null;
  };
  const cpuHot = hot(cpuWindow);
  const gpuHot = hot(gpuWindow);

  if (cpuHot !== null || gpuHot !== null) {
    const label = windowLabel(config.windowS);
    const parts = [
      ...(cpuHot === null ? [] : [`CPU média ${label} ${Math.round(cpuHot)} °C`]),
      ...(gpuHot === null ? [] : [`GPU média ${label} ${Math.round(gpuHot)} °C`]),
    ];
    return {
      ...state,
      cpuWindow,
      gpuWindow,
      coolSince: null,
      paused: true,
      pausedSince: state.pausedSince ?? now,
      reason: parts.join(", "),
    };
  }

  if (!state.paused) return { ...state, cpuWindow, gpuWindow, coolSince: null };

  // Pausado e a média já não passa do limite: a retomada olha a leitura de agora, e não a média.
  const cool =
    (state.cpuC === null || state.cpuC <= config.resumeAtOrBelowC) &&
    (state.gpuC === null || state.gpuC <= config.resumeAtOrBelowC);
  if (!cool) return { ...state, cpuWindow, gpuWindow, coolSince: null };

  const coolSince = state.coolSince ?? now;
  if (now - coolSince >= config.stabilityS * 1000) {
    return { ...state, cpuWindow, gpuWindow, coolSince: null, paused: false, pausedSince: null, reason: null };
  }
  return { ...state, cpuWindow, gpuWindow, coolSince };
}

/** O que a tela diz de uma pausa: "pausado pela temperatura (CPU média 2 min 87 °C)". */
export const thermalPauseMessage = (reason: string): string => `pausado pela temperatura (${reason})`;

export interface ThermalStatus {
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly reason: string | null;
  readonly cpuC: number | null;
  readonly gpuC: number | null;
  /** A média da janela, arredondada. `null` sem leitura. */
  readonly cpuAverageC: number | null;
  readonly gpuAverageC: number | null;
  readonly windowS: number;
  readonly pauseAboveC: number;
  readonly resumeAtOrBelowC: number;
  readonly stabilityS: number;
  /** ISO da última leitura; `null` quando ainda não leu. */
  readonly readAt: string | null;
  /** Há quantos segundos está abaixo do limite de retomada, enquanto pausado. */
  readonly coolForS: number | null;
}

const rounded = (value: number | null): number | null => (value === null ? null : Math.round(value));

export function thermalStatusOf(state: ThermalState, config: ThermalConfig, now: number): ThermalStatus {
  return {
    enabled: config.enabled,
    paused: config.enabled && state.paused,
    reason: config.enabled && state.paused ? state.reason : null,
    cpuC: state.cpuC,
    gpuC: state.gpuC,
    cpuAverageC: rounded(windowAverage(state.cpuWindow)),
    gpuAverageC: rounded(windowAverage(state.gpuWindow)),
    windowS: config.windowS,
    pauseAboveC: config.pauseAboveC,
    resumeAtOrBelowC: config.resumeAtOrBelowC,
    stabilityS: config.stabilityS,
    readAt: state.lastReadAt === null ? null : new Date(state.lastReadAt).toISOString(),
    coolForS: state.coolSince === null ? null : Math.floor((now - state.coolSince) / 1000),
  };
}
