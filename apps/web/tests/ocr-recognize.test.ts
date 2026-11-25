import { describe, expect, it } from "vitest";

import {
  OcrCancelledError,
  type OcrEngine,
  type RecognizeInput,
} from "@modules/ocr/application/ocr-engine";
import type { OcrAsset, OcrBook, OcrStore, SwapSourceInput } from "@modules/ocr/application/ocr-store";
import {
  InvalidOcrLanguageError,
  OcrNoSourceError,
  OcrRestoreError,
  OcrSourceChangedError,
  OcrUnavailableError,
  cancelOcr,
  getOcrStatus,
  restoreOriginal,
  startOcr,
} from "@modules/ocr/application/recognize-publication";
import { isOcrJobActive, type OcrJob } from "@modules/ocr/domain/ocr-job";
import { readOcrMetadata } from "@modules/ocr/domain/ocr-source";
import { InProcessOcrJobs } from "@modules/ocr/infrastructure/in-process-ocr-jobs";
import type { StorageProvider } from "@/shared/ports";

/**
 * O "Reconhecer texto (OCR)" com um motor falso: o caso de uso, sem processo nenhum.
 *
 * O que se prova aqui é a ordem e a segurança — o PDF fonte só troca no fim, com sucesso, e uma
 * falha ou um cancelamento deixam o livro como estava. O motor de verdade tem o seu teste
 * (`ocr-ocrmypdf.test.ts`).
 */

const PDF_BEFORE = new Uint8Array([1, 2, 3]);
const PDF_AFTER = new Uint8Array([9, 9, 9, 9]);

const asset = (id: string, overrides: Partial<OcrAsset> = {}): OcrAsset => ({
  assetId: id,
  workspaceId: "ws",
  storageKey: `ws/${id}.pdf`,
  filename: `${id}.pdf`,
  sizeBytes: 3,
  metadataJson: null,
  ...overrides,
});

function setup(options: {
  readonly id: string;
  readonly book?: Partial<OcrBook>;
  readonly engine?: Partial<OcrEngine>;
  readonly swap?: (input: SwapSourceInput) => Promise<{ assetId: string }>;
}) {
  const log: string[] = [];
  const read: string[] = [];
  const swaps: SwapSourceInput[] = [];
  const restores: unknown[] = [];

  const book: OcrBook = {
    publicationId: options.id,
    workspaceId: "ws",
    language: "es",
    source: asset("src"),
    original: null,
    scannedPages: null,
    ...options.book,
  };

  const store: OcrStore = {
    read: async () => book,
    swapSource: async (input) => {
      log.push("swap");
      swaps.push(input);
      return options.swap ? options.swap(input) : { assetId: "novo" };
    },
    restoreOriginal: async (input) => {
      restores.push(input);
    },
  };
  const storage = {
    get: async (key: string) => {
      read.push(key);
      return { content: PDF_BEFORE, mimeType: "application/pdf", sizeBytes: 3 };
    },
    put: async () => {
      log.push("put");
      return { storageKey: "ws/novo.pdf", sha256: "a".repeat(64), sizeBytes: PDF_AFTER.length };
    },
  } as unknown as StorageProvider;

  const calls: RecognizeInput[] = [];
  const engine: OcrEngine = {
    check: async () => ({ ok: true, reason: null, engine: "ocrmypdf falso" }),
    recognize: async (input) => {
      calls.push(input);
      log.push("recognize");
      input.onStage("RECOGNIZING");
      input.onProgress(1, 2);
      return { pdf: PDF_AFTER, pages: 2, recognizedPages: 2, engine: "ocrmypdf falso" };
    },
    ...options.engine,
  };

  return { deps: { store, storage, engine, jobs: new InProcessOcrJobs() }, log, read, swaps, restores, calls };
}

