import { describe, expect, it } from "vitest";

import { bodyPieceLatex, contentLatex, guardDigital, questionLatex } from "@modules/scan/domain/approval-latex";
import { planApproval } from "@modules/scan/domain/approval-plan";
import { CAPTURE_REVIEW_TAG, guardCapture } from "@modules/scan/domain/capture-guard";
import { isDigitalBook, mathStructureProblem } from "@modules/scan/domain/digital-capture-guard";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * A trava da captura do livro digital (a *Álgebra* de Baldor): a leitura da visão só entra quando
 * compila, tem o número do item, é um item só e se parece com a camada de texto do PDF. Os casos são
 * da varredura real (c20a43e3): cada texto é o que a camada deu, e cada leitura é a que a visão guardou.
 */

const region = { pageNumber: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.03 }, role: "PRIMARY" as const };

function make(kind: ScanItem["kind"], partial: Partial<ScanItem>): ScanItem {
  const base = {
    id: `id-${partial.key ?? "x"}`,
    key: partial.key ?? "x",
    parentKey: null,
    kind,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 418,
    printedPage: null,
    regions: [region],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    metadata: { digitalGuard: 1 },
    reviewState: "NEEDS_REVIEW" as const,
    sortOrder: 1,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN" as const,
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
    ...partial,
  } satisfies Omit<ScanItem, "proposed">;
  return {
    ...base,
    proposed: { kind, parentKey: base.parentKey, title: base.title, originalLabel: base.originalLabel, number: base.number, regions: base.regions, text: base.text, latex: base.latex, confidence: base.confidence },
  };
}

