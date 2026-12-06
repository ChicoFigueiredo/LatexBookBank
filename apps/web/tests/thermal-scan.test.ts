import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { MathRecognitionProvider } from "@shared/ports/math-recognition";

import { createMathPass } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import type { PassThermal } from "@modules/scan/application/run-scan";
import type { ScanRunner } from "@modules/scan/application/scan-store";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { ThermalGuard, type ThermalGate } from "@modules/thermal/application/thermal-guard";
import { DEFAULT_THERMAL_CONFIG } from "@modules/thermal/domain/thermal-policy";

import { createTempDatabase } from "./support/temp-database";
import { seedBookWithSource } from "./support/scan-seed";
import { FakeClock, FakeSensors } from "./support/thermal-fakes";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A autopausa térmica na captura (ADR 0016): a visão espera a máquina esfriar e continua do ponto
 * em que estava. A pausa não é falha, não perde o que já foi lido, não marca item "sem visão", e
 * cancelar durante ela encerra a execução sem estrago. Relógio e temperatura são virtuais.
 */

const never = async () => false;
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

class ManualRunner implements ScanRunner {
  ensure() {}
  isRunning() {
    return false;
  }
}

/** Uma janela de 20 s enche com uma leitura: qualquer leitura quente pausa. */
const QUICK = { ...DEFAULT_THERMAL_CONFIG, windowS: 20, stabilityS: 0, restMs: 0 };

function item(id: string, y: number): ScanItem {
  const region = { pageNumber: 1, role: "PRIMARY" as const, box: { x: 0.1, y, width: 0.5, height: 0.05 } };
  return {
    id,
    key: id,
    kind: "CONTENT",
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 1,
    printedPage: null,
    regions: [region],
    text: "texto",
    latex: null,
    needsMath: true,
    confidence: 0.5,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    metadata: {},
    reviewState: "NEEDS_REVIEW",
    sortOrder: 0,
    reviewedText: null,
    reviewedLatex: null,
    mathResult: null,
    proposed: { kind: "CONTENT", parentKey: null, title: null, originalLabel: null, number: null, regions: [region], text: "texto", latex: null, confidence: 0.5 },
  } as unknown as ScanItem;
}

const pdf = {
  renderRegion: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  readPage: async (pageNumber: number) => ({ pageNumber, width: 595, height: 842, spans: [], graphics: [], pieces: [] }),
} as unknown as OpenedPdf;

/** O que `runScan` monta a partir do guarda: a mesma cola, para o teste não depender de outra. */
const thermalOf = (guard: ThermalGate, cancelled: () => Promise<boolean>): PassThermal => ({
  wait: () => guard.waitUntilCool({ who: "scan:t", cancelled }),
  rest: () => guard.rest(cancelled),
});