async function finished(jobs: InProcessOcrJobs, id: string): Promise<OcrJob> {
  for (let i = 0; i < 200; i++) {
    const job = jobs.get(id);
    if (job && !isOcrJobActive(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("o trabalho não terminou");
}

describe("reconhecer o texto de um livro", () => {
  it("lê o PDF fonte, reconhece e só então grava o arquivo e troca a fonte", async () => {
    const { deps, log, read, swaps, calls } = setup({ id: "book-ok" });

    const { job, reused } = await startOcr(deps, { publicationId: "book-ok" });
    expect(reused).toBe(false);
    expect(job.languages).toBe("spa");

    const done = await finished(deps.jobs, "book-ok");
    expect(done.state).toBe("DONE");
    expect(done.resultAssetId).toBe("novo");
    expect(done.pagesDone).toBe(1);

    expect(read).toEqual(["ws/src.pdf"]);
    expect(calls[0]?.languages).toBe("spa");
    expect(log).toEqual(["recognize", "put", "swap"]);

    const swap = swaps[0]!;
    expect(swap.expectedSourceAssetId).toBe("src");
    expect(swap.originalAssetId).toBe("src");
    expect(swap.filename).toBe("src (OCR).pdf");
    expect(readOcrMetadata(swap.metadataJson)).toMatchObject({
      originalAssetId: "src",
      languages: "spa",
      pages: 2,
      recognizedPages: 2,
    });
  });

  it("o idioma padrão do livro sem idioma é português com inglês, e o pedido o sobrepõe", async () => {
    const first = setup({ id: "book-lang-a", book: { language: null } });
    await startOcr(first.deps, { publicationId: "book-lang-a" });
    await finished(first.deps.jobs, "book-lang-a");
    expect(first.calls[0]?.languages).toBe("por+eng");

    const second = setup({ id: "book-lang-b", book: { language: "pt-BR" } });
    await startOcr(second.deps, { publicationId: "book-lang-b", languages: "spa" });
    await finished(second.deps.jobs, "book-lang-b");
    expect(second.calls[0]?.languages).toBe("spa");
  });

  it("reconhecer de novo parte do PDF digitalizado, e não da versão pesquisável", async () => {
    const { deps, read, swaps } = setup({
      id: "book-again",
      book: {
        source: asset("ocr1", {
          metadataJson: JSON.stringify({ ocr: { originalAssetId: "orig", languages: "spa" } }),
        }),
        original: asset("orig"),
      },
    });

    await startOcr(deps, { publicationId: "book-again" });
    await finished(deps.jobs, "book-again");

    expect(read).toEqual(["ws/orig.pdf"]);
    expect(swaps[0]).toMatchObject({ expectedSourceAssetId: "ocr1", originalAssetId: "orig" });
    expect(swaps[0]?.filename).toBe("orig (OCR).pdf");
  });

  it("falha do motor: o livro fica como estava, sem arquivo e sem troca", async () => {
    const { deps, log } = setup({
      id: "book-fail",
      engine: {
        recognize: async () => {
          throw new Error("o ocrmypdf falhou (código 1): sem memória");
        },
      },
    });

    await startOcr(deps, { publicationId: "book-fail" });
    const done = await finished(deps.jobs, "book-fail");

    expect(done.state).toBe("FAILED");
    expect(done.error).toContain("sem memória");
    expect(log).toEqual([]);
  });

  it("a fonte mudou no meio do trabalho: a troca é recusada e vira falha", async () => {
    const { deps } = setup({
      id: "book-race",
      swap: async () => {
        throw new OcrSourceChangedError();
      },
    });

    await startOcr(deps, { publicationId: "book-race" });
    const done = await finished(deps.jobs, "book-race");

    expect(done.state).toBe("FAILED");
    expect(done.error).toContain("mudou durante o reconhecimento");
  });

  it("cancelar mata o motor e não grava nada", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const { deps, log } = setup({
      id: "book-cancel",
      engine: {
        recognize: (input) =>
          new Promise((_, reject) => {
            started();
            input.signal.addEventListener("abort", () => reject(new OcrCancelledError()));
          }),
      },
    });

    await startOcr(deps, { publicationId: "book-cancel" });
    await running;
    expect(cancelOcr(deps, "book-cancel")).toBe(true);

    const done = await finished(deps.jobs, "book-cancel");
    expect(done.state).toBe("CANCELLED");
    expect(done.error).toBeNull();
    expect(log).toEqual([]);
    expect(cancelOcr(deps, "book-cancel")).toBe(false);
  });

  it("pedir de novo enquanto roda devolve o mesmo trabalho", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { deps, calls } = setup({
      id: "book-reuse",
      engine: {
        recognize: async (input) => {
          calls.push(input);
          await gate;
          return { pdf: PDF_AFTER, pages: 2, recognizedPages: 2, engine: "falso" };
        },
      },
    });

    const first = await startOcr(deps, { publicationId: "book-reuse" });
    const second = await startOcr(deps, { publicationId: "book-reuse" });
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(calls).toHaveLength(1);

    release();
    expect((await finished(deps.jobs, "book-reuse")).state).toBe("DONE");
  });

  it("recusa o pedido que não tem como dar certo, antes de abrir trabalho", async () => {
    const noSource = setup({ id: "book-nosrc", book: { source: null } });
    await expect(startOcr(noSource.deps, { publicationId: "book-nosrc" })).rejects.toBeInstanceOf(OcrNoSourceError);

    const noEngine = setup({
      id: "book-noeng",
      engine: { check: async () => ({ ok: false, reason: "O ocrmypdf não está instalado.", engine: null }) },
    });
    await expect(startOcr(noEngine.deps, { publicationId: "book-noeng" })).rejects.toBeInstanceOf(OcrUnavailableError);
    expect(noEngine.deps.jobs.get("book-noeng")).toBeNull();

    const badLanguage = setup({ id: "book-badlang" });
    await expect(
      startOcr(badLanguage.deps, { publicationId: "book-badlang", languages: "por; rm" }),
    ).rejects.toBeInstanceOf(InvalidOcrLanguageError);
  });

  it("o status junta o motor, o idioma e o trabalho", async () => {
    const { deps } = setup({ id: "book-status", book: { scannedPages: 12 } });
    const status = await getOcrStatus(deps, "book-status");
    expect(status.languages).toBe("spa");
    expect(status.availability.ok).toBe(true);
    expect(status.book.scannedPages).toBe(12);
    expect(status.job).toBeNull();
  });
});

describe("voltar ao PDF digitalizado", () => {
  it("aponta a fonte de volta para o original", async () => {
    const { deps, restores } = setup({
      id: "book-restore",
      book: { source: asset("ocr1"), original: asset("orig") },
    });

    await restoreOriginal(deps, "book-restore");
    expect(restores).toEqual([
      { publicationId: "book-restore", expectedSourceAssetId: "ocr1", originalAssetId: "orig" },
    ]);
  });

  it("não há o que restaurar quando a fonte nunca saiu de um OCR", async () => {
    const { deps } = setup({ id: "book-restore-none" });
    await expect(restoreOriginal(deps, "book-restore-none")).rejects.toBeInstanceOf(OcrRestoreError);
  });

  it("não restaura com um reconhecimento em andamento", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { deps } = setup({
      id: "book-restore-busy",
      book: { source: asset("ocr1"), original: asset("orig") },
      engine: {
        recognize: async () => {
          await gate;
          return { pdf: PDF_AFTER, pages: 2, recognizedPages: 2, engine: "falso" };
        },
      },
    });

    await startOcr(deps, { publicationId: "book-restore-busy" });
    await expect(restoreOriginal(deps, "book-restore-busy")).rejects.toBeInstanceOf(OcrRestoreError);
    release();
    await finished(deps.jobs, "book-restore-busy");
  });
});
