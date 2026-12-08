import { describe, expect, it } from "vitest";

import { digitalLatexProblem } from "@modules/scan/domain/digital-capture-guard";
import { repairLatex } from "@modules/scan/domain/latex-repair";

/**
 * Os defeitos que mais se repetiram na leitura do Solucionario do Larson (100 de 10.400 resoluções não
 * compilaram): `\left` sem `\right`, tabela com mais células que colunas, `&` fora de tabela.
 */
describe("repairLatex", () => {
  it("deixa como está o LaTeX que já está certo", () => {
    const ok = "$\\left(\\frac{a}{b}\\right) = 1$\n\n\\begin{tabular}{|c|c|}\n\\hline\n$x$ & $y$ \\\\\n\\hline\n\\end{tabular}";
    expect(repairLatex(ok)).toBe(ok);
  });

  it("tira o \\left e o \\right que não se fecham, e mantém o resto da conta", () => {
    const broken = "$f\\left(\\frac{\\pi}{6} + \\Delta t\\right) - f\\left(\\frac{\\pi}{6}$";
    const fixed = repairLatex(broken);
    expect(fixed).toBe("$f(\\frac{\\pi}{6} + \\Delta t) - f(\\frac{\\pi}{6}$");
    expect(digitalLatexProblem(broken)).not.toBeNull();
    expect(digitalLatexProblem(fixed)).toBeNull();
  });

  it("tira o \\right. do delimitador invisível junto com o \\right", () => {
    expect(repairLatex("$\\left\\{ a, b \\right.\\right)$")).toBe("$\\{ a, b )$");
  });

  it("dá à tabela as colunas que faltam ao cabeçalho", () => {
    const table = "\\begin{tabular}{|c|c|}\n\\hline\n$x$ & $1$ & $2$ & $3$ \\\\\n\\hline\n\\end{tabular}";
    expect(repairLatex(table)).toBe("\\begin{tabular}{|c|c|c|c|}\n\\hline\n$x$ & $1$ & $2$ & $3$ \\\\\n\\hline\n\\end{tabular}");
  });

  it("conta p{…} e @{…} do cabeçalho como o LaTeX conta", () => {
    const table = "\\begin{tabular}{p{2cm}@{ }c}\na & b & c \\\\\n\\end{tabular}";
    expect(repairLatex(table)).toBe("\\begin{tabular}{p{2cm}@{ }cc}\na & b & c \\\\\n\\end{tabular}");
    const ok = "\\begin{tabular}{p{2cm}@{ }c}\na & b \\\\\n\\end{tabular}";
    expect(repairLatex(ok)).toBe(ok);
  });

  it("escapa o & fora de tabela e respeita o de dentro (inclusive de matriz)", () => {
    expect(repairLatex("$f(\\theta)$ & 0.47 & 4.21")).toBe("$f(\\theta)$ \\& 0.47 \\& 4.21");
    const inside = "$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$";
    expect(repairLatex(inside)).toBe(inside);
    expect(repairLatex("$a \\& b$")).toBe("$a \\& b$");
  });
});

describe("digitalLatexProblem na resolução", () => {
  it("recusa o primo que o pdflatex não escreve", () => {
    expect(digitalLatexProblem("f ′ (x)")).toContain("U+2032");
  });
});
