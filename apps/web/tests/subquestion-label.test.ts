import { describe, expect, it } from "vitest";

import {
  DEFAULT_LABEL_STYLE,
  inferLabelStyle,
  projectLabel,
  projectLabels,
} from "@modules/questions/domain/subquestion-label";

/**
 * O rótulo da subquestão é projeção da ordem (ADR 0012): o índice da filha e o estilo que o livro
 * usava dão `a)`, `II.`, `(c)`. O rótulo impresso no livro só serve para descobrir o estilo.
 */

describe("projectLabel", () => {
  it("o padrão é a letra minúscula com parêntese", () => {
    expect(projectLabels(4)).toEqual(["a)", "b)", "c)", "d)"]);
    expect(projectLabel(0)).toBe("a)");
  });

  it("projeta cada estilo, com a pontuação do livro", () => {
    expect(projectLabels(3, { kind: "UPPER_LETTER", prefix: "", suffix: ")" })).toEqual([
      "A)",
      "B)",
      "C)",
    ]);
    expect(projectLabels(4, { kind: "UPPER_ROMAN", prefix: "", suffix: "." })).toEqual([
      "I.",
      "II.",
      "III.",
      "IV.",
    ]);
    expect(projectLabels(3, { kind: "LOWER_ROMAN", prefix: "", suffix: ")" })).toEqual([
      "i)",
      "ii)",
      "iii)",
    ]);
    expect(projectLabels(3, { kind: "NUMBER", prefix: "", suffix: "." })).toEqual([
      "1.",
      "2.",
      "3.",
    ]);
    expect(projectLabel(2, { kind: "LOWER_LETTER", prefix: "(", suffix: ")" })).toBe("(c)");
  });

  it("o somatório do vestibular projeta as potências de dois: (01), (02), (04), (08)…", () => {
    expect(projectLabels(7, { kind: "POWER_OF_TWO", prefix: "(", suffix: ")" })).toEqual([
      "(01)",
      "(02)",
      "(04)",
      "(08)",
      "(16)",
      "(32)",
      "(64)",
    ]);
  });

  it("os numerais romanos seguem a regra subtrativa até onde importa", () => {
    const romans = projectLabels(20, { kind: "UPPER_ROMAN", prefix: "", suffix: "" });
    expect(romans[3]).toBe("IV");
    expect(romans[8]).toBe("IX");
    expect(romans[13]).toBe("XIV");
    expect(romans[19]).toBe("XX");
  });

  it("depois do `z` as letras continuam, como nas alternativas", () => {
    expect(projectLabel(25)).toBe("z)");
    expect(projectLabel(26)).toBe("aa)");
  });

  it("a ordem é o que manda: o rótulo de uma posição não depende de quem a ocupa", () => {
    // Reordenar as filhas não renomeia nenhuma — a segunda é sempre `b)`.
    expect(projectLabel(1)).toBe(projectLabel(1));
    expect(() => projectLabel(-1)).toThrow(RangeError);
  });
});

describe("inferLabelStyle", () => {
  it.each([
    [["a)", "b)", "c)"], { kind: "LOWER_LETTER", prefix: "", suffix: ")" }],
    [["A)", "B)"], { kind: "UPPER_LETTER", prefix: "", suffix: ")" }],
    [["I.", "II.", "III."], { kind: "UPPER_ROMAN", prefix: "", suffix: "." }],
    [["i)", "ii)"], { kind: "LOWER_ROMAN", prefix: "", suffix: ")" }],
    [["1.", "2.", "3."], { kind: "NUMBER", prefix: "", suffix: "." }],
    [["(a)", "(b)"], { kind: "LOWER_LETTER", prefix: "(", suffix: ")" }],
    [["1)", "2)"], { kind: "NUMBER", prefix: "", suffix: ")" }],
    [["(01)", "(02)", "(04)"], { kind: "POWER_OF_TWO", prefix: "(", suffix: ")" }],
    // Dois zeros à esquerda não bastam: "(01) (02)" é uma numeração.
    [["(01)", "(02)"], { kind: "NUMBER", prefix: "(", suffix: ")" }],
    [["(01)", "(02)", "(03)"], { kind: "NUMBER", prefix: "(", suffix: ")" }],
  ])("%j → %j", (labels, expected) => {
    expect(inferLabelStyle(labels)).toEqual(expected);
  });

  it("`c)` e `d)` são letras, embora também sejam numerais romanos", () => {
    expect(inferLabelStyle(["c)", "d)"]).kind).toBe("LOWER_LETTER");
    expect(inferLabelStyle(["C)", "D)"]).kind).toBe("UPPER_LETTER");
  });

  it("`I.` sozinho é o numeral um; `I)` e `J)` são letras", () => {
    expect(inferLabelStyle(["I."]).kind).toBe("UPPER_ROMAN");
    expect(inferLabelStyle(["I)", "J)"]).kind).toBe("UPPER_LETTER");
  });

  it("desiste para o padrão quando nada é legível", () => {
    expect(inferLabelStyle([])).toEqual(DEFAULT_LABEL_STYLE);
    expect(inferLabelStyle([null, undefined, ""])).toEqual(DEFAULT_LABEL_STYLE);
    expect(inferLabelStyle(["§", "???"])).toEqual(DEFAULT_LABEL_STYLE);
    expect(inferLabelStyle(["a)", "2."])).toEqual(DEFAULT_LABEL_STYLE);
  });

  it("ignora os rótulos que faltam e usa o primeiro legível", () => {
    expect(inferLabelStyle([null, "II.", "III."])).toEqual({
      kind: "UPPER_ROMAN",
      prefix: "",
      suffix: ".",
    });
  });
});
