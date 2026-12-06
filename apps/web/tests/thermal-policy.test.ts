import { describe, expect, it } from "vitest";

import { loadEnv } from "@/shared/config/env";

import {
  DEFAULT_THERMAL_CONFIG,
  INITIAL_THERMAL_STATE,
  READ_INTERVAL_MS,
  recordReading,
  thermalConfigProblems,
  thermalPauseMessage,
  thermalStatusOf,
  windowLabel,
  type ThermalConfig,
  type ThermalReading,
  type ThermalState,
} from "@modules/thermal/domain/thermal-policy";

/**
 * A regra pura da autopausa térmica (ADR 0016), com leituras falsas. Os números são os do dag:
 * pausa com a MÉDIA de 2 min acima de 85 °C, retoma com as duas em 75 °C ou menos por 120 s.
 */

const config: ThermalConfig = DEFAULT_THERMAL_CONFIG;
const T0 = 1_000_000;

/** Alimenta leituras a cada 20 s, de `from` a `to` (s desde T0), com a temperatura de cada instante. */
function feed(
  state: ThermalState,
  from: number,
  to: number,
  at: (second: number) => ThermalReading,
  cfg: ThermalConfig = config,
): ThermalState {
  let current = state;
  for (let second = from; second <= to; second += READ_INTERVAL_MS / 1000) {
    current = recordReading(current, at(second), T0 + second * 1000, cfg);
  }
  return current;
}

const cpu = (c: number | null): ThermalReading => ({ cpuC: c, gpuC: 50 });
const gpu = (c: number | null): ThermalReading => ({ cpuC: 60, gpuC: c });

describe("a janela da média", () => {
  it("janela não cheia não pausa: uma leitura quente na partida a frio", () => {
    const state = recordReading(INITIAL_THERMAL_STATE, cpu(99), T0, config);
    expect(state.paused).toBe(false);
    // 60 s de leituras a 99 °C ainda é menos que a janela de 2 min (menos um intervalo de leitura).
    expect(feed(INITIAL_THERMAL_STATE, 0, 60, () => cpu(99)).paused).toBe(false);
  });

  it("janela cheia com a média acima do limite pausa, e diz por quê", () => {
    const state = feed(INITIAL_THERMAL_STATE, 0, 100, () => cpu(87));
    expect(state.paused).toBe(true);
    expect(state.reason).toBe("CPU média 2 min 87 °C");
    expect(thermalPauseMessage(state.reason!)).toBe("pausado pela temperatura (CPU média 2 min 87 °C)");
  });

  it("pico isolado não pausa: a média o dilui", () => {
    // A cada 20 s, 70 °C; uma leitura a 95 °C no meio. Média ≈ 72 °C.
    const state = feed(INITIAL_THERMAL_STATE, 0, 240, (second) => cpu(second === 120 ? 95 : 70));
    expect(state.paused).toBe(false);
  });

  it("a média igual ao limite não pausa (estritamente acima)", () => {
    expect(feed(INITIAL_THERMAL_STATE, 0, 200, () => cpu(85)).paused).toBe(false);
    expect(feed(INITIAL_THERMAL_STATE, 0, 200, () => cpu(86)).paused).toBe(true);
  });

  it("a GPU pausa por si, e as duas aparecem no motivo", () => {
    const so = feed(INITIAL_THERMAL_STATE, 0, 100, () => gpu(88));
    expect(so.reason).toBe("GPU média 2 min 88 °C");
    const ambas = feed(INITIAL_THERMAL_STATE, 0, 100, () => ({ cpuC: 90, gpuC: 88 }));
    expect(ambas.reason).toBe("CPU média 2 min 90 °C, GPU média 2 min 88 °C");
  });

  it("a leitura velha sai da janela: quente por 4 min e frio depois, a média acompanha", () => {
    const state = feed(INITIAL_THERMAL_STATE, 0, 400, (second) => cpu(second < 200 ? 92 : 60));
    expect(thermalStatusOf(state, config, T0 + 400_000).cpuAverageC).toBe(60);
  });
});

