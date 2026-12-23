import { describe, expect, it } from "vitest";

import { scoreCalibration } from "../scripts/placar-calibracao";

const truth = (valor: string) => ({ tipo: "verdade", valor });
const ref = (chave: string, unicode: string, esperado: unknown = truth("V")) => ({ chave, unicode, esperado });
const run = (chave: string, unicode: string, verdict: string, valor = "V") => ({
  chave,
  unicode,
  verdict,
  esperado: JSON.stringify(truth(valor)),
  output: null,
});

describe("placar da calibração", () => {
  it("casa pela chave e separa erros, faltando e a mais", () => {
    const score = scoreCalibration(
      [ref("a#1", "7 > 3"), ref("a#2", "2 < 1"), ref("a#3", "1 = 1"), ref("a#4", "V(p) = V", null)],
      [run("a#1", "7>3", "ok"), run("a#2", "2 < 1", "falhou", "F"), run("a#4", "p", "sem_gabarito"), run("b#1", "x", "ok")],
    );
    expect(score).toMatchObject({ comGabarito: 3, acertos: 1, faltando: ["a#3"], aMais: ["b#1"] });
    expect(score.porVeredito).toEqual({ ok: 1, falhou: 1 });
    expect(score.erros.map((e) => e.chave)).toEqual(["a#2"]);
    expect(score.formulaDiferente).toEqual([]);
  });

  it("acusa o acerto com fórmula ou gabarito diferentes da referência", () => {
    const score = scoreCalibration([ref("a#1", "7 > 3")], [run("a#1", "3 < 7", "ok", "F")]);
    expect(score.acertos).toBe(1);
    expect(score.formulaDiferente).toEqual(["a#1"]);
    expect(score.gabaritoDiferente).toEqual(["a#1"]);
  });
});
