import { describe, expect, it } from "vitest";

import type { MathRecognitionProvider } from "@shared/ports/math-recognition";

import { cachedLinesOf, createMathPass } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import { mathRecognitionPass } from "@modules/scan/application/scan-pass";
import type { MathPass } from "@modules/scan/application/run-scan";
import type { ScanItemChanges, ScanRun } from "@modules/scan/application/scan-store";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * O desempenho da passada de matemática em livro digitalizado: a página lida uma vez por página
 * (e não uma por item), e o contador de chamadas gravado enquanto a passada anda.
 */

const run = { id: "run-1", profileId: "book-v1", mathCalls: 0 } as ScanRun;
const never = async () => false;

function item(id: string, pageNumber: number, y = 0.1): ScanItem {
  const region = { pageNumber, role: "PRIMARY" as const, box: { x: 0.1, y, width: 0.5, height: 0.05 } };
  return {
    id,
    key: id,
    kind: "QUESTION",
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber,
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
    proposed: { kind: "QUESTION", parentKey: null, title: null, originalLabel: null, number: null, regions: [region], text: "texto", latex: null, confidence: 0.5 },
    mathResult: null,
    aiDecision: null,
    origin: "SCAN",
    documentNodeId: null,
  } as unknown as ScanItem;
}

const recognizer: MathRecognitionProvider = {
  id: "fake-vision",
  recognize: async () => ({ latex: "$x$", confidence: 0.9, alternatives: [], providerId: "fake-vision", model: "m", durationMs: 1 }),
};

function fakePdf() {
  const reads: number[] = [];
  const pdf = {
    renderRegion: async () => new Uint8Array([0x89, 0x50]),
    readPage: async (pageNumber: number) => {
      reads.push(pageNumber);
      return { pageNumber, width: 595, height: 842, spans: [], graphics: [], pieces: [] };
    },
  } as unknown as OpenedPdf;
  return { pdf, reads };
}

describe("as linhas da página, lidas uma vez na passada", () => {
  it("vários itens da mesma página leem a página uma vez só", async () => {
    const { pdf, reads } = fakePdf();
    const lines = cachedLinesOf(pdf);

    await Promise.all([lines(1), lines(1)]);
    await lines(1);
    await lines(2);
    await lines(2);

    expect(reads).toEqual([1, 2]);
  });

  it("guarda só as últimas páginas: voltar a uma página antiga lê de novo, e a memória não cresce", async () => {
    const { pdf, reads } = fakePdf();
    const lines = cachedLinesOf(pdf);

    for (const page of [1, 2, 3]) await lines(page);
    await lines(3);
    await lines(2);
    await lines(1);

    expect(reads).toEqual([1, 2, 3, 1]);
  });

  it("a leitura que falha não fica guardada: o item seguinte tenta de novo", async () => {
    let attempts = 0;
    const pdf = {
      readPage: async (pageNumber: number) => {
        if (++attempts === 1) throw new Error("falhou");
        return { pageNumber, width: 595, height: 842, spans: [], graphics: [], pieces: [] };
      },
    } as unknown as OpenedPdf;
    const lines = cachedLinesOf(pdf);

    await expect(lines(1)).rejects.toThrow("falhou");
    await expect(lines(1)).resolves.toEqual([]);
  });

  it("a passada lê cada página uma vez, e não uma por item", async () => {
    const { pdf, reads } = fakePdf();
    const items = [item("a", 5, 0.1), item("b", 5, 0.3), item("c", 5, 0.5), item("d", 6, 0.1), item("e", 6, 0.3)];

    const result = await createMathPass(recognizer, "m").run({ run, items, pdf, policy: "auto", save: async () => {}, cancelled: never });

    expect(result.calls).toBe(5);
    expect(reads).toEqual([5, 6]);
  });
});