describe("a retomada", () => {
  const hot = () => feed(INITIAL_THERMAL_STATE, 0, 100, () => cpu(90));

  it("só depois de 120 s seguidos em 75 °C ou menos, pela leitura de agora", () => {
    let state = hot();
    expect(state.paused).toBe(true);

    // Esfria a 70 °C. A média só sai de 85 °C na leitura de 140 s, e é aí que o frio começa a contar:
    // com 100 s de frio (240 s) ainda está pausado…
    state = feed(state, 120, 240, () => cpu(70));
    expect(state.paused).toBe(true);
    expect(state.coolSince).toBe(T0 + 140_000);
    // …e com 120 s de frio (260 s) retoma.
    state = feed(state, 260, 260, () => cpu(70));
    expect(state.paused).toBe(false);
    expect(state.reason).toBeNull();
  });

  it("77 °C não basta: está entre os limites (histerese) e fica pausado", () => {
    let state = hot();
    state = feed(state, 120, 600, () => cpu(77));
    expect(state.paused).toBe(true);
  });

  it("uma leitura quente no meio da espera zera a contagem dos 120 s", () => {
    let state = hot();
    state = feed(state, 120, 200, () => cpu(70)); // frio desde 140 s
    state = feed(state, 220, 220, () => cpu(80)); // voltou a esquentar
    expect(state.coolSince).toBeNull();
    state = feed(state, 240, 340, () => cpu(70)); // 100 s de frio de novo
    expect(state.paused).toBe(true);
    state = feed(state, 360, 360, () => cpu(70)); // 120 s
    expect(state.paused).toBe(false);
  });

  it("a média ainda acima do limite segura a pausa mesmo com a leitura de agora fria", () => {
    let state = hot();
    // Uma leitura fria só: a média da janela segue acima de 85.
    state = recordReading(state, cpu(60), T0 + 120_000, config);
    expect(state.paused).toBe(true);
  });

  it("as duas precisam esfriar: GPU quente impede a retomada", () => {
    let state = hot();
    state = feed(state, 120, 400, () => ({ cpuC: 60, gpuC: 80 }));
    expect(state.paused).toBe(true);
  });

  it("esquentar de novo depois de retomar pausa outra vez", () => {
    let state = feed(hot(), 120, 280, () => cpu(60));
    expect(state.paused).toBe(false);
    state = feed(state, 300, 560, () => cpu(91));
    expect(state.paused).toBe(true);
  });
});

describe("sensor ausente", () => {
  it("nunca pausa, em nenhuma combinação", () => {
    expect(feed(INITIAL_THERMAL_STATE, 0, 600, () => ({ cpuC: null, gpuC: null })).paused).toBe(false);
  });

  it("com um sensor só, o outro continua valendo", () => {
    expect(feed(INITIAL_THERMAL_STATE, 0, 200, () => ({ cpuC: null, gpuC: 90 })).paused).toBe(true);
  });

  it("não impede a retomada: o sensor que sumiu conta como frio", () => {
    let state = feed(INITIAL_THERMAL_STATE, 0, 100, () => ({ cpuC: 90, gpuC: null }));
    expect(state.paused).toBe(true);
    state = feed(state, 120, 280, () => ({ cpuC: 60, gpuC: null }));
    expect(state.paused).toBe(false);
  });

  it("leitura nula não entra na janela: não puxa a média para baixo", () => {
    const state = feed(INITIAL_THERMAL_STATE, 0, 200, (second) => cpu(second % 40 === 0 ? null : 90));
    expect(state.paused).toBe(true);
  });
});

describe("desligada e configuração", () => {
  it("desligada, nunca pausa", () => {
    const off = { ...config, enabled: false };
    expect(feed(INITIAL_THERMAL_STATE, 0, 400, () => cpu(99), off).paused).toBe(false);
  });

  it("desligar no meio da pausa a solta", () => {
    const paused = feed(INITIAL_THERMAL_STATE, 0, 100, () => cpu(90));
    const state = recordReading(paused, cpu(90), T0 + 120_000, { ...config, enabled: false });
    expect(state.paused).toBe(false);
  });

  it("a configuração padrão é a do dag, e é válida", () => {
    expect(DEFAULT_THERMAL_CONFIG).toMatchObject({
      pauseAboveC: 85,
      resumeAtOrBelowC: 75,
      windowS: 120,
      stabilityS: 120,
      restMs: 2000,
    });
    expect(thermalConfigProblems(DEFAULT_THERMAL_CONFIG)).toEqual([]);
  });

  it("recusa retomada sem folga e valores fora da faixa", () => {
    expect(thermalConfigProblems({ ...config, resumeAtOrBelowC: 85 })).toHaveLength(1);
    expect(thermalConfigProblems({ ...config, windowS: 10 })).toHaveLength(1);
    expect(thermalConfigProblems({ ...config, restMs: -1 })).toHaveLength(1);
    expect(thermalConfigProblems({ ...config, restMs: 0 })).toEqual([]);
  });

  it("os rótulos da janela", () => {
    expect([windowLabel(120), windowLabel(90), windowLabel(150), windowLabel(20)]).toEqual([
      "2 min",
      "1 min 30 s",
      "2 min 30 s",
      "20 s",
    ]);
  });
});

describe("a configuração vem do ambiente", () => {
  const base = { DATABASE_URL: "file:./x.db" };

  it("sem variáveis, valem os padrões do dag", () => {
    expect(loadEnv(base).thermal).toEqual({
      enabled: true,
      pauseAboveC: 85,
      resumeAtOrBelowC: 75,
      windowS: 120,
      stabilityS: 120,
      restMs: 2000,
    });
  });

  it("os limites se trocam, e THERMAL_PAUSE=off desliga", () => {
    const env = loadEnv({ ...base, THERMAL_PAUSE: "off", THERMAL_PAUSE_ABOVE_C: "80", THERMAL_RESUME_AT_C: "70", THERMAL_REST_MS: "0" });
    expect(env.thermal).toMatchObject({ enabled: false, pauseAboveC: 80, resumeAtOrBelowC: 70, restMs: 0 });
  });

  it("valor que não é número volta ao padrão", () => {
    expect(loadEnv({ ...base, THERMAL_WINDOW_S: "muito" }).thermal.windowS).toBe(120);
  });
});
