import { describe, expect, it } from "vitest";

import type { Graphic, PageModel, TextLine, TextSpan } from "@modules/scan/domain/page";
import { bookLarsonSolucionarioV1 } from "@modules/scan/domain/profiles/book-larson-solucionario-v1";
import { letterRows, resolutionFigures } from "@modules/scan/domain/profiles/larson-solucionario-figures";
import { UNREADABLE_SYMBOL } from "@modules/scan/domain/symbol-fonts";

/**
 * As figuras das resoluções do Solucionario do Larson: o gráfico, a resolução a que ele pertence (pela
 * posição na página) e a parte "(a)", "(b)" em que ele está. Uma página em miniatura, com a geometria do
 * livro (duas colunas, número em negrito na margem, `Symbol` que perde o "=").
 */

const TIMES = "TimesNewRomanPSMT";
const BOLD = "TimesNewRomanPS-BoldMT";

function span(text: string, x0: number, baseline: number, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 9;
  return {
    text,
    x0,
    x1: x0 + text.length * size * 0.5,
    baseline,
    size,
    y0: baseline - size * 0.8,
    y1: baseline + size * 0.22,
    fontName: TIMES,
    bold: false,
    italic: false,
    math: false,
    ...over,
  };
}

let counter = 0;
function line(pageNumber: number, spans: readonly TextSpan[]): TextLine {
  const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
  counter++;
  return {
    id: `p${pageNumber}-l${counter}`,
    pageNumber,
    text: sorted.map((s) => s.text).join(" "),
    spans: sorted,
    size: sorted[0]!.size,
    fontName: sorted[0]!.fontName,
    bold: sorted.every((s) => s.bold),
    italic: false,
    mathRatio: 0,
    x0: Math.min(...spans.map((s) => s.x0)),
    y0: Math.min(...spans.map((s) => s.y0)),
    x1: Math.max(...spans.map((s) => s.x1)),
    y1: Math.max(...spans.map((s) => s.y1)),
  };
}

const L = 77;
const prose = (n: number, content: string, x: number, baseline: number) => line(n, [span(content, x, baseline)]);
const head = (n: number, content: string, baseline: number) => line(n, [span(content, 66, baseline, { bold: true, fontName: BOLD, size: 13 })]);
const num = (n: number, label: string, x: number, baseline: number) => line(n, [span(label, x, baseline, { bold: true, fontName: BOLD })]);
const drawing = (x0: number, y0: number, x1: number, y1: number): Graphic => ({ kind: "drawing", x0, y0, x1, y1 });
/** O rótulo miúdo de um eixo: corpo 6, como no livro. */
const tick = (n: number, content: string, x: number, baseline: number) => line(n, [span(content, x, baseline, { size: 6 })]);

function page(pageNumber: number, lines: readonly TextLine[], graphics: readonly Graphic[] = []): PageModel {
  return { pageNumber, width: 612, height: 792, lines, graphics, pieces: graphics, scanned: false };
}

const furniture = (n: number) => [
  line(n, [span("Section 1.1 A Preview of Calculus 50", 300, 44)]),
  line(n, [span("https://www.jamarana.com", 253, 770)]),
];

const p1 = page(
  51,
  [
    ...furniture(51),
    head(51, "Section 1.1 A Preview of Calculus", 80),
    // 6. Duas partes; o gráfico está embaixo do "(a)".
    num(51, "6.", L, 120),
    prose(51, "Calculus required: slope is 2.", 100, 120),
    prose(51, "(a)", 100, 150),
    tick(51, "2", 130, 200),
    line(51, [span("( , 0)", 150, 175, { size: 12 })]),
    prose(51, "(b) The slope is 0.25.", 100, 340),
    // Uma equação "x = 4" no começo da linha NÃO é a parte "(x)": a `Symbol` perde o "=".
    line(51, [span(`x ${UNREADABLE_SYMBOL} 4`, 100, 360)]),
    // 7. Uma parte só, sem letra; o gráfico fica abaixo do enunciado.
    num(51, "7.", L, 420),
    prose(51, "The line is vertical.", 100, 420),
    // 8. Sem gráfico.
    num(51, "8.", L, 560),
    prose(51, "Answers will vary.", 100, 560),
  ],
  [
    // O gráfico do 6(a): 79×79 pt.
    drawing(104, 160, 183, 239),
    // A barra de uma fração e um parêntese desenhado: pequenos demais para ser gráfico.
    drawing(120, 330, 150, 331),
    drawing(100, 350, 106, 366),
    // O gráfico do 7.
    drawing(104, 440, 183, 519),
    // A tabela de valores: uma grade com texto de corpo da prosa dentro, que não é gráfico.
  ],
);

