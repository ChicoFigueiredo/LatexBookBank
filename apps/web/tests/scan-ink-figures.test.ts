import { describe, expect, it } from "vitest";

import { inkFigureGraphics } from "@modules/scan/domain/ink-figures";
import type { PagePixels } from "@modules/scan/domain/page";

/** Uma página em branco de 600 x 800 pontos, a um pixel por ponto. */
const blank = (): PagePixels => ({ width: 600, height: 800, data: new Uint8ClampedArray(600 * 800 * 4).fill(255) });
const ink = (pixels: PagePixels, x: number, y: number) => {
  const i = (y * pixels.width + x) * 4;
  pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 0;
};
const rect = (pixels: PagePixels, x0: number, y0: number, x1: number, y1: number) => {
  for (let x = x0; x <= x1; x++) {
    ink(pixels, x, y0);
    ink(pixels, x, y1);
  }
  for (let y = y0; y <= y1; y++) {
    ink(pixels, x0, y);
    ink(pixels, x1, y);
  }
};
const glyph = (pixels: PagePixels, x: number, y: number) => {
  for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 5; dx++) ink(pixels, x + dx, y + dy);
};
const page = { width: 600, height: 800 };

describe("a figura do livro escaneado, achada pela tinta", () => {
  it("uma malha com rótulos pequenos dentro vira uma figura só", () => {
    const pixels = blank();
    rect(pixels, 200, 300, 330, 380);
    for (let y = 300; y <= 380; y++) ink(pixels, 265, y);
    for (let x = 200; x <= 330; x++) ink(pixels, x, 340);
    glyph(pixels, 215, 335);
    glyph(pixels, 305, 335);
    const figures = inkFigureGraphics(pixels, page);
    expect(figures).toHaveLength(1);
    expect(figures[0]!.kind).toBe("drawing");
    expect(figures[0]!.x0).toBeCloseTo(200, -1);
    expect(figures[0]!.x1).toBeGreaterThan(325);
    expect(figures[0]!.y0).toBeCloseTo(300, -1);
  });

  it("letras soltas e traço fino de fração não são figura", () => {
    const pixels = blank();
    for (let n = 0; n < 40; n++) glyph(pixels, 60 + n * 10, 100);
    for (let x = 100; x < 400; x++) ink(pixels, x, 500);
    expect(inkFigureGraphics(pixels, page)).toEqual([]);
  });

  it("o que encosta na borda (sombra da lombada) não é figura", () => {
    const pixels = blank();
    rect(pixels, 0, 100, 60, 300);
    expect(inkFigureGraphics(pixels, page)).toEqual([]);
  });

  it('o quadro "Definição" (moldura, fio sob o título e letras) não é figura', () => {
    const pixels = blank();
    rect(pixels, 100, 200, 500, 300);
    for (let x = 100; x <= 500; x++) ink(pixels, x, 220);
    for (let n = 0; n < 12; n++) glyph(pixels, 110 + n * 18, 205);
    for (let row = 0; row < 3; row++) for (let n = 0; n < 20; n++) glyph(pixels, 110 + n * 18, 230 + row * 14);
    expect(inkFigureGraphics(pixels, page)).toEqual([]);
  });

  it("moldura cheia de letras é um quadro de texto, e não figura", () => {
    const pixels = blank();
    rect(pixels, 100, 200, 500, 300);
    for (let row = 0; row < 5; row++) for (let n = 0; n < 20; n++) glyph(pixels, 110 + n * 18, 210 + row * 14);
    expect(inkFigureGraphics(pixels, page)).toEqual([]);
  });
});
