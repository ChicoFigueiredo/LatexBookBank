import { describe, expect, it } from "vitest";

import { colorGraphics } from "@modules/scan/domain/color-boxes";
import { buildLines, type Graphic, type PageModel, type RawSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * A cor da página (`color-boxes.ts`): a caixa amarela do exercício e a aba vermelha que a abre.
 * Pixels sintéticos com as cores medidas na *Aritmética* de Baldor (RGB lidos de páginas reais).
 */

const PW = 600;
const PH = 850;

function canvas() {
  const data = new Uint8ClampedArray(PW * PH * 4).fill(255);
  const paint = (x0: number, y0: number, x1: number, y1: number, [r, g, b]: readonly [number, number, number]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([r, g, b, 255], (y * PW + x) * 4);
  };
  return { data, paint };
}
const EXERCISE_YELLOW = [255, 250, 186] as const;
const EXAMPLE_YELLOW = [228, 203, 82] as const;
const BEIGE = [232, 214, 170] as const;
const RED = [200, 30, 40] as const;
const BLACK = [20, 20, 20] as const;

const kinds = (graphics: readonly Graphic[], kind: Graphic["kind"]) => graphics.filter((graphic) => graphic.kind === kind);

describe("a análise de cor", () => {
  it("acha a caixa do exercício e a aba vermelha no canto, em pontos da página", () => {
    const { data, paint } = canvas();
    paint(60, 80, 540, 800, EXERCISE_YELLOW);
    paint(480, 80, 540, 180, RED);
    // O texto dentro da caixa não a rompe.
    for (let y = 120; y < 780; y += 24) paint(100, y, 440, y + 4, BLACK);
    const graphics = colorGraphics({ width: PW, height: PH, data }, { width: 1262, height: 1789 });
    expect(kinds(graphics, "color-page")).toHaveLength(1);
    const [box] = kinds(graphics, "color-box");
    const [tab] = kinds(graphics, "color-tab");
    expect(box!.x0 / 1262).toBeCloseTo(0.1, 1);
    expect(box!.y1 / 1789).toBeCloseTo(0.94, 1);
    expect(tab).toBeDefined();
    expect(tab!.y0 / 1789).toBeCloseTo(box!.y0 / 1789, 1);
  });

  it("a caixa sem aba é só caixa: a continuação do bloco, ou o exemplo", () => {
    const { data, paint } = canvas();
    paint(60, 80, 540, 300, EXERCISE_YELLOW);
    const graphics = colorGraphics({ width: PW, height: PH, data }, { width: PW, height: PH });
    expect(kinds(graphics, "color-box")).toHaveLength(1);
    expect(kinds(graphics, "color-tab")).toHaveLength(0);
  });

  it("não confunde com exemplo (amarelo escuro), figura (bege), faixa lateral nem texto vermelho", () => {
    const { data, paint } = canvas();
    paint(60, 80, 540, 300, EXAMPLE_YELLOW);
    paint(60, 350, 540, 500, BEIGE);
    paint(560, 0, 600, 850, [190, 160, 90]);
    // O "R." da resposta, em vermelho: fino demais para ser aba.
    paint(300, 600, 330, 612, RED);
    const graphics = colorGraphics({ width: PW, height: PH, data }, { width: PW, height: PH });
    expect(kinds(graphics, "color-box")).toHaveLength(0);
    expect(kinds(graphics, "color-tab")).toHaveLength(0);
    // Mas a análise rodou: sem caixa, a página não tem exercício.
    expect(kinds(graphics, "color-page")).toHaveLength(1);
  });

  it("a aba que não está no topo da caixa não abre nada", () => {
    const { data, paint } = canvas();
    paint(60, 80, 540, 800, EXERCISE_YELLOW);
    paint(480, 400, 540, 500, RED);
    expect(kinds(colorGraphics({ width: PW, height: PH, data }, { width: PW, height: PH }), "color-tab")).toHaveLength(0);
  });
});

describe("o perfil com a cor da página", () => {
  const profile = captureProfile("book-baldor-aritmetica-v1")!;
  const W = 1262;
  const H = 1789;
  const span = (text: string, x0: number, y: number): RawSpan => ({ text, x0, x1: x0 + text.length * 9, baseline: y, size: 20, fontName: "GlyphLessFont", endsLine: false });
  const graphic = (kind: Graphic["kind"], x0: number, y0: number, x1: number, y1: number): Graphic => ({ kind, x0, y0, x1, y1 });
  const page = (pageNumber: number, spans: readonly RawSpan[], graphics: readonly Graphic[]): PageModel =>
    buildLines({ pageNumber, width: W, height: H, spans, graphics });
  const analyzed = graphic("color-page", 0, 0, W, H);

  // O bloco com aba (sem a aba nem o círculo no OCR), a caixa que vai até o pé, e a continuação sem aba.
  const first = page(
    10,
    [
      span("CAPÍTULO II Operaciones", 130, 82),
      span("Efectuar:", 142, 300),
      span("1. 8 + 5", 156, 360),
      span("R. 13", 400, 360),
      span("2. 9 + 4", 156, 420),
      span("R. 13", 400, 420),
      span("Texto de teoría fuera de la caja, con palabras suficientes para ser una línea larga.", 130, 1300),
    ],
    [analyzed, graphic("color-box", 130, 250, 1130, 800), graphic("color-tab", 1030, 250, 1130, 480)],
  );
  const firstToFoot = page(
    10,
    [span("Efectuar:", 142, 300), span("1. 8 + 5", 156, 360), span("R. 13", 400, 360), span("2. 9 + 4", 156, 420), span("R. 13", 400, 420)],
    [analyzed, graphic("color-box", 130, 250, 1130, 1700), graphic("color-tab", 1030, 250, 1130, 480)],
  );
  const second = page(
    11,
    [span("3. 7 + 5", 156, 200), span("R. 12", 400, 200), span("4. 6 + 6", 156, 260), span("R. 12", 400, 260)],
    [analyzed, graphic("color-box", 130, 140, 1130, 400)],
  );
  const third = page(
    12,
    [span("1) Efectuar 8 + 5", 156, 300), span("R. 13", 400, 300), span("1. 5 + 5", 156, 700), span("R. 10", 400, 700)],
    [analyzed, graphic("color-box", 130, 250, 1130, 480), graphic("color-box", 130, 600, 1130, 900), graphic("color-tab", 1030, 600, 1130, 830)],
  );

  it("a caixa com aba abre o bloco, mesmo sem a aba nem o círculo no OCR", () => {
    const proposal = buildProposal([first], profile);
    const group = proposal.items.find((item) => item.kind === "EXERCISE_GROUP");
    expect(group).toMatchObject({ number: "1", originalLabel: "Ejercicio 1" });
    expect(group?.metadata["instruction"]).toBe("Efectuar:");
    expect(group?.evidence.join(" ")).toContain("pela cor");
    expect(proposal.items.filter((item) => item.kind === "QUESTION").map((item) => item.number)).toEqual(["1", "2"]);
  });

  it("a caixa sem aba no alto da página seguinte continua o bloco; a teoria fora da caixa fica de fora", () => {
    const proposal = buildProposal([firstToFoot, second], profile);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4"]);
    expect(proposal.items.filter((item) => item.kind === "EXERCISE_GROUP")).toHaveLength(1);
    expect(questions.map((item) => item.text).join(" ")).not.toContain("teoría");
    // Se a caixa da primeira página acaba antes do pé, a seguinte não a continua.
    expect(buildProposal([first, second], profile).items.filter((item) => item.kind === "QUESTION").map((item) => item.number)).toEqual(["1", "2"]);
  });

  it("a caixa sem aba no meio da página é exemplo, e cada aba é o Ejercicio seguinte, na contagem", () => {
    const proposal = buildProposal([first, second, third], profile);
    const groups = proposal.items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups.map((item) => item.number)).toEqual(["1", "2"]);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION" && item.parentKey === groups[1]!.key);
    expect(questions.map((item) => item.number)).toEqual(["1"]);
    expect(questions[0]!.text).not.toContain("Efectuar 8");
  });

  it("o círculo lido pelo OCR só confere: divergência vira evidência, e a contagem segue", () => {
    const lido = page(
      10,
      [span("1. 8 + 5", 156, 360), span("R. 13", 400, 360), span("Ejercicio", 1176, 520), span("77", 1123, 260)],
      [analyzed, graphic("color-box", 130, 250, 1130, 800), graphic("color-tab", 1030, 250, 1130, 480)],
    );
    const group = buildProposal([lido], profile).items.find((item) => item.kind === "EXERCISE_GROUP");
    expect(group?.number).toBe("77");
    // A primeira aba de uma varredura que não começa no livro aceita o círculo; a seguinte conta.
    const dois = buildProposal([lido, page(11, [span("1. 9 + 5", 156, 360), span("R. 14", 400, 360), span("Ejercicio", 1176, 520), span("80", 1123, 260)], [analyzed, graphic("color-box", 130, 250, 1130, 800), graphic("color-tab", 1030, 250, 1130, 480)])], profile).items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(dois.map((item) => item.number)).toEqual(["77", "78"]);
    expect(dois[1]!.evidence.join(" ")).toContain("diverge");
    expect(dois[1]!.confidence).toBeLessThan(dois[0]!.confidence);
  });

  it("a caixa em que o OCR não sustentou nenhum número vira um item só, marcado para a visão", () => {
    const grade = page(10, [span("28", 187, 980), span("36", 187, 1011)], [analyzed, graphic("color-box", 130, 900, 1130, 1700), graphic("color-tab", 1030, 900, 1130, 1130)]);
    const proposal = buildProposal([grade], profile);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions).toHaveLength(1);
    expect(questions[0]!.needsMath).toBe(true);
    expect(questions[0]!.evidence.join(" ")).toContain("não segmentados");
  });

  it("a grade que o OCR não sustenta: os itens que faltam saem pela posição dos que ele leu", () => {
    const grade = page(
      10,
      [
        span("Reducir:", 149, 330),
        span("1. 28 36", 160, 400), span("5. 54 108", 700, 400),
        span("2. 54 96", 160, 480), span("6. 72 144", 700, 480),
        span("7. 84 126", 700, 560),
        span("4. 99 165", 160, 640),
      ],
      [analyzed, graphic("color-box", 130, 300, 1130, 800), graphic("color-tab", 1030, 300, 1130, 530)],
    );
    const questions = buildProposal([grade], profile).items.filter((item) => item.kind === "QUESTION");
    // O 8 não tem texto nenhum do OCR na faixa da coluna da direita: a última coluna só tem as linhas
    // em que o OCR leu algo (ela pode ser mais curta que as outras), e a linha sem nada não vira item.
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    const tres = questions.find((item) => item.number === "3")!;
    expect(tres.needsMath).toBe(true);
    expect(tres.evidence.join(" ")).toContain("pela posição na grade");
    // A célula do item 3 fica na coluna da esquerda, na terceira linha, e a do 7, na da direita, na mesma linha.
    expect(tres.regions[0]!.box.x).toBeLessThan(0.2);
    const sete = questions.find((item) => item.number === "7")!;
    expect(sete.regions[0]!.box.x).toBeGreaterThan(0.4);
    expect(sete.regions[0]!.box.y).toBeCloseTo(tres.regions[0]!.box.y, 2);
    expect(tres.regions[0]!.box.y).toBeGreaterThan(questions.find((item) => item.number === "2")!.regions[0]!.box.y);
  });

  it("a caixa com aba em que o OCR não leu linha nenhuma ainda é um Ejercicio na contagem", () => {
    const vazia = page(10, [], [analyzed, graphic("color-box", 130, 900, 1130, 1700), graphic("color-tab", 1030, 900, 1130, 1130)]);
    const seguinte = page(11, [span("1. 9 + 5", 156, 360), span("R. 14", 400, 360)], [analyzed, graphic("color-box", 130, 250, 1130, 800), graphic("color-tab", 1030, 250, 1130, 480)]);
    const groups = buildProposal([vazia, seguinte], profile).items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups.map((item) => item.number)).toEqual(["1", "2"]);
  });
});