describe("as figuras das resoluções do Solucionario do Larson", () => {
  const items = bookLarsonSolucionarioV1.buildItems!([p1]);
  const figures = resolutionFigures([p1], items);

  it("acha só os gráficos: a barra de fração e o parêntese desenhado não contam", () => {
    expect(figures).toHaveLength(2);
    expect(figures.map((figure) => figure.key)).toEqual(["FIGURE:p51:160:104", "FIGURE:p51:440:104"]);
  });

  it("liga cada gráfico à resolução que a faixa dele cobre", () => {
    expect(figures.map((figure) => figure.ownerKey)).toEqual(["RESOLUTION:1.1:6", "RESOLUTION:1.1:7"]);
    expect(figures.every((figure) => figure.how === "region")).toBe(true);
    expect(figures[0]!.draft.parentKey).toBe("RESOLUTION:1.1:6");
  });

  it("diz a parte em que o gráfico está: a última letra antes dele, e nenhuma quando não há", () => {
    expect(figures[0]!.letter).toBe("a");
    expect(figures[1]!.letter).toBeNull();
  });

  it('"x = 4" no começo da linha não é uma parte', () => {
    const six = items.find((item) => item.key === "RESOLUTION:1.1:6")!;
    expect(letterRows(six).map((row) => row.letter)).toEqual(["a", "b"]);
  });

  it("o rótulo de ponto \"( , 0)\" e o rótulo do eixo entram no recorte, e o item é um FIGURE no formato do scan", () => {
    const first = figures[0]!;
    expect(first.spot.crop.x1).toBeGreaterThan(first.spot.rect.x1 - 1);
    expect(first.draft.kind).toBe("FIGURE");
    expect(first.draft.regions[0]!.role).toBe("ILLUSTRATION");
    expect(first.draft.metadata["figureKind"]).toBe("vector");
    expect(Number(first.draft.metadata["widthFraction"])).toBeGreaterThan(0.15);
  });

  it("não muda os itens da varredura: o perfil continua sem emitir FIGURE", () => {
    expect(items.every((item) => item.kind === "RESOLUTION")).toBe(true);
  });

  it("o gráfico que nenhuma faixa cobre sai sem dono", () => {
    const alone = page(60, [...furniture(60), head(60, "Section 1.1 A Preview of Calculus", 80)], [drawing(300, 300, 380, 380)]);
    const found = resolutionFigures([alone], bookLarsonSolucionarioV1.buildItems!([alone]));
    expect(found).toHaveLength(1);
    expect(found[0]!.ownerKey).toBeNull();
    expect(found[0]!.how).toBeNull();
  });

  it("o gráfico que passa da faixa por poucos pontos é da resolução mais próxima", () => {
    const near = page(
      70,
      [...furniture(70), head(70, "Section 1.1 A Preview of Calculus", 80), num(70, "1.", L, 120), prose(70, "See the graph.", 100, 120)],
      // A faixa da resolução acaba no texto; o gráfico começa logo abaixo, no vão de 20 pt.
      [drawing(104, 150, 183, 229)],
    );
    const found = resolutionFigures([near], bookLarsonSolucionarioV1.buildItems!([near]));
    expect(found).toHaveLength(1);
    expect(found[0]!.ownerKey).toBe("RESOLUTION:1.1:1");
  });
});
