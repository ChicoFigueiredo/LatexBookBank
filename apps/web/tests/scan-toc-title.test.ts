import { describe, expect, it } from "vitest";

import { readTableOfContents } from "@modules/scan/domain/toc";
import type { PageModel, TextLine } from "@modules/scan/domain/page";

const lineOf = (text: string, y0: number, size: number): TextLine =>
  ({ id: `l${y0}`, pageNumber: 5, text, spans: [], size, fontName: "Times-Roman", bold: false, italic: false, mathRatio: 0, x0: 50, x1: 200, y0, y1: y0 + 10 }) as TextLine;

describe("o sumário", () => {
  it("uma linha \"índice\" pequena numa saída de computador não abre sumário, e a página de dados não some", () => {
    const lines = [lineOf("índice", 10, 8), ...Array.from({ length: 10 }, (_, i) => lineOf(`produção ${100 + i} ${i + 1}`, 30 + i * 12, 8))];
    const page = { pageNumber: 5, width: 600, height: 800, lines, graphics: [], scanned: false } as PageModel;
    expect(readTableOfContents([page]).pages.has(5)).toBe(false);
  });

  it("o título \"Índice\" de corpo de título, com entradas, ainda abre o sumário", () => {
    const entries = Array.from({ length: 6 }, (_, i) => lineOf(`Capítulo ${i + 1} .......... ${10 * (i + 1)}`, 60 + i * 14, 11));
    const page = { pageNumber: 5, width: 600, height: 800, lines: [lineOf("Índice", 20, 18), ...entries], graphics: [], scanned: false } as PageModel;
    expect(readTableOfContents([page]).pages.has(5)).toBe(true);
  });
});
