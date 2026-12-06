import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OcrCancelledError, type OcrEngine, type OcrStage } from "@modules/ocr/application/ocr-engine";
import type { OcrBook, OcrStore } from "@modules/ocr/application/ocr-store";
import { cancelOcr, startOcr } from "@modules/ocr/application/recognize-publication";
import { isOcrJobActive, type OcrJob } from "@modules/ocr/domain/ocr-job";
import { InProcessOcrJobs } from "@modules/ocr/infrastructure/in-process-ocr-jobs";
import { OcrmypdfEngine, pageSpec, splitPasses } from "@modules/ocr/infrastructure/ocrmypdf-engine";
import { ThermalGuard } from "@modules/thermal/application/thermal-guard";
import { DEFAULT_THERMAL_CONFIG } from "@modules/thermal/domain/thermal-policy";
import type { StorageProvider } from "@/shared/ports";

import { FakeClock, FakeSensors } from "./support/thermal-fakes";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const run = promisify(execFile);

/**
 * A autopausa térmica no OCR (ADR 0016).
 *
 * A pausa cai ENTRE os processos, nunca com um vivo: o `--tesseract-timeout 90` do `ocrmypdf` é
 * relógio de parede, e uma página congelada por minutos voltaria como "timeout" e sairia sem texto.
 */

describe("as passadas curtas", () => {
  it("o --pages como o ocrmypdf lê: intervalos e páginas soltas", () => {
    expect(pageSpec([1, 2, 3, 4])).toBe("1-4");
    expect(pageSpec([1, 3, 4, 5, 9])).toBe("1,3-5,9");
    expect(pageSpec([7])).toBe("7");
  });

  it("o livro inteiro vira passadas de `size` páginas; o que já cabe fica como estava", () => {
    const whole = [{ pages: null, oversample: 150 }];
    expect(splitPasses(whole, 5, 10)).toEqual(whole);
    const split = splitPasses(whole, 5, 2);
    expect(split.map((pass) => pass.pages)).toEqual([[1, 2], [3, 4], [5]]);
    expect(split.every((pass) => pass.oversample === 150)).toBe(true);
  });

  it("os grupos de ampliação continuam separados, cada um com a sua", () => {
    const groups = [
      { pages: [1, 2, 3], oversample: 150 },
      { pages: [4], oversample: 600 },
    ];
    expect(splitPasses(groups, 4, 2)).toEqual([
      { pages: [1, 2], oversample: 150 },
      { pages: [3], oversample: 150 },
      { pages: [4], oversample: 600 },
    ]);
  });

  it("cobre toda página exatamente uma vez", () => {
    const covered = splitPasses([{ pages: null, oversample: 150 }], 640, 96).flatMap((pass) => pass.pages!);
    expect(covered).toEqual(Array.from({ length: 640 }, (_, index) => index + 1));
  });
});

