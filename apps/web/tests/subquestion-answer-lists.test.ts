import { describe, expect, it } from "vitest";

import { letterOfLabel, splitJudgementAnswer } from "@modules/questions/domain/subquestion-answer-lists";

const letters = (n: number) => "abcdefghijkl".slice(0, n).split("");
const run = (answer: string, n: number) => {
  const split = splitJudgementAnswer(answer, letters(n));
  return split === null ? null : [...split.byLetter].map(([l, v]) => `${l}${v}`).join(" ");
};

describe("splitJudgementAnswer", () => {
  it("reconhece as duas listas explícitas, com o valor antes ou depois", () => {
    expect(run("a, b, e, f: falsas; c, d, g: verdadeiras", 7)).toBe("aF bF cV dV eF fF gV");
    expect(run("b, d, h: falsas; a, c, e, f, g: verdadeiras", 8)).toBe("aV bF cV dF eV fV gV hF");
    expect(run("d, g: falsos; a, b, c, e, f: verdadeiros", 7)).toBe("aV bV cV dF eV fV gF");
    expect(run("Verdadeiras: a, c. Falsas: b, d.", 4)).toBe("aV bF cV dF");
  });

  it("uma lista mais 'as demais' completa a outra", () => {
    expect(run("São verdadeiras: a, c, d. As demais são falsas.", 5)).toBe("aV bF cV dV eF");
    expect(run("a, c: falsas; as demais são verdadeiras", 3)).toBe("aF bV cF");
  });

  it("entende o 'e' como conjunção e como a letra e", () => {
    expect(run("verdadeiras: a, b, c e d; falsas: e", 5)).toBe("aV bV cV dV eF");
    expect(run("falsas: a, c, e; verdadeiras: b, d", 5)).toBe("aF bV cF dV eF");
  });

  it("a sequência posicional vale com o mesmo número de valores que de filhas", () => {
    expect(run("V, F, F, V, V", 5)).toBe("aV bF cF dV eV");
    expect(run("VFFV", 4)).toBe("aV bF cF dV");
    expect(run("V, F, F", 5)).toBeNull();
  });

  it("não reparte na ambiguidade", () => {
    // sem o valor: só as letras
    expect(run("a, b, c, f, g, h, i", 9)).toBeNull();
    expect(run("b, f: não; a, c, d, e: sim", 6)).toBeNull();
    // letra sem valor (h não aparece) e sem "as demais"
    expect(run("São proposições: a, b, c, d, e, f, g.\n\nSão verdadeiras: a, c, d, e, g.", 8)).toBeNull();
    expect(run("São verdadeiras: a, c", 4)).toBeNull();
    // letra repetida, letra de fora
    expect(run("verdadeiras: a, b; falsas: b, c", 3)).toBeNull();
    expect(run("verdadeiras: a, z; falsas: b", 2)).toBeNull();
    // "as demais" com o mesmo valor da lista, ou lista com os dois valores
    expect(run("verdadeiras: a; as demais são verdadeiras", 3)).toBeNull();
    expect(run("verdadeiras: a; falsas: b; as demais são falsas", 4)).toBeNull();
    // o resto da resposta é outra coisa (figura, texto)
    expect(run("a, d, e: falsas; b, c: verdadeiras\n\n\\begin{figure}[H]\\end{figure}", 5)).toBeNull();
    expect(run("a) crescente para $x$\nb) decrescente", 2)).toBeNull();
  });

  it("exige letras distintas e ao menos duas filhas", () => {
    expect(splitJudgementAnswer("verdadeiras: a", ["a"])).toBeNull();
    expect(splitJudgementAnswer("V, F", ["a", "a"])).toBeNull();
  });
});

describe("letterOfLabel", () => {
  it("lê a letra do rótulo do livro", () => {
    expect(letterOfLabel("a)")).toBe("a");
    expect(letterOfLabel("(b)")).toBe("b");
    expect(letterOfLabel("I.")).toBeNull();
    expect(letterOfLabel(null)).toBeNull();
  });
});
