import { describe, expect, it } from "vitest";

import {
  buildRenderBundle,
  buildSourceMap,
  locateBodyLine,
  type QuestionForRender,
} from "@modules/rendering/domain/build-render-bundle";
import { QUESTION_PREVIEW_PROFILE } from "@modules/rendering/domain/latex-profile";
import { buildPreviewModel } from "@modules/preview/domain/build-preview-model";

/**
 * A questão-pai compila com as filhas (ADR 0012): lista logo depois do enunciado, com o rótulo
 * projetado da ordem, e a resolução de cada filha no fim, depois da do pai.
 */

const question = (over: Partial<QuestionForRender> = {}): QuestionForRender => ({
  id: "q",
  type: "DISCURSIVE",
  statementLatex: "",
  solutionLatex: "",
  answerLatex: "",
  complementLatex: "",
  options: [],
  ...over,
});

const body = (input: QuestionForRender, includeSolution = false): string =>
  buildRenderBundle({
    jobId: "j",
    question: input,
    profile: QUESTION_PREVIEW_PROFILE,
    ...(includeSolution ? { includeSolution: true } : {}),
  }).sourceLatex;

const parent = question({
  statementLatex: "Classifique em V ou F.",
  solutionLatex: "Veja as partes.",
  subquestions: [
    question({
      id: "a",
      originalLabel: "a)",
      statementLatex: "$3 > 1$",
      solutionLatex: "Verdadeiro.",
      answerLatex: "V",
    }),
    question({
      id: "b",
      originalLabel: "b)",
      statementLatex: "$4 < 2$",
      answerLatex: "F",
    }),
  ],
});