describe("o caso de uso do OCR com a autopausa", () => {
  const book = (id: string): OcrBook =>
    ({
      publicationId: id,
      workspaceId: "ws",
      language: "es",
      source: { assetId: "src", workspaceId: "ws", storageKey: "ws/src.pdf", filename: "src.pdf", sizeBytes: 3, metadataJson: null },
      original: null,
      scannedPages: null,
    }) as OcrBook;

  function setup(id: string, engine: Partial<OcrEngine>, thermal: ThermalGuard | null) {
    const swaps: unknown[] = [];
    const store: OcrStore = {
      read: async () => book(id),
      swapSource: async (input) => {
        swaps.push(input);
        return { assetId: "novo" };
      },
      restoreOriginal: async () => {},
    };
    const storage = {
      get: async () => ({ content: new Uint8Array([1]), mimeType: "application/pdf", sizeBytes: 1 }),
      put: async () => ({ storageKey: "ws/novo.pdf", sha256: "a".repeat(64), sizeBytes: 1 }),
    } as unknown as StorageProvider;
    const full: OcrEngine = {
      check: async () => ({ ok: true, reason: null, engine: "falso" }),
      recognize: async () => ({ pdf: new Uint8Array([9]), pages: 1, recognizedPages: 1, engine: "falso" }),
      ...engine,
    };
    return { deps: { store, storage, engine: full, jobs: new InProcessOcrJobs(), thermal }, swaps };
  }

  const finished = async (jobs: InProcessOcrJobs, id: string): Promise<OcrJob> => {
    for (let i = 0; i < 400; i++) {
      const job = jobs.get(id);
      if (job && !isOcrJobActive(job.state)) return job;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("o trabalho não terminou");
  };

  /** Uma máquina quente; cada fatia da espera dorme 2 ms de verdade e adianta 20 s de relógio virtual. */
  function hotGuard() {
    const clock = new FakeClock();
    clock.sleep = async (ms: number) => {
      clock.advance(ms * 20);
      await new Promise((resolve) => setTimeout(resolve, 2));
    };
    const sensors = new FakeSensors(clock, { cpu: () => 95 });
    const config = { ...DEFAULT_THERMAL_CONFIG, windowS: 20 };
    return { clock, sensors, guard: new ThermalGuard({ config, sensors, clock, warn: () => {} }) };
  }

  it("quente: o job mostra a pausa, e esfriar o deixa terminar e trocar a fonte", async () => {
    const { clock, sensors, guard } = hotGuard();
    const t0 = clock.now();
    sensors.set({ cpu: (now) => (now - t0 < 600_000 ? 95 : 60) });
    const { deps, swaps } = setup(
      "ocr-quente",
      {
        recognize: async (input) => {
          input.onStage("RECOGNIZING");
          await input.beforeStep!();
          return { pdf: new Uint8Array([9]), pages: 1, recognizedPages: 1, engine: "falso" };
        },
      },
      guard,
    );
    const seen: (string | null)[] = [];
    const watch = setInterval(() => seen.push(deps.jobs.get("ocr-quente")?.pausedReason ?? null), 1);

    await startOcr(deps, { publicationId: "ocr-quente" });
    const done = await finished(deps.jobs, "ocr-quente");
    clearInterval(watch);

    expect(done.state).toBe("DONE");
    expect(done.pausedReason).toBeNull();
    expect(swaps).toHaveLength(1);
    expect(seen.some((reason) => reason?.startsWith("pausado pela temperatura (CPU média"))).toBe(true);
  });

  it("cancelar durante a pausa: o job vira CANCELADO e a fonte do livro não muda", async () => {
    const { sensors, guard } = hotGuard();
    sensors.set({ cpu: () => 95 }); // nunca esfria
    let paused!: () => void;
    const reachedPause = new Promise<void>((resolve) => (paused = resolve));
    const { deps, swaps } = setup(
      "ocr-cancela",
      {
        recognize: async (input) => {
          paused();
          await input.beforeStep!();
          return { pdf: new Uint8Array([9]), pages: 1, recognizedPages: 1, engine: "falso" };
        },
      },
      guard,
    );

    await startOcr(deps, { publicationId: "ocr-cancela" });
    await reachedPause;
    await vi.waitFor(() => expect(deps.jobs.get("ocr-cancela")?.pausedReason).toMatch(/^pausado pela temperatura/));
    expect(cancelOcr(deps, "ocr-cancela")).toBe(true);

    const done = await finished(deps.jobs, "ocr-cancela");
    expect(done.state).toBe("CANCELLED");
    expect(done.error).toBeNull();
    expect(done.pausedReason).toBeNull();
    expect(swaps).toEqual([]);
  });

  it("sem a autopausa, o motor não recebe `beforeStep`", async () => {
    let received: unknown = "nunca chamado";
    const { deps } = setup(
      "ocr-sem",
      {
        recognize: async (input) => {
          received = input.beforeStep;
          return { pdf: new Uint8Array([9]), pages: 1, recognizedPages: 1, engine: "falso" };
        },
      },
      null,
    );
    await startOcr(deps, { publicationId: "ocr-sem" });
    await finished(deps.jobs, "ocr-sem");
    expect(received).toBeUndefined();
  });
});

/** Quatro páginas só imagem, cada uma com uma frase diferente. */
const MAKE_BOOK = `
import sys
from PIL import Image, ImageDraw, ImageFont

out = sys.argv[1]
words = ["alpha apple", "bravo banana", "charlie cherry", "delta durian"]
pages = []
for word in words:
    image = Image.new("RGB", (1240, 400), "white")
    ImageDraw.Draw(image).text((40, 150), "The quick " + word + " jumps", fill="black", font=ImageFont.load_default(size=52))
    pages.append(image)
pages[0].save(out, "PDF", resolution=150, save_all=True, append_images=pages[1:])
`;

describe("o ocrmypdf de verdade, em passadas curtas", () => {
  let dir: string;
  let source: string;
  let skipReason: string | null = null;
  const engine = new OcrmypdfEngine({ baseEnv: process.env, tessdataDir: null, jobs: 2, pausePassPages: 2 });

  beforeAll(async () => {
    const availability = await engine.check("eng");
    if (!availability.ok) {
      skipReason = availability.reason;
      return;
    }
    try {
      execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        skipReason = "pdftotext (poppler-utils) não está instalado.";
        return;
      }
    }
    dir = mkdtempSync(path.join(tmpdir(), "lbb-ocr-thermal-test-"));
    writeFileSync(path.join(dir, "make.py"), MAKE_BOOK);
    source = path.join(dir, "book.pdf");
    await run("python3", [path.join(dir, "make.py"), source]);
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Há algum processo do OCR vivo agora (o `prep`, o `ocrmypdf`, o `verify`)? Só os filhos DESTE
   * processo: a suíte roda outros testes de OCR em paralelo, em outros processos.
   */
  const processAlive = (): boolean => {
    try {
      execFileSync("pgrep", ["-f", "-P", String(process.pid), "lbb-ocr-[a-zA-Z0-9]+/"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };

  it("pausa entre as passadas, nunca com um processo vivo, e nenhuma página fica sem texto", async (context) => {
    if (skipReason) return context.skip();

    const progress: [number, number][] = [];
    const stages: OcrStage[] = [];
    const alive: boolean[] = [];

    const result = await engine.recognize({
      pdf: new Uint8Array(readFileSync(source)),
      languages: "eng",
      signal: new AbortController().signal,
      onStage: (stage) => stages.push(stage),
      onProgress: (done, total) => progress.push([done, total]),
      beforeStep: async () => {
        alive.push(processAlive());
        // Uma pausa de verdade entre as passadas: o relógio de parede corre sem nenhum tesseract vivo.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      },
    });

    // prep + 2 passadas de 2 páginas + verify.
    expect(alive).toEqual([false, false, false, false]);
    expect(result.pages).toBe(4);
    expect(result.recognizedPages).toBe(4);
    expect(progress.at(-1)).toEqual([4, 4]);
    expect(stages).toEqual(["PREPARING", "RECOGNIZING", "VERIFYING"]);

    const output = path.join(dir, "recognized.pdf");
    writeFileSync(output, result.pdf);
    const { stdout } = await run("pdftotext", [output, "-"]);
    const found = stdout.normalize("NFC").replace(/\s+/g, " ").toLowerCase();
    for (const word of ["apple", "banana", "cherry", "durian"]) expect(found).toContain(word);
  });

  it("cancelar durante a pausa entre passadas devolve o cancelamento", async (context) => {
    if (skipReason) return context.skip();

    const controller = new AbortController();
    let steps = 0;
    await expect(
      engine.recognize({
        pdf: new Uint8Array(readFileSync(source)),
        languages: "eng",
        signal: controller.signal,
        onStage: () => undefined,
        onProgress: () => undefined,
        beforeStep: async () => {
          if (++steps === 3) {
            controller.abort();
            throw new OcrCancelledError();
          }
        },
      }),
    ).rejects.toBeInstanceOf(OcrCancelledError);
    expect(processAlive()).toBe(false);
  });
});
