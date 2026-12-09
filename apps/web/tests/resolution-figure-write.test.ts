import { describe, expect, it } from "vitest";

import { chooseTarget, figureBlock, figureMark, hasFigureMark, letterOfLabel, writeFigure } from "@modules/scan/domain/resolution-figure-write";
import { RESOLUTION_MARK, withoutResolution } from "@modules/scan/domain/resolution-write";

/** Como a figura entra na Resolução da questão: no ponto certo, uma vez só, e saindo junto com a importação. */

const key = "FIGURE:p51:171:356";
const block = figureBlock({ key, latexName: "sol-p51-171-356-ab12cd34.png", widthFraction: 0.22 });

describe("o bloco da figura", () => {
  it("é o ambiente figure das figuras dos Tomos, com a marca da figura antes", () => {
    expect(block).toBe(
      [
        "% [figura-do-livro:p51:171:356]",
        "\\begin{figure}[H]",
        "  \\centering",
        "  \\includegraphics[width=0.22\\textwidth]{sol-p51-171-356-ab12cd34.png}",
        "\\end{figure}",
      ].join("\n"),
    );
    expect(figureMark(key)).toBe("% [figura-do-livro:p51:171:356]");
  });

  it("sem fração, ou com fração abaixo de 0,15, o tamanho fica nos limites do LaTeX dos Tomos", () => {
    expect(figureBlock({ key, latexName: "a.png", widthFraction: undefined })).toContain("width=0.60\\textwidth");
    expect(figureBlock({ key, latexName: "a.png", widthFraction: 0.05 })).toContain("width=0.15\\textwidth");
  });
});

describe("a escrita da figura na Resolução", () => {
  const withParts = `${RESOLUTION_MARK}\n\n(a) First part.\n\n(b) Second part.\n\n(c) Third part.`;

  it("numa subquestão, a figura vai ao fim do trecho do livro", () => {
    const out = writeFigure(`${RESOLUTION_MARK}\n\n$y = 2x$`, { key, block, letter: "a", inChild: true });
    expect(out.outcome).toBe("written");
    expect(out.solutionLatex).toBe(`${RESOLUTION_MARK}\n\n$y = 2x$\n\n${block}`);
  });

  it("no texto inteiro da questão, a figura da parte (b) entra antes da linha (c)", () => {
    const out = writeFigure(withParts, { key, block, letter: "b" });
    expect(out.solutionLatex).toBe(
      `${RESOLUTION_MARK}\n\n(a) First part.\n\n(b) Second part.\n\n${block}\n\n(c) Third part.`,
    );
  });

  it("a figura que vem antes da primeira parte entra antes da (a)", () => {
    const out = writeFigure(withParts, { key, block, letter: null });
    expect(out.solutionLatex).toBe(
      `${RESOLUTION_MARK}\n\n${block}\n\n(a) First part.\n\n(b) Second part.\n\n(c) Third part.`,
    );
  });

  it("a figura da última parte, ou de um texto sem partes, vai ao fim", () => {
    expect(writeFigure(withParts, { key, block, letter: "c" }).solutionLatex).toBe(`${withParts}\n\n${block}`);
    expect(writeFigure(`${RESOLUTION_MARK}\n\n$y = 2x$`, { key, block, letter: null }).solutionLatex).toBe(
      `${RESOLUTION_MARK}\n\n$y = 2x$\n\n${block}`,
    );
  });

  it("não olha o texto que vem antes da marca do livro", () => {
    const before = `(b) escrito à mão\n\n${RESOLUTION_MARK}\n\nsó o livro`;
    expect(writeFigure(before, { key, block, letter: "a" }).solutionLatex).toBe(`${before}\n\n${block}`);
  });

  it("é idempotente: a Resolução que já tem a figura volta como está, mesmo com outro nome de arquivo", () => {
    const first = writeFigure(withParts, { key, block, letter: "b" });
    const renamed = figureBlock({ key, latexName: "sol-p51-171-356-ffffffff.png", widthFraction: 0.22 });
    const second = writeFigure(first.solutionLatex, { key, block: renamed, letter: "b" });
    expect(second.outcome).toBe("already");
    expect(second.solutionLatex).toBe(first.solutionLatex);
    expect(hasFigureMark(second.solutionLatex, key)).toBe(true);
    expect(hasFigureMark(second.solutionLatex, "FIGURE:p51:171:357")).toBe(false);
  });

  it("a parte que era só o gráfico (Resolução vazia) nasce com a marca do livro", () => {
    const out = writeFigure("", { key, block, letter: "a", inChild: true });
    expect(out.outcome).toBe("written");
    expect(out.solutionLatex).toBe(`${RESOLUTION_MARK}\n\n${block}`);
  });

  it("texto que não é do livro de resoluções não recebe a figura", () => {
    const out = writeFigure("Resolução escrita à mão.", { key, block, letter: null });
    expect(out.outcome).toBe("foreign");
    expect(out.solutionLatex).toBe("Resolução escrita à mão.");
  });

  it("a retirada da importação leva a figura junto", () => {
    const out = writeFigure(`antes\n\n${withParts}`, { key, block, letter: "b" });
    expect(withoutResolution(out.solutionLatex)).toBe("antes");
  });
});

describe("o destino da figura", () => {
  const parent = { nodeId: "n", questionId: "q", solutionLatex: "p" };
  const children = [
    { nodeId: "na", questionId: "qa", label: "(a)", solutionLatex: "" },
    { nodeId: "nb", questionId: "qb", label: "b)", solutionLatex: "x" },
  ];

  it("vai à subquestão da letra, se a questão a tem", () => {
    expect(chooseTarget(parent, children, "b")).toMatchObject({ questionId: "qb", nodeId: "nb", inChild: true });
    expect(chooseTarget(parent, children, "a")).toMatchObject({ questionId: "qa", inChild: true });
  });

  it("sem letra, ou com letra que nenhuma subquestão tem, vai à questão", () => {
    expect(chooseTarget(parent, children, null)).toMatchObject({ questionId: "q", inChild: false });
    expect(chooseTarget(parent, children, "c")).toMatchObject({ questionId: "q", inChild: false });
    expect(chooseTarget(parent, [], "a")).toMatchObject({ questionId: "q", inChild: false });
  });

  it("lê a letra do rótulo: (a) e a) sim, numeral não", () => {
    expect(letterOfLabel("(a)")).toBe("a");
    expect(letterOfLabel("b)")).toBe("b");
    expect(letterOfLabel("(ii)")).toBeNull();
    expect(letterOfLabel(null)).toBeNull();
  });
});