describe("a questão-pai compila com as filhas", () => {
  it("as filhas entram como lista, em ordem, com o rótulo projetado", () => {
    expect(body(parent)).toBe(
      [
        "Classifique em V ou F.",
        "\\begin{enumerate}[itemsep=2pt, topsep=4pt]",
        "  \\item[{a)}] $3 > 1$",
        "  \\item[{b)}] $4 < 2$",
        "\\end{enumerate}",
      ].join("\n"),
    );
  });

  it("o rótulo vem da ordem e do estilo do livro, não do texto da filha", () => {
    const romanos = question({
      statementLatex: "Considere:",
      subquestions: [
        // O livro numerava com `II.` e `III.` (a I ficou no enunciado): a projeção recomeça em I.
        question({ originalLabel: "II.", statementLatex: "primeira" }),
        question({ originalLabel: "III.", statementLatex: "segunda" }),
      ],
    });

    const latex = body(romanos);
    expect(latex).toContain("\\item[{I.}] primeira");
    expect(latex).toContain("\\item[{II.}] segunda");
  });

  it("sem rótulo original, o padrão é `a)`", () => {
    const latex = body(
      question({
        statementLatex: "x",
        subquestions: [question({ statementLatex: "um" }), question({ statementLatex: "dois" })],
      }),
    );
    expect(latex).toContain("\\item[{a)}] um");
    expect(latex).toContain("\\item[{b)}] dois");
  });

  it("a neta entra dentro do item da filha, com a lista dela", () => {
    const comNeta = question({
      statementLatex: "Pai",
      subquestions: [
        question({
          originalLabel: "1.",
          statementLatex: "Filha",
          subquestions: [
            question({ originalLabel: "a)", statementLatex: "Neta 1" }),
            question({ originalLabel: "b)", statementLatex: "Neta 2" }),
          ],
        }),
      ],
    });

    expect(body(comNeta)).toBe(
      [
        "Pai",
        "\\begin{enumerate}[itemsep=2pt, topsep=4pt]",
        "  \\item[{1.}] Filha",
        "\\begin{enumerate}[itemsep=2pt, topsep=4pt]",
        "  \\item[{a)}] Neta 1",
        "  \\item[{b)}] Neta 2",
        "\\end{enumerate}",
        "\\end{enumerate}",
      ].join("\n"),
    );
  });

  it("as alternativas do pai vêm depois das subquestões", () => {
    const latex = body(
      question({
        type: "MULTIPLE_CHOICE",
        statementLatex: "Quais afirmações são verdadeiras?",
        options: [
          { id: "o1", statementLatex: "só I", isCorrect: true },
          { id: "o2", statementLatex: "I e II", isCorrect: false },
        ],
        subquestions: [
          question({ originalLabel: "I.", statementLatex: "afirmação um" }),
          question({ originalLabel: "II.", statementLatex: "afirmação dois" }),
        ],
      }),
    );

    expect(latex.indexOf("afirmação dois")).toBeLessThan(latex.indexOf("\\item só I"));
    expect(latex.indexOf("Quais afirmações")).toBeLessThan(latex.indexOf("afirmação um"));
  });

  it("um `]` do estilo do livro não fecha o rótulo do item", () => {
    const latex = body(
      question({
        statementLatex: "x",
        subquestions: [question({ originalLabel: "[a]", statementLatex: "um" })],
      }),
    );
    expect(latex).toContain("\\item[{[a]}] um");
  });

  it("a resolução das filhas vem depois da do pai, cada uma sob o rótulo dela", () => {
    const latex = body(parent, true);

    const pai = latex.indexOf("\\textbf{Resolução.} Veja as partes.");
    const filhaA = latex.indexOf("\\textbf{a)}");
    const filhaB = latex.indexOf("\\textbf{b)}");
    expect(pai).toBeGreaterThan(-1);
    expect(filhaA).toBeGreaterThan(pai);
    expect(filhaB).toBeGreaterThan(filhaA);

    expect(latex).toContain("\\textbf{Resolução.} Verdadeiro.");
    expect(latex).toContain("\\textbf{Resposta.} V");
    expect(latex).toContain("\\textbf{Resposta.} F");
    // A filha sem resolução não ganha "Resolução." vazia.
    expect(latex.match(/Resolução\./g)).toHaveLength(2);
  });

  it("a neta responde sob o caminho dos rótulos: o da filha e o dela", () => {
    const latex = body(
      question({
        statementLatex: "Pai",
        subquestions: [
          question({
            originalLabel: "I.",
            statementLatex: "Filha",
            subquestions: [
              question({ originalLabel: "a)", statementLatex: "Neta", answerLatex: "42" }),
            ],
          }),
        ],
      }),
      true,
    );

    expect(latex).toContain("\\textbf{I. a)}");
    expect(latex).toContain("\\textbf{Resposta.} 42");
    // A filha, que nada tem a dizer, não ganha título solto.
    expect(latex).not.toContain("\\textbf{I.}\n");
  });

  it("sem resolução pedida, nada das respostas das filhas vaza para o aluno", () => {
    const latex = body(parent, false);
    expect(latex).not.toContain("Resposta");
    expect(latex).not.toContain("Verdadeiro.");
  });

  it("a questão sem filhas compila **igual** a sempre — com a lista vazia ou sem ela", () => {
    const comum = question({
      type: "MULTIPLE_CHOICE",
      statementLatex: "Quanto é $2+2$?",
      solutionLatex: "É $4$.",
      options: [
        { id: "o1", statementLatex: "3", isCorrect: false },
        { id: "o2", statementLatex: "4", isCorrect: true },
      ],
    });

    for (const solution of [false, true]) {
      expect(body({ ...comum, subquestions: [] }, solution)).toBe(body(comum, solution));
    }
    expect(body(comum)).toBe(
      [
        "Quanto é $2+2$?",
        "\\begin{enumerate}[label=\\alph*), itemsep=2pt, topsep=4pt]",
        "  \\item 3",
        "  \\item 4",
        "\\end{enumerate}",
      ].join("\n"),
    );
  });

  it("o mapa do corpo atribui as linhas das filhas à origem `subquestions`, e as do pai ao campo", () => {
    const spans = buildSourceMap({
      jobId: "j",
      question: parent,
      profile: QUESTION_PREVIEW_PROFILE,
      includeSolution: true,
    });

    // Linha 1: o enunciado do pai. Linha 3: o item `a)`, que é de outra questão.
    expect(locateBodyLine(spans, 1)).toEqual({ origin: "statementLatex", line: 1 });
    expect(locateBodyLine(spans, 3)?.origin).toBe("subquestions");
  });
});

describe("o preview rápido da questão-pai", () => {
  const source = {
    statementLatex: "Classifique.",
    solutionLatex: "Do pai.",
    complementLatex: "",
    options: [],
    subquestions: [
      {
        originalLabel: "I.",
        statementLatex: "um",
        solutionLatex: "porque sim",
        complementLatex: "",
        options: [],
      },
      {
        originalLabel: "II.",
        statementLatex: "dois",
        solutionLatex: "",
        answerLatex: "F",
        complementLatex: "",
        options: [],
        subquestions: [
          {
            statementLatex: "dois-a",
            solutionLatex: "",
            answerLatex: "x",
            complementLatex: "",
            options: [],
          },
        ],
      },
    ],
  };

  it("projeta o rótulo da ordem, em qualquer profundidade", () => {
    const model = buildPreviewModel(source);

    expect(model.subquestions?.map((item) => item.label)).toEqual(["I.", "II."]);
    expect(model.subquestions?.[1]?.subquestions?.map((item) => item.label)).toEqual(["a)"]);
    expect(model.subquestions?.[1]?.answer).not.toEqual([]);
  });

  it("a questão sem filhas não ganha o campo", () => {
    const { subquestions: _omitted, ...comum } = source;
    void _omitted;

    expect("subquestions" in buildPreviewModel(comum)).toBe(false);
    expect("subquestions" in buildPreviewModel({ ...comum, subquestions: [] })).toBe(false);
  });
});
