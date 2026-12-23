import { describe, expect, it } from "vitest";

import type { ConferCalcCell, EngineResult } from "@modules/math-derive/domain/engine";
import {
  applyNumericRules,
  matchByRules,
  ruleMatchOfNotes,
} from "@modules/math-derive/domain/numeric-rules";
import { WasmEngine } from "@modules/math-derive/infrastructure/wasm-engine";

/** Casos reais do diagnóstico de 23/12/2026: fonte, resposta do livro e Saída do motor. */
type Case = readonly [source: string, expected: string, output: string];

const value = ([source, expected, output]: Case) =>
  matchByRules({ source, expected: { tipo: "valor", valor: expected }, output })?.rule ?? null;
const truth = (source: string, expected: "V" | "F", output: string) =>
  matchByRules({ source, expected: { tipo: "verdade", valor: expected }, output })?.rule ?? null;

describe("regras numéricas da Conferência", () => {
  it.each<Case>([
    ["0.20 · 8 · 2.5", "4.0 m/s", "4"],
    ["600 · (300/400)", "450 cal", "450"],
    ["0.40/0.020", "20 A", "20"],
    ["6.00·sqrt(5.00/500)", "0.600 m", "3/5"],
  ])("A1, unidade só de um lado: %s", (...c) => {
    expect(value(c)).toBe("A1");
  });

  it.each<Case>([
    ["√(integral((exp(x))^2; x; 0; 1))", "√((exp(2) − 1)/2)", "√(exp(1)^2 / 2 - 1/2)"],
    ["lim_{x → 3} (∛x - ∛3)/(x - 3)", "1/(3·∛9)", "3^(1/3) / 9"],
    [
      "resolver(F'(x) = 0; x)",
      "-1",
      "x = -1  [cobertura desconhecida: o solucionador algébrico não certifica]",
    ],
    ["Δx = (3 - 1)/8", "1/4", "x * Δ = 1/4"],
  ])("A2, outra escrita do mesmo valor: %s", (...c) => {
    expect(value(c)).toBe("A2");
  });

  it.each<Case>([
    ["250 · √((2 · 45.0)/9.8)", "758 m", "3750 * √2 / 7"],
    ["98.2 V · 3.69 A", "362 W", "362,358 V·A"],
    ["((0.200 mm)/(17.1 m))^2", "1.37 × 10^{-10}", "1/7310250000"],
    ["(120)^2/540", "26.7 Ω", "80/3"],
  ])("B1, arredondamento na última casa impressa: %s", (...c) => {
    expect(value(c)).toBe("B1");
  });

  it.each<Case>([
    ["2.50 · (3/2) · 8.314 · 50.0", "1560 J", "12471/8"],
    ["3600·√(1 - (4.00·10^7/(3·10^8))^2)", "3570 m", "240 * √221"],
    ["3.00 · 196.97 · 14.75", "8720", "3486369/400"],
  ])("B3, inteiro terminado em zero: %s", (...c) => {
    expect(value(c)).toBe("B3");
  });

  it.each<Case>([
    ["I = 3.00/200", "15.0 mA", "I = 3/200"],
    ["3600/(4.00·10^7)", "90.0 μs", "9/100000"],
    ["V = 4.00 × 10^6 · 2.50 × 10^-3", "10.0 kV", "V = 10000"],
  ])("C1, conversão de unidade exata: %s", (...c) => {
    expect(value(c)).toBe("C1");
  });

  it.each<Case>([
    [
      "8.85 · 10^(-12) · (1.5 · 10^(-4) · 2000 + 0.70 · 10^(-4) · 1500)",
      "3.6 pC",
      "14337/4000000000000000",
    ],
    [
      "t = C · R · ln(2) = (15.0 × 10^-6) · 20.0 · ln(2)",
      "0.208 ms",
      "t = C * R * ln(2) e C * R * ln(2) = 3 * ln(2) / 10000",
    ],
  ])("C2, conversão de unidade com arredondamento: %s", (...c) => {
    expect(value(c)).toBe("C2");
  });

  it.each([
    ["∑_{n=0}^{14} (5/4)^n > 100", "V", "29443836301/268435456 > 100"],
    ["(e^(-4) · 4^2)/2! = 2 · e^(-2)", "F", "8 / e^4 = 2 / e^2"],
    ["(ch(t))^2 - (sh(t))^2 = 1", "V", "(e^(-t) + e^t)^2 / 4 - (e^t - e^(-t))^2 / 4 = 1"],
    ["binomial(10 − 4 + 1; 4) = 35", "V", "35 = 35"],
  ] as const)("F, V/F numérico que o motor não decidiu: %s", (source, expected, output) => {
    expect(truth(source, expected, output)).toBe("F");
  });

  it("nome com número colado (`P0`) é uma variável, não P × 0 (errata do Ávila 1, p. 233)", () => {
    expect(truth("…", "V", "P0 * e^(81/20) = 3 * P0 / 2")).toBeNull();
    expect(truth("…", "V", "P0 * 3 / 2 = 3 * P0 / 2")).toBe("F");
  });

  it("F não confirma identidade com módulo de variável: os pontos são só positivos (errata do Ávila 1, p. 136)", () => {
    expect(truth("…", "V", "√(abs(x)) * x = x * √x")).toBeNull();
    expect(truth("…", "V", "|x| = x")).toBeNull();
  });

  it("F não aceita o V/F contrário", () => {
    expect(truth("binomial(7; 3) = 35", "F", "35 = 35")).toBeNull();
  });

  describe("travas", () => {
    it.each<Case>([
      ["m_π c^2 = 139 MeV", "139 MeV", "139 MeV"],
      ["x = 3", "3", "x = 3"],
      ["v_max = 9.80 m/s", "9.80 m/s", "v_max = 49/5 m/s"],
    ])("a equação com variável livre, sem cálculo, não vira ok: %s", (...c) => {
      expect(value(c)).toBeNull();
    });

    it.each<Case>([
      ["resolver(x^2 = 1; x)", "1", "x = -1 ou x = 1"],
      ["resolver(x^2 = 1; x)", "1", "x = -1, x = 1"],
      ["resolver(x^2 = 1; x)", "1", "x = -1; x = 1"],
      ["resolver(x^2 = 1; x)", "±1", "1"],
      ["2 + 3", "x > 5", "5"],
      ["x + 1 > 3", "2", "x > 2"],
    ])("várias soluções, desigualdade e ± ficam de fora: %s → %s", (...c) => {
      expect(value(c)).toBeNull();
    });

    it.each<Case>([
      ["100/3", "33.4", "100/3"], // passa de meia unidade da última casa impressa
      ["1,04", "1", "26/25"], // 4%: meia unidade, mas acima de 2%
      ["1/3 + 2/3", "2", "1"],
      ["2 · 5", "10 km", "3"],
    ])("o que não é arredondamento continua falhou: %s → %s", (...c) => {
      expect(value(c)).toBeNull();
    });

    it.each<Case>([
      ["f(-1/5)", "-1", "f(-(1 / 5))"],
      ["f''(x)", "2x - 9x^(-4)", "2 + 36 / x^5  (se x != 0)"],
      ["T = (2 · 4.48 eV)/(3 k)", "34600 K", "T = 224/75 eV/k  (se k != 0)"],
      ["a'(0)", "0.653 m/s³", "112g / 1681"],
    ])("casos rotulados como erro de verdade continuam falhou: %s", (...c) => {
      expect(value(c)).toBeNull();
    });
  });
});

