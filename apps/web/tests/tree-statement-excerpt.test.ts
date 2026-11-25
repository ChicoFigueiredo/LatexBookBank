import { describe, expect, it } from "vitest";
import { statementExcerpt } from "@modules/document-tree/application/get-publication-tree";

describe("statementExcerpt: a linha da subquestão na árvore", () => {
  it("fração vira a/b, não os dois números colados", () => {
    expect(statementExcerpt("$\\frac{1}{2} < \\frac{3}{4}$ ou $5 \\mid 11$")).toBe("1/2 < 3/4 ou 5 | 11");
  });

  it("os símbolos que mudam o sentido ficam", () => {
    expect(statementExcerpt("$2 \\mid 4$ ou $2 \\mid (4 + 1)$")).toBe("2 | 4 ou 2 | (4 + 1)");
    expect(statementExcerpt("$3 \\cdot 7 \\neq 21$")).toBe("3 · 7 ≠ 21");
    expect(statementExcerpt("$\\sqrt{16} = 6$")).toBe("√16 = 6");
    expect(statementExcerpt("$x \\leq 2$ e $x \\geq -1$")).toBe("x ≤ 2 e x ≥ -1");
  });

  it("o resto do LaTeX continua sumindo", () => {
    expect(statementExcerpt("$\\mathbb{R}$ e \\textbf{texto}")).toBe("R e texto");
  });
});
