import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { topicsOfBook, topicsOfPublication, parsePublicationMap } from "@modules/math-derive/domain/acervo";
import { BRAZILIAN_CONVENTION } from "@modules/math-derive/domain/numeric-convention";
import { AnthropicCellTranscriber } from "@modules/math-derive/infrastructure/anthropic-cell-transcriber";
import { OllamaCellTranscriber } from "@modules/math-derive/infrastructure/ollama-cell-transcriber";
import { OpenRouterCellTranscriber } from "@modules/math-derive/infrastructure/openrouter-cell-transcriber";
import { topicAddendum } from "@modules/math-derive/infrastructure/topic-addendum";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Uma questão comum de cálculo: o prompt dela não pode mudar (o cache das células é chaveado por ele). */
const items = [{ id: "cap01-s01.e1", tipo: "exercicio", rotulo: "1", latex: "\\int_0^1 x^2 dx", hash: "0000" }] as never[];

/**
 * Os valores abaixo foram gerados pelo código ANTIGO (o commit anterior a este, extraído com `git archive`):
 * chave do cache, hash do `system`/corpo do pedido e nome do arquivo de cache, para esta questão e as
 * instruções "INSTRUÇÕES". Se este teste falhar, o prompt de cálculo/estatística/álgebra/análise mudou e os
 * livros já conferidos perdem o cache (a nuvem cobraria tudo de novo).
 */
const OLD = {
  anthropic: {
    key: "f79034388f2d1197fa3cc099d734e6e6edd6ce1f29ec98e87655642b78f89e31",
    system: "f81620287240fdc3b169192cde35d423a035705dce042dd3e10d3f584d1c6c84",
  },
  openrouter: {
    key: "66004bdc8868e0786cf7fb1496a0f3c9b6997b5e66c1a0e636fe95dc7acec5f6",
    body: "25c8d223ede7f0590fcd4912d9544f0399d9cc82c81008d1e22385729cf4062b",
  },
  ollama: {
    file: "8d3845c9fe912ca4abdb2f559885dd1d9277ad5b0384bee1017f2cc824fb39eb.json",
    body: "4c9529fa19e5bfc1b0c2ba5dc19de618abecb76baeb9071a3c2bfc7af9c5aeed",
  },
};

const anthropic = () =>
  new AnthropicCellTranscriber({ client: {} as never, model: "claude-haiku-5-5", effort: "low", instructions: "INSTRUÇÕES", cacheDir: null });
const openrouter = () =>
  new OpenRouterCellTranscriber({ apiKey: "k", model: "anthropic/claude-haiku-5.5", instructions: "INSTRUÇÕES", cacheDir: null, wait: async () => undefined });

