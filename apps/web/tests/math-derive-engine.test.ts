import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import type { ConferCalcCell } from "@modules/math-derive/domain/engine";
import { readableLatex, WasmEngine } from "@modules/math-derive/infrastructure/wasm-engine";
import { nodeWasmCall, nodeWasmEngine } from "@modules/math-derive/infrastructure/wasm-node-engine";
import { WasmNotebookEngine } from "@modules/math-derive/infrastructure/wasm-notebook-engine";

/** O motor de verdade: o pacote wasm do Math Derive, na thread do lote. */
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

describe("o motor wasm do Math Derive", () => {
  const engine = nodeWasmEngine();

  it("dá o veredito, a paridade e a igualdade que o motor decidiu", async () => {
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
    expect(await engine.version()).toMatch(/^0\.1\.\d+$/);
  });

  it("LaTeX com decimal e sem nenhum comando também tem paridade", async () => {
    const results = await engine.confer("sem comando", "pt-BR-escolar", [
      cell("a#1", "0,34 + 0,12", "0{,}34 + 0{,}12", { tipo: "valor", valor: "0,46", latex: "0{,}46" }),
      cell("b#1", "2^(6,931)", "2^{6{,}931}", null),
      cell("c#1", "e^(−2,40)", "e^{-2{,}40}", null),
      cell("d#1", "f^{(4)}(0)", "f^{(4)}(0)", null),
      cell("e#1", "0,5 · 2", "0{,}5 \\cdot 2", { tipo: "valor", valor: "1" }),
    ]);
    expect([...results.values()].map((r) => [r.chave, r.paridade])).toEqual(
      ["a#1", "b#1", "c#1", "d#1", "e#1"].map((chave) => [chave, true]),
    );
  });

  it("letra grega com índice em LaTeX também tem paridade", async () => {
    const results = await engine.confer("grego", "pt-BR-escolar", [
      cell("a#1", "2·λ_1 + 1", "2 \\cdot \\lambda_1 + 1", null),
      cell("b#1", "λ_32 := 36/5", "\\lambda_{32} := 36/5", null),
      cell("c#1", "β_2/σ_1", "\\frac{\\beta_{2}}{\\sigma_{1}}", null),
      cell("d#1", "sen(θ_1)", "\\sin\\theta_1", null),
      cell("e#1", "2·λ + 1", "2\\lambda + 1", null),
    ]);
    expect([...results.values()].map((r) => [r.chave, r.paridade])).toEqual(
      ["a#1", "b#1", "c#1", "d#1", "e#1"].map((chave) => [chave, true]),
    );
  });

  it("negrito, índice em texto, sistema em cases e unidade composta também têm paridade", async () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["2·A", String.raw`2 \cdot \mathbf{A}`],
      ["x_B + 1", String.raw`x_{\mathrm{B}} + 1`],
      ["resolver({x + y = 3; x - y = 1}; x; y)", String.raw`\text{resolver}(\begin{cases} x + y &= 3 \\ x - y &= 1 \end{cases}; x; y)`],
      ["9 m/s · 2", String.raw`9\,\mathrm{m/s} \cdot 2`],
      ["3 Ω·m", String.raw`3\,\mathrm{\Omega \cdot m}`],
    ];
    const cells = pairs.map(([fonte, latex], index) => cell(`q.e${index}#1`, fonte, latex, null));
    const results = await engine.confer("paridade", "pt-BR-escolar", cells);
    expect(cells.map((cell) => results.get(cell.chave)?.paridade)).toEqual(pairs.map(() => true));
  });

  it("a função por partes em cases vai ao motor como está", () => {
    const latex = String.raw`F(x) := \begin{cases} 0 & x < 0 \\ 1 & 2 \le x \end{cases}`;
    expect(readableLatex(latex)).toBe(latex);
  });

  it("o notebook lê o decimal sem comando como a conferência", async () => {
    const { results } = await new WasmNotebookEngine(nodeWasmCall()).run({
      formato: 1,
      titulo: "sem comando",
      perfil: "pt-BR-escolar",
      celulas: [{ ...cell("a#1", "1450/0,05", "1450/0{,}05", { tipo: "valor", valor: "29000" }) }],
    });
    expect(results).toMatchObject([{ chave: "a#1", veredito: "ok", paridade: true }]);
  });

  it("o perfil do Larson lê 2.5 como 2,5 e recusa 1,000", async () => {
    const results = await engine.confer("larson", "en-US-highschool", [
      cell("a#1", "2.5 + 1", "2.5 + 1", { tipo: "valor", valor: "7/2" }),
      cell("b#1", "1,000 + 1", "1,000 + 1", { tipo: "valor", valor: "1001" }),
    ]);
    expect(results.get("a#1")?.veredito).toBe("ok");
    expect(results.get("b#1")?.veredito).not.toBe("ok");
  });

  it("roda as células sem gabarito e devolve o notebook", async () => {
    const out = await engine.run("t", "pt-BR-escolar", [
      { tipo: "texto", fonte: "Proposição" },
      { tipo: "calculo", chave: "a#1", fonte: "9 ≠ 5" },
    ]);
    expect(out.linhas).toMatchObject([{ chave: "a#1", selo: "V" }]);
    expect(JSON.parse(out.ipynb)).toHaveProperty("cells");
  });

  it("entrada inválida é erro, e o motor segue atendendo", async () => {
    const repeated = cell("a#1", "1", "1", null);
    await expect(engine.confer("t", "pt-BR-escolar", [repeated, repeated])).rejects.toThrow(/recusou a entrada/);
    await expect(engine.version()).resolves.toMatch(/^0\.1\./);
  });

  it("quem passa do tempo é encerrado, e a chamada seguinte ganha outra thread", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lbb-engine-test-"));
    try {
      const script = join(dir, "lento.mjs");
      await writeFile(
        script,
        `import { parentPort } from "node:worker_threads";
         parentPort.on("message", ({ funcao }) => { if (funcao === "versao") parentPort.postMessage({ resultado: "ok" }); else for (;;) {} });`,
      );
      const slow = nodeWasmEngine(1_000, pathToFileURL(script));
      await expect(slow.confer("t", "pt-BR-escolar", [cell("a#1", "1", "1", null)])).rejects.toThrow(/passou de 1 s/);
      await expect(slow.version()).resolves.toBe("ok");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a entrada que o app manda ao motor", () => {
  const sent = async (session?: { area?: string }): Promise<Record<string, unknown>> => {
    let input = "";
    const engine = new WasmEngine(async (_funcao, entrada) => {
      input = entrada;
      return JSON.stringify({ resultados: [] });
    });
    await engine.confer("t", "en-US-highschool", [cell("a#1", "g(2)", "g(2)", null)], session);
    return JSON.parse(input) as Record<string, unknown>;
  };

  it("leva `area` no topo quando a sessão a tem", async () => {
    const entrada = await sent({ area: "calculo" });
    expect(entrada).toMatchObject({ formato: 1, titulo: "t", perfil: "en-US-highschool", area: "calculo" });
    expect(entrada["celulas"]).toHaveLength(1);
  });

  it("não leva o campo sem área, e nunca leva `letra_parenteses`", async () => {
    for (const session of [undefined, {}]) {
      const entrada = await sent(session);
      expect(entrada).not.toHaveProperty("area");
      expect(entrada).not.toHaveProperty("letra_parenteses");
    }
  });
});

describe("a área no motor de verdade", () => {
  it("em cálculo qualquer letra vira função (p(3)); fora dela, só f/g/h", async () => {
    const engine = nodeWasmEngine();
    const cells = [cell("a#1", "p(3) + 1", "p(3) + 1", null)];
    const semArea = (await engine.confer("t", "en-US-highschool", cells)).get("a#1");
    const calculo = (await engine.confer("t", "en-US-highschool", cells, { area: "calculo" })).get("a#1");
    const medio = (await engine.confer("t", "en-US-highschool", cells, { area: "ensino-medio" })).get("a#1");
    expect(semArea?.saida_unicode).toMatch(/^Erro: ambiguidade em 'p\(/);
    expect(medio?.saida_unicode).toMatch(/^Erro: ambiguidade em 'p\(/);
    expect(calculo?.saida_unicode).toBe("p(3) + 1");
  });
});
