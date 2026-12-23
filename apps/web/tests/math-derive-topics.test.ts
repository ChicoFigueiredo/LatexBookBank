import { describe, expect, it } from "vitest";

import { topicsOfBook, topicsOfPublication, parsePublicationMap } from "@modules/math-derive/domain/acervo";
import { BRAZILIAN_CONVENTION } from "@modules/math-derive/domain/numeric-convention";
import { HubCellTranscriber } from "@modules/math-derive/infrastructure/hub-cell-transcriber";
import { topicAddendum } from "@modules/math-derive/infrastructure/topic-addendum";

/** Uma questão comum de cálculo: o prompt dela não pode mudar (o cache das células é chaveado por ele). */
const items = [{ id: "cap01-s01.e1", tipo: "exercicio", rotulo: "1", latex: "\\int_0^1 x^2 dx", hash: "0000" }] as never[];

/**
 * A chave abaixo foi gerada pelo código de antes dos assuntos, para esta questão e as instruções "INSTRUÇÕES".
 * Se este teste falhar, o prompt de cálculo/estatística/álgebra/análise mudou e os livros já conferidos perdem
 * o cache (a IA seria chamada de novo para tudo).
 */
const OLD_KEY = "66004bdc8868e0786cf7fb1496a0f3c9b6997b5e66c1a0e636fe95dc7acec5f6";

const hub = () =>
  new HubCellTranscriber({ apiKey: "k", model: "anthropic/claude-haiku-5.5", instructions: "INSTRUÇÕES", cacheDir: null });

const systemOf = (topics: Parameters<typeof topicAddendum>[0]): string =>
  (hub().prepare(items, BRAZILIAN_CONVENTION, topics).body["messages"] as { content: string }[])[0]!.content;

describe("o prompt das células de quem não é Física nem EDO não mudou", () => {
  for (const topics of [undefined, []] as const) {
    const label = topics === undefined ? "sem assuntos" : "com a lista de assuntos vazia";

    it(`a chave do cache é a do código antigo (${label})`, () => {
      expect(hub().prepare(items, BRAZILIAN_CONVENTION, topics).key).toBe(OLD_KEY);
    });
  }

  it("o texto dos assuntos é vazio sem assunto", () => {
    expect(topicAddendum(undefined)).toBe("");
    expect(topicAddendum([])).toBe("");
  });
});

describe("Física e EDO acrescentam as regras novas, e só elas", () => {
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
    expect(hub().prepare(items, BRAZILIAN_CONVENTION, ["fisica"]).key).not.toBe(OLD_KEY);
  });

  it("EDO: o trecho da variável do livro, sem o das unidades", () => {
    const ode = systemOf(["edo"]);
    expect(ode.startsWith(plain)).toBe(true);
    expect(ode).toContain("(dy)/(dt)");
    expect(ode).toContain("y(0) = y_0");
    expect(ode).not.toContain("converter(");
    expect(hub().prepare(items, BRAZILIAN_CONVENTION, ["edo"]).key).not.toBe(OLD_KEY);
  });

  it("os dois assuntos juntos levam os dois trechos; a ordem não muda a chave", () => {
    const both = systemOf(["fisica", "edo"]);
    expect(both).toContain("converter(");
    expect(both).toContain("y(0) = y_0");
    const a = hub().prepare(items, BRAZILIAN_CONVENTION, ["fisica", "edo"]).key;
    expect(hub().prepare(items, BRAZILIAN_CONVENTION, ["edo", "fisica"]).key).toBe(a);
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
