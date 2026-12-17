import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * *Matemática para Economistas* (Chiang e Wainwright): PDF escaneado em ~96 dpi, refeito em português com `ocrmypdf` (psm 4).
 * As páginas do fixture são trechos reais da camada refeita: a abertura dos capítulos 1 e 2, as seções 1.1, 2.1 a 2.4, os
 * exemplos em caixa da seção 2.3 e os blocos "EXERCÍCIO 2.3" e "EXERCÍCIO 2.4" (o primeiro cruza a página 41 para a 42), e as
 * "Respostas a exercícios selecionados" do fim.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/chiang.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (profileId: string, set: string) => buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("Chiang: o livro", () => {
  const items = itemsOf("book-chiang-v1", "principal");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("a abertura de capítulo dá o número (a camada o lê ou vale a sequência) e o nome", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("A natureza da economia matemática");
    expect(byKey.get("CHAPTER:2")?.title).toBe("Modelos econômicos");
  });

  it('a seção é "n.m Título", presa ao capítulo, e a cabeça corrente "2.3 O conceito de conjunto 15" não abre seção', () => {
    expect(byKey.get("SECTION:1.1")?.title).toBe("Economia matemática versus economia não-matemática");
    expect(byKey.get("SECTION:2.3")?.title).toBe("O conceito de conjunto");
    expect(byKey.get("SECTION:2.3")?.parentKey).toBe("CHAPTER:2");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.key)).toEqual(["SECTION:1.1", "SECTION:1.2", "SECTION:2.1", "SECTION:2.2", "SECTION:2.3", "SECTION:2.4", "SECTION:2.5"]);
  });

  it("o exemplo em caixa é seção:número, e o número que a camada erra vale a sequência", () => {
    const example = byKey.get("EXAMPLE:2.3:7")!;
    expect(example.kind).toBe("EXAMPLE");
    expect(example.parentKey).toBe("SECTION:2.3");
    expect(example.text).toContain("lei distributiva");
    const numbers = items.filter((item) => item.kind === "EXAMPLE" && item.key.startsWith("EXAMPLE:2.3:")).map((item) => Number.parseInt(item.key.split(":")[2]!, 10));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('"EXERCÍCIO 2.3" é o grupo da seção, e o número do problema recomeça em 1', () => {
    const group = byKey.get("GROUP:2.3")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    expect(group.originalLabel).toBe("2.3");
    for (let n = 1; n <= 9; n++) expect(byKey.get(`QUESTION:2.3:${n}`)?.parentKey).toBe("GROUP:2.3");
    expect(byKey.get("QUESTION:2.4:1")?.parentKey).toBe("GROUP:2.4");
    expect(byKey.get("QUESTION:2.4:8")).toBeDefined();
    expect(byKey.get("QUESTION:2.4:9")).toBeUndefined();
  });

  it("o problema que cruza a página guarda os dois recortes", () => {
    const question = byKey.get("QUESTION:2.3:8")!;
    expect(question.pageNumber).toBe(42);
    expect(question.text).toContain("subconjuntos");
  });

  it("a prosa fica na camada; o problema com conta vai à visão, com o prompt do problema", () => {
    const prose = byKey.get("QUESTION:2.3:6")!;
    expect(prose.needsMath).toBe(false);
    expect(prose.latex).toContain("diagramas de Venn");
    const sets = byKey.get("QUESTION:2.3:2")!;
    expect(sets.needsMath).toBe(true);
    expect(sets.metadata["visionPrompt"]).toBe("chiang-item");
    expect(byKey.get("EXAMPLE:2.3:7")?.metadata["visionPrompt"]).toBe("chiang-exemplo");
  });

  it("a orelha da página e a cabeça corrente não entram no texto dos itens", () => {
    for (const item of items) {
      expect(item.text).not.toMatch(/WAINWRIGHT/);
      expect(item.text).not.toMatch(/ELSEVIER/);
    }
  });

  it("a abertura do livro e o fim ficam fora", () => {
    expect(items.every((item) => item.pageNumber >= 29)).toBe(true);
  });
});

describe("Chiang: a camada ruidosa", () => {
  /** Uma página sintética: cada linha é um trecho só, em Helvetica 8 (corpo) ou no corpo dado. */
  const page = (pageNumber: number, rows: readonly (readonly [string, number])[]): RawPage => ({
    pageNumber,
    width: 600,
    height: 774,
    spans: rows.map(([text, size], index) => ({ text, x0: 70, x1: 70 + text.length * 4, baseline: 120 + index * 14, size, fontName: "GlyphLessFont", endsLine: true })),
    graphics: [],
    pieces: [],
  });
  const noisy = page(30, [
    ["CAPÍTULO 1.", 14],
    ["Modelos econômicos", 19],
    ["1.1 O conceito de conjunto", 10],
    ["Um texto de abertura da seção, em prosa, sem conta nenhuma aqui.", 8],
    ["| EXEMPL2O | Verifique a lei dados A = {4, 5}.", 8],
    ["EXERCÍCIO 1.1", 10],
    ["1. Escreva o seguinte em notação de conjunto.", 8],
    ["a 2. Dados os conjuntos S1 = {2, 4}, quais são verdadeiras?", 8],
    ["e 3. Verifique a lei distributiva por meio de diagramas.", 8],
  ]);
  const items = buildProposal([buildLines(noisy)], captureProfile("book-chiang-v1")!).items;
  const byKey = new Map(items.map((item) => [item.key, item]));

  it('o ponto depois do número do capítulo e a letra solta da orelha na frente do número do problema não atrapalham', () => {
    expect(byKey.get("CHAPTER:1")?.kind).toBe("CHAPTER");
    expect(byKey.get("GROUP:1.1")?.kind).toBe("EXERCISE_GROUP");
    const numbers = items.filter((item) => item.kind === "EXERCISE").map((item) => item.number);
    expect(numbers).toEqual(["1", "2", "3"]);
  });

  it('o rótulo "EXEMPL2O" (a camada põe um dígito no meio) é o exemplo 2 da seção (o dígito solto é o número)', () => {
    expect(byKey.get("EXAMPLE:1.1:2")?.kind).toBe("EXAMPLE");
  });
});

describe("Chiang: os prompts de visão", () => {
  it("o problema leva o número, e as partes vão uma por linha", () => {
    const prompt = visionPromptFor("chiang-item", "3")!;
    expect(prompt).toContain("problema de número 3");
    expect(prompt).toContain("CADA parte numa linha própria");
  });

  it("existem o prompt de teoria, o do exemplo e o das respostas", () => {
    expect(visionPromptFor("chiang-teoria", null)).toContain("fórmula");
    expect(visionPromptFor("chiang-exemplo", null)).toContain("[EXEMPLO]");
    expect(visionPromptFor("chiang-resposta", null)).toContain("Exercícios N.M");
  });
});

describe("Chiang: as respostas selecionadas", () => {
  const items = itemsOf("book-chiang-respostas-v1", "respostas");

  it("cada trecho da página é um bloco ANSWER lido pela visão, aberto no título 'Exercício N.M'", () => {
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((item) => item.kind === "ANSWER")).toBe(true);
    expect(items.every((item) => item.metadata["visionPrompt"] === "chiang-resposta")).toBe(true);
    expect(items[0]!.text).toMatch(/Exerc[ií]cio 2\.3/);
  });
});