describe("o contador de chamadas da matemática", () => {
  it("é gravado a cada item, e não só no fim", async () => {
    const { pdf } = fakePdf();
    const tallied: number[] = [];
    const saved: ScanItemChanges[] = [];

    await createMathPass(recognizer, "m").run({
      run,
      items: [item("a", 1), item("b", 1, 0.3), item("c", 1, 0.5)],
      pdf,
      policy: "auto",
      save: async (changes) => {
        saved.push(changes);
      },
      cancelled: never,
      tally: async (calls) => {
        tallied.push(calls);
      },
    });

    expect(tallied).toEqual([1, 2, 3]);
    expect(saved).toHaveLength(3);
  });

  it("a passada parada no meio deixa as chamadas já feitas contadas", async () => {
    const { pdf } = fakePdf();
    const tallied: number[] = [];
    let checks = 0;

    const result = await createMathPass(recognizer, "m").run({
      run,
      items: [item("a", 1), item("b", 1, 0.3), item("c", 1, 0.5)],
      pdf,
      policy: "auto",
      save: async () => {},
      // Cancelado antes do terceiro item.
      cancelled: async () => ++checks > 2,
      tally: async (calls) => {
        tallied.push(calls);
      },
    });

    expect(result.calls).toBe(2);
    expect(tallied.at(-1)).toBe(2);
  });

  it("o item que falha também conta a chamada", async () => {
    const { pdf } = fakePdf();
    const failing: MathRecognitionProvider = {
      id: "fake-vision",
      recognize: async () => {
        const { MathRecognitionError } = await import("@shared/ports/math-recognition");
        throw new MathRecognitionError("fora do ar", "fake-vision");
      },
    };
    const tallied: number[] = [];

    const result = await createMathPass(failing, "m").run({
      run,
      items: [item("a", 1)],
      pdf,
      policy: "auto",
      save: async () => {},
      cancelled: never,
      tally: async (calls) => {
        tallied.push(calls);
      },
    });

    expect(result.calls).toBe(1);
    expect(tallied).toEqual([1]);
  });

  it("a execução retomada soma ao que já estava contado", async () => {
    const { pdf } = fakePdf();
    const written: number[] = [];
    const pass: MathPass = {
      providerId: "p",
      model: "m",
      run: async ({ tally }) => {
        await tally?.(1);
        await tally?.(2);
        return { calls: 2, warnings: [] };
      },
    };

    const outcome = await mathRecognitionPass(pass, "auto").run({
      run: { ...run, mathCalls: 40 },
      items: [],
      pdf,
      bytes: new Uint8Array(),
      save: async () => {},
      cancelled: never,
      progress: async () => {},
      tally: async (counters) => {
        written.push(counters.mathCalls ?? -1);
      },
    });

    expect(written).toEqual([41, 42]);
    expect(outcome.counters).toEqual({ mathCalls: 42 });
  });
});

describe("a passada com pedidos em paralelo (nuvem)", () => {
  const many = Array.from({ length: 12 }, (_, index) => item(`i${index}`, 1 + (index % 6), 0.1 + (index % 3) * 0.2));

  it("lê todos os itens, com vários em voo ao mesmo tempo, e grava cada um uma vez", async () => {
    const { pdf } = fakePdf();
    let inFlight = 0;
    let peak = 0;
    const slow: MathRecognitionProvider = {
      id: "fake-vision",
      recognize: async (request) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return recognizer.recognize(request);
      },
    };
    const savedIds: string[] = [];

    const result = await createMathPass(slow, "m", { concurrency: 4 }).run({
      run,
      items: many,
      pdf,
      policy: "auto",
      save: async (changes) => {
        savedIds.push(...changes.upserts.map((saved) => saved.id));
      },
      cancelled: never,
    });

    expect(result.calls).toBe(12);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect([...savedIds].sort()).toEqual(many.map((entry) => entry.id).sort());
  });

  it("grava em lote: poucas gravações, nenhum item perdido, e o contador acompanha", async () => {
    const { pdf } = fakePdf();
    const batches: number[] = [];
    const read: number[] = [];
    const tallied: number[] = [];

    await createMathPass(recognizer, "m", { concurrency: 3, saveBatch: 5, onItemRead: (page) => read.push(page) }).run({
      run,
      items: many,
      pdf,
      policy: "auto",
      save: async (changes) => {
        batches.push(changes.upserts.length);
      },
      cancelled: never,
      tally: async (calls) => {
        tallied.push(calls);
      },
    });

    expect(batches.reduce((sum, size) => sum + size, 0)).toBe(12);
    expect(batches.length).toBeLessThan(12);
    expect(read).toHaveLength(12);
    expect(tallied.at(-1)).toBe(12);
  });
});
