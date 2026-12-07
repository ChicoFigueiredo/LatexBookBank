import { describe, expect, it } from "vitest";

import { buildLinesWith, type RawPage, type RawSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decodeSymbolFont } from "@modules/scan/domain/symbol-fonts";
import { composeMath, type MathBar, type MathBox, type MathSpan } from "@modules/scan/domain/spatial-math";
import { buildProposal } from "@modules/scan/domain/structure";
import { fillTemplate, guardedLatex, lettersOfDecoded, resolutionBody } from "@modules/scan/domain/resolution-latex";
import { planResolutionApproval, type ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import type { MathResult, ScanItem } from "@modules/scan/domain/scan-item";
import { VISION_CLOSE, VISION_OPEN } from "@modules/scan/domain/resolution-layout";

/**
 * A qualidade do livro de resoluções do Fundamentos (ADR 0013): o texto decodificado é a base, a
 * geometria devolve a estrutura, e a visão é exceção local e vigiada. As medidas são as do vol. 1.
 */

const m = (text: string, x0: number, x1: number, baseline: number, size = 10): MathSpan => ({ text, x0, x1, baseline, size, prose: false });
const bar = (x0: number, x1: number, y: number): MathBar => ({ x0, x1, y });
const compose = (spans: readonly MathSpan[], bars: readonly MathBar[] = [], boxes: readonly MathBox[] = []) =>
  composeMath(spans, bars, { boxes, lexicon: true });

describe("spatial-math: a leitura do Complemento (vocabulário, raiz desenhada, traço, chave)", () => {
  it("a raiz é um desenho: o teto cobre o radicando, e a raiz dentro da raiz sai de dentro para fora", () => {
    // 82: √(4 + 2√3). O teto de fora cobre "4 + 2 3"; o de dentro, o "3".
    const result = compose(
      [m("4", 120.2, 126.2, 166.9), m("+", 128.9, 137.3, 166.9), m("2 3", 140, 157.8, 166.9)],
      [],
      [
        { kind: "radical", x0: 113.4, x1: 160.2, y0: 154.6, y1: 167.2 },
        { kind: "radical", x0: 145.9, x1: 158.2, y0: 156.9, y1: 166.9 },
      ],
    );
    expect(result?.latex).toBe("\\sqrt{4 + 2\\sqrt{3}}");
  });

  it("o traço curto sobre a letra é \\overline", () => {
    // 58: n(P̄) — a barra a 7,5 pt acima do P.
    const result = compose([m("n(", 125, 131, 393), m("P", 131, 137, 393), m(")", 137, 140, 393)], [bar(131, 137, 385.5)]);
    expect(result?.latex).toBe("n(\\overline{P})");
  });

  it("o traço entre o numerador e o denominador rentes a ele é fração", () => {
    const result = compose([m("a", 331, 337, 259.8), m("2bd", 331, 349, 272.8)], [bar(329.8, 351, 263.4)]);
    expect(result?.latex).toBe("\\frac{a}{2bd}");
  });

  it("o traço sobre o subíndice vira índice com \\overline: n_{\\overline{A∪B}}", () => {
    const result = compose(
      [m("n", 100, 106, 100), m("A∪B", 106, 120, 103.3, 7)],
      [bar(106, 120, 97.5)],
    );
    expect(result?.latex).toBe("n_{\\overline{A\\cup B}}");
  });

  it("a chave de sistema com linhas alinhadas vira \\begin{cases}", () => {
    // 205: "0 = 3a + b" e "−2 = 2a + b" sob uma chave, e o "⇒ a = 2" na linha do meio.
    const result = compose(
      [
        m("0 = 3a + b", 146.5, 197.9, 383.7),
        m("−2 = 2a + b", 146.5, 206.2, 396.7),
        m("⇒", 208.7, 218.6, 390.1),
        m("a = 2", 221.6, 245, 390.1),
      ],
      [],
      [{ kind: "brace", x0: 141.7, x1: 146, y0: 374.9, y1: 397.6 }],
    );
    expect(result?.latex).toBe("\\begin{cases} 0 = 3a + b \\\\ - 2 = 2a + b \\end{cases}\\Rightarrow a = 2");
  });

  it("o círculo do numeral é \\textcircled", () => {
    const result = compose([m("I", 320, 326, 480), m("1 + 2x", 340, 380, 480)], [], [{ kind: "circle", x0: 316, x1: 330, y0: 470, y1: 484 }]);
    expect(result?.latex).toContain("\\text{\\textcircled{I}}");
  });

  it("palavra do português é texto, a letra solta é variável, e a conjunção entre operandos é texto", () => {
    const result = compose([m("Então, se A e c têm x = 2 ou y = 1", 100, 250, 100)]);
    expect(result?.latex).toBe("Então, se $A$ e $c$ têm $x = 2$ ou $y = 1$");
  });

  it("a letra grega e o símbolo do decodificador compilam em matemática, e o 'e' que abre a linha é texto", () => {
    expect(compose([m("Δ > 0", 100, 140, 100)])?.latex).toBe("\\Delta > 0");
    expect(compose([m("e b = −1", 100, 150, 100)])?.latex).toBe("e $b = - 1$");
  });

  it("sem raiz e sem a opção, o Solucionario lê como lia: peça desenhada sem opção devolve null", () => {
    expect(composeMath([m("3", 150, 157, 166.9)], [], { boxes: [{ kind: "radical", x0: 146, x1: 158, y0: 157, y1: 167 }] })).toBeNull();
  });
});

describe("symbol-fonts: o triângulo da EuropeanPi e o P cursivo da MathematicalPi-Two", () => {
  it("lê o △ (A △ B) e o 𝒫, e o que não conhece continua ilegível", () => {
    expect(decodeSymbolFont("ABCDEF+EuropeanPi-Three", "")?.text).toBe("△");
    expect(decodeSymbolFont("ABCDEF+EuropeanPi-Three", "")?.text).toBe("");
    expect(decodeSymbolFont("ABCDEF+MathematicalPi-Two", "")?.text).toBe("℘");
  });
});

/* ------------------------------------------------------------------------------------------------
 * O perfil: a faixa é quem diz de quem é a conta
 * ---------------------------------------------------------------------------------------------- */

const profile = captureProfile("book-fme-resolucoes-v1")!;
const span = (text: string, x0: number, x1: number, baseline: number, over: Partial<RawSpan> = {}): RawSpan => ({
  text,
  x0,
  x1,
  baseline,
  size: 10,
  fontName: "ABCDEF+FranklinGothic-Book",
  endsLine: false,
  ...over,
});
const number = (text: string, baseline: number): RawSpan => span(text, 73.7, 88.7, baseline, { fontName: "ABCDEF+FranklinGothic-Demi" });
const header = (): RawSpan => span("MANUAL | COMPLEMENTO PARA O PROFESSOR", 42.5, 200, 50, { size: 6.7, fontName: "ABCDEF+Eurostile-Extended" });

const piece = (x0: number, y0: number, x1: number, y1: number) => ({ kind: "drawing" as const, x0, y0, x1, y1 });

/** O 82 e o 83 do vol. 1: a raiz do 83 tem o parêntese de 13 pt e começa acima da linha do número. */
function pageOf83(): RawPage {
  return {
    pageNumber: 1,
    width: 482,
    height: 680,
    spans: [
      header(),
      number("82.", 166.6),
      span("4", 120.2, 126.2, 166.9),
      span("5", 128.9, 137.3, 166.9, { fontName: "ABCDEF+MathematicalPi-One" }),
      span("3", 140.2, 146.2, 166.9),
      number("83.", 189.5),
      span("(", 140, 143.3, 188.2, { size: 13 }),
      span("4", 143, 149, 189.2),
      span("5", 152, 160.3, 189.2, { fontName: "ABCDEF+MathematicalPi-One" }),
      span("e b", 113.4, 127.2, 202.5),
      span("5", 130.2, 138.5, 202.5, { fontName: "ABCDEF+MathematicalPi-One" }),
      span("2 ", 141.5, 149.9, 202.5, { fontName: "ABCDEF+MathematicalPi-One" }),
      span("1", 149.9, 155.9, 202.5),
    ],
    graphics: [],
    pieces: [piece(113.4, 154.6, 147, 167.2), piece(113.4, 176.9, 150, 189.5)],
  };
}

/** O corpo de 10 pt de uma página: é o que faz o corpo do livro ser 10, e o número da resolução 1× ele. */
const body = (): RawSpan[] =>
  Array.from({ length: 14 }, (_, index) => span("Texto de apoio da página, em prosa corrida do livro.", 113.4, 400, 400 + index * 13));

/** Uma página de volume: o cabeçalho e uma resolução, que o perfil precisa para reconhecer o livro. */
const filler = (pageNumber: number, label: string): RawPage => ({
  pageNumber,
  width: 482,
  height: 680,
  spans: [header(), number(label, 100), span("Fim.", 113.4, 140, 100), ...body()],
  graphics: [],
  pieces: [],
});
const volume = (middle: RawPage) => [filler(1, "6."), { ...middle, spans: [...middle.spans, ...body()], pageNumber: 2 }, filler(3, "99.")].map(buildLinesWith(profile.decodeSpanText));

describe("o perfil monta o texto da faixa, e não da linha", () => {
  const proposal = buildProposal(volume(pageOf83()), profile);
  const resolutions = proposal.items.filter((item) => item.kind === "RESOLUTION");

  it("a primeira conta do 83 é do 83: a raiz alta não a passa para o 82", () => {
    expect(resolutions.map((item) => item.number)).toEqual(["6", "82", "83", "99"]);
    const [, oitentaEDois, oitentaETres] = resolutions;
    expect(oitentaEDois!.text).toBe("82.\n4 = 3");
    expect(oitentaETres!.text.startsWith("83.")).toBe(true);
    expect(oitentaETres!.text).toContain("e b");
  });

  it("a região do 83 vai até a linha do número e inclui o topo da raiz", () => {
    const oitentaETres = resolutions.find((item) => item.number === "83")!;
    const region = oitentaETres!.regions[0]!;
    // O teto da raiz do 83 começa em y = 176,9: a região não pode começar abaixo.
    expect(region.box.y * 680).toBeLessThanOrEqual(176.9);
    expect(oitentaETres.latex).toContain("\\sqrt");
  });

  it("a raiz desenhada vira \\sqrt no LaTeX da resolução", () => {
    const oitentaEDois = resolutions.find((item) => item.number === "82")!;
    expect(oitentaEDois.latex).toContain("\\sqrt{");
    expect(oitentaEDois.needsMath).toBe(false);
  });

  it("o texto da faixa que a geometria não explica vai à visão, com o recorte da faixa e o decodificado de reserva", () => {
    const page: RawPage = {
      ...pageOf83(),
      spans: [
        header(),
        number("60.", 166.6),
        span("A  B", 113.4, 140, 166.6),
        span("b) x = 1", 113.4, 150, 180),
      ],
      pieces: [],
    };
    const result = buildProposal(volume(page), profile).items.find((item) => item.number === "60")!;
    expect(result.needsMath).toBe(true);
    expect(result.metadata["visionBoxes"]).toHaveLength(1);
    expect(result.metadata["visionTexts"]).toEqual(["A  B"]);
    // O latex já é o de reserva: compila, e o símbolo que a camada não leu é uma caixa.
    expect(result.latex).toContain("\\fbox{?}");
    expect(String(result.metadata["latexTemplate"])).toContain(`${VISION_OPEN}0${VISION_CLOSE}`);
    expect(result.latex).toContain("b) $x = 1$");
  });
});

/* ------------------------------------------------------------------------------------------------
 * As travas na hora de usar, o plano e a letra perdida
 * ---------------------------------------------------------------------------------------------- */

function item(over: Partial<ScanItem> = {}): ScanItem {
  return {
    id: "i1",
    key: "RESOLUTION:1",
    parentKey: null,
    kind: "RESOLUTION",
    originalLabel: "60.",
    number: "60",
    title: null,
    pageNumber: 10,
    printedPage: null,
    regions: [{ pageNumber: 10, box: { x: 0.1, y: 0.2, width: 0.8, height: 0.1 }, role: "PRIMARY" }],
    text: "60.\na) A = {a}\nb) B = {b}",
    latex: "a) $A = \\{a\\}$\n\nb) $B = \\{b\\}$",
    needsMath: false,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    metadata: { chapter: "I" },
    reviewState: "APPROVED",
    diagnostic: null,
    sortOrder: 0,
    reviewedText: null,
    reviewedLatex: null,
    proposed: {} as ScanItem["proposed"],
    origin: "SCAN",
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
    ...over,
  } as ScanItem;
}

const recognition = (latex: string, segments?: readonly string[]): MathResult => ({
  latex,
  confidence: 0.9,
  alternatives: [],
  providerId: "ollama",
  model: "gemma3",
  durationMs: 1,
  recognizedAt: "2026-11-25T00:00:00Z",
  ...(segments ? { segments } : {}),
});

const withVision = (over: Partial<ScanItem> = {}) =>
  item({
    text: "60.\nA  B = {a, b}\nPortanto A = B",
    latex: "$A$ \\fbox{?} $B = \\{ a, b\\}$\n\nPortanto $A = B$",
    needsMath: true,
    metadata: {
      chapter: "I",
      composed: 1,
      latexTemplate: `${VISION_OPEN}0${VISION_CLOSE}\n\nPortanto $A = B$`,
      visionBoxes: ["10|0.1|0.2|0.8|0.02"],
      visionFallbacks: ["$A$ \\fbox{?} $B = \\{ a, b\\}$"],
      visionTexts: ["A  B = {a, b}"],
    },
    ...over,
  });

describe("o número da resolução não entra no LaTeX montado pela geometria", () => {
  /** A conta do 82, com o número dado (inteiro, ou o algarismo e o ponto em trechos separados). */
  const pageWith = (label: readonly RawSpan[]): RawPage => ({
    pageNumber: 1,
    width: 482,
    height: 680,
    spans: [
      header(),
      ...label,
      span("4", 120.2, 126.2, 166.9),
      span("5", 128.9, 137.3, 166.9, { fontName: "ABCDEF+MathematicalPi-One" }),
      span("3", 140.2, 146.2, 166.9),
    ],
    graphics: [],
    pieces: [piece(113.4, 154.6, 147, 167.2)],
  });
  const latexOf = (label: readonly RawSpan[], wanted: string) =>
    buildProposal(volume(pageWith(label)), profile).items.find((item) => item.kind === "RESOLUTION" && item.number === wanted)!;

  it("o número de quatro algarismos (1000.) fica fora do texto da faixa", () => {
    const item = latexOf([number("1000.", 166.6)], "1000");
    expect(item.latex).toContain("\\sqrt{");
    expect(item.latex).not.toMatch(/1000/);
  });

  it("o algarismo em negrito e o ponto em outro trecho (32 + .) também", () => {
    const item = latexOf(
      [
        span("32", 73.7, 83, 166.6, { fontName: "ABCDEF+FranklinGothic-Demi" }),
        span(".", 83, 85.5, 166.6),
      ],
      "32",
    );
    expect(item.latex).toContain("\\sqrt{");
    expect(item.latex).not.toMatch(/32/);
  });
});

describe("as travas na hora de usar o reconhecimento (sem chamar a IA de novo)", () => {
  it("a faixa lida pela visão entra no lugar do marcador", () => {
    const body = resolutionBody(
      withVision({ mathResult: recognition("", ["$A \\triangle B = \\{a, b\\}$"]) }),
      [],
    );
    expect(body.problems).toEqual([]);
    expect(body.accepted).toBe(1);
    expect(body.latex).toBe("$A \\triangle B = \\{a, b\\}$\n\nPortanto $A = B$");
  });

  it("a faixa que não compila (①) volta ao texto decodificado, com o motivo", () => {
    const body = resolutionBody(withVision({ mathResult: recognition("", ["① A \\triangle B = \\{a, b\\}"]) }), []);
    expect(body.accepted).toBe(0);
    expect(body.problems.join(" ")).toMatch(/faixa 1: caractere fora do repertório: ①/);
    expect(body.latex).toBe("$A$ \\fbox{?} $B = \\{ a, b\\}$\n\nPortanto $A = B$");
  });

  it("a faixa repetida (\\quad 40 vezes) e a inventada (cálculo sem relação com a página) voltam ao decodificado", () => {
    const loop = resolutionBody(withVision({ mathResult: recognition("", [`$A ${"\\quad ".repeat(40)} B$`]) }), []);
    expect(loop.problems.join(" ")).toMatch(/repetição degenerada/);
    const invented = resolutionBody(withVision({ mathResult: recognition("", [`$A = ${"abcdefghij ".repeat(30)}$`]) }), []);
    expect(invented.accepted).toBe(0);
    expect(invented.problems.join(" ")).toMatch(/faixa 1/);
  });

  it("o reconhecimento do item inteiro, já guardado, passa pelas mesmas travas", () => {
    const whole = item({ mathResult: recognition("a) $x \\implies y$ ① $z$"), latex: null, metadata: {} });
    const body = resolutionBody(whole, []);
    expect(body.problems.join(" ")).toMatch(/item inteiro não vale/);
    // Sem perfil que monte o texto, a reserva é o texto decodificado, escapado.
    expect(body.latex).toContain("A = ");
    expect(body.accepted).toBe(0);
  });

  it("o LaTeX revisado vale como a pessoa deixou — se compila", () => {
    expect(resolutionBody(item({ reviewedLatex: "$x = 1$" }), []).latex).toBe("$x = 1$");
    const bad = resolutionBody(item({ reviewedLatex: "$x = 1" }), []);
    expect(bad.problems.join(" ")).toMatch(/não compila/);
    expect(bad.latex).not.toBe("$x = 1");
  });

  it("o LaTeX de dois níveis (Solucionario) também é conferido", () => {
    expect(guardedLatex("$x$", item(), []).problems).toEqual([]);
    const bad = guardedLatex("① $x", item(), []);
    expect(bad.problems.join(" ")).toMatch(/não compila/);
  });

  it("fillTemplate troca cada marcador pela faixa", () => {
    expect(fillTemplate(`a${VISION_OPEN}0${VISION_CLOSE} b${VISION_OPEN}1${VISION_CLOSE}`, ["X", "Y"])).toBe("aX bY");
  });

  it("as letras que o texto decodificado mostra", () => {
    expect([...lettersOfDecoded({ text: "60. a) A\nb) B\n  c) C\nnão d) é letra" })]).toEqual(["a", "b", "c"]);
  });
});

describe("o plano da aprovação marca a questão a revisar", () => {
  const book = (children: readonly string[]): ResolvedBook => ({
    publicationId: "orig",
    title: "Vol. 1",
    questions: [
      {
        nodeId: "n60",
        questionId: "q60",
        label: "60",
        chapter: "I",
        inExercises: true,
        solutionLatex: "",
        children: children.map((letter) => ({ nodeId: `c${letter}`, questionId: `q${letter}`, label: `${letter})`, solutionLatex: "" })),
      },
    ],
  });

  it("a letra que o texto decodificado mostra e a resolução não tem vira 'letra x sem resolução'", () => {
    // A visão (aceita) perdeu a letra b: o texto decodificado mostra "b)", o LaTeX final não.
    const lost = item({
      text: "60.\na) A\nb) B",
      latex: null,
      needsMath: true,
      metadata: { chapter: "I", composed: 1, latexTemplate: `${VISION_OPEN}0${VISION_CLOSE}`, visionBoxes: ["10|0|0|1|1"], visionFallbacks: ["a) $A$ b) $B$"], visionTexts: ["a) A b) B"] },
      mathResult: recognition("", ["a) $A$"]),
    });
    const plan = planResolutionApproval({ items: [lost], includeSuggested: true, resolved: book(["a", "b"]) });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]!.flagged).toMatch(/letra b sem resolução/);
    expect(plan.flagged).toHaveLength(1);
  });

  it("com todas as letras, não marca nada", () => {
    const ok = item();
    const plan = planResolutionApproval({ items: [ok], includeSuggested: true, resolved: book(["a", "b"]) });
    expect(plan.steps[0]!.flagged).toBeNull();
    expect(plan.steps[0]!.parts.map((part) => part.label)).toEqual(["60 a)", "60 b)"]);
  });

  it("a visão que falha a trava marca a questão com o motivo e o que entra é o texto decodificado", () => {
    const failing = withVision({ mathResult: recognition("", ["① A"]) });
    const plan = planResolutionApproval({ items: [failing], includeSuggested: true, resolved: book([]) });
    const step = plan.steps[0]!;
    expect(step.flagged).toMatch(/faixa 1: caractere fora do repertório/);
    expect(step.parts[0]!.piece).toContain("\\fbox{?}");
    expect(step.parts[0]!.piece).not.toContain("①");
  });
});

