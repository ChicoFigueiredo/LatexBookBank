import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type Graphic, type PageModel, type RawPage, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { renderBand } from "@modules/scan/domain/profiles/algebra-layout";
import { bandCellReader, findTables, tabularOf } from "@modules/scan/domain/profiles/digital-tables";

/**
 * A tabela desenhada vira `tabular` no lugar dela, e a palavra partida no fim da linha ("tan-" / "gente") não vira o nome
 * de uma função. As páginas são recortes **reais** (Stewart vol. 1 p. 106 e vol. 2 pp. 43 e 64; Larson tomo I pp. 26 e 72).
 */

const stewart = captureProfile("book-stewart-calculo-v1")!;
const larson = captureProfile("book-larson-calculo-v1")!;

const raw = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/tabelas-calculo.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (book: string, profile: typeof stewart): PageModel[] => raw[book]!.map((page) => buildLinesWith(profile.decodeSpanText)(page));
const stewart1 = pagesOf("stewart1", stewart);
const stewart2 = pagesOf("stewart2", stewart);
const larson1 = pagesOf("larson1", larson);

const item = (items: readonly DraftItem[], key: string): DraftItem => items.find((i) => i.key === key)!;
const tabulars = (latex: string | null): number => (latex?.match(/\\begin\{tabular\}/g) ?? []).length;

describe("a tabela do exercício do Stewart", () => {
  const items = stewart.buildItems!(stewart1);
  const q1 = item(items, "QUESTION:2.1:1");
  const q2 = item(items, "QUESTION:2.1:2");

  it("o tanque (exercício 1) leva a tabela em tabular, no lugar em que a página a imprime", () => {
    expect(tabulars(q1.latex)).toBe(1);
    expect(q1.latex).toContain("$694$ & $444$ & $250$ & $111$ & $28$ & $0$");
    // Sem os números colados como milhar: era "5\,10\,15\,20\,25\,30".
    expect(q1.latex).not.toMatch(/\d\\,\d/);
    // Entre o "após t minutos." e o "(a) Se P é o ponto".
    const at = q1.latex!.indexOf("\\begin{tabular}");
    expect(q1.latex!.slice(0, at)).toContain("minutos.");
    expect(q1.latex!.slice(at)).toContain("(a)");
    expect(q1.needsMath).toBe(false);
  });

  it("os batimentos (exercício 2) trazem a tabela entre as duas colunas do texto, e o rótulo de duas linhas numa célula só", () => {
    expect(tabulars(q2.latex)).toBe(1);
    expect(q2.latex).toContain("Batimentos cardíacos & $2.530$ & $2.661$ & $2.806$ & $2.948$ & $3.080$");
    const at = q2.latex!.indexOf("\\begin{tabular}");
    // O item atravessa a coluna: o que é da coluna da esquerda vem antes da tabela, e o da direita, depois.
    expect(q2.latex!.slice(0, at)).toContain("batimentos cardíacos por minuto.");
    expect(q2.latex!.slice(at)).toContain("O monitor estima esse valor");
    expect(q2.latex!.indexOf("Um monitor é usado")).toBeLessThan(q2.latex!.indexOf("O monitor estima"));
  });

  it("a tabela não vira também figura", () => {
    expect(items.filter((i) => i.kind === "FIGURE" && i.pageNumber === 106 && i.regions[0]!.box.y * 793.7 > 470 && i.regions[0]!.box.y * 793.7 < 560)).toHaveLength(0);
  });
});

describe("a palavra partida no fim da linha não vira função", () => {
  const items = stewart.buildItems!(stewart1);
  const q1 = item(items, "QUESTION:2.1:1");
  const q2 = item(items, "QUESTION:2.1:2");

  it('"tan-" / "gente" é "tangente"', () => {
    expect(q1.latex).toContain("inclinação da tangente em");
    expect(q1.latex).not.toContain("\\operatorname{tan}");
  });

  it('"cardía-" / "cos" é "cardíacos"', () => {
    expect(q2.latex).toContain("taxa de batimentos cardíacos após");
    expect(q2.latex).not.toContain("\\operatorname{cos}");
  });

  it("a função de verdade, no meio da linha, continua sendo função", () => {
    const rendered = stewart.buildItems!(stewart1).filter((i) => i.latex?.includes("\\operatorname{"));
    expect(rendered.length).toBeGreaterThan(0);
  });
});

describe("a tabela da teoria do Stewart", () => {
  const items = stewart.buildItems!(stewart2);

  it("vira um item de corpo próprio, com chave TABLE: que não desloca a numeração dos parágrafos", () => {
    const tables = items.filter((i) => i.key.startsWith("TABLE:"));
    expect(tables.length).toBeGreaterThanOrEqual(2);
    expect(tables.every((t) => t.kind === "CONTENT" && t.metadata["digitalTable"] === 1)).toBe(true);
    // A tabela de campos de direções (p. 43): x, y e y' em três linhas.
    const p43 = tables.find((t) => t.pageNumber === 43)!;
    expect(p43.latex).toContain("$x$ &");
    expect(p43.latex).toContain("$y$ &");
    expect(tabulars(p43.latex)).toBe(1);
    // Os parágrafos continuam com a numeração de antes.
    const contents = items.filter((i) => i.key.startsWith("CONTENT:")).map((i) => i.key);
    expect(contents).toContain("CONTENT:43:7");
  });

  it("os números da tabela não aparecem de novo nos parágrafos", () => {
    const text = items.filter((i) => i.key.startsWith("CONTENT:") && i.pageNumber === 43).map((i) => i.latex ?? "").join("\n");
    expect(text).not.toMatch(/\d\\,\d\\,\d/);
  });
});

