import { describe, expect, it } from "vitest";
import { recognizeItem } from "@modules/scan/application/math-recognition";
import { BlankRegionError, type OpenedPdf } from "@modules/scan/application/pdf-document";
import type { MathRecognitionProvider } from "@/shared/ports/math-recognition";

/**
 * Solucionario do Larson: o perfil estica a caixa de continuação por uma margem em branco. O pedaço em branco SEM texto da
 * camada por baixo é vazio de verdade e não derruba o item; o pedaço em branco COM texto por baixo segue sendo erro.
 */
const recognizer = {
  id: "fake",
  recognize: async () => ({ latex: "linha lida", confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 1, recognizedAt: "" }),
} as unknown as MathRecognitionProvider;

// Uma linha no topo, mas na coluna ao lado (fora da caixa), e outra embaixo, dentro dela: o vão grande no meio é onde o corte cai.
const lines = [
  { y0: 0.1, y1: 0.12, x0: 0.6, x1: 0.9, text: "coluna ao lado" },
  { y0: 0.7, y1: 0.72, x0: 0.1, x1: 0.4, text: "dentro da caixa" },
];
const region = { pageNumber: 5, box: { x: 0.05, y: 0.08, width: 0.5, height: 0.7 }, role: "PRIMARY" };

describe("pedaço em branco no reconhecimento", () => {
  it("o pedaço em branco sem texto da camada é pulado, e o resto do item é lido", async () => {
    const pdf = {
      renderRegion: async (_p: number, box: { y: number; height: number }) => {
        if (box.y < 0.3) throw new BlankRegionError(5, box as never);
        return new Uint8Array([1]);
      },
    } as unknown as OpenedPdf;
    const result = await recognizeItem(recognizer, pdf, { regions: [region] } as never, () => new Date(0), [], async () => lines);
    expect(result.latex).toContain("linha lida");
  });

  it("o pedaço em branco COM texto da camada continua sendo erro de renderização", async () => {
    const pdf = {
      renderRegion: async (_p: number, box: unknown) => {
        throw new BlankRegionError(5, box as never);
      },
    } as unknown as OpenedPdf;
    await expect(recognizeItem(recognizer, pdf, { regions: [region] } as never, () => new Date(0), [], async () => lines)).rejects.toBeInstanceOf(BlankRegionError);
  });

  it("a região toda em branco e sem texto também falha: o item não sai como lido", async () => {
    const pdf = {
      renderRegion: async (_p: number, box: unknown) => {
        throw new BlankRegionError(5, box as never);
      },
    } as unknown as OpenedPdf;
    await expect(recognizeItem(recognizer, pdf, { regions: [region] } as never, () => new Date(0), [], async () => [])).rejects.toBeInstanceOf(BlankRegionError);
  });
});
