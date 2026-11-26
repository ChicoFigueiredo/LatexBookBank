import { describe, expect, it } from "vitest";

import { splitBookAnswer } from "@modules/scan/domain/approval-latex";
import { planApproval } from "@modules/scan/domain/approval-plan";
import { blockReadings, CAPTURE_REVIEW_TAG, captureProblem, guardCapture, ocrDamage, type BlockReading } from "@modules/scan/domain/capture-guard";
import { buildLines, type Graphic, type PageModel, type RawPage, type RawSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { aritmeticaItemPrompt } from "@modules/scan/domain/profiles/aritmetica-item-prompt";
import { cleanInstruction, clampToBox, mathSignals } from "@modules/scan/domain/profiles/book-baldor-aritmetica-v1";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * A qualidade do perfil da Aritmética: o recorte preso à caixa amarela, a grade lida pela geometria,
 * a visão para tudo o que tem sinal de conta, a instrução limpa, o "R." separado e as travas da saída
 * da visão (`capture-guard.ts`).
 */

const profile = captureProfile("book-baldor-aritmetica-v1")!;
const W = 1262;
const H = 1789;
const span = (text: string, x0: number, y: number, size = 20): RawSpan => ({
  text,
  x0,
  x1: x0 + text.length * 9,
  baseline: y,
  size,
  fontName: "GlyphLessFont",
  endsLine: false,
});

/** A caixa amarela com a aba vermelha, como a análise de cor a entrega (em pontos). */
const box = (x0: number, y0: number, x1: number, y1: number): Graphic[] => [
  { kind: "color-box", x0, y0, x1, y1 },
  { kind: "color-tab", x0: x1 - 96, y0, x1, y1: y0 + 160 },
];
const page = (pageNumber: number, spans: readonly RawSpan[], graphics: readonly Graphic[] = []): PageModel =>
  buildLines({ pageNumber, width: W, height: H, spans, graphics: [{ kind: "color-page", x0: 0, y0: 0, x1: W, y1: H }, ...graphics] } satisfies RawPage);

/**
 * Uma grade de 3 colunas por 5 linhas (1 a 5, 6 a 10, 11 a 15) dentro da caixa, em que o OCR perdeu o
 * número do 7 e o do 9 e leu o 13 como "44". A caixa vai de y 300 a y 900 e de x 100 a x 1100.
 */
const grid = () => {
  const spans: RawSpan[] = [span("CAPÍTULO XXIX Fracciones 333", 125, 84, 24), span("Hallar la generatriz de:", 130, 340)];
  const xs = [150, 450, 750];
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 5; row++) {
      const number = column * 5 + row + 1;
      const y = 420 + row * 100;
      const label = number === 7 || number === 9 ? "" : number === 13 ? "44. " : `${number}. `;
      spans.push(span(`${label}0.${number}${number}...`, xs[column]!, y));
      spans.push(span(`R. ${number}/9`, xs[column]! + 170, y));
    }
  }
  return page(333, spans, box(100, 300, 1100, 900));
};

describe("o recorte preso à caixa amarela", () => {
  it("nenhum item sai da caixa nem fica mais baixo que uma linha", () => {
    const proposal = buildProposal([grid()], profile);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThanOrEqual(15);
    for (const item of questions) {
      for (const region of item.regions) {
        const { x, y, width, height } = region.box;
        expect(x * W).toBeGreaterThanOrEqual(100 - 1);
        expect((x + width) * W).toBeLessThanOrEqual(1100 + 1);
        expect(y * H).toBeGreaterThanOrEqual(300 - 1);
        expect((y + height) * H).toBeLessThanOrEqual(900 + 1);
        expect(height * H).toBeGreaterThanOrEqual(18);
      }
    }
  });

  it("clampToBox prende o recorte à caixa e dá a altura de uma linha ao que ficou fino", () => {
    const geometry = { pageNumber: 1, width: W, height: H, step: 40, boxes: [{ x0: 100, y0: 300, x1: 1100, y1: 900, tab: true }] };
    expect(clampToBox({ x0: 50, y0: 880, x1: 1200, y1: 1000 }, geometry)).toMatchObject({ x0: 100, x1: 1100, y1: 900 });
    const fino = clampToBox({ x0: 200, y0: 895, x1: 400, y1: 905 }, geometry);
    expect(fino.y1 - fino.y0).toBeGreaterThanOrEqual(36);
    expect(fino.y1).toBeLessThanOrEqual(900);
    // Sem caixa (página sem análise de cor), fica como veio.
    expect(clampToBox({ x0: 50, y0: 880, x1: 1200, y1: 1000 }, { pageNumber: 1, width: W, height: H })).toEqual({ x0: 50, y0: 880, x1: 1200, y1: 1000 });
  });
});

