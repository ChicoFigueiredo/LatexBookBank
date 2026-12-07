import { describe, expect, it } from "vitest";

import { groupBoxes, type Sheet } from "@modules/scan/domain/recapture/box-chain";
import { inkGridOf, joinSilentTiles, packRuns, planTiles, tileDpi, type InkGrid } from "@modules/scan/domain/recapture/box-tiling";
import { isComplete, tileKey, type GroupReading, type TilePlanned } from "@modules/scan/domain/recapture/group-reading";
import { holesOf, isCandidate, planGroup, recaptureItems, readItemsOf, RECAPTURE_REVIEW, unsafeLatex, type ExistingQuestion, type GroupInput } from "@modules/scan/domain/recapture/recapture-plan";
import { fixAtop, parseTileReading } from "@modules/scan/domain/recapture/tile-reading";

/**
 * A recaptura aditiva da Aritmética: o que se decide sem PDF e sem IA — ladrilhar a caixa, repartir a leitura da
 * visão pelo número do item, saber o que falta. O que vai ao banco está em `scan-recapture-sqlite.test.ts`.
 */

// ---------------------------------------------------------------------------------------------
// Ladrilhos
// ---------------------------------------------------------------------------------------------

/** Uma grade de tinta de `w` x `h` pontos (1 pixel = 1 ponto) com os retângulos dados escurecidos. */
function grid(w: number, h: number, inks: readonly [x0: number, y0: number, x1: number, y1: number][]): InkGrid {
  const ink = new Uint8Array(w * h);
  for (const [x0, y0, x1, y1] of inks) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) ink[y * w + x] = 1;
  return { width: w, height: h, ink };
}

describe("a caixa vira pedaços que a visão lê bem", () => {
  it("a grade de tinta lê o escuro como tinta e o amarelo do papel como fundo", () => {
    const rgba = new Uint8ClampedArray([0, 0, 0, 255, 255, 240, 120, 255, 230, 120, 120, 255, 0, 0, 0, 0]);
    expect(Array.from(inkGridOf(rgba, 4, 1).ink)).toEqual([1, 0, 0, 0]);
  });

  it("uma caixa de uma coluna só é lida em faixas na largura toda", () => {
    // 600 x 700 pt: linhas de texto de 12 pt a cada 20 pt, e um vão grande no meio.
    const rows: [number, number, number, number][] = [];
    for (let y = 10; y < 690; y += 20) rows.push([20, y, 580, y + 12]);
    const tiles = planTiles(grid(600, 700, rows), { widthPt: 600, heightPt: 700, tab: false });
    expect(tiles.length).toBeGreaterThanOrEqual(2);
    for (const tile of tiles) {
      expect(tile.role).toBe("body");
      expect(tile.x0).toBe(0);
      expect(tile.x1).toBe(1);
    }
    // As faixas se seguem de cima para baixo, sem se sobrepor além da margem.
    for (let i = 1; i < tiles.length; i++) expect(tiles[i]!.y0).toBeGreaterThanOrEqual(tiles[i - 1]!.y1 - 0.02);
  });

  it("colunas lado a lado viram um pedaço por coluna, e a instrução que as atravessa é lida inteira, à parte", () => {
    // Três colunas (x 20-160, 230-370, 440-580), a instrução de ponta a ponta no alto.
    const inks: [number, number, number, number][] = [[20, 10, 560, 22]];
    for (let y = 50; y < 280; y += 40) for (const x of [20, 230, 440]) inks.push([x, y, x + 140, y + 24]);
    const tiles = planTiles(grid(600, 300, inks), { widthPt: 600, heightPt: 300, tab: false });
    expect(tiles[0]).toMatchObject({ role: "header", x0: 0, x1: 1 });
    const body = tiles.slice(1);
    expect(body).toHaveLength(3);
    expect(body.map((tile) => tile.role)).toEqual(["body", "body", "body"]);
    // Cada coluna fica no seu lugar, na ordem da esquerda para a direita, e o pedaço não cobre a vizinha.
    expect(body[0]!.x0).toBeLessThan(0.1);
    expect(body[0]!.x1).toBeLessThan(0.45);
    expect(body[1]!.x0).toBeGreaterThan(0.3);
    expect(body[1]!.x1).toBeLessThan(0.7);
    expect(body[2]!.x0).toBeGreaterThan(0.55);
    // A instrução não entra no corpo.
    for (const tile of body) expect(tile.y0).toBeGreaterThan(tiles[0]!.y1 - 0.02);
  });

  it("a caixa sem tinta não tem pedaço, e a faixa da aba não é coluna", () => {
    expect(planTiles(grid(300, 100, []), { widthPt: 300, heightPt: 100, tab: false })).toEqual([]);
    // Só a aba (a faixa estreita da esquerda): nada para ler.
    expect(planTiles(grid(300, 100, [[2, 5, 9, 95]]), { widthPt: 300, heightPt: 100, tab: true })).toEqual([]);
  });

  it("a faixa mais alta que o limite corta no maior vão do fim dela, e não no meio de um item", () => {
    const runs = [
      { from: 0, to: 100 },
      { from: 110, to: 200 },
      { from: 260, to: 330 },
      { from: 340, to: 430 },
      { from: 440, to: 520 },
    ];
    const bands = packRuns(runs, 400);
    expect(bands.length).toBeGreaterThanOrEqual(2);
    // O vão de 60 entre as corridas 2 e 3 é o corte: nenhuma faixa passa de 400 e nenhuma corrida é partida.
    expect(bands[0]).toEqual({ from: 0, to: 200 });
    expect(bands.every((band) => band.to - band.from <= 400)).toBe(true);
    expect(bands.at(-1)!.to).toBe(520);
  });

  it("a coluna que só tem as respostas se junta ao item, na mesma faixa", () => {
    const tile = (x: number, width: number): TilePlanned => ({ role: "body", box: { x, y: 0.2, width, height: 0.1 }, dpi: 200 });
    const tiles = [tile(0.1, 0.2), tile(0.3, 0.1)];
    const texts = new Map([[tiles[0]!, "1. 8 y 9\n2. 36 y 37"], [tiles[1]!, "R. 72\nR. 1,332"]]);
    const joined = joinSilentTiles(tiles, (t) => texts.get(t) ?? null, { width: 1262, height: 1789 });
    expect(joined.changed).toBe(true);
    expect(joined.tiles).toHaveLength(1);
    expect(joined.tiles[0]!.box.x).toBeCloseTo(0.1);
    expect(joined.tiles[0]!.box.width).toBeCloseTo(0.3);
  });

  it("a resolução põe o lado maior do pedaço perto de 1100 pixels, entre 100 e 300 dpi", () => {
    expect(tileDpi(1000, 100)).toBe(100);
    expect(tileDpi(200, 100)).toBe(300);
    expect(tileDpi(500, 300)).toBe(158);
  });
});