const judged = (over: Partial<EngineResult>): EngineResult => ({
  chave: "cap01-s01.e1#1",
  item: "cap01-s01.e1",
  unicode: null,
  latex: null,
  esperado: { tipo: "valor", valor: "8.8 m/s" },
  gabarito_motor: null,
  selo_unicode: null,
  selo_latex: null,
  saida_unicode: "35/4",
  saida_latex: "35/4",
  notas: ["faltou a unidade"],
  veredito: "falhou",
  paridade: true,
  suspeita: null,
  ...over,
});

describe("applyNumericRules", () => {
  it("vira ok e registra a regra nas notas do resultado", () => {
    const result = applyNumericRules(judged({}), "2 · 7.0/1.6");
    expect(result.veredito).toBe("ok");
    expect(result.notas[0]).toBe("faltou a unidade");
    expect(ruleMatchOfNotes(result.notas)).toBe("bate por arredondamento");
  });

  it.each(["ok", "sem_gabarito", "gabarito_suspeito", "figura"] as const)(
    "não mexe no veredito %s",
    (veredito) => {
      const result = judged({ veredito });
      expect(applyNumericRules(result, "2 · 7.0/1.6")).toBe(result);
    },
  );

  it("não lê Saída de erro", () => {
    const result = judged({ saida_unicode: "Erro: divisão por zero" });
    expect(applyNumericRules(result, "1/0")).toBe(result);
  });

  it("o motor wasm aplica as regras com a fonte da célula", async () => {
    const engine = new WasmEngine(() =>
      Promise.resolve(JSON.stringify({ resultados: [judged({})] })),
    );
    const cell: ConferCalcCell = {
      tipo: "calculo",
      chave: "cap01-s01.e1#1",
      item: "cap01-s01.e1",
      fonte: "2 · 7.0/1.6",
      latex: "",
      esperado: { tipo: "valor", valor: "8.8 m/s" },
      livro_suspeito: false,
      suspeita: null,
    };
    const results = await engine.confer("t", "en-US-highschool", [cell]);
    expect(results.get(cell.chave)?.veredito).toBe("ok");
  });
});
