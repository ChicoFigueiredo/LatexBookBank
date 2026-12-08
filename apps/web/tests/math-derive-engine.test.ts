import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { ConferCalcCell } from "@modules/math-derive/domain/engine";
import { RodadaLivroEngine } from "@modules/math-derive/infrastructure/rodada-livro-engine";

/**
 * O motor de verdade, pelo `rodada_livro --conferir` do Math Derive. Só roda quando
 * `MATH_DERIVE_DIR` aponta para um repositório com o programa compilado: a suíte não depende do
 * Math Derive, mas quem o tem confere aqui o contrato (a mesma função que o pacote wasm exporta).
 */
const executable = process.env["MATH_DERIVE_DIR"]
  ? `${process.env["MATH_DERIVE_DIR"]}/target/release/examples/rodada_livro`
  : null;

const cell = (chave: string, fonte: string, latex: string, esperado: ConferCalcCell["esperado"]): ConferCalcCell => ({
  tipo: "calculo",
  chave,
  item: chave.split("#")[0] as string,
  fonte,
  latex,
  esperado,
  livro_suspeito: false,
  suspeita: null,
});

describe.skipIf(executable === null || !existsSync(executable))("o motor do Math Derive (--conferir)", () => {
  it("dá o veredito, a paridade e a igualdade que o motor decidiu", async () => {
    const engine = new RodadaLivroEngine(executable as string);
    const results = await engine.confer("teste", "pt-BR-escolar", [
      cell("a#1", "9 ≠ 5", "9 \\neq 5", { tipo: "verdade", valor: "V" }),
      cell("b#1", "x² − 1", "x^2 - 1", { tipo: "valor", valor: "(x − 1)(x + 1)" }),
      cell("c#1", "1 + 1", "1 + 1", { tipo: "valor", valor: "3" }),
      cell("d#1", "2 + 2", "2 + 2", null),
      { tipo: "figura", chave: "e#0", papel: "venn", conjuntos: ["A", "B"], sombrear: null },
    ]);
    expect(results.get("a#1")).toMatchObject({ veredito: "ok", paridade: true, selo_unicode: "V" });
    expect(results.get("b#1")).toMatchObject({ veredito: "ok" });
    expect(results.get("b#1")?.igualdade_motor).toBeTruthy();
    expect(results.get("c#1")?.veredito).toBe("falhou");
    expect(results.get("d#1")?.veredito).toBe("sem_gabarito");
    expect(results.get("e#0")?.veredito).toBe("figura");
    expect(await engine.version()).toMatch(/^rodada_livro@/);
  });

  it("o perfil do Larson lê 2.5 como 2,5 e recusa 1,000", async () => {
    const engine = new RodadaLivroEngine(executable as string);
    const results = await engine.confer("larson", "en-US-highschool", [
      cell("a#1", "2.5 + 1", "2.5 + 1", { tipo: "valor", valor: "7/2" }),
      cell("b#1", "1,000 + 1", "1,000 + 1", { tipo: "valor", valor: "1001" }),
    ]);
    expect(results.get("a#1")?.veredito).toBe("ok");
    expect(results.get("b#1")?.veredito).not.toBe("ok");
  });
});