describe("a grade pela geometria da caixa", () => {
  const proposal = buildProposal([grid()], profile);
  const questions = proposal.items.filter((item) => item.kind === "QUESTION");
  const byNumber = new Map(questions.map((item) => [item.number, item]));

  it("os 15 itens existem: os que o OCR perdeu entram pela posição, o lido errado volta ao número da posição", () => {
    expect(questions.map((item) => Number(item.number)).sort((a, b) => a - b)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(byNumber.get("7")?.evidence.join(" ")).toContain("grade");
    expect(byNumber.get("9")?.evidence.join(" ")).toContain("grade");
    // O "44" que o OCR leu na célula do 13.
    expect(byNumber.get("13")?.text.startsWith("13.")).toBe(true);
  });

  it("a célula é da coluna e da linha do item, e as da mesma coluna não se sobrepõem", () => {
    const sete = byNumber.get("7")!.regions[0]!.box;
    const oito = byNumber.get("8")!.regions[0]!.box;
    const dois = byNumber.get("2")!.regions[0]!.box;
    expect(sete.x).toBeCloseTo(byNumber.get("6")!.regions[0]!.box.x, 2);
    expect(oito.x).toBeCloseTo(sete.x, 2);
    expect(dois.x).toBeLessThan(sete.x);
    // A folga do recorte (0,4% da altura de cada lado) é tudo o que as células vizinhas dividem.
    expect(sete.y + sete.height).toBeLessThanOrEqual(oito.y + 0.009);
  });

  it("a grade que não fecha (a lista com o recuo mudando) não vira grade", () => {
    const lista = page(
      112,
      [
        span("Efectuar:", 130, 340),
        span("1. (8+3)(5+2)", 161, 420),
        span("R. 77", 398, 420),
        span("2. (4-1)(5+3)", 161, 520),
        span("R. 24", 398, 520),
        span("7. (9+7)(4+8)", 649, 420),
        span("R. 192", 859, 420),
        span("8. (a-b)(m-n)", 649, 520),
        span("R. am", 859, 520),
        span("13. (m+n)(x-y)", 195, 620),
        span("R. mx", 400, 620),
        span("14. (p-q)(m-n)", 195, 720),
        span("R. mp", 400, 720),
      ],
      box(100, 300, 1100, 900),
    );
    const itens = buildProposal([lista], profile).items.filter((item) => item.kind === "QUESTION");
    expect(itens.some((item) => item.evidence.join(" ").includes("grade"))).toBe(false);
  });
});

describe("o que vai à visão", () => {
  it("todo sinal de conta liga, em prosa ou na resposta", () => {
    const sinais: readonly string[] = [
      "9. (9-5)+(7-2) R.12",
      "5. 18es6? R.33%",
      "1. Cuánto es 3/4 de 20? R. 15",
      "11. ¿Qué parte de 3 es 2 5 7? R. 3",
      "7. 7 de día R.17h8min345s",
      "15. 0.00013 hm? R. 1 m* 30 dm*",
      "4. De 180° restar 17° 56' 43\" R. 151° 52' 58\"",
      "17. 4, ¿qué % es de 800? R.",
      "19.\nR.257",
      "3. 3 x 4 R. 12",
      "2. Restar 5 de 9 R. —",
    ];
    for (const texto of sinais) expect(mathSignals(texto, 0), texto).not.toEqual([]);
  });

  it("prosa com número solto, variável e relação continuam fora", () => {
    for (const texto of [
      "5. ¿Por qué cierto número de lápices es igual a cierto número de naranjas? R. Porque ambos conjuntos son coordinables.",
      "8. Reparto x lápices entre los n alumnos. ¿Qué podrás escribir? R.x<n",
      "2. Los hijos de Pedro y los de Juan viven en la ciudad de los Andes",
    ]) {
      expect(mathSignals(texto, 0), texto).toEqual([]);
    }
  });

  it("o item sem R. num bloco que tem R. nos outros vai à visão, e a visão é pedida só para o item", () => {
    const bloco = page(
      130,
      [
        span("CAPÍTULO XIII Operaciones 129", 125, 84, 24),
        span("Hallar el valor de:", 142, 340),
        span("1. Cinco libros por diez pesos", 154, 420),
        span("R. 2", 560, 420),
        span("2. Cuatro lápices por doce pesos", 154, 520),
        span("R. 3", 560, 520),
        span("3. Tres plumas por nueve pesos", 154, 620),
        span("4. Dos reglas por seis pesos", 154, 720),
        span("R. 3", 560, 720),
      ],
      box(100, 300, 1100, 900),
    );
    const itens = buildProposal([bloco], profile).items.filter((item) => item.kind === "QUESTION");
    const tres = itens.find((item) => item.number === "3")!;
    expect(tres.needsMath).toBe(true);
    expect(tres.evidence.join(" ")).toContain('sem "R."');
    expect(itens.find((item) => item.number === "1")!.needsMath).toBe(false);
    expect(itens.every((item) => item.metadata["captureGuard"] === 1)).toBe(true);
    const prompt = aritmeticaItemPrompt("3");
    expect(prompt).toContain("SOMENTE o item de número 3");
    expect(prompt).toContain('"R."');
  });
});

describe("a instrução comum", () => {
  it("o lixo dos enfeites na frente sai, e a frase fica", () => {
    expect(cleanInstruction("—[——Uola _ Averiguar sí son primos los números:")).toEqual({
      text: "Averiguar sí son primos los números:",
      issue: "a instrução do bloco foi limpa de lixo do OCR: confira",
    });
    expect(cleanInstruction("Hallar el m.c.d. de:")).toEqual({ text: "Hallar el m.c.d. de:", issue: null });
    expect(cleanInstruction("Efectuar:")).toEqual({ text: "Efectuar:", issue: null });
  });

  it("o que não parece frase não é copiado, e o motivo fica", () => {
    const lixo = cleanInstruction("a| ~ — ,, | _ ] o' ?");
    expect(lixo.text).toBe("");
    expect(lixo.issue).toContain("não foi copiada");
  });

  it("a instrução com lixo vira revisão nas questões do bloco, e a limpa entra", () => {
    const bloco = page(
      200,
      [
        span("CAPÍTULO IX Divisibilidad 199", 125, 84, 24),
        span("—[—— _ Averiguar sí son primos:", 130, 340),
        span("1. 139", 154, 420),
        span("2. 169", 154, 470),
        span("3. 197", 154, 520),
        span("R. sí", 560, 420),
      ],
      box(100, 300, 1100, 900),
    );
    const proposal = buildProposal([bloco], profile);
    const grupo = proposal.items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(grupo.metadata["instruction"]).toBe("Averiguar sí son primos:");
    const um = proposal.items.find((item) => item.kind === "QUESTION" && item.number === "1")!;
    expect(String(um.metadata["captureReview"])).toContain("limpa de lixo");
  });
});

describe("a resposta do R. em LaTeX", () => {
  it("separa o R. antes de fração, número misto e percentual, em várias grafias", () => {
    expect(splitBookAnswer("¿Cuánto? R. $\\frac{1}{2}\\%$")).toEqual({ statement: "¿Cuánto?", answer: "$\\frac{1}{2}\\%$" });
    expect(splitBookAnswer("Sumar $\\frac{1}{2}$ y $\\frac{1}{3}$ R.$\\frac{5}{6}$")?.answer).toBe("$\\frac{5}{6}$");
    expect(splitBookAnswer("Sumar $a$ y $b$ \\textbf{R.}~$2\\frac{3}{40}$")?.answer).toBe("$2\\frac{3}{40}$");
    expect(splitBookAnswer("Hallar $x$. R.~\\frac{3}{8}")?.answer).toBe("\\frac{3}{8}");
  });

  it("o R. que a visão pôs dentro da fórmula sai dela", () => {
    expect(splitBookAnswer("19. $(\\frac{1}{2}-\\frac{1}{3})-\\frac{1}{6}$ $R. 0$")).toEqual({
      statement: "19. $(\\frac{1}{2}-\\frac{1}{3})-\\frac{1}{6}$",
      answer: "$0$",
    });
    expect(splitBookAnswer("$12 + 3 R. \\frac{3}{4}$")).toEqual({ statement: "$12 + 3$", answer: "$\\frac{3}{4}$" });
    expect(splitBookAnswer("Sumar $a$ $\\mathbf{R.}\\,2\\frac{3}{40}$")?.answer).toBe("$2\\frac{3}{40}$");
  });

  it("o R. dentro da fórmula sem nada depois continua sendo fórmula", () => {
    expect(splitBookAnswer("Sea $x = R.$ el radio")).toBeNull();
  });
});

describe("as travas da saída da visão", () => {
  it("passa o item certo, com o R. e a fração", () => {
    expect(captureProblem("11. $\\left(\\frac{1}{5} + 0.3\\right)^3$ R. $\\frac{1}{8}$", "11. 4-03) R.\n( 3 ( 3\ndde\n5,017 1 3", "11")).toBeNull();
    expect(captureProblem("72. Un padre plantea 12 problemas. R. Resolvió 9", "72. Un padre plantea 12 problemas.\nR. Resolvió 9", "72")).toBeNull();
  });

  it("barra o LaTeX que não compila", () => {
    expect(captureProblem("3. $a + b$ ① R. 2", "3. a + b R. 2", "3")).toContain("não compila");
    expect(captureProblem("3. $\\frac{1}{2}$ \\implies R. 2", "3. 1 2", "3")).toContain("não compila");
  });

  it("barra o que não se parece com o OCR do mesmo recorte", () => {
    const problema = captureProblem("1. $18\\% $ de $72$\nR. $12.96$", "1. 1% de 1,320 R.3.3\n2. 55% 08 100 R-63", "1");
    expect(problema).toContain("números");
    expect(captureProblem("3. Compro libros por veinte pesos", "3. Un padre plantea problemas a su hijo por cada problema resuelto", "3")).toContain("palavras");
  });

  it("exige o número do item, e o mesmo do perfil", () => {
    expect(captureProblem("$\\frac{1}{2}$ + 3 R. 5", "4. 1/2 + 3 R. 5", "4")).toContain("perdeu o número");
    expect(captureProblem("14. De $180^\\circ$ restar R. $3$", "4. De 180 restar R. 3", "4")).toContain("começa no item 14");
  });

  it("exige um item só: nada de k+1 no meio nem dois R.", () => {
    expect(captureProblem("32. 7,654,329 ha R. 765\n\n33. 1 008 R. 10", "32. 7,654,329 ha R. 765 33. 1 008 R. 10", "32")).toContain("item 33");
    expect(captureProblem("1. $1 + \\frac{1}{2}$ R. $\\frac{3}{2}$ $2 + 1$ R. $3$", "1. 1 + 1/2 R. 3/2 2 + 1 R. 3", "1")).toContain("respostas");
  });

  it("o R. que a visão copia do enunciado é invenção, no bloco com ou sem respostas (s27 p385 i4)", () => {
    expect(captureProblem("4. $1,268$ R. $1,268$", "4.\n1,268 ”", "4", true)).toContain("repete");
    expect(captureProblem("4. $1,268$ R. $1,268$", "4.\n1,268 ”", "4", false)).toContain("repete o enunciado inteiro");
    expect(captureProblem("3. $169$ R. $169$", "3. 169", "3", true)).toContain("repete");
    expect(captureProblem("3. $169$", "3. 169", "3", true)).toBeNull();
    // Resposta que só se parece com o enunciado, mas é outra coisa, passa.
    expect(captureProblem("23. $(c + d) - (m + n)$ R. $c + d - m - n$", "23. (c+d)-(m+n) R. c+d-m-n", "23")).toBeNull();
  });

  it("no bloco answerless, só o R. que repete um pedaço do enunciado é invenção; a visão certa passa (s07 p157 i23, s28 p364 i4)", () => {
    const todos: BlockReading = { read: 6, withAnswer: 6 };
    expect(captureProblem("23. $(3^5 \\cdot 3^6 \\cdot 3^{15}) \\div (3^9 \\cdot 3^{14})$ R. $27$", '23. (3? - 35-35) — (3*- 3")', "23", true, todos)).toBeNull();
    expect(captureProblem("4. $\\sqrt{162}$ R. $9\\sqrt{2}$", "4. [100 RR 9%", "4", true, todos)).toBeNull();
    expect(captureProblem("4. $\\sqrt{162}$ R. $9\\sqrt{2}$", "4. [100 RR 9%", "4", true)).toBeNull();
    expect(captureProblem("3. Hallar $169$ y $25$ R. $169$", "3. Hallar 169 y 25", "3", true, todos)).toContain("pedaço do enunciado");
  });

  it("no bloco answerless em que a maioria dos itens lidos pela visão não tem R., o R. é invenção", () => {
    const poucos: BlockReading = { read: 5, withAnswer: 1 };
    expect(captureProblem("4. $\\sqrt{162}$ R. $9\\sqrt{2}$", "4. [100 RR 9%", "4", true, poucos)).toContain("o bloco não imprime respostas");
    expect(captureProblem("4. $\\sqrt{162}$", "4. [100 RR 9%", "4", true, poucos)).toBeNull();
    // Metade ou mais com R.: o bloco imprime respostas.
    expect(captureProblem("4. $\\sqrt{162}$ R. $9\\sqrt{2}$", "4. [100 RR 9%", "4", true, { read: 4, withAnswer: 2 })).toBeNull();
    // Fora do bloco answerless a contagem não vale.
    expect(captureProblem("4. $\\sqrt{162}$ R. $9\\sqrt{2}$", "4. [100 RR 9%", "4", false, poucos)).toBeNull();
  });

  it("blockReadings conta os itens lidos pela visão e os que têm R., por bloco", () => {
    const um = approved("1", "1. 3", "1. $\\sqrt{9}$ R. $3$");
    const dois = approved("2", "2. 4", "2. $\\sqrt{16}$");
    const itens = [um[0]!, um[1]!, { ...dois[1]!, key: "Q2", id: "q2" }];
    expect(blockReadings(itens).get("G")).toEqual({ read: 2, withAnswer: 1 });
  });
});

/** Um item da proposta com o reconhecimento da visão, no estado em que a aprovação o recebe. */
function approved(itemNumber: string, ocr: string, vision: string | null, metadata: Record<string, string | number> = {}): ScanItem[] {
  const region = { pageNumber: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.03 }, role: "PRIMARY" as const };
  const base = {
    parentKey: null,
    title: null,
    printedPage: null,
    latex: null,
    needsMath: true,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    reviewState: "APPROVED" as const,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN" as const,
    aiDecision: null,
    documentNodeId: null,
    approvedAt: null,
    regions: [region],
    pageNumber: 1,
  };
  const group = { ...base, id: "g", key: "G", kind: "EXERCISE_GROUP" as const, originalLabel: "Ejercicio 1", number: "1", text: "Ejercicio 1", metadata: {}, sortOrder: 0, mathResult: null, proposed: { kind: "EXERCISE_GROUP" as const, parentKey: null, title: null, originalLabel: "Ejercicio 1", number: "1", regions: [region], text: "Ejercicio 1", latex: null, confidence: 0.9 } };
  const question: ScanItem = {
    ...base,
    id: "q",
    key: "Q",
    parentKey: "G",
    kind: "QUESTION",
    originalLabel: `${itemNumber}.`,
    number: itemNumber,
    text: ocr,
    metadata: { captureGuard: 1, answerMark: "R.", ...metadata },
    sortOrder: 1,
    mathResult:
      vision === null
        ? null
        : { latex: vision, confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-01-01T00:00:00Z" },
    proposed: { kind: "QUESTION", parentKey: "G", title: null, originalLabel: `${itemNumber}.`, number: itemNumber, regions: [region], text: ocr, latex: null, confidence: 0.9 },
  };
  return [group, question];
}

const planOf = (items: ScanItem[]) =>
  planApproval({ items, profile: { id: profile.id, version: profile.version, defaultQuestionType: "DISCURSIVE" }, destinationId: null, includeSuggested: false, existingNodes: [], existingAnchors: [] });
const questionOf = (items: ScanItem[]) => {
  const step = planOf(items).steps.find((s) => s.type === "createNode" && s.kind === "QUESTION");
  return step?.type === "createNode" ? step.question : null;
};

describe("a aprovação com as travas", () => {
  it("a visão que passa vira o enunciado, e a resposta sai do R. (também com o R. dentro de $)", () => {
    const question = questionOf(approved("19", "19.\nR.257", "19. $(\\frac{1}{2}-\\frac{1}{3})-\\frac{1}{6}$ $R. 0$"));
    expect(question?.flagged).toBeNull();
    expect(question?.statementLatex).toContain("\\frac{1}{6}");
    expect(question?.statementLatex).not.toContain("R.");
  });

  it("a visão que não passa cede ao texto do OCR, e a questão vai a Com problema com a tag captura-revisar", () => {
    const items = approved("1", "1. 1% de 1,320 R.3.3\n2. 55% de 100 R. 55", "1. $18\\%$ de $72$ R. $12.96$");
    const question = questionOf(items);
    expect(question?.flagged).toContain("captura:");
    expect(question?.flagged).toContain("números");
    expect(question?.statementLatex).toContain("1,320");
    expect(question?.statementLatex).not.toContain("12.96");
    expect(question?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
    expect(question?.marks?.invalid).toBe(true);
    // O item guardado não muda: a saída da visão continua lá.
    expect(items[1]!.mathResult?.latex).toContain("12.96");
  });

  it("nunca sai LaTeX que não compila: o texto do OCR vai escapado", () => {
    const question = questionOf(approved("2", "2. 50% de 40 R. 20", "2. $50\\%$ de 40 ① R. 20"));
    expect(question?.flagged).toContain("não compila");
    expect(question?.statementLatex).toContain("50\\%");
  });

  it("o que a pessoa revisou vale como ela deixou, e o item de outro perfil não muda", () => {
    const revisado = approved("1", "1. 1% de 1,320 R.3.3", "1. $18\\%$ de $72$ R. $12.96$");
    const withReview = revisado.map((item) => (item.kind === "QUESTION" ? { ...item, reviewedLatex: "1. $1\\%$ de $1{,}320$ R. $13{,}2$" } : item));
    expect(guardCapture(withReview[1]!).problems).toEqual([]);
    const sem = approved("1", "1. 1% de 1,320 R.3.3", "1. $18\\%$ de $72$", { }).map((item) => ({ ...item, metadata: { ...item.metadata, captureGuard: undefined as never } }));
    expect(guardCapture(sem[1]!).item).toBe(sem[1]);
  });

  it("a célula da grade que a visão não leu (sem texto do OCR) vai a Com problema", () => {
    const question = questionOf(approved("7", "", null, { captureNeedsVision: 1 }));
    expect(question?.flagged).toContain("não tem texto do OCR");
  });

  it("o item que o perfil marcou para revisão (instrução com lixo, caixa inteira) vai a Com problema mesmo sem visão", () => {
    const question = questionOf(approved("1", "1. 3 R. 2", null, { captureReview: "a caixa inteira é um item: o OCR não sustentou a numeração" }));
    expect(question?.flagged).toContain("caixa inteira");
    expect(question?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
  });

  it("o bloco answerless em que a visão leu o R. certo: a visão entra e a resposta sai do enunciado (s07 p157 i23)", () => {
    const items = approved("23", '23. (3? - 35-35) — (3*- 3")', "23. $(3^5 \\cdot 3^6 \\cdot 3^{15}) \\div (3^9 \\cdot 3^{14})$ R. $27$", { answerless: 1, answerMark: undefined as never });
    const question = questionOf(items);
    expect(question?.flagged).toBeNull();
    expect(question?.statementLatex).toContain("3^{14}");
    expect(question?.statementLatex).not.toContain("R.");
  });

  it("enunciado vazio ou só o número vai a captura-revisar com o motivo (s26 p546 i4, s02 p266 i19)", () => {
    for (const items of [
      approved("4", "4. RS. 20%: A, 40%: a., 23%: 5. 10%", "4. $R. S. 26\\frac{2}{3}\\%; A., 40\\%; a., 23\\frac{1}{3}\\%; s., 10\\%$"),
      approved("19", "19.\nR.257", "19. $R. 44\\frac{1}{5}$"),
      approved("19", "19.\nR.257", null),
      approved("4", "4.", null),
    ]) {
      const question = questionOf(items);
      expect(question?.flagged).toContain("enunciado ficou vazio");
      expect(question?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
      expect(question?.marks?.invalid).toBe(true);
    }
  });

  it("o enunciado que é só um número (169) não é vazio (s14 p200 i3)", () => {
    expect(questionOf(approved("3", "3. 169", null, { answerless: 1, answerMark: undefined as never }))?.flagged).toBeNull();
  });

  it("o OCR sem visão com fração estragada vai a captura-revisar (s21 p594 i78, s22 p482 i6, s24 p66 i8)", () => {
    for (const [number, ocr] of [
      ["78", "78. en partes invers. proporc. a AL slyel R. 317"],
      ["6", "6. De 5 T restar la suma de 2 T 1 qq 3 E 18 libras con 2 Y» 10 libras 14 onzas 7 adarmes.\nR2T170giae21bioaYad"],
      ["8", "8. M+n+p+0g=p+g+m+n=m+q9+p+npor.. R. La ley conmutativa."],
    ] as const) {
      const question = questionOf(approved(number, ocr, null));
      expect(question?.flagged).toContain("sinais de fração ou símbolo estragado");
      expect(question?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
    }
  });

  it("a visão barrada que deixa só o OCR estragado diz os dois motivos (s10 p311 i3)", () => {
    const question = questionOf(approved("3", "3. 0+ a RITZ\n1310 4+ 145 9 23 124\n241 1+ a\n3 Tel\nEee —- 2.7.9.16.41 3 — R.3.7.24.103. 127, 738\n3+ \" 1347 18 e 1 12 7' 30 37215", "3. $0 + \\frac{1}{1} + \\frac{1}{2} + \\frac{1}{3}$ R. $\\frac{1'2'7}{1'3'10}$"));
    expect(question?.flagged).toContain("números");
    expect(question?.flagged).toContain("sinais de fração ou símbolo estragado");
  });

});

describe("os sinais de OCR estragado", () => {
  it("pega a fração e o símbolo estragados, com os textos reais", () => {
    expect(ocrDamage("78. en partes invers. proporc. a AL slyel R. 317", "78")).toContain("sigla solta");
    expect(ocrDamage("6. De 5 T restar la suma de 2 T 1 qq 3 E 18 libras\nR2T170giae21bioaYad", "6")).toContain('"R." vazia ou com lixo');
    expect(ocrDamage("8. M+n+p+0g=p+g+m+n=m+q9+p+npor.. R. La ley conmutativa.", "8")).toContain("colados numa expressão");
    expect(ocrDamage("7. 47 de los : de 33 R.117", "7")).toContain("entre artigos");
    expect(ocrDamage("7. Un hombre vende los í de su finca", "7")).toContain("entre artigos");
    expect(ocrDamage("9. El 1“ recibe $50 y el 2” $30", "9")).toContain("dígito colado");
    expect(ocrDamage("5. ¿Qué parte es 5 317 de 800? R.", "5")).toContain("número partido");
    expect(ocrDamage("1. 3 por 4 R.", "1")).toContain("vazia ou com lixo");
  });

  it("deixa passar o texto bom do OCR", () => {
    expect(ocrDamage("21. Una persona nació el 17 de junio de 1950 y al morir tenía 56 años 5 meses y 14 días de edad. Hallar\nla fecha de su muerte. R. 1 de diciembre de 2006", "21")).toBeNull();
    expect(ocrDamage("5. ¿Por qué cierto número de lápices es igual a cierto número de naranjas?\nR. Porque ambos conjuntos son coordinables.", "5")).toBeNull();
    expect(ocrDamage("72. Un padre plantea 12 problemas a su hijo. ¿Cuántos resolvió?\nR. Resolvió 9; no resolvió 3", "72")).toBeNull();
    expect(ocrDamage("4. ¿En qué sistema no se emplea subíndice? en el de base 10 de A y B R. Resolvió 9", "4")).toBeNull();
    expect(ocrDamage("9. Un CD de $33 vale los 3 de 40 R. 24", "9")).toBeNull();
    expect(ocrDamage("3. 169", "3")).toBeNull();
    expect(ocrDamage("", "3")).toBeNull();
  });
});
