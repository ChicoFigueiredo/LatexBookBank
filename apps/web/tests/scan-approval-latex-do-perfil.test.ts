import { describe, expect, it } from "vitest";

import { contentLatex, exampleBody, questionLatex, withBookParts } from "@modules/scan/domain/approval-latex";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * O LaTeX que o perfil monta da geometria do PDF digital (Álgebra do Baldor) vale na aprovação
 * quando não há revisão nem visão: revisado > visão > LaTeX do perfil (se difere do texto) > texto.
 */

function item(partial: Partial<ScanItem> & Pick<ScanItem, "key" | "kind">): ScanItem {
  const merged = {
    id: partial.key,
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 1,
    printedPage: null,
    regions: [],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    metadata: {},
    reviewState: "NEEDS_REVIEW" as const,
    sortOrder: 0,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN" as const,
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
    ...partial,
  };
  return {
    ...merged,
    proposed: {
      kind: merged.kind,
      parentKey: merged.parentKey,
      title: merged.title,
      originalLabel: merged.originalLabel,
      number: merged.number,
      regions: merged.regions,
      text: merged.text,
      latex: merged.latex,
      confidence: merged.confidence,
    },
  };
}

const vision = (latex: string) => ({
  latex,
  confidence: 0.9,
  alternatives: [],
  providerId: "p",
  model: "m",
  durationMs: 1,
  recognizedAt: "2026-01-01T00:00:00Z",
});

describe("teoria com o LaTeX do perfil", () => {
  const theory = (extra: Partial<ScanItem> = {}) =>
    item({
      key: "t1",
      kind: "CONTENT",
      text: "Así ,(m)/(n) equivale a m ÷ n.",
      latex: "Así $,\\frac{m}{n}$ equivale a $m \\div n.$",
      ...extra,
    });

  it("grava a fração do perfil, e não a do texto linear", () => {
    expect(contentLatex(theory())).toBe("Así $,\\frac{m}{n}$ equivale a $m \\div n.$");
  });

  it("o texto revisado manda: a pessoa editou o texto", () => {
    expect(contentLatex(theory({ reviewedText: "Así m/n vale 100%." }))).toBe("Así m/n vale 100\\%.");
  });

  it("o LaTeX revisado manda sobre tudo", () => {
    expect(contentLatex(theory({ reviewedLatex: "$x$" }))).toBe("$x$");
  });

  it("a visão manda sobre o LaTeX do perfil", () => {
    expect(contentLatex(theory({ mathResult: vision("$\\frac{a}{b}$ visão") }))).toBe("$\\frac{a}{b}$ visão");
  });

  it("não escapa de novo a prosa que o perfil já escapou", () => {
    const latex = contentLatex(
      item({ key: "t", kind: "CONTENT", text: "Cuesta $50 al 5% y (1)/(2)", latex: "Cuesta \\$50 al 5\\% y $\\frac{1}{2}$" }),
    );
    expect(latex).toBe("Cuesta \\$50 al 5\\% y $\\frac{1}{2}$");
  });

  it("tira o rótulo que está dentro da matemática ($1)$ Simplificar…)", () => {
    const latex = contentLatex(
      item({
        key: "t",
        kind: "CONTENT",
        text: "1) Simplificar (a)/(b)",
        latex: "$1)$ Simplificar $\\frac{a}{b}$",
        metadata: { leadLabel: "1)" },
      }),
    );
    expect(latex).toBe("Simplificar $\\frac{a}{b}$");
  });

  it("tira o rótulo que abre a própria fórmula ($1) a^{n}$ …)", () => {
    const latex = contentLatex(
      item({
        key: "t",
        kind: "CONTENT",
        text: "1) a^n − b^n es divisible",
        latex: "$1) a^{n} - b^{n}$ es divisible",
        metadata: { leadLabel: "1)" },
      }),
    );
    expect(latex).toBe("$a^{n} - b^{n}$ es divisible");
  });

  it("marca o negrito (D76) no LaTeX do perfil, com a prosa escapada", () => {
    const latex = contentLatex(
      item({
        key: "t",
        kind: "CONTENT",
        text: "1. Fracción es (1)/(2) del 5% total.",
        latex: "1. Fracción es $\\frac{1}{2}$ del 5\\% total.",
        metadata: { leadLabel: "1.", boldPhrases: ["Fracción"] },
      }),
    );
    expect(latex).toBe("\\textbf{Fracción} es $\\frac{1}{2}$ del 5\\% total.");
  });

  it("LaTeX igual ao texto (OCR): o resultado é o de sempre, texto escapado", () => {
    const same = item({ key: "t", kind: "CONTENT", text: "Vale 5% de 3 & 4", latex: "Vale 5% de 3 & 4" });
    expect(contentLatex(same)).toBe("Vale 5\\% de 3 \\& 4");
  });

  it("sem LaTeX do perfil (Aritmética): texto escapado", () => {
    const none = item({ key: "t", kind: "CONTENT", text: "Vale 5% de 3", latex: null });
    expect(contentLatex(none)).toBe("Vale 5\\% de 3");
  });

  it("o exemplo também usa o LaTeX do perfil", () => {
    const example = item({
      key: "e",
      kind: "EXAMPLE",
      originalLabel: "Ejemplo 1",
      text: "Ejemplo 1. (1)/(2) + (1)/(3)",
      latex: "Ejemplo 1. $\\frac{1}{2} + \\frac{1}{3}$",
    });
    expect(exampleBody(example)).toContain("\\frac{1}{2}");
  });
});