// ---------------------------------------------------------------------------------------------
// A caixa que continua na página seguinte
// ---------------------------------------------------------------------------------------------

describe("a caixa do grupo, com a continuação que a captura não tomou", () => {
  const page = (pageNumber: number, boxes: Sheet["boxes"]): Sheet => ({ pageNumber, width: 1000, height: 1000, boxes });
  const sheets = new Map<number, Sheet>([
    [279, page(279, [{ x0: 100, y0: 700, x1: 900, y1: 980, tab: true }])],
    [280, page(280, [{ x0: 100, y0: 60, x1: 900, y1: 600, tab: false }, { x0: 100, y0: 650, x1: 900, y1: 800, tab: true }])],
    [281, page(281, [{ x0: 100, y0: 60, x1: 900, y1: 300, tab: false }])],
  ]);
  const at = (n: number): Sheet | null => sheets.get(n) ?? null;

  it("a âncora gruda na caixa de cor, e a caixa que chega ao pé da página continua na seguinte", () => {
    const boxes = groupBoxes([{ pageNumber: 279, box: { x: 0.1, y: 0.7, width: 0.8, height: 0.28 } }], at);
    expect(boxes.map((box) => [box.pageNumber, box.origin, box.tab])).toEqual([
      [279, "anchor", true],
      [280, "continuation", false],
    ]);
    // A continuação é só a caixa do alto: a que tem aba, mais abaixo, é de outro exercício.
    expect(boxes[1]!.rect).toMatchObject({ y0: 60, y1: 600 });
  });

  it("a caixa que termina no meio da página não continua", () => {
    const boxes = groupBoxes([{ pageNumber: 280, box: { x: 0.1, y: 0.65, width: 0.8, height: 0.15 } }], at);
    expect(boxes.map((box) => box.pageNumber)).toEqual([280]);
  });

  it("a página que já é âncora do grupo não é lida duas vezes", () => {
    const boxes = groupBoxes(
      [
        { pageNumber: 279, box: { x: 0.1, y: 0.7, width: 0.8, height: 0.28 } },
        { pageNumber: 280, box: { x: 0.1, y: 0.06, width: 0.8, height: 0.54 } },
      ],
      at,
    );
    expect(boxes.map((box) => [box.pageNumber, box.origin])).toEqual([
      [279, "anchor"],
      [280, "anchor"],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// A leitura da visão
// ---------------------------------------------------------------------------------------------

describe("a leitura de um pedaço vira instrução e itens numerados", () => {
  it("a frase antes do primeiro número é a instrução; cada número abre um item, e o texto sem número continua o anterior", () => {
    const parsed = parseTileReading("```latex\nReducir a su mínima expresión:\n1. $\\frac{98}{147}$ R. $\\frac{2}{3}$\n2. $\\frac{273}{637}$ R. $\\frac{3}{7}$\nsegunda linha do 2\n```");
    expect(parsed.instruction).toBe("Reducir a su mínima expresión:");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([1, 2]);
    expect(parsed.pieces[1]!.text).toBe("2. $\\frac{273}{637}$ R. $\\frac{3}{7}$\nsegunda linha do 2");
  });

  it("a leitura que segue a linha entre colunas (10, 22, 11, 23) não perde o 11, e o número repetido é descartado", () => {
    const parsed = parseTileReading("10. 12 y 40 R. 120\n22. 7,856 y 9,293 R. 73\n11. 16 y 30 R. 240\n10. repetido");
    expect(parsed.pieces.map((piece) => piece.number)).toEqual([10, 22, 11]);
    expect(parsed.discarded).toEqual(["10. repetido"]);
  });

  it("o número grande demais é do texto, e não de um item; a fração com chave sobrando volta a compilar", () => {
    expect(parseTileReading("1. um\n500. fora").pieces.map((piece) => piece.number)).toEqual([1]);
    expect(fixAtop("6. $623 \\atop 979}$ R. $\\frac{7}{11}$")).toBe("6. $\\frac{623}{979}$ R. $\\frac{7}{11}$");
  });
});

// ---------------------------------------------------------------------------------------------
// O plano: o que criar
// ---------------------------------------------------------------------------------------------

const box = { x: 0.1, y: 0.2, width: 0.3, height: 0.2 };
const reading = (text: string, over: Partial<GroupReading> = {}): GroupReading => ({
  version: 1,
  promptVersion: 1,
  model: "gemma3:12b",
  publicationId: "pub",
  label: "5",
  groupNodeId: "grupo",
  boxes: [{ pageNumber: 10, rect: { x0: 0, y0: 0, x1: 1, y1: 1 }, pageWidth: 1262, pageHeight: 1789, tab: true, origin: "anchor", tiles: [{ role: "body", box, dpi: 200 }] }],
  reads: [{ pageNumber: 10, role: "body", box, dpi: 200, text, durationMs: 1, recognizedAt: "2026-12-07T00:00:00.000Z" }],
  ...over,
});

const existing = (number: number, over: Partial<ExistingQuestion> = {}): ExistingQuestion => ({
  nodeId: `n${number}`,
  label: String(number),
  number,
  statement: `Enunciado ${number}`,
  instruction: null,
  collapsed: false,
  hasResolution: false,
  hasAnswer: false,
  ...over,
});
const input = (numbers: number[], solutionTop = 0, over: Partial<ExistingQuestion> = {}): GroupInput => ({
  label: "5",
  groupNodeId: "grupo",
  existing: numbers.map((n) => existing(n, over)),
  solutionTop,
});

describe("o plano cria só o que falta, pelo número do item", () => {
  it("o buraco da sequência é o que falta entre 1 e o maior número que se conhece", () => {
    expect(holesOf(input([1, 2, 5], 7))).toEqual([3, 4, 6, 7]);
    expect(holesOf(input([1, 2, 3], 3))).toEqual([]);
    expect(isCandidate(input([1, 2, 3], 3), false)).toBe(false);
    expect(isCandidate(input([1, 2, 3], 3), true)).toBe(true);
    expect(isCandidate(input([1, 2, 3], 3, { collapsed: true }), false)).toBe(true);
  });

  it("cria os números lidos que o acervo não tem, e diz o que continua sem item", () => {
    const text = "Instrução do grupo:\n1. $1$\n2. $2$\n3. $3$\n4. $4$";
    const plan = planGroup(input([1, 2, 5], 6), reading(text));
    expect(plan.create.map((item) => item.number)).toEqual([3, 4]);
    expect(plan.stillMissing).toEqual([6]);
    expect(plan.read.instruction).toBe("Instrução do grupo:");
  });

  it("nada que já existe é criado de novo: rodar sobre o resultado não cria nada", () => {
    const first = planGroup(input([1, 2, 5], 6), reading("1. $1$\n2. $2$\n3. $3$\n4. $4$"));
    const after = input([1, 2, 3, 4, 5], 6);
    expect(planGroup(after, reading("1. $1$\n2. $2$\n3. $3$\n4. $4$")).create).toEqual([]);
    expect(first.create).toHaveLength(2);
  });

  it("o cabeçalho só dá a instrução: os itens que a visão inventa nele não valem", () => {
    const tiles: TilePlanned[] = [
      { role: "header", box: { x: 0.1, y: 0.1, width: 0.8, height: 0.03 }, dpi: 100 },
      { role: "body", box, dpi: 200 },
    ];
    const base = reading("");
    const header = { pageNumber: 10, role: "header" as const, box: tiles[0]!.box, dpi: 100, text: "Reducir:\n1. inventado\n2. inventado", durationMs: 1, recognizedAt: "x" };
    const body = { pageNumber: 10, role: "body" as const, box, dpi: 200, text: "1. verdadeiro", durationMs: 1, recognizedAt: "x" };
    const result = readItemsOf({ ...base, boxes: [{ ...base.boxes[0]!, tiles }], reads: [header, body] });
    expect(result.instruction).toBe("Reducir:");
    expect(result.items.map((item) => item.text)).toEqual(["1. verdadeiro"]);
  });

  it("o número lido duas vezes com texto diferente não é criado, e o que passa do maior item conhecido é descartado", () => {
    const two = reading("1. $a$\n2. $b$\n3. $c$\n4. $d$", {
      boxes: [
        { ...reading("").boxes[0]!, tiles: [{ role: "body", box, dpi: 200 }, { role: "body", box: { ...box, x: 0.5 }, dpi: 200 }] },
      ],
    });
    const other = { pageNumber: 10, role: "body" as const, box: { ...box, x: 0.5 }, dpi: 200, text: "3. $INVENTADO$\n9. $longe$", durationMs: 1, recognizedAt: "x" };
    const result = readItemsOf({ ...two, reads: [...two.reads, other] }, 5, 0);
    expect(result.conflicts).toEqual([3]);
    // O teto é o maior item conhecido (5) mais 5 de folga: o 9 cabe.
    expect(result.items.map((item) => item.number)).toEqual([1, 2, 4, 9]);
    // Com o maior item conhecido em 2, o teto é 7: o 9 é descartado.
    expect(readItemsOf({ ...two, reads: [...two.reads, other] }, 2, 0).items.map((item) => item.number)).toEqual([1, 2, 4]);
  });

  it("o \"R.\" lido onde o recorte não tem tinta vermelha é invenção da visão, e o pedaço inteiro não vale", () => {
    const text = "1. $2 = \\frac{6}{2}$ R. 3\n2. $3 = \\frac{9}{3}$ R. 3";
    const base = reading(text);
    const red = (redPixels: number) => ({ ...base, reads: [{ ...base.reads[0]!, redPixels }] });
    expect(readItemsOf(red(4000), 5, 0).items.map((item) => item.number)).toEqual([1, 2]);
    const none = readItemsOf(red(0), 5, 0);
    expect(none.items).toEqual([]);
    expect(none.invented).toEqual([1, 2]);
    // Sem a medida (cache antigo), nada muda.
    expect(readItemsOf(base, 5, 0).items.map((item) => item.number)).toEqual([1, 2]);
  });

  it("o item com duas respostas \"R.\" é a leitura de vários itens juntos, e não se cria", () => {
    const joined = reading("1. $a$ R. 1\n2. Hallar $b$ R. 2 Hallar $c$ R. 3\n3. $d$");
    const result = readItemsOf(joined, 5, 0);
    expect(result.items.map((item) => item.number)).toEqual([1, 3]);
    expect(result.discarded.length).toBe(1);
  });

  it("o texto sem número que abre o primeiro pedaço (itens lidos sem o número, com \"R.\") não é a instrução", () => {
    const loose = readItemsOf(reading("La suma de dos números es 1,250. Hallar los números. R. 1,000 y 250\n6. $a$ R. 1"), 6, 0);
    expect(loose.instruction).toBe("");
    expect(readItemsOf(reading("Reducir a su mínima expresión:\n1. $a$ R. 1"), 6, 0).instruction).toBe("Reducir a su mínima expresión:");
  });

  it("a questão que a captura deu como a caixa inteira é só proposta, com o que a visão leu no lugar", () => {
    const plan = planGroup(input([1, 2], 3, { collapsed: true }), reading("1. $1$\n2. $2$\n3. $3$"));
    expect(plan.create.map((item) => item.number)).toEqual([3]);
    expect(plan.collapsed.map((entry) => [entry.existing.number, entry.proposed?.text])).toEqual([
      [1, "1. $1$"],
      [2, "2. $2$"],
    ]);
  });

  it("o item novo que repete o enunciado de uma existente é dito (a captura juntou os dois)", () => {
    const long = "Cuántas decenas forman cien centenas de millar y diez millones de unidades en total";
    const group: GroupInput = { label: "5", groupNodeId: "grupo", existing: [existing(4, { statement: `4. ${long}; 5. ${long} otra vez` })], solutionTop: 5 };
    const plan = planGroup(group, reading(`4. x\n5. ${long}`));
    expect(plan.absorbed.map((entry) => [entry.number, entry.by.number])).toEqual([[5, 4]]);
  });

  it("a leitura incompleta (pedaço sem resposta) não vale", () => {
    expect(isComplete(reading("1. a"))).toBe(true);
    expect(isComplete(reading("1. a", { reads: [] }))).toBe(false);
    expect(tileKey(10, box)).toBe("10:0.1000:0.2000:0.3000:0.2000");
  });
});

describe("os itens da execução de recaptura", () => {
  let counter = 0;
  const context = { newId: () => `id${++counter}`, model: "gemma3:12b", providerId: "p", now: "2026-12-07T00:00:00.000Z" };

  it("marcadores das questões que existem, itens novos em ordem do número, com âncora, instrução, R. e captura-revisar", () => {
    const group = input([1, 2, 5], 5);
    const text = "Reducir a su mínima expresión:\n3. $\\frac{1}{2}$ R. $\\frac{1}{2}$\n4. $\\frac{3}{4}$";
    const plan = planGroup(group, reading(text));
    const items = recaptureItems(group, plan, reading(text), context, 100);
    expect(items.map((item) => [item.kind, item.number, item.documentNodeId])).toEqual([
      ["EXERCISE_GROUP", "5", "grupo"],
      ["QUESTION", "1", "n1"],
      ["QUESTION", "2", "n2"],
      ["QUESTION", "3", null],
      ["QUESTION", "4", null],
      ["QUESTION", "5", "n5"],
    ]);
    expect(items.map((item) => item.sortOrder)).toEqual([100, 101, 102, 103, 104, 105]);
    const created = items.filter((item) => item.documentNodeId === null);
    for (const item of created) {
      expect(item.reviewState).toBe("APPROVED");
      expect(item.regions).toEqual([{ pageNumber: 10, box, role: "PRIMARY" }]);
      expect(item.metadata).toMatchObject({ captureGuard: 1, instruction: "Reducir a su mínima expresión:", recaptura: 1 });
      expect(String(item.metadata["captureReview"])).toContain(RECAPTURE_REVIEW);
    }
    expect(created[0]!.metadata["answerMark"]).toBe("R.");
    expect(created[1]!.metadata["answerMark"]).toBeUndefined();
    // Os marcadores não mexem em nada: nenhum texto, nenhuma região.
    for (const item of items.filter((i) => i.documentNodeId !== null && i.kind === "QUESTION")) {
      expect(item.text).toBe("");
      expect(item.regions).toEqual([]);
    }
  });

  it("a leitura que o pdflatex recusaria (cifrão de dinheiro sem par, % sem escape) entra como texto", () => {
    expect(unsafeLatex("Al vender en \\$1,213,800 ¿cuánto?$")).toBe("cifrão sem par");
    expect(unsafeLatex("se rebajan 15% y 5%")).toBe("% sem escape");
    expect(unsafeLatex("Al vender en \\$5 gané \\$3")).toBe("sem fórmula (texto corrido)");
    expect(unsafeLatex("Simplificar: $1 - 5\\frac{3}{4} - 1 \\frac{4^{1/5}}$")).toBe("\\frac sem os dois argumentos");
    expect(unsafeLatex("$\\frac{1}{2}$ R. $\\frac{1}{2}$ y \\$5 al 5\\%")).toBeNull();
    const group = input([1], 3);
    const text = "2. Si una camisa marca \\$300 y se rebaja 15% y 5%, ¿a cuánto se vende?$ R. $242.25\n3. $\\frac{1}{2}$";
    const items = recaptureItems(group, planGroup(group, reading(text)), reading(text), context, 0).filter((item) => item.documentNodeId === null);
    expect(items[0]!.mathResult).toBeNull();
    expect(items[0]!.text).not.toContain("%$");
    expect(String(items[0]!.metadata["captureReview"])).toContain("entrou como texto");
    expect(items[1]!.mathResult).not.toBeNull();
  });

  it("sem nada a criar, nenhum item", () => {
    const group = input([1, 2], 2);
    expect(recaptureItems(group, planGroup(group, reading("1. a\n2. b")), reading("1. a\n2. b"), context, 0)).toEqual([]);
  });
});