describe("a tabela do Larson", () => {
  it("acha as duas tabelas do PIB (p. 26) e não toma o gráfico com marcas de eixo (p. 72) por tabela", () => {
    const page26 = larson1.find((p) => p.pageNumber === 26)!;
    const page72 = larson1.find((p) => p.pageNumber === 72)!;
    const find = (page: PageModel) => findTables({ graphics: page.graphics, pieces: page.pieces, spans: page.lines.flatMap((l) => l.spans), top: 40 });
    expect(find(page26)).toHaveLength(2);
    expect(find(page72)).toHaveLength(0);
    const first = find(page26)[0]!;
    const tabular = tabularOf(first, bandCellReader((band) => renderBand(band, page26.pieces ?? []), page26.pieces ?? []))!;
    expect(tabular.latex).toContain("Año & $1980$ & $1985$ & $1990$ & $1995$");
    expect(tabular.latex).toContain("$2.8$ & $4.2$ & $5.8$ & $7.4$");
  });

  it("o exercício que leva as tabelas não as repete como texto nem como figura", () => {
    const items = larson.buildItems!(larson1);
    const q = items.find((i) => i.kind === "QUESTION" && i.pageNumber === 26 && i.number === "67")!;
    // A tabela é lida e fica no enunciado (o item segue para a visão por causa da conta, e leva o texto da tabela).
    expect(q.text).toContain("Año 1980 1985 1990 1995 PIB 2,8 4,2 5,8 7,4".replace(/,/g, "."));
    expect(items.filter((i) => i.kind === "FIGURE" && i.parentKey === q.key).every((f) => f.metadata["figureKind"] !== undefined)).toBe(true);
  });
});

describe("findTables sobre uma página sintética", () => {
  const span = (text: string, x0: number, baseline: number): TextSpan => ({
    text,
    x0,
    x1: x0 + text.length * 4.5,
    baseline,
    size: 8,
    y0: baseline - 6.4,
    y1: baseline + 1.8,
    fontName: "Times-Roman",
    bold: false,
    italic: false,
    math: false,
  });
  const drawing = (x0: number, y0: number, x1: number, y1: number): Graphic => ({ kind: "drawing", x0, y0, x1, y1 });
  const frame = drawing(100, 100, 220, 140);
  const dividers = [drawing(130, 100, 130, 140), drawing(160, 100, 160, 140), drawing(190, 100, 190, 140)];
  const cells = [
    span("x", 110, 116),
    span("1", 140, 116),
    span("2", 170, 116),
    span("3", 200, 116),
    span("y", 110, 134),
    span("4", 140, 134),
    span("5", 170, 134),
    span("6", 200, 134),
  ];

  it("lê a grade pelos fios entre as colunas", () => {
    const [table] = findTables({ graphics: [frame], pieces: dividers, spans: cells, top: 40 });
    expect(table).toBeDefined();
    expect(table!.rows.map((row) => row.map((cell) => cell.map((s) => s.text).join("")))).toEqual([
      ["x", "1", "2", "3"],
      ["y", "4", "5", "6"],
    ]);
    expect(table!.ruled).toBe(true);
  });

  it("não é tabela o retângulo com uma linha só, nem o que tem as marcas curtas do eixo", () => {
    expect(findTables({ graphics: [frame], pieces: dividers, spans: cells.slice(0, 4), top: 40 })).toHaveLength(0);
    const ticks = [drawing(110, 120, 110, 124), drawing(140, 120, 140, 124), drawing(170, 120, 170, 124)];
    expect(findTables({ graphics: [frame], pieces: [...dividers, ...ticks], spans: cells, top: 40 })).toHaveLength(0);
  });

  it("sem fios, as colunas são os vãos que nenhuma linha atravessa", () => {
    const [table] = findTables({ graphics: [frame], pieces: [], spans: cells, top: 40 });
    expect(table?.rows.map((row) => row.map((cell) => cell.map((s) => s.text).join("")))).toEqual([
      ["x", "1", "2", "3"],
      ["y", "4", "5", "6"],
    ]);
    expect(table?.ruled).toBe(false);
  });

  it("a tabela cuja célula a geometria não explica fica sem leitura (a figura é a reserva)", () => {
    const [table] = findTables({ graphics: [frame], pieces: dividers, spans: cells, top: 40 });
    const unreadable = bandCellReader(() => ({ plain: "?", latex: null, onlyMath: false, failed: true, result: false }));
    expect(tabularOf(table!, unreadable)).toBeNull();
  });
});