describe("questão com o LaTeX do perfil", () => {
  const question = (extra: Partial<ScanItem> = {}) =>
    item({
      key: "q11",
      kind: "QUESTION",
      number: "11",
      originalLabel: "11.",
      text: "11. (1)/(2)a +(1)/(2)a",
      latex: "11. $\\frac{1}{2}a +\\frac{1}{2}a$",
      ...extra,
    });

  it("o enunciado vem do LaTeX do perfil, sem o número do próprio item", () => {
    const result = questionLatex(question(), [], false);
    expect(result.statementLatex).toBe("$\\frac{1}{2}a +\\frac{1}{2}a$");
    expect(result.originalLatex).toBe("11. $\\frac{1}{2}a +\\frac{1}{2}a$");
  });

  it("o texto revisado manda", () => {
    const result = questionLatex(question({ reviewedText: "11. a/2 + a/2" }), [], false);
    expect(result.statementLatex).toBe("a/2 + a/2");
  });

  it("a visão manda sobre o perfil", () => {
    const result = questionLatex(question({ mathResult: vision("11. $\\dfrac{a}{2}$") }), [], false);
    expect(result.statementLatex).toBe("$\\dfrac{a}{2}$");
  });

  it("o LaTeX revisado manda sobre tudo", () => {
    const result = questionLatex(question({ reviewedLatex: "11. $z$" }), [], false);
    expect(result.statementLatex).toBe("$z$");
  });

  it("os itens filhos entram com o LaTeX do perfil, no \\item[rótulo]", () => {
    const parent = question({ text: "11. Sumar:", latex: "11. Sumar:" });
    const child = item({
      key: "q11a",
      kind: "ITEM",
      parentKey: "q11",
      originalLabel: "a)",
      number: "a",
      text: "a) (1)/(2) + (1)/(3)",
      latex: "a) $\\frac{1}{2} + \\frac{1}{3}$",
    });
    const result = questionLatex(parent, [child], false);
    expect(result.statementLatex).toContain("\\item[a)]");
    expect(result.statementLatex).toContain("$\\frac{1}{2} + \\frac{1}{3}$");
  });

  it("o item filho com LaTeX igual ao texto fica como sempre", () => {
    const parent = question({ text: "11. Sumar:", latex: null });
    const child = item({
      key: "q11a",
      kind: "ITEM",
      parentKey: "q11",
      originalLabel: "a)",
      number: "a",
      text: "a) 5% de 2",
      latex: "a) 5% de 2",
    });
    const result = questionLatex(parent, [child], false);
    expect(result.statementLatex).toContain("\\item[a)] 5\\% de 2");
  });

  it("separa o R. da resposta no LaTeX do perfil", () => {
    const source = question({
      text: "5. Compro (1)/(2) kg. R. 800",
      latex: "5. Compro $\\frac{1}{2}$ kg. R. $800$",
      number: "5",
      originalLabel: "5.",
      metadata: { answerMark: "R." },
    });
    const book = withBookParts(source, questionLatex(source, [], false));
    expect(book.latex.statementLatex).toBe("Compro $\\frac{1}{2}$ kg.");
    expect(book.answerLatex).toBe("$800$");
  });

  it("a instrução do bloco vai na frente, escapada, e o enunciado segue o LaTeX do perfil", () => {
    const source = question({ metadata: { instruction: "Simplificar 5%:" } });
    const book = withBookParts(source, questionLatex(source, [], false));
    expect(book.latex.statementLatex).toBe("Simplificar 5\\%: $\\frac{1}{2}a +\\frac{1}{2}a$");
  });

  it("alternativas na linha do LaTeX do perfil", () => {
    const source = question({
      text: "11. (1)/(2) vale? a) 1 b) 2",
      latex: "11. $\\frac{1}{2}$ vale? a) $1$ b) $2$",
    });
    const result = questionLatex(source, [], true);
    expect(result.statementLatex).toBe("$\\frac{1}{2}$ vale?");
    expect(result.options).toEqual(["$1$", "$2$"]);
  });

  it("LaTeX igual ao texto (OCR): o resultado é o de sempre", () => {
    const same = question({ text: "11. Vale 5% de 2", latex: "11. Vale 5% de 2" });
    expect(questionLatex(same, [], false).statementLatex).toBe("Vale 5\\% de 2");
    const none = question({ text: "11. Vale 5% de 2", latex: null });
    expect(questionLatex(none, [], false).statementLatex).toBe("Vale 5\\% de 2");
  });
});
