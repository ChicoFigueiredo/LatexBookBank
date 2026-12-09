import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

/** Um executável de mentira que só guarda a `entrada.json` que recebeu, para ver o que o app manda. */
async function captureEntrada(session?: { area?: string }): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "lbb-engine-test-"));
  try {
    const fake = join(dir, "rodada_livro");
    const copy = join(dir, "copia.json");
    await writeFile(fake, `#!/bin/sh\ncp "$2" "${copy}"\n`, "utf8");
    await chmod(fake, 0o755);
    await new RodadaLivroEngine(fake).confer("t", "en-US-highschool", [cell("a#1", "g(2)", "g(2)", null)], session);
    return JSON.parse(await readFile(copy, "utf8")) as Record<string, unknown>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a entrada.json que o app grava", () => {
  it("leva `area` no topo quando a sessão a tem", async () => {
    const entrada = await captureEntrada({ area: "calculo" });
    expect(entrada).toMatchObject({ formato: 1, titulo: "t", perfil: "en-US-highschool", area: "calculo" });
    expect(entrada["celulas"]).toHaveLength(1);
  });

  it("não leva o campo sem área, e nunca leva `letra_parenteses`", async () => {
    for (const session of [undefined, {}]) {
      const entrada = await captureEntrada(session);
      expect(entrada).not.toHaveProperty("area");
      expect(entrada).not.toHaveProperty("letra_parenteses");
    }
  });
});

describe.skipIf(executable === null || !existsSync(executable))("a área no motor de verdade", () => {
  it("em cálculo qualquer letra vira função (p(3)); fora dela, só f/g/h", async () => {
    const engine = new RodadaLivroEngine(executable as string);
    const cells = [cell("a#1", "p(3) + 1", "p(3) + 1", null)];
    const semArea = (await engine.confer("t", "en-US-highschool", cells)).get("a#1");
    const calculo = (await engine.confer("t", "en-US-highschool", cells, { area: "calculo" })).get("a#1");
    const medio = (await engine.confer("t", "en-US-highschool", cells, { area: "ensino-medio" })).get("a#1");
    expect(semArea?.saida_unicode).toMatch(/^Erro: ambiguidade em 'p\(/);
    expect(medio?.saida_unicode).toMatch(/^Erro: ambiguidade em 'p\(/);
    expect(calculo?.saida_unicode).toBe("p(3) + 1");
  });
});
