import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { zonesOf } from "@modules/scan/domain/profiles/book-gujarati-econometria-v1";
import { letterDotToParen, lineMathReasons, withoutStrayNumber } from "@modules/scan/domain/profiles/estat-layout";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Econometria Básica* (Gujarati e Porter): `book-gujarati-econometria-v1`.
 *
 * As páginas da fixture são recortes **reais** do PDF, lidos pelo leitor do pdf.js (`fixtures/scan/estat-gujarati.json`):
 * `capitulo` (pp. 58–59: abertura do capítulo 2 e a seção 2.1), `exemplo` (pp. 68–70: exemplos em caixa, o resumo e a
 * lista de exercícios), `lista` (pp. 71–72: exercícios e "Exercícios aplicados"), `abertura1` e `cap1` (pp. 38 e 50–51: o
 * capítulo 1 e a lista "Exercícios 1.1" dentro de uma página de tabelas) e `apendice` (p. 790: apêndice A).
 */

const profile = captureProfile("book-gujarati-econometria-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-gujarati.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const withChapter = (name: string): PageModel[] => [pagesOf("capitulo")[0]!, ...pagesOf(name)];
const itemsOf = (pages: PageModel[]) => buildProposal(pages, profile).items;

describe("o capítulo e as seções", () => {
  const items = itemsOf(pagesOf("capitulo"));

  it("o título de 35 pt em três linhas é um capítulo, e o número vem de \"Capítulo2\"", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("2");
    expect(chapter.title).toBe("Análise de regressão com duas variáveis: algumas ideias básicas");
  });

  it("a seção \"2.1\" tem o título sem o número da nota de rodapé", () => {
    const section = items.find((item) => item.kind === "SECTION")!;
    expect(section.number).toBe("2.1");
    expect(section.title).toBe("Um exemplo hipotético");
  });

  it("a prosa pura fica na camada e o parágrafo com conta vai à visão", () => {
    const content = items.filter((item) => item.kind === "CONTENT");
    expect(content.length).toBeGreaterThan(3);
    expect(content.some((item) => !item.needsMath && item.latex !== null)).toBe(true);
    expect(content.some((item) => item.needsMath && item.latex === null && item.metadata["visionPrompt"] === "estat-pg-texto")).toBe(true);
  });
});

describe("os exemplos em caixa e o resumo", () => {
  const items = itemsOf(withChapter("exemplo"));

  it("\"exeMPlo N.M\" é um exemplo com número e vai à visão (legenda lateral e tabela dentro)", () => {
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.number)).toEqual(expect.arrayContaining(["2.1", "2.2"]));
    expect(examples.every((item) => item.needsMath && item.latex === null)).toBe(true);
  });

  it("o título \"Resumo e conclusões\" é uma seção só, e a lateral não vai ao texto", () => {
    const summary = items.find((item) => item.kind === "SECTION" && item.title === "Resumo e conclusões");
    expect(summary).toBeDefined();
    const next = items.find((item) => item.kind === "CONTENT" && item.pageNumber === summary!.pageNumber && /^1\. O conceito-chave/.test(item.text));
    expect(next).toBeDefined();
    expect(next!.text.split("\n")).not.toContain("conclusões");
  });

  it("a legenda de figura não vira texto: a figura é o item FIGURE", () => {
    expect(items.some((item) => item.kind === "CONTENT" && /^fiGuRa/i.test(item.text))).toBe(false);
  });
});

describe("as listas de exercícios", () => {
  it("\"exeRCíCioS 2.1.\" abre a lista e cada \"2.N.\" é uma questão de chave pelo número", () => {
    const items = itemsOf(withChapter("exemplo"));
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toBe("Exercícios");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number).slice(0, 6)).toEqual(["2.1", "2.2", "2.3", "2.4", "2.5", "2.6"]);
    expect(questions.every((item) => item.parentKey === group.key || item.parentKey !== null)).toBe(true);
  });

  it("os \"Exercícios aplicados\" continuam a numeração na mesma lista de chaves", () => {
    const items = itemsOf([pagesOf("capitulo")[0]!, pagesOf("exemplo")[2]!, ...pagesOf("lista")]);
    const numbers = items.filter((item) => item.kind === "QUESTION").map((item) => item.number);
    expect(numbers).toEqual(expect.arrayContaining(["2.7", "2.13", "2.14"]));
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(items.some((item) => item.kind === "EXERCISE_GROUP" && item.title === "Exercícios aplicados")).toBe(true);
  });

  it("a lista dentro de uma página de tabelas não some na moldura (capítulo 1: o 1.1)", () => {
    const items = itemsOf([pagesOf("abertura1")[0]!, ...pagesOf("cap1")]);
    const numbers = items.filter((item) => item.kind === "QUESTION").map((item) => item.number);
    expect(numbers).toEqual(["1.1"]);
  });
});

describe("os apêndices e as zonas", () => {
  it("a letra de 120 pt abre o apêndice \"A\", com o título em duas linhas", () => {
    const items = itemsOf(pagesOf("apendice"));
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("A");
    expect(chapter.title).toBe("Revisão de alguns conceitos estatísticos");
  });

  it("as pastas de parte e o fim do livro são zona ignorada", () => {
    const zones = zonesOf(pagesOf("capitulo"));
    expect(zones.every((zone) => zone.skip !== true)).toBe(true);
  });
});

describe("as letras \"a.\" do Gujarati viram \"a)\", que o divisor de subquestões conhece", () => {
  it("a lista em linhas e a lista na mesma linha", () => {
    expect(letterDotToParen("Os modelos?\n\na. $Y_i$\nb. $Z$\nc. $W$")).toBe("Os modelos?\n\na) $Y_i$\nb) $Z$\nc) $W$");
    expect(letterDotToParen("2. a. Usando a Tabela 1.3, faça. b. Comente o resultado. c. Conclua.")).toBe("a) Usando a Tabela 1.3, faça. \nb) Comente o resultado. \nc) Conclua.");
  });

  it("a célula de tabela, a letra solta e a sigla ficam como estão", () => {
    const table = "\\begin{tabular}{ll}\na. $Y$ & x \\\\\nb. $Z$ & y\n\\end{tabular}";
    expect(letterDotToParen(table)).toBe(table);
    expect(letterDotToParen("Veja o exemplo, i.e. a. Só uma letra.")).toBe("Veja o exemplo, i.e. a. Só uma letra.");
  });
});

describe("o rótulo lido pela metade", () => {
  it("\"30. Voltemos…\" do exercício 8.30 perde o \"30.\"; o enunciado que já começa certo fica", () => {
    expect(withoutStrayNumber("30. Voltemos ao Exemplo 8.3.", "8.30")).toBe("Voltemos ao Exemplo 8.3.");
    expect(withoutStrayNumber("Voltemos ao Exemplo 8.3.", "8.30")).toBe("Voltemos ao Exemplo 8.3.");
    expect(withoutStrayNumber("30. Voltemos", "R1.1")).toBe("30. Voltemos");
    expect(withoutStrayNumber("30. Voltemos", null)).toBe("30. Voltemos");
  });
});

describe("a fórmula que a camada perdeu", () => {
  it("as vírgulas soltas no lugar da conta mandam a linha à visão", () => {
    const line = (text: string) => ({ text, spans: [] }) as never;
    expect(lineMathReasons(line("C.6. Estabeleça a seguinte identidade: , , , , , ,"), 10)).toContain("pontuação solta no lugar da conta");
    expect(lineMathReasons(line("Estabeleça a identidade, a seguir, e conclua."), 10)).toEqual([]);
  });
});
