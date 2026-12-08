import { describe, expect, it } from "vitest";

import { guardedLatex } from "@modules/scan/domain/resolution-latex";

describe("guardedLatex conserta antes de recusar", () => {
  it("a tabela com colunas a menos e o \\left sem \\right entram consertados, sem cair no texto da página", () => {
    const item = { mathResult: {}, latex: null, text: "" } as never;
    const raw = "$f\\left(x\\right) + g\\left(x$\n\n\\begin{tabular}{|c|c|}\n\\hline\n$a$ & $b$ & $c$ \\\\\n\\hline\n\\end{tabular}";
    const body = guardedLatex(raw, item, []);
    expect(body.problems).toEqual([]);
    expect(body.latex).toContain("\\begin{tabular}{|c|c|c|}");
    expect(body.latex).not.toContain("\\left");
  });
});
