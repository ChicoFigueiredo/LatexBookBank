import { describe, expect, it } from "vitest";
import { recognizeItem, visionDpiOf, visionPromptOf } from "@modules/scan/application/math-recognition";
import { BlankRegionError, type OpenedPdf } from "@modules/scan/application/pdf-document";
import type { MathRecognitionProvider, MathRecognitionRequest } from "@/shared/ports/math-recognition";

/**
 * O item da Aritmética de Baldor vai à visão inteiro, com o prompt de item ("só o item k, com o
 * número e o R."): sem pedaços (um pedaço sem o número faria o modelo inventá-lo) e sem trocar a
 * leitura pela camada de OCR, que estraga justamente a fração.
 */
describe("prompt de visão pedido pelo perfil", () => {
  it("o nome em metadata.visionPrompt vira o prompt do item, com o número", () => {
    const prompt = visionPromptOf({ metadata: { visionPrompt: "aritmetica-item" }, number: "14" });
    expect(prompt).toContain('"14."');
    expect(visionPromptOf({ metadata: {}, number: "14" })).toBeUndefined();
    expect(visionPromptOf({ metadata: { visionPrompt: "não-existe" }, number: "1" })).toBeUndefined();
  });

  it("com prompt, uma chamada por região, o recorte inteiro e a leitura crua", async () => {
    const seen: MathRecognitionRequest[] = [];
    const boxes: unknown[] = [];
    const recognizer = {
      id: "fake",
      recognize: async (request: MathRecognitionRequest) => {
        seen.push(request);
        return { latex: "  14. Compro los $\\frac{3}{8}$ R. $800  ", confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 5, recognizedAt: "" };
      },
    } as unknown as MathRecognitionProvider;
    const pdf = {
      renderRegion: async (_page: number, box: unknown) => {
        boxes.push(box);
        return new Uint8Array([1, 2, 3]);
      },
    } as unknown as OpenedPdf;
    const box = { x: 0.1, y: 0.2, width: 0.7, height: 0.3 };

    const result = await recognizeItem(
      recognizer,
      pdf,
      { regions: [{ pageNumber: 300, box, role: "PRIMARY" }] } as never,
      () => new Date("2026-11-25T00:00:00Z"),
      [],
      async () => {
        throw new Error("o caminho do item inteiro não lê as linhas da página");
      },
      "PROMPT DE ITEM",
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.prompt).toBe("PROMPT DE ITEM");
    expect(boxes).toEqual([box]);
    expect(result.latex).toBe("14. Compro los $\\frac{3}{8}$ R. $800");
  });

  it("a resolução da visão é a que o perfil declarou; sem declarar, 200 dpi como sempre", async () => {
    expect(visionDpiOf({ metadata: {} })).toBe(200);
    expect(visionDpiOf({ metadata: { visionDpi: 600 } })).toBe(600);
    // Valor fora do que faz sentido é erro do perfil: vale a resolução de sempre.
    expect(visionDpiOf({ metadata: { visionDpi: 0 } })).toBe(200);
    expect(visionDpiOf({ metadata: { visionDpi: 99999 } })).toBe(200);
    expect(visionDpiOf({ metadata: { visionDpi: "600" } })).toBe(200);

    const dpis: number[] = [];
    const recognizer = {
      id: "fake",
      recognize: async () => ({ latex: "1. a", confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 5, recognizedAt: "" }),
    } as unknown as MathRecognitionProvider;
    const pdf = {
      renderRegion: async (_page: number, _box: unknown, dpi: number) => {
        dpis.push(dpi);
        return new Uint8Array([1]);
      },
    } as unknown as OpenedPdf;
    const item = { regions: [{ pageNumber: 5, box: { x: 0, y: 0, width: 1, height: 0.2 }, role: "PRIMARY" }] } as never;
    const lines = async () => [];
    await recognizeItem(recognizer, pdf, item, undefined, [], lines, "P");
    await recognizeItem(recognizer, pdf, item, undefined, [], lines, "P", 600);
    expect(dpis).toEqual([200, 600]);
  });

  it("com prompt, a continuação em branco não derruba o item; todas em branco, sim", async () => {
    const recognizer = {
      id: "fake",
      recognize: async () => ({ latex: "1. a", confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 5, recognizedAt: "" }),
    } as unknown as MathRecognitionProvider;
    const box = { x: 0, y: 0, width: 1, height: 0.2 };
    const pdfWith = (blankPages: number[]) =>
      ({
        renderRegion: async (page: number) => {
          if (blankPages.includes(page)) throw new BlankRegionError(page, box);
          return new Uint8Array([1]);
        },
      }) as unknown as OpenedPdf;
    const item = {
      regions: [
        { pageNumber: 5, box, role: "PRIMARY" },
        { pageNumber: 6, box, role: "CONTINUATION" },
      ],
    } as never;
    const lines = async () => [];
    const read = await recognizeItem(recognizer, pdfWith([6]), item, undefined, [], lines, "P");
    expect(read.latex).toBe("1. a");
    await expect(recognizeItem(recognizer, pdfWith([5, 6]), item, undefined, [], lines, "P")).rejects.toBeInstanceOf(BlankRegionError);
  });
});