describe("o prompt das células de quem não é Física nem EDO não mudou", () => {
  for (const topics of [undefined, []] as const) {
    const label = topics === undefined ? "sem assuntos" : "com a lista de assuntos vazia";

    it(`Anthropic: chave e system iguais aos do código antigo (${label})`, () => {
      const request = anthropic().prepare(items, BRAZILIAN_CONVENTION, topics);
      expect(request.key).toBe(OLD.anthropic.key);
      expect(sha((request.params.system as { text: string }[])[0]!.text)).toBe(OLD.anthropic.system);
    });

    it(`OpenRouter: chave e corpo iguais aos do código antigo (${label})`, () => {
      const request = openrouter().prepare(items, BRAZILIAN_CONVENTION, topics);
      expect(request.key).toBe(OLD.openrouter.key);
      expect(sha(JSON.stringify(request.body))).toBe(OLD.openrouter.body);
    });

    it(`Ollama: arquivo de cache e corpo iguais aos do código antigo (${label})`, async () => {
      const dir = await mkdtemp(join(tmpdir(), "lbb-topics-"));
      try {
        let sent = "";
        const fetchFn = (async (_url: string, init: { body: string }) => {
          sent = init.body;
          const celulas = [{ papel: "calculo", latex: "1", unicode: "1", esperado: null, origem: "" }];
          return { ok: true, json: async () => ({ message: { content: JSON.stringify([{ id: "cap01-s01.e1", celulas }]) } }) };
        }) as never;
        const t = new OllamaCellTranscriber({ baseUrl: "http://x", model: "m", instructions: "INSTRUÇÕES", cacheDir: dir, fetch: fetchFn });
        await t.transcribe(items, BRAZILIAN_CONVENTION, topics);
        expect(await readdir(dir)).toEqual([OLD.ollama.file]);
        expect(sha(sent)).toBe(OLD.ollama.body);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it("o texto dos assuntos é vazio sem assunto", () => {
    expect(topicAddendum(undefined)).toBe("");
    expect(topicAddendum([])).toBe("");
  });
});

describe("Física e EDO acrescentam as regras novas, e só elas", () => {
  const systemOf = (topics: Parameters<typeof topicAddendum>[0]): string =>
    (anthropic().prepare(items, BRAZILIAN_CONVENTION, topics).params.system as { text: string }[])[0]!.text;
  const plain = systemOf(undefined);

  it("Física: o prompt comum mais o trecho das unidades, com a chave do cache diferente", () => {
    const physics = systemOf(["fisica"]);
    expect(physics.startsWith(plain)).toBe(true);
    expect(physics).toContain("F = 2,0 kg · 9,8 m/s²");
    expect(physics).toContain("converter(60 km/h; m/s)");
    expect(physics).toContain("(150 km)/(2,5 h)");
    expect(physics).toContain("k_B");
    expect(physics).toContain("12\\,\\mathrm{m/s}");
    expect(physics).not.toContain("y(0) = y_0");
    expect(anthropic().prepare(items, BRAZILIAN_CONVENTION, ["fisica"]).key).not.toBe(OLD.anthropic.key);
  });

  it("EDO: o trecho da variável do livro, sem o das unidades", () => {
    const ode = systemOf(["edo"]);
    expect(ode.startsWith(plain)).toBe(true);
    expect(ode).toContain("(dy)/(dt)");
    expect(ode).toContain("y(0) = y_0");
    expect(ode).not.toContain("converter(");
    expect(openrouter().prepare(items, BRAZILIAN_CONVENTION, ["edo"]).key).not.toBe(OLD.openrouter.key);
  });

  it("os dois assuntos juntos levam os dois trechos; a ordem não muda a chave", () => {
    const both = systemOf(["fisica", "edo"]);
    expect(both).toContain("converter(");
    expect(both).toContain("y(0) = y_0");
    const a = anthropic().prepare(items, BRAZILIAN_CONVENTION, ["fisica", "edo"]).key;
    expect(anthropic().prepare(items, BRAZILIAN_CONVENTION, ["edo", "fisica"]).key).toBe(a);
  });
});

describe("os assuntos vêm da área e da coleção, nunca do texto", () => {
  it("Física e EDO por coleção; o resto é vazio", () => {
    expect(topicsOfBook("halliday-fundamentos", "v02")).toEqual(["fisica"]);
    expect(topicsOfBook("feynman-dicas", "v01")).toEqual(["fisica"]);
    expect(topicsOfBook("boyce-diprima", "v01")).toEqual(["edo"]);
    expect(topicsOfBook("apostila-motta-edo", "v01")).toEqual(["edo"]);
    for (const [colecao, grupo] of [["stewart", "v01"], ["larson-farber", "v01"], ["boldrini", "v01"], ["elon-analise-real", "v01"], ["fme", "v11"], ["apostila-kroton-cdi", "v01"], ["constructor", "v01"]] as const) {
      expect(topicsOfBook(colecao, grupo)).toEqual([]);
    }
  });

  it("pela publicação: fora do mapa, ou sem mapa, é o prompt comum", () => {
    const map = parsePublicationMap(JSON.stringify({ publicacoes: { a: "ramalho/v01", b: "stewart/v02" } }));
    expect(topicsOfPublication(map, "a")).toEqual(["fisica"]);
    expect(topicsOfPublication(map, "b")).toEqual([]);
    expect(topicsOfPublication(map, "z")).toEqual([]);
    expect(topicsOfPublication(undefined, "a")).toEqual([]);
  });
});
