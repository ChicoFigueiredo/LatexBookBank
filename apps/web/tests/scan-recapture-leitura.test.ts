import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { MathRecognitionError, type MathRecognitionProvider, type MathRecognitionRequest } from "@shared/ports/math-recognition";

import { readGroup, type RecaptureCache, type TileImages } from "@modules/scan/application/recapture-boxes";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import type { GroupBox } from "@modules/scan/domain/recapture/box-chain";
import type { InkGrid } from "@modules/scan/domain/recapture/box-tiling";
import type { GroupReading } from "@modules/scan/domain/recapture/group-reading";
import { FileRecaptureCache } from "@modules/scan/infrastructure/file-recapture-cache";

/**
 * A leitura de um grupo com um leitor de PDF e uma visão de mentira: a IA é chamada uma vez por pedaço, a resposta
 * fica no cache, e ler de novo — ou aplicar no real, com `allowCalls: false` — não chama nada.
 */

// Duas colunas de itens numa caixa de 600 x 300 pt (1 pixel = 1 ponto), sem instrução que as atravesse.
const ink = new Uint8Array(600 * 300);
for (const x0 of [30, 330]) for (let y = 20; y < 260; y += 40) for (let y2 = y; y2 < y + 20; y2++) for (let x = x0; x < x0 + 200; x++) ink[y2 * 600 + x] = 1;
const grid: InkGrid = { width: 600, height: 300, ink };

const images: TileImages = { inkOf: async () => grid, square: async (png) => png };
const pdf = { renderRegion: async () => new Uint8Array([1, 2, 3]) } as unknown as OpenedPdf;
const box: GroupBox = { pageNumber: 7, width: 1000, height: 1000, rect: { x0: 100, y0: 100, x1: 700, y1: 400 }, tab: false, origin: "anchor" };
const group = { publicationId: "pub", label: "9", groupNodeId: "g", boxes: [box] };

function memoryCache(): RecaptureCache & { saves: number; readonly store: Map<string, GroupReading> } {
  const store = new Map<string, GroupReading>();
  return {
    store,
    saves: 0,
    async load(label) {
      return store.get(label) ?? null;
    },
    async save(reading) {
      this.saves++;
      store.set(reading.label, reading);
    },
  };
}

function vision(answer: (n: number) => string) {
  const requests: MathRecognitionRequest[] = [];
  const recognizer: MathRecognitionProvider = {
    id: "fake",
    async recognize(request) {
      requests.push(request);
      return { latex: answer(requests.length), confidence: null, alternatives: [], providerId: "fake", model: "m", durationMs: 5, recognizedAt: "2026-12-07T00:00:00.000Z" };
    },
  };
  return { recognizer, requests };
}

describe("a leitura do grupo pela visão, com cache", () => {
  it("planeja os pedaços, chama a visão uma vez por pedaço e guarda cada leitura", async () => {
    const cache = memoryCache();
    const fake = vision((n) => `${n}. $x$`);
    const outcome = await readGroup({ pdf, recognizer: fake.recognizer, cache, images, model: "m" }, group);
    expect(outcome.reading.boxes[0]!.tiles).toHaveLength(2);
    expect(outcome.calls).toBe(2);
    expect(outcome.failures).toEqual([]);
    expect(outcome.reading.reads.map((read) => read.text)).toEqual(["1. $x$", "2. $x$"]);
    // O prompt é o da caixa de exercícios, e a imagem vai como PNG.
    expect(fake.requests[0]).toMatchObject({ mimeType: "image/png", mode: "mixed" });
    expect(fake.requests[0]!.prompt).toMatch(/R\./);
  });

  it("ler de novo não chama a IA: o que está no cache vale", async () => {
    const cache = memoryCache();
    const first = vision((n) => `${n}. $x$`);
    await readGroup({ pdf, recognizer: first.recognizer, cache, images, model: "m" }, group);
    const second = vision(() => "NÃO DEVIA SER CHAMADA");
    const outcome = await readGroup({ pdf, recognizer: second.recognizer, cache, images, model: "m" }, group);
    expect(second.requests).toHaveLength(0);
    expect(outcome.calls).toBe(0);
    expect(outcome.reading.reads).toHaveLength(2);
  });

  it("a queda no meio do grupo guarda o que foi lido, e a retomada só lê o que falta", async () => {
    const cache = memoryCache();
    let call = 0;
    const flaky: MathRecognitionProvider = {
      id: "fake",
      async recognize() {
        if (++call === 2) throw new MathRecognitionError("o modelo caiu", "fake");
        return { latex: "1. $x$", confidence: null, alternatives: [], providerId: "fake", model: "m", durationMs: 1, recognizedAt: "x" };
      },
    };
    const partial = await readGroup({ pdf, recognizer: flaky, cache, images, model: "m" }, group);
    expect(partial.reading.reads).toHaveLength(1);
    expect(partial.failures).toHaveLength(1);

    const rest = vision(() => "2. $y$");
    const done = await readGroup({ pdf, recognizer: rest.recognizer, cache, images, model: "m" }, group);
    expect(rest.requests).toHaveLength(1);
    expect(done.reading.reads).toHaveLength(2);
    expect(done.failures).toEqual([]);
  });

  it("no modo de aplicar (allowCalls: false) o pedaço sem leitura é falha, e a IA não é chamada", async () => {
    const cache = memoryCache();
    const seed = vision(() => "1. $x$");
    await readGroup({ pdf, recognizer: seed.recognizer, cache, images, model: "m", planOnly: true }, group);
    expect(seed.requests).toHaveLength(0);
    const fake = vision(() => "NÃO");
    const outcome = await readGroup({ pdf, recognizer: fake.recognizer, cache, images, model: "m", allowCalls: false }, group);
    expect(fake.requests).toHaveLength(0);
    expect(outcome.failures).toHaveLength(2);
  });

  it("o cache de outra versão do prompt é recusado, em vez de misturado", async () => {
    const cache = memoryCache();
    await readGroup({ pdf, recognizer: vision(() => "1. $x$").recognizer, cache, images, model: "m" }, group);
    cache.store.set("9", { ...cache.store.get("9")!, promptVersion: 99 });
    await expect(readGroup({ pdf, recognizer: vision(() => "x").recognizer, cache, images, model: "m" }, group)).rejects.toThrow(/outra versão do prompt/);
  });
});

describe("o cache em arquivo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "recaptura-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("grava um JSON por grupo e o lê de volta igual; o grupo que não existe é nulo", async () => {
    const cache = new FileRecaptureCache(dir);
    expect(await cache.load("9")).toBeNull();
    const memory = memoryCache();
    const { reading } = await readGroup({ pdf, recognizer: vision(() => "1. $x$").recognizer, cache: memory, images, model: "m" }, group);
    await cache.save(reading);
    expect(await cache.load("9")).toEqual(reading);
  });
});