/* ------------------------------------------------------------------------------------------------
 * A visão lê só a faixa
 * ---------------------------------------------------------------------------------------------- */

describe("o reconhecimento só das faixas", () => {
  it("cada faixa vai ao modelo com o recorte dela, e o resultado entra no lugar do marcador", async () => {
    const { recognizeSegments, visionSegments } = await import("@modules/scan/application/math-recognition");
    const boxes: unknown[] = [];
    const pdf = {
      pageCount: 10,
      readPage: async (pageNumber: number) => ({ pageNumber, width: 482, height: 680, spans: [], graphics: [] }),
      renderRegion: async (_page: number, box: unknown) => {
        boxes.push(box);
        return new Uint8Array([1]);
      },
      close: async () => undefined,
    };
    const answers = ["$A \\triangle B$", "$x = 2$"];
    const recognizer = {
      id: "fake",
      recognize: async () => ({ latex: answers.shift()!, confidence: 0.9, alternatives: [], providerId: "fake", model: "m", durationMs: 1 }),
    };
    const base = withVision({
      metadata: {
        chapter: "I",
        composed: 1,
        latexTemplate: `a ${VISION_OPEN}0${VISION_CLOSE} b ${VISION_OPEN}1${VISION_CLOSE}`,
        visionBoxes: ["10|0.1|0.2|0.8|0.02", "10|0.1|0.3|0.8|0.02"],
        visionFallbacks: ["F0", "F1"],
        visionTexts: ["x", "y"],
      },
    });
    expect(visionSegments(base)).toHaveLength(2);
    const result = await recognizeSegments(recognizer as never, pdf as never, base);
    // Um recorte por faixa, e não o da resolução inteira.
    expect(boxes).toHaveLength(2);
    expect(result.segments).toEqual(["$A \\triangle B$", "$x = 2$"]);
    expect(result.latex).toBe("a $A \\triangle B$ b $x = 2$");
  });
});
