import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { figureLatex } from "@modules/scan/domain/approval-latex";
import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { figureDraft, figureSpots, placeFigures } from "@modules/scan/domain/profiles/digital-figures";
import { readLarsonPage } from "@modules/scan/domain/profiles/larson-layout";

/**
 * As figuras do Stewart e do Larson (ADR 0005): gráficos, diagramas e tabelas desenhadas saem como `FIGURE`, ligadas
 * ao exercício, ao exemplo ou à seção a que pertencem. As páginas são recortes **reais** das fixtures dos dois
 * livros, lidos pelo mesmo leitor do pdf.js.
 */

const stewart = captureProfile("book-stewart-calculo-v1")!;
const larson = captureProfile("book-larson-calculo-v1")!;

const load = (file: string, profile: typeof stewart): Record<string, PageModel[]> => {
  const raw = JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${file}.json`), "utf8")) as Record<string, RawPage[]>;
  return Object.fromEntries(Object.entries(raw).map(([name, pages]) => [name, pages.map((page) => buildLinesWith(profile.decodeSpanText)(page))]));
};
const stewartPages = load("stewart-calculo", stewart);
const larsonPages = load("larson-calculo", larson);

const figuresOf = (items: readonly DraftItem[]) => items.filter((item) => item.kind === "FIGURE");
const pageHeight = (pages: readonly PageModel[], pageNumber: number) => pages.find((page) => page.pageNumber === pageNumber)!.height;

describe("as figuras do Stewart", () => {
  const exercises = stewart.buildItems!(stewartPages["exercicios"]!);
  const section = stewart.buildItems!(stewartPages["secao"]!);

  it("o perfil declara a figura e deixa a questão e a seção contê-la", () => {
    expect(stewart.kinds).toContain("FIGURE");
    expect(stewart.canContain("QUESTION", "FIGURE")).toBe(true);
    expect(stewart.canContain("SECTION", "FIGURE")).toBe(true);
    expect(stewart.canContain("SUBSECTION", "FIGURE")).toBe(true);
  });

  it("cada gráfico do exercício vai à questão do número que está ao lado dele ou acima dele", () => {
    const parents = Object.fromEntries(figuresOf(exercises).filter((f) => f.pageNumber === 46).map((f) => [f.key, f.parentKey]));
    // 7–10 são quatro gráficos em grade, com o número à esquerda de cada um; 3, 4, 11 e 12 vêm abaixo do enunciado.
    expect(Object.values(parents).sort()).toEqual(
      ["QUESTION:1.1:10", "QUESTION:1.1:11", "QUESTION:1.1:12", "QUESTION:1.1:3", "QUESTION:1.1:4", "QUESTION:1.1:7", "QUESTION:1.1:8", "QUESTION:1.1:9"],
    );
    for (const figure of figuresOf(exercises)) expect(exercises.some((item) => item.key === figure.parentKey)).toBe(true);
  });

  it("o gráfico que começa a página seguinte continua do último exercício da coluna", () => {
    const top = figuresOf(exercises).find((f) => f.pageNumber === 47 && f.regions[0]!.box.y < 0.25)!;
    expect(top.parentKey).toBe("QUESTION:1.1:14");
  });

  it("a figura leva o rótulo de eixo no recorte, em ILLUSTRATION, e não é o banner da seção", () => {
    const plot = figuresOf(exercises).find((f) => f.parentKey === "QUESTION:1.1:11")!;
    const [region] = plot.regions;
    expect(region!.role).toBe("ILLUSTRATION");
    // O gráfico do peso por idade tem "peso (kg)" à esquerda e "idade (anos)" embaixo, fora do traçado.
    const height = pageHeight(stewartPages["exercicios"]!, 46);
    expect(region!.box.y * height).toBeLessThan(332);
    expect((region!.box.y + region!.box.height) * height).toBeGreaterThan(428);
    expect(plot.metadata["figureKind"]).toBe("vector");
    // O banner "1.1 Exercícios" (14 pt) tem texto de corpo dentro: não é figura.
    expect(figuresOf(exercises).some((f) => f.pageNumber === 46 && f.regions[0]!.box.y * height < 90)).toBe(false);
  });

  it("a legenda impressa vira rótulo e título, e a moldura de teoria não é figura", () => {
    const first = figuresOf(section).find((f) => f.originalLabel === "Figura 1")!;
    expect(first.title).toBe("Translações do gráfico de f");
    expect(figuresOf(section).find((f) => f.originalLabel === "Figura 2")!.title).toMatch(/Expansões e reflexões/);
    const height = pageHeight(stewartPages["secao"]!, 62);
    // O quadro "Reflexões e Expansões Horizontais e Verticais" (p. 62, y 308–425) e o das translações (p. 61) são texto.
    expect(figuresOf(section).filter((f) => f.pageNumber === 62).every((f) => f.regions[0]!.box.y * height < 280 || f.regions[0]!.box.y * height > 425)).toBe(true);
    expect(figuresOf(section).filter((f) => f.pageNumber === 61).every((f) => f.regions[0]!.box.y * pageHeight(stewartPages["secao"]!, 61) < 300)).toBe(true);
  });

  it("a tabela desenhada do exercício sai em tabular (e não como figura nem como números colados)", () => {
    // As tabelas dos exercícios 27 e 28 (p. 61) são grades de 8,2 pt: antes de existirem, sumiam do enunciado.
    expect(figuresOf(section).filter((f) => f.pageNumber === 61)).toHaveLength(0);
    const tables = section.filter((item) => item.pageNumber === 61 && item.key.startsWith("TABLE:"));
    expect(tables).toHaveLength(2);
    expect(tables.every((item) => item.kind === "CONTENT" && item.latex?.includes("\\begin{tabular}"))).toBe(true);
  });

  it("a teoria põe a figura na ordem da página, depois do trecho acima dela", () => {
    const order = section.map((item) => item.key);
    const one = section.find((item) => item.originalLabel === "Figura 1")!;
    expect(order.indexOf(one.key)).toBeGreaterThan(0);
    // O LaTeX ganha o `figure` com a legenda, e a largura é a fração do corpo.
    const latex = figureLatex({ ...one, metadata: { ...one.metadata, figureLatexName: "figura-1-ab12cd34.pdf" } } as never);
    expect(latex).toMatch(/\\includegraphics\[width=0\.\d\d\\textwidth\]\{figura-1-ab12cd34\.pdf\}/);
    expect(latex).toContain("\\caption{Translações do gráfico de f}");
  });

  it("as chaves e a ordem dos itens que já existiam não mudam", () => {
    const withoutFigures = exercises.filter((item) => item.kind !== "FIGURE").map((item) => item.key);
    expect(new Set(withoutFigures).size).toBe(withoutFigures.length);
    expect(withoutFigures).toContain("QUESTION:1.1:7");
  });
});

describe("as figuras do Larson", () => {
  const exercises = larson.buildItems!(larsonPages["tomo1_exercicios"]!);

  it("o perfil declara a figura e deixa a questão e o exemplo contê-la", () => {
    expect(larson.kinds).toContain("FIGURE");
    expect(larson.canContain("QUESTION", "FIGURE")).toBe(true);
    expect(larson.canContain("EXAMPLE", "FIGURE")).toBe(true);
    expect(larson.canContain("SECTION", "FIGURE")).toBe(true);
  });

  it("os gráficos de 1 a 6 e de 27 a 30 vão à questão de cada faixa", () => {
    const p96 = figuresOf(exercises).filter((f) => f.pageNumber === 96).map((f) => f.parentKey);
    expect(p96.sort()).toEqual(
      ["QUESTION:1.4:1", "QUESTION:1.4:2", "QUESTION:1.4:27", "QUESTION:1.4:28", "QUESTION:1.4:29", "QUESTION:1.4:3", "QUESTION:1.4:30", "QUESTION:1.4:4", "QUESTION:1.4:5", "QUESTION:1.4:6"],
    );
    const p280 = figuresOf(exercises).filter((f) => f.pageNumber === 280).map((f) => f.parentKey);
    expect(p280).toHaveLength(6);
  });

  it("a chave da função por partes, desenhada com as linhas dela em corpo de prosa, não é figura", () => {
    // p. 97: as chaves dos itens 63, 64, 66, 76 e 83 têm 30×35 pt e texto de 9 pt por dentro.
    expect(figuresOf(exercises).filter((f) => f.pageNumber === 97)).toEqual([]);
  });

  it("o gráfico dentro da caixa \"¿CÓMO LO VE?\" sai dos traços soltos, e a lupa do título não", () => {
    const read = readLarsonPage(larsonPages["tomo1_cajas"]!.find((page) => page.pageNumber === 132)!);
    // Item 79 (caixa bege) e os gráficos 75 e 76 (caixa de "Desarrollo de conceptos"): três figuras, e nenhuma é a moldura.
    expect(read.plots).toHaveLength(3);
    for (const plot of read.plots) expect(plot.rect.x1 - plot.rect.x0).toBeLessThan(200);
    expect(read.plots.every((plot) => plot.rect.x1 - plot.rect.x0 >= 44)).toBe(true);
  });

  it("o ícone e a moldura de texto não viram figura", () => {
    const read = readLarsonPage(larsonPages["tomo1_cajas"]!.find((page) => page.pageNumber === 131)!);
    for (const plot of read.plots) expect(plot.rect.y1 - plot.rect.y0).toBeGreaterThanOrEqual(40);
  });
});

describe("o item de figura e o lugar dele", () => {
  const draftAt = (key: string, kind: DraftItem["kind"], y: number, parentKey: string | null = "S"): DraftItem => ({
    key,
    parentKey,
    kind,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 1,
    printedPage: null,
    regions: [{ pageNumber: 1, box: { x: 0, y: y / 800, width: 0.5, height: 0.05 }, role: "PRIMARY" }],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: {},
    evidence: [],
    metadata: {},
    lines: [],
  });

  it("a figura entra depois do último trecho que começa acima dela, e antes do que vem abaixo", () => {
    const figure = draftAt("F", "FIGURE", 300);
    const out = placeFigures(
      [draftAt("A", "CONTENT", 100), draftAt("B", "CONTENT", 250), draftAt("C", "CONTENT", 400)],
      [{ draft: figure, rect: { x0: 0, y0: 300, x1: 100, y1: 380 }, page: { width: 600, height: 800 } }],
    );
    expect(out.map((item) => item.key)).toEqual(["A", "B", "F", "C"]);
  });

  it("sem trecho acima, a figura vai antes do primeiro da página", () => {
    const out = placeFigures(
      [draftAt("A", "CONTENT", 200)],
      [{ draft: draftAt("F", "FIGURE", 50), rect: { x0: 0, y0: 50, x1: 100, y1: 120 }, page: { width: 600, height: 800 } }],
    );
    expect(out.map((item) => item.key)).toEqual(["F", "A"]);
  });

  it("o item guarda o tipo da figura, a largura em fração do corpo e a legenda", () => {
    const item = figureDraft({
      key: "FIGURE:p1:10:10",
      parentKey: "Q",
      pageNumber: 1,
      page: { width: 600, height: 800 },
      spot: { rect: { x0: 100, y0: 100, x1: 250, y1: 200 }, crop: { x0: 95, y0: 95, x1: 255, y1: 210 }, kind: "mixed" },
      bodyWidth: 500,
      caption: { label: "Figura 2", text: "Um gráfico", rect: { x0: 0, y0: 0, x1: 1, y1: 1 } },
      evidence: "teste",
    });
    expect(item.kind).toBe("FIGURE");
    expect(item.metadata).toMatchObject({ figureKind: "mixed" });
    expect(item.metadata["widthFraction"]).toBeCloseTo(0.33, 2);
    expect(item.originalLabel).toBe("Figura 2");
    expect(item.title).toBe("Um gráfico");
  });

  it("dois desenhos sobrepostos viram uma figura só, e o que tem prosa dentro e nada solto não vira nenhuma", () => {
    const graphic = (x0: number, y0: number, x1: number, y1: number, kind: "drawing" | "image") => ({ x0, y0, x1, y1, kind });
    const span = (text: string, size: number, x: number, y: number) => ({ text, size, x0: x, x1: x + 20, y0: y - size, y1: y, baseline: y, fontName: "Times-Roman", endsLine: false });
    const common = { minWidth: 40, minHeight: 40, maxWidth: 500, maxHeight: 500, labelReach: { x: 8, top: 8, bottom: 8 } };
    const doubled = figureSpots({ ...common, graphics: [graphic(100, 100, 200, 200, "image"), graphic(102, 102, 198, 198, "drawing")], spans: [] });
    expect(doubled).toHaveLength(1);
    const framed = figureSpots({ ...common, graphics: [graphic(100, 100, 200, 200, "drawing")], spans: [span("O enunciado da questão", 10, 110, 150)] as never });
    expect(framed).toEqual([]);
    const labelled = figureSpots({ ...common, graphics: [graphic(100, 100, 200, 200, "drawing")], spans: [span("x", 8, 196, 150)] as never });
    expect(labelled[0]!.crop.x1).toBeGreaterThan(200);
  });
});