const vision = (latex: string) => ({ latex, confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-01-01T00:00:00Z" });

const question = (number: string, text: string, read: string | null, extra: Partial<ScanItem> = {}): ScanItem =>
  make("QUESTION", {
    key: `Q${number}`,
    parentKey: "G",
    number,
    originalLabel: `${number}.`,
    text,
    mathResult: read === null ? null : vision(read),
    metadata: { digitalGuard: 1, visionPrompt: "algebra-item", answerless: 1, ...(read === null && extra.latex == null ? {} : {}) },
    ...extra,
  });

const theory = (text: string, read: string | null, extra: Partial<ScanItem> = {}): ScanItem =>
  make("CONTENT", { key: "C1", parentKey: "S", text, mathResult: read === null ? null : vision(read), metadata: { digitalGuard: 1, visionPrompt: "algebra-teoria" }, ...extra });

describe("o livro digital é reconhecido", () => {
  it("pelo que o perfil põe, e pelo prompt nas varreduras feitas antes da trava", () => {
    expect(isDigitalBook({ digitalGuard: 1 })).toBe(true);
    expect(isDigitalBook({ visionPrompt: "algebra-item" })).toBe(true);
    expect(isDigitalBook({ visionPrompt: "algebra-teoria" })).toBe(true);
    expect(isDigitalBook({ visionPrompt: "aritmetica-item", captureGuard: 1 })).toBe(false);
    expect(isDigitalBook({})).toBe(false);
  });
});

describe("exercício lido pela visão", () => {
  it("o recorte sem o rótulo (`numberless`, a ANPEC 5ª ed.) não precisa abrir com o número do item", () => {
    const text = "Julgue as afirmativas. Em uma função f(x,y): a) A função marginal é: \uF8FF. b) Se F(y) é a função distribuição.";
    const read = "Julgue as afirmativas. Em uma função $f(x,y)$:\n\na) A função marginal é $f(x)$.\n\nb) Se $F(y)$ é a função distribuição.";
    const withLabel = question("3", text, read);
    expect(guardDigital(withLabel).problems.join(" ")).toMatch(/perdeu o número do item/);
    const numberless = question("3", text, read, { metadata: { digitalGuard: 1, numberless: 1 } });
    expect(guardDigital(numberless).problems).toEqual([]);
    expect(guardDigital(numberless).item).toBe(numberless);
  });

  it("a leitura boa entra (radical com índice, ex. 244 item 6)", () => {
    const item = question("6", "6. 6 18x y z3 4 5 ÷ 4 3x y z2 2 3", "6. $\\sqrt[6]{18x^3y^4z^5} \\div \\sqrt[4]{3x^2y^2z^3}$");
    const guarded = guardDigital(item);
    expect(guarded.problems).toEqual([]);
    expect(guarded.item).toBe(item);
  });

  it("a conta de frações com a camada trazendo os termos do vizinho passa (p. 228, item 12)", () => {
    const item = question(
      "12",
      "12. (m^3+ 6m^2 n+9m n^2)/(2m^2 n+7m n^2+3n^3) ×(4m^2− n^2)/(8m^2−2m n− n^2) ÷(m^3+27n^3)/(16m^2+8m n+ n^2) ⎛ a3 − a x2 a2 − x2 ⎞",
      "12. $\\frac{m^3 + 6m^2n + 9mn^2}{2m^2n + 7mn^2 + 3n^3} \\times \\frac{4m^2 - n^2}{8m^2 - 2mn - n^2} \\div \\frac{m^3 + 27n^3}{16m^2 + 8mn + n^2}$",
    );
    expect(guardDigital(item).problems).toEqual([]);
  });

  it("o dígito que não bate com a camada marca o item, e a leitura fica quando não há LaTeX do perfil (p. 418, item 17)", () => {
    // A camada tem o "6" do item vizinho: a leitura (^5) está certa, e o texto da camada em desordem seria pior.
    const item = question("17", "17. (√(m) −3√(n) ) 6", "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$");
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("expoente ou índice trocado");
    expect(guarded.problems.join(" ")).toContain("a leitura da visão ficou");
    expect(guarded.item.mathResult).not.toBeNull();
  });

  it("com LaTeX do perfil, o dígito que não bate faz a leitura ceder ao perfil", () => {
    const item = question("17", "17. (√(m) −3√(n) ) 6", "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$", { latex: "17. $(\\sqrt{m} - \\sqrt[3]{n})^6$" });
    const guarded = guardDigital(item);
    expect(guarded.item.mathResult).toBeNull();
    expect(guarded.problems.join(" ")).toContain("entrou o LaTeX do perfil");
  });

  it("o índice trocado de 4 por 5 e o expoente de 2 por 5 caem (p. 418, item 19)", () => {
    const item = question("19", "19. (x^- 3 +4√(y) ) 2", "19. $(x^{-3} + \\sqrt[4]{y})^5$");
    expect(guardDigital(item).problems.join(" ")).toContain("expoente ou índice trocado");
  });

  it("a letra que virou maiúscula cai (p. 63, item 2)", () => {
    const item = question("2", "2. 3x −[x + y −2x + y] 2m − [(m − n) − (m + n", "2. $3x - [X + y - 2x + y]$");
    expect(guardDigital(item).problems.join(" ")).toContain("maiúscula");
  });

  it("um item que a camada lê torto mas a visão leu inteiro não cai: a camada ganha os dígitos do vizinho (p. 381, item 6)", () => {
    const item = question(
      "6",
      "6. ⎛ 4 3⎞ 2 (3x^2y^3 − 7x^3y^2)^2 2 5 ⎛5x 7 3y 6 ⎞ 2",
      "6. $(3x^2y^3 - 7x^3y^2)^2$",
    );
    expect(guardDigital(item).problems).toEqual([]);
  });

  it("vários itens: outra linha numerada cai (p. 232, item 12)", () => {
    const item = question(
      "12",
      "12. 1 − + x x2 16 x − x 1 2b + c",
      "12. $\\frac{1 - \\frac{7}{x} + \\frac{12}{x^2}}{x - \\frac{16}{x}}$\n\n12.  Si $2b + c = 1$, entonces $c = 1 - 2b$.",
    );
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("juntou itens");
    expect(guarded.item.mathResult).toBeNull();
  });

  it("o item seguinte no meio da leitura cai", () => {
    const item = question("4", "4. 3x 9x 2 5", "4. $3x + 9x$ 5. $2x + 5$");
    expect(guardDigital(item).problems.join(" ")).toContain("juntou itens");
  });

  it("o número de outro item cai, e a leitura sem número cai", () => {
    expect(guardDigital(question("4", "4. 3x 9x 2 5", "5. $3x + 9x$")).problems.join(" ")).toContain("começa no item 5");
    expect(guardDigital(question("4", "4. 3x 9x 2 5", "$3x + 9x$")).problems.join(" ")).toContain("perdeu o número");
  });

  it("o número com a seção ('1.5') vale inteiro: o '1.' do capítulo não é o item 1, e o '1.6.' no meio é o item seguinte", () => {
    const sectioned = (read: string) => question("1.5", "1.5. Dados u = (1, 2, 3), v = (3, 2, 0) e w = (2, 0, 0), ache números", read, { originalLabel: "1.5." });
    expect(guardDigital(sectioned("1.5. Dados $u = (1, 2, 3)$, $v = (3, 2, 0)$ e $w = (2, 0, 0)$, ache números")).problems).toEqual([]);
    expect(guardDigital(sectioned("1.4. Dados $u = (1, 2, 3)$, $v = (3, 2, 0)$ e $w = (2, 0, 0)$, ache números")).problems.join(" ")).toContain("começa no item 1.4");
    expect(guardDigital(sectioned("1.5. Dados $u = (1, 2, 3)$, ache números 1.6. Dados $v$")).problems.join(" ")).toContain("juntou itens");
  });

  it("o exercício que perdeu as partes (item que atravessa a página, 20.15) cai com strictCoverage, e sem ele a leitura curta passa", () => {
    const text = "4. Sejam A, B operadores lineares não-negativos e X a raiz quadrada não-negativa de A. Prove: (a) AB e XBX têm o mesmo polinômio característico. (b) O operador XBX é não-negativo e determinante produto autovalores positivos operador. (c) Conclua que determinante maior ou igual unidade, particular, invertível, sempre.";
    const read = "4. Sejam $A, B$ operadores lineares não-negativos e $X$ a raiz quadrada não-negativa de $A$. Prove:\n\n(a) $AB$ e $XBX$ têm o mesmo polinômio característico.";
    expect(guardDigital(question("4", text, read, { metadata: { digitalGuard: 1, visionPrompt: "alglin-item", answerless: 1, strictCoverage: 1 } })).problems.join(" ")).toContain("perdeu texto do item");
    expect(guardDigital(question("4", text, read)).problems).toEqual([]);
  });

  it("o fechamento que sobra depois da conta já fechada cai (Bad math environment delimiter)", () => {
    expect(mathStructureProblem("a \\[ x = 1 \\] \\]")).toContain("não foi aberta");
    expect(mathStructureProblem("a \\[ x = 1 \\\\ y = 2 \\] e $z$")).toBeNull();
  });

  it('um "R." cai: o livro não imprime a resposta no item', () => {
    const item = question("4", "4. 3x 9x 2 5", "4. $3x + 9x$ R. $12x$");
    expect(guardDigital(item).problems.join(" ")).toContain('"R."');
  });

  it("LaTeX que não compila cai e o texto da camada entra escapado (p. 230, item 7 e item 12)", () => {
    for (const [text, read] of [
      ["7. x + 4 + x 5 x − 4 − x 4", "7. $\\frac{$x + 4 + \\frac{3}{x}$}{$x - 4 - \\frac{5}{x}$}"],
      ["12. a + 5 − a 8 7 1 + + a a2", "12. $\\frac{$a + 5 - \\frac{14}{a}$}{$1 + \\frac{8}{a} + \\frac{7}{a^2$}$"],
      ["13. 5b m2 2", "13. $5b^2m^2 \\over nn$"],
    ] as const) {
      const number = text.split(".")[0]!;
      const item = question(number, text, read);
      const guarded = guardDigital(item);
      expect(guarded.problems.join(" ")).toContain("não compila");
      const latex = questionLatex(guarded.item, [], false);
      expect(latex.statementLatex).not.toContain("\\frac");
      expect(latex.statementLatex).not.toContain("\\over");
    }
  });

  it("a leitura que cai cede ao LaTeX do perfil, quando o perfil tem um", () => {
    const item = question("17", "17. (√(m) −3√(n) ) 6", "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$ R. $2$", { latex: "17. $(\\sqrt{m} - \\sqrt[3]{n})^6$" });
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("entrou o LaTeX do perfil");
    expect(questionLatex(guarded.item, [], false).statementLatex).toContain("^6");
  });

  it("sem texto na camada não há com o que comparar: a leitura que compila entra (p. 347, item 15)", () => {
    const item = question("15", "15.", "15.  Resuelva: $3x - 5 = 10 - 2x$");
    expect(guardDigital(item).problems).toEqual([]);
  });

  it("o que a pessoa revisou vale como ela deixou", () => {
    const item = question("17", "17. (√(m) −3√(n) ) 6", "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$", { reviewedLatex: "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$" });
    expect(guardDigital(item).problems).toEqual([]);
  });
});

describe("exercício sem visão", () => {
  it("o texto linear do perfil não é 'estragado': (1)/(2) compila e entra sem aviso", () => {
    const item = question("16", "16. (1)/(2)a +(1)/(2)a", null, { latex: "16. $\\frac{1}{2}a +\\frac{1}{2}a$" });
    const guarded = guardDigital(item);
    expect(guarded.problems).toEqual([]);
    expect(questionLatex(guarded.item, [], false).statementLatex).toBe("$\\frac{1}{2}a +\\frac{1}{2}a$");
  });

  it("o LaTeX do perfil que não compila cai para o texto escapado, com o motivo", () => {
    const item = question("3", "3. 3√(8a^3 b) ÷4√(4a^2)", null, { latex: "3. \\sqrt[3]{8a^{3} b} \\div \\sqrt[4]{4a^{2}}" });
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("não compila");
    expect(questionLatex(guarded.item, [], false).statementLatex).not.toContain("\\sqrt");
  });

  it("o item que a geometria não explicou e a visão não leu vai à revisão", () => {
    const item = question("6", "6. 6 18x y z3 4 5 ÷ 4 3x y z2 2 3", null, { metadata: { digitalGuard: 1, visionPrompt: "algebra-item", captureNeedsVision: 1 } });
    expect(guardDigital(item).problems.join(" ")).toContain("a visão não o leu");
  });
});

describe("o que o pdflatex recusa e o latexProblem não vê", () => {
  it("o \\left sem o \\right na mesma fórmula cai (p. 227, item 4 do ex. 135)", () => {
    const item = question("4", "4. ⎜x + 2 ⎟ ÷⎜x + 3 ⎟ ⎝ x + 3⎠ ⎝ x + 4⎠", "4. $\\left( $ $x + \\frac{2}{x+3} $ $\\right) \\div \\left( $ $1 + \\frac{3}{x^2-4} $ $\\right)$");
    expect(guardDigital(item).problems.join(" ")).toContain("\\left e \\right");
  });

  it("o \\frac com um argumento só cai", () => {
    const item = question("2", "2. a 3 1 9 20 1 1 b", "2. $\\frac{1 + \\frac{1}{1}}$");
    expect(guardDigital(item).problems.join(" ")).toContain("argumento");
  });

  it("o acento de texto dentro da fórmula cai (\\^ no lugar do expoente)", () => {
    const item = question("14", "14. 2 1 1 3 5 x2 − y 3 4", "14. $(\\$x^2 - y\\^{-\\frac{1}{3}}\\$) ^4$");
    expect(guardDigital(item).problems.join(" ")).toContain("acento de texto");
  });

  it("a fração bem formada, com \\left...\\right e \\sqrt[3]{}, passa", () => {
    const item = question("3", "3. 3 (x −2 y) 4", "3. $\\left(\\sqrt[3]{x^2 - y}\\right)^4 + \\frac{3}{4}$");
    expect(guardDigital(item).problems).toEqual([]);
  });

  it("a instrução com as peças dos parênteses altos entra com a caixa [?], e a questão vai à revisão", () => {
    const item = question("1", "1. x2 + 4x", null, { latex: "1. $x^2 + 4x$", metadata: { digitalGuard: 1, visionPrompt: "algebra-item", answerless: 1, instruction: "Simplificar: ⎛ ⎞" } });
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("instrução");
    expect(guarded.item.metadata["instruction"]).not.toContain("⎛");
    // O item guardado não muda.
    expect(item.metadata["instruction"]).toBe("Simplificar: ⎛ ⎞");
  });

  it("o texto da camada (sem visão e sem LaTeX do perfil) com ⎛ ou ′ entra com [?], e a questão vai à revisão", () => {
    const item = question("5", "5. ⎛ a2 − b2 ⎞ ′", null);
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("não compila");
    expect(questionLatex(guarded.item, [], false).statementLatex).toContain("\\fbox{?}");
    expect(questionLatex(guarded.item, [], false).statementLatex).not.toContain("⎛");
  });

  it("a teoria sem visão com ⎛ no texto também recebe a nota e o [?]", () => {
    const piece = bodyPieceLatex(theory("⎛ x + 1 ⎞ texto da teoria", null));
    expect(piece).toMatch(/^% captura: .*não compila/);
    expect(piece).toContain("\\fbox{?}");
  });
});

describe("teoria", () => {
  it("a leitura boa entra, sem nota", () => {
    const item = theory("2 −1 −7 + 34 27 y = = 3 = 3 = 9", "y = \\frac{\\begin{vmatrix} 2 & -1 \\\\ 7 & -5 \\end{vmatrix}}{} = \\frac{-7+34}{3} = \\frac{27}{3} = 9");
    // Aqui a página tem o "5" do determinante? Não: a camada perdeu. Só a troca de dígitos cai.
    expect(guardDigital(item).problems.join(" ")).not.toContain("não compila");
  });

  it("a visão que perdeu a prosa da página cai para o texto da camada, com a nota de captura", () => {
    const item = theory(
      "como en el multiplicando falta el término en a3 1+ 0 − 2 + 4 y en el multiplicador falta el término en a2 escri- 1+ 0 − 6 + 2 − 7",
      "$1 + 0 - 2 + 4$\n$1 + 0 - 6 + 2 - 7$",
    );
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("perdeu texto da página");
    expect(contentLatex(item)).toContain("multiplicando");
    expect(contentLatex(item)).not.toContain("\\begin");
    const piece = bodyPieceLatex(item);
    expect(piece.split("\n")[0]).toMatch(/^% captura: .+\(p\. 418\)$/);
    expect(piece.split("\n").length).toBe(2);
  });

  it("a visão que não compila cai, e o que entra compila", () => {
    const item = theory("Efectuamos 3 4 2 6 2", "Efectuamos $\\frac{$3$}{4}$ \\sqrt");
    const guarded = guardDigital(item);
    expect(guarded.problems.join(" ")).toContain("não compila");
    expect(bodyPieceLatex(item)).toMatch(/^% captura: /);
  });

  it("o dígito trocado marca o trecho com a nota, e a leitura fica", () => {
    const item = theory("(a^- 1) 3 e mais texto de teoria aqui", "$(a^{-1})^2$ e mais texto de teoria aqui");
    expect(guardDigital(item).problems.join(" ")).toContain("expoente ou índice trocado");
    const piece = bodyPieceLatex(item);
    expect(piece).toMatch(/^% captura: .*expoente ou índice trocado/);
    expect(piece).toContain("(a^{-1})^2");
  });

  it("a frase do modelo ('a imagem está vazia') cai", () => {
    const item = theory("Si a los dos términos 3 4 5", "A imagem está vazia, não há o que transcrever.");
    expect(guardDigital(item).problems.join(" ")).toContain("frase do modelo");
  });

  it("sem problema a peça não leva comentário; e a peça sem visão com LaTeX do perfil que compila também não", () => {
    const item = theory("Así ,(m)/(n) equivale a m ÷ n.", null, { latex: "Así $,\\frac{m}{n}$ equivale a $m \\div n.$" });
    expect(bodyPieceLatex(item)).toBe("Así $,\\frac{m}{n}$ equivale a $m \\div n.$");
  });

  it("a teoria de outro livro (sem a marca) fica como estava", () => {
    const item = theory("(a^- 1) 3 texto", "$(a^{-1})^2$ texto", { metadata: {} });
    expect(guardDigital(item).problems).toEqual([]);
    expect(bodyPieceLatex(item)).toBe("$(a^{-1})^2$ texto");
  });
});

describe("a aprovação do livro digital", () => {
  const profile = { id: "book-baldor-algebra-v1", version: 1, defaultQuestionType: "DISCURSIVE" as const };
  const group = make("EXERCISE_GROUP", { key: "G", id: "g", originalLabel: "Ejercicio 1", number: "1", text: "Ejercicio 1", metadata: {}, sortOrder: 0, reviewState: "APPROVED" });
  const plan = (items: ScanItem[]) => planApproval({ items: [group, ...items], profile, destinationId: null, includeSuggested: true, existingNodes: [], existingAnchors: [] });
  const questionOf = (items: ScanItem[]) => {
    const step = plan(items).steps.find((s) => s.type === "createNode" && s.kind === "QUESTION");
    return step?.type === "createNode" ? step.question : null;
  };
  const approved = (item: ScanItem): ScanItem => ({ ...item, reviewState: "APPROVED" });

  it("a leitura que passa vira o enunciado, sem marca", () => {
    const q = questionOf([approved(question("6", "6. 6 18x y z3 4 5 ÷ 4 3x y z2 2 3", "6. $\\sqrt[6]{18x^3y^4z^5} \\div \\sqrt[4]{3x^2y^2z^3}$"))]);
    expect(q?.flagged).toBeNull();
    expect(q?.marks).toBeNull();
    expect(q?.statementLatex).toContain("\\sqrt[6]");
  });

  it("a leitura que não bate com a camada vai a Com problema com a tag captura-revisar e o motivo, e a leitura fica", () => {
    const q = questionOf([approved(question("17", "17. (√(m) −3√(n) ) 6", "17. $(\\sqrt{m} - \\sqrt[3]{n})^5$"))]);
    expect(q?.flagged).toContain("captura:");
    expect(q?.flagged).toContain("expoente ou índice trocado");
    expect(q?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
    expect(q?.marks?.invalid).toBe(true);
    expect(q?.statementLatex).toContain("^5");
  });

  it("a leitura que não serve (vários itens) cede ao texto da camada, com a tag", () => {
    const q = questionOf([approved(question("4", "4. 3x 9x 2 5", "4. $3x + 9x$ 5. $2x + 5$"))]);
    expect(q?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
    expect(q?.statementLatex).not.toContain("$3x + 9x$");
  });

  it("o LaTeX que não compila nunca entra", () => {
    const q = questionOf([approved(question("7", "7. x + 4 + x 5 x − 4 − x 4", "7. $\\frac{$x + 4 + \\frac{3}{x}$}{$x - 4 - \\frac{5}{x}$}"))]);
    expect(q?.flagged).toContain("não compila");
    expect(q?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
    expect(q?.statementLatex).not.toContain("\\frac");
  });

  it("o enunciado que ficou só com o número vai a captura-revisar", () => {
    const q = questionOf([approved(question("15", "15.", null, { metadata: { digitalGuard: 1, visionPrompt: "algebra-item", captureNeedsVision: 1 } }))]);
    expect(q?.flagged).toContain("enunciado ficou vazio");
    expect(q?.marks?.tags).toContain(CAPTURE_REVIEW_TAG);
  });

  it("o texto de teoria com a leitura que cai vai ao corpo com a nota", () => {
    const section = make("SECTION", { key: "S", id: "s", title: "Sec", originalLabel: "1", number: "1", text: "Sec", metadata: {}, sortOrder: 0, reviewState: "APPROVED" });
    const piece = approved(theory("como en el multiplicando falta el término en a3 1+ 0 − 2 + 4 y en el multiplicador falta el término", "$1 + 0 - 2 + 4$"));
    const steps = planApproval({ items: [section, piece], profile, destinationId: null, includeSuggested: true, existingNodes: [], existingAnchors: [] }).steps;
    const body = steps.find((s) => s.type === "appendBody");
    expect(body?.type === "appendBody" ? body.latex : "").toMatch(/^% captura: .*\(p\. 418\)\ncomo en el multiplicando/);
  });

  it("não regride a Aritmética: o item com captureGuard segue o caminho antigo", () => {
    const aritmetica = question("1", "1. 1% de 1,320 R.3.3", "1. $18\\%$ de $72$ R. $12.96$", {
      metadata: { captureGuard: 1, answerMark: "R.", visionPrompt: "aritmetica-item" },
    });
    const guarded = guardCapture(aritmetica);
    expect(guarded.problems.join(" ")).toContain("números");
    expect(guarded.item.mathResult).toBeNull();
  });
});

describe("ANPEC: os itens lidos à parte viram o enumerate da questão", () => {
  const stem = make("QUESTION", {
    key: "QUESTION:2006.3",
    parentKey: "G",
    number: "3",
    originalLabel: "Questão 3",
    text: "Avalie as opções:",
    needsMath: false,
    metadata: { digitalGuard: 1, visionIsSource: 1, numberless: 1, itemsApart: 1 },
  });
  const part = (letter: string, text: string, read: string | null): ScanItem =>
    make("ITEM", {
      key: `QUESTION:2006.3.${letter}`,
      parentKey: "QUESTION:2006.3",
      number: letter,
      originalLabel: `${letter})`,
      text: `${letter}) ${text}`,
      latex: `${letter}) ${text}`,
      needsMath: read !== null,
      mathResult: read === null ? null : vision(read),
      metadata: { digitalGuard: 1, visionIsSource: 1, readApart: 1 },
    });

  it("a leitura do item perde o marcador do livro, e o enumerate traz uma letra só por item", () => {
    const children = [
      part("a", "Seja xt = 0,5xt–1 + 3. Então, .", "$\\circ$ Seja $x_t = 0{,}5x_{t-1} + 3$. Então, $\\lim_{t\\to\\infty} x_t = 6$."),
      part("b", "Uma matriz A n×n é diagonalizável.", null),
      part("c", "Calcule a integral.", "$\\odot \\int_0^1 x\\,dx = \\tfrac12$."),
    ];
    const latex = questionLatex(stem, children, false).statementLatex;
    expect(latex).toBe(
      [
        "Avalie as opções:",
        "\\begin{enumerate}",
        "  \\item[a)] Seja $x_t = 0{,}5x_{t-1} + 3$. Então, $\\lim_{t\\to\\infty} x_t = 6$.",
        "  \\item[b)] Uma matriz A n×n é diagonalizável.",
        "  \\item[c)] $\\int_0^1 x\\,dx = \\tfrac12$.",
        "\\end{enumerate}",
      ].join("\n"),
    );
  });

  it("o divisor de subquestões reparte o enumerate pelas letras (nada de itens no enunciado)", async () => {
    await import("@modules/questions/domain/plugins");
    const { decideSubquestions } = await import("@modules/questions/domain/subquestion-split");
    const children = [part("a", "Primeiro item.", null), part("b", "Segundo item.", null), part("c", "Terceiro item.", null)];
    const statementLatex = questionLatex(stem, children, false).statementLatex;
    const decision = decideSubquestions({ type: "DISCURSIVE", statementLatex, answerLatex: "", solutionLatex: "", options: [] });
    expect(decision.kind).toBe("split");
    if (decision.kind !== "split") return;
    expect(decision.parts.map((p) => p.originalLabel)).toEqual(["a)", "b)", "c)"]);
    expect(decision.statementLatex).not.toMatch(/\\item|Primeiro item/);
  });
});