describe("a passada de matemática com a autopausa", () => {
  function scenario() {
    const clock = new FakeClock();
    const sensors = new FakeSensors(clock, { cpu: () => 60 });
    const guard = new ThermalGuard({ config: QUICK, sensors, clock, warn: () => {} });
    const callTimes: number[] = [];
    const recognizer: MathRecognitionProvider = {
      id: "fake-vision",
      recognize: async () => {
        callTimes.push(clock.now());
        // Cada chamada leva 25 s: sempre passou tempo para uma leitura nova.
        clock.advance(25_000);
        return { latex: "$x$", confidence: 0.9, alternatives: [], providerId: "fake-vision", model: "m", durationMs: 1 };
      },
    };
    return { clock, sensors, guard, callTimes, recognizer };
  }

  it("para entre dois itens, espera esfriar e continua sem perder nem repetir nada", async () => {
    const { clock, sensors, guard, callTimes, recognizer } = scenario();
    const items = ["a", "b", "c", "d", "e"].map((id, index) => item(id, 0.05 + index * 0.1));
    const saved: ScanItem[] = [];

    // Esquenta depois da 2ª chamada e esfria 10 min depois.
    let heatedAt: number | null = null;
    sensors.set({
      cpu: (now) => {
        if (callTimes.length >= 2) heatedAt ??= now;
        return heatedAt !== null && now - heatedAt < 600_000 ? 92 : 60;
      },
    });

    const result = await createMathPass(recognizer, "m").run({
      run: { id: "r", profileId: "book-v1" } as never,
      items,
      pdf,
      policy: "auto",
      save: async (changes) => void saved.push(...changes.upserts),
      cancelled: never,
      thermal: thermalOf(guard, never),
    });

    // Cinco itens, cinco chamadas, nenhum aviso: a pausa não é falha.
    expect(saved.map((entry) => entry.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(saved.every((entry) => entry.mathResult?.latex === "$x$")).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.calls).toBe(5);
    expect(callTimes).toHaveLength(5);
    // Houve uma parada de pelo menos 9 min entre duas chamadas (a máquina esfriando).
    const gaps = callTimes.slice(1).map((time, index) => time - callTimes[index]! - 25_000);
    expect(Math.max(...gaps)).toBeGreaterThan(540_000);
    // E o relógio andou: as demais chamadas não esperaram nada.
    expect(gaps.filter((gap) => gap > 60_000)).toHaveLength(1);
    expect(clock.now()).toBeGreaterThan(callTimes[0]! + 600_000);
  });

  it("cancelar durante a pausa encerra a passada sem aviso, sem chamada e sem item perdido", async () => {
    const { clock, sensors, guard, callTimes, recognizer } = scenario();
    const items = ["a", "b", "c"].map((id, index) => item(id, 0.05 + index * 0.1));
    const saved: ScanItem[] = [];
    // Esquentou e não esfria nunca; cancelam 3 min (virtuais) depois de a pausa começar.
    sensors.set({ cpu: () => (callTimes.length >= 1 ? 95 : 60) });
    let cancelAt: number | null = null;
    const cancelled = async () => {
      if (callTimes.length >= 1) cancelAt ??= clock.now() + 180_000;
      return cancelAt !== null && clock.now() >= cancelAt;
    };

    const result = await createMathPass(recognizer, "m").run({
      run: { id: "r", profileId: "book-v1" } as never,
      items,
      pdf,
      policy: "auto",
      save: async (changes) => void saved.push(...changes.upserts),
      cancelled,
      thermal: thermalOf(guard, cancelled),
    });

    // O que já tinha sido lido (item a) fica gravado; os outros dois nem foram tentados.
    expect(saved.map((entry) => entry.id)).toEqual(["a"]);
    expect(callTimes).toHaveLength(1);
    expect(result.warnings).toEqual([]);
    expect(result.calls).toBe(1);
  });

  it("sem a autopausa, nada muda: o laço de antes", async () => {
    const { clock, recognizer, callTimes } = scenario();
    const start = clock.now();
    await createMathPass(recognizer, "m").run({
      run: { id: "r", profileId: "book-v1" } as never,
      items: [item("a", 0.1), item("b", 0.3)],
      pdf,
      policy: "auto",
      save: async () => {},
      cancelled: never,
    });
    expect(callTimes).toHaveLength(2);
    expect(clock.now() - start).toBe(50_000);
  });

  it("o descanso entre chamadas vem depois de cada uma", async () => {
    const clock = new FakeClock();
    const sensors = new FakeSensors(clock, { cpu: () => 60 });
    const guard = new ThermalGuard({ config: { ...QUICK, restMs: 2000 }, sensors, clock, warn: () => {} });
    const callTimes: number[] = [];
    const recognizer: MathRecognitionProvider = {
      id: "f",
      recognize: async () => {
        callTimes.push(clock.now());
        return { latex: "$x$", confidence: 1, alternatives: [], providerId: "f", model: "m", durationMs: 1 };
      },
    };
    await createMathPass(recognizer, "m").run({
      run: { id: "r", profileId: "book-v1" } as never,
      items: [item("a", 0.1), item("b", 0.3), item("c", 0.5)],
      pdf,
      policy: "auto",
      save: async () => {},
      cancelled: never,
      thermal: thermalOf(guard, never),
    });
    expect(callTimes.slice(1).map((time, index) => time - callTimes[index]!)).toEqual([2_000, 2_000]);
  });
});

describe("o laço do scan com a autopausa, contra o banco", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  async function pieces(slug: string) {
    const seeded = await seedBookWithSource("formulas.pdf", slug);
    const { PrismaScanStore, PrismaScanSources, storageKeyOfAsset } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PdfjsDocumentReader } = await import("@modules/scan/infrastructure/pdfjs-document-reader");
    const store = new PrismaScanStore();
    const runner = new ManualRunner();
    return {
      ...seeded,
      store,
      runner,
      startDeps: { store, runner, sources: new PrismaScanSources(), sha256 },
      runDeps: { store, storage: seeded.storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset },
    };
  }

  it("esquenta no meio: a varredura fica em pausa (visível), bate o coração e termina pronta para revisão", async () => {
    const { startScan } = await import("@modules/scan/application/start-scan");
    const { runScan } = await import("@modules/scan/application/run-scan");
    const { publication, store, startDeps, runDeps } = await pieces("termica-retoma");
    const { run } = await startScan(startDeps, { publicationId: publication.id, profileId: "book-v1", useAi: false, recognizeMath: "auto" });

    const clock = new FakeClock(Date.now());
    const sensors = new FakeSensors(clock, {});
    const guard = new ThermalGuard({ config: QUICK, sensors, clock, warn: () => {} });
    let calls = 0;
    let heatedAt: number | null = null;
    const pauseSeen: (string | null)[] = [];
    sensors.set({
      cpu: (now) => {
        if (calls >= 1) heatedAt ??= now;
        // Dentro da leitura (durante a espera) a execução já aparece como pausada.
        if (heatedAt !== null && now - heatedAt < 300_000) pauseSeen.push(guard.pauseMessageFor(`scan:${run.id}`));
        return heatedAt !== null && now - heatedAt < 300_000 ? 91 : 60;
      },
    });
    const recognizer: MathRecognitionProvider = {
      id: "fake-vision",
      recognize: async () => {
        calls++;
        clock.advance(25_000);
        return { latex: "\\det A = -2", confidence: 0.9, alternatives: [], providerId: "fake-vision", model: "m", durationMs: 1 };
      },
    };

    const { createMathPass: makeMath } = await import("@modules/scan/application/math-recognition");
    await runScan({ ...runDeps, math: makeMath(recognizer, "m"), thermal: guard }, run.id);

    const done = await store.findRun(run.id);
    expect(done?.state).toBe("READY_FOR_REVIEW");
    expect(done?.error).toBeNull();
    expect(calls).toBeGreaterThan(1);
    // `mathCalls` conta recortes de item, e não os pedaços de cada um: nenhum item ficou sem ser contado.
    expect(done?.mathCalls).toBeGreaterThan(0);
    expect(done?.mathCalls).toBeLessThanOrEqual(calls);
    expect(pauseSeen.some((message) => message?.startsWith("pausado pela temperatura (CPU média"))).toBe(true);
    // A pausa não deixou aviso de "sem visão" em item algum.
    expect((done?.warnings ?? []).filter((warning) => /visão|reconhec/i.test(warning))).toEqual([]);
    // Terminou: ninguém mais está pausado.
    expect(guard.pauseMessageFor(`scan:${run.id}`)).toBeNull();
  });

  it("cancelar durante a pausa deixa a execução CANCELADA, sem chamada nova e sem erro", async () => {
    const { startScan } = await import("@modules/scan/application/start-scan");
    const { runScan } = await import("@modules/scan/application/run-scan");
    const { cancelScan } = await import("@modules/scan/application/control-scan");
    const { publication, store, runner, startDeps, runDeps } = await pieces("termica-cancela");
    const { run } = await startScan(startDeps, { publicationId: publication.id, profileId: "book-v1", useAi: false, recognizeMath: "auto" });

    const clock = new FakeClock(Date.now());
    const sensors = new FakeSensors(clock, { cpu: () => 95 });
    const guard = new ThermalGuard({ config: QUICK, sensors, clock, warn: () => {} });
    // Quente desde sempre: a primeira pergunta já pausa, e é durante ela que a pessoa cancela.
    let waits = 0;
    const gate: ThermalGate = {
      waitUntilCool: async (options) => {
        if (++waits === 2) await cancelScan({ store, runner }, run.id);
        return guard.waitUntilCool(options);
      },
      rest: (cancelled) => guard.rest(cancelled),
    };
    // A 1ª pergunta tem de passar: o guarda só pausa com a janela cheia, o que a janela de 20 s faz na 1ª leitura.
    sensors.set({ cpu: () => 60 });
    let calls = 0;
    const recognizer: MathRecognitionProvider = {
      id: "fake-vision",
      recognize: async () => {
        calls++;
        sensors.set({ cpu: () => 95 });
        clock.advance(25_000);
        return { latex: "\\det A = -2", confidence: 0.9, alternatives: [], providerId: "fake-vision", model: "m", durationMs: 1 };
      },
    };

    const { createMathPass: makeMath } = await import("@modules/scan/application/math-recognition");
    await runScan({ ...runDeps, math: makeMath(recognizer, "m"), thermal: gate }, run.id);

    const stopped = await store.findRun(run.id);
    expect(stopped?.state).toBe("CANCELLED");
    expect(stopped?.error).toBeNull();
    // Só a chamada feita antes da pausa; a que esperava nunca saiu.
    expect(calls).toBe(1);
    expect(guard.pauseMessageFor(`scan:${run.id}`)).toBeNull();
  });
});
