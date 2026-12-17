import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * Hill, Griffiths e Lim: o número do exercício é a sequência dentro do capítulo, então um exercício perdido desloca todos os
 * seguintes (o 12.2 vira "12.1", e a visão lê 12.2 num recorte que a chave chama de 12.1). Os fixtures são as páginas reais
 * 371 a 373 (impressas 342 a 344) do capítulo 12: o 12.1 abre no pé da página 371, com o número na margem interna, na altura
 * do corpo do texto (a linha começa pelo próprio número, "12.1 (a) Consider…"); o 12.2 tem o número na margem externa, que o
 * OCR leu como "2.2."; o 12.3 abre a página 373 com o número colado ao enunciado ("12.3* The data file oil.dat").
 */
const fx = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/hill-numeracao.json"), "utf8")) as Record<string, RawPage[]>;

/** Onze capítulos de uma página só (a abertura em corpo de título) antes dos do fixture, para o capítulo ser o 12. */
const opener = (pageNumber: number): RawPage => ({
  pageNumber,
  width: 595,
  height: 842,
  graphics: [],
  spans: [
    { text: "Chapter", x0: 100, x1: 180, baseline: 60, size: 17, fontName: "F", endsLine: true },
    { text: "Title of the chapter", x0: 100, x1: 300, baseline: 110, size: 21, fontName: "F", endsLine: true },
  ],
});

const exercises = (set = "hillCap12", chapters = 12) => {
  const pages = [...Array.from({ length: chapters }, (_, at) => opener(at + 1)), ...fx[set]!];
  return buildProposal(pages.map((raw) => buildLines(raw)), captureProfile("book-hill-econometrics-v1")!).items.filter((item) => item.kind === "EXERCISE");
};

describe("Hill: numeração dos exercícios do capítulo 12", () => {
  it("nenhum exercício é perdido: 12.1 no pé da 371, 12.2 na 372, 12.3 no alto da 373", () => {
    const found = exercises().map((item) => `${item.metadata["printed"]}@${item.regions[0]!.pageNumber}`);
    expect(found.slice(0, 3)).toEqual(["12.1@371", "12.2@372", "12.3@373"]);
  });
});

describe("Hill: o que não é exercício não ganha número", () => {
  it("o sinal de soma de uma equação (tinta no meio do corpo) e a cabeça corrente não abrem exercício no capítulo 2", () => {
    const found = exercises("hillCap2", 2).map((item) => `${item.metadata["printed"]}@${item.regions[0]!.pageNumber}`);
    // Páginas 64 a 66: 2.1 (64), 2.2 a 2.4 (65), 2.5 a 2.7 (66); o "A (yi - ..." do 2.4(c) não é o exercício 2.5.
    expect(found).toEqual(["2.1@64", "2.2@65", "2.3@65", "2.4@65", "2.5@66", "2.6@66", "2.7@66", "2.8@67"].slice(0, found.length));
    expect(found.filter((entry) => entry.endsWith("@65"))).toEqual(["2.2@65", "2.3@65", "2.4@65"]);
  });
});

describe("Pindyck: o último exercício do bloco para antes da abertura da parte", () => {
  it("as páginas da introdução da Parte Três (título em corpo grande) não entram no 13.3", () => {
    const pages = fx["pindyckParte"]!.map((raw) => buildLines(raw));
    const items = buildProposal(pages, captureProfile("book-pindyck-forecasts-v1")!).items;
    const last = items.find((item) => item.key === "QUESTION:13.3")!;
    expect(last.regions.map((region) => region.pageNumber)).toEqual([1]);
    expect(last.text).not.toContain("TIME-SERIES MODELS");
    expect(last.text).not.toContain("In the first two parts");
  });
});

describe("Maddala: a numeração volta ao número que o OCR leu quando um exercício foi perdido", () => {
  it("o capítulo 4 (páginas 194 a 198) tem os exercícios 12 a 17 mesmo sem o 11, e o 11 que a tinta acha no começo da linha", () => {
    const pages = fx["maddalaCap4"]!.map((raw) => buildLines(raw));
    const numbers = buildProposal(pages, captureProfile("book-maddala-econometrics-v1")!).items.filter((item) => item.kind === "EXERCISE").map((item) => item.number);
    expect(numbers).toEqual(expect.arrayContaining(["12", "13", "14", "15", "16", "17"]));
    expect(new Set(numbers).size).toBe(numbers.length);
  });
});

/**
 * A revisão da numeração (fixtures `hill-numeracao-2.json`: páginas reais da camada do OCR, com as marcas da tinta): cada caso era um
 * exercício perdido (o 6.12, o 7.7, o 9.7, o 11.5 e o 11.6) ou um que não é exercício (a nota de rodapé, a lista dentro do enunciado),
 * e todos os seguintes saíam com o número deslocado de um.
 */
const fx2 = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/hill-numeracao-2.json"), "utf8")) as Record<string, RawPage[]>;

const heading = (pageNumber: number, text: string): RawPage => ({
  pageNumber,
  width: 595,
  height: 842,
  graphics: [],
  spans: [{ text, x0: 100, x1: 220, baseline: 60, size: 13, fontName: "F", endsLine: true }],
});

/** O começo do texto de cada exercício que as páginas do fixture abrem, em ordem. `section` põe o "N.k Exercises" antes, quando a página não o traz. */
const starts = (set: string, chapter: number, section: string | null): string[] => {
  const pages = [...Array.from({ length: chapter }, (_, at) => opener(at + 1)), ...(section === null ? [] : [heading(chapter + 1, `${section} Exercises`)]), ...fx2[set]!];
  return buildProposal(pages.map((raw) => buildLines(raw)), captureProfile("book-hill-econometrics-v1")!)
    .items.filter((item) => item.kind === "EXERCISE")
    .map((item) => item.text.replace(/\s+/g, " "));
};

describe("Hill: nenhum exercício perdido nem inventado (6.12, 7.7, 9.7, 9.11, 11.5, 11.6, 14.5.2, rodapés)", () => {
  it("capítulo 6: o 6.12 em cinza claro, o 6.18 da página larga e o 6.19 não somem", () => {
    const found = starts("hillCap6", 6, "6.9");
    expect(found).toHaveLength(9);
    expect(found[1]).toMatch(/Using data in the file beer\.dat/);
    expect(found[2]).toMatch(/^The file toodyay\.dat/);
    expect(found[7]).toMatch(/18\*? Reconsider the production function/);
    expect(found[8]).toMatch(/Reestimate the model in Exercise 6\.18/);
  });

  it("capítulo 7: o 7.7, que a camada leu como \"ay\", abre exercício", () => {
    const found = starts("hillCap7", 7, "7.6");
    expect(found).toHaveLength(4);
    expect(found[1]).toMatch(/^Data on the weekly sales of a major brand/);
    expect(found[2]).toMatch(/Mixon and R\.W\. Ressler/);
  });

  it("capítulo 9: o 9.7 de marca em pedaços e o 9.11 lido pelo OCR na página larga", () => {
    const found = starts("hillCap9", 9, null);
    expect(found).toHaveLength(12);
    expect(found[6]).toMatch(/^Using monthly observations on changes/);
    expect(found[10]).toMatch(/^9\.11\W* Data for a monopolist/);
  });

  it("capítulo 11: o 11.5 e o 11.6 abrem exercício, e a nota de rodapé (Mroz) não", () => {
    const found = starts("hillCap11", 11, null);
    expect(found).toHaveLength(8);
    expect(found[4]).toMatch(/Use your computer software/);
    expect(found[5]).toMatch(/^Estimate equations \(11\.11\)/);
    expect(found.some((text) => /^\W?\W?Mroz/.test(text))).toBe(false);
  });

  it("a nota de rodapé do fim da página (capítulos 10 e 13) e o 14.5.2 \"ComputTerR EXERCISES\" não abrem exercício", () => {
    expect(starts("hillCap10", 10, "10.5")).toHaveLength(2);
    expect(starts("hillCap13", 13, null)).toHaveLength(1);
    const found = starts("hillCap14", 14, null);
    expect(found).toHaveLength(6);
    expect(found.some((text) => /^\W?14\.5\.2/.test(text))).toBe(false);
  });

  it("o 8.4 abre no pé da página com corpo normal e não é nota de rodapé", () => {
    expect(starts("hillCap8", 8, null).some((text) => /^A sample of 200 Chicago households/.test(text))).toBe(true);
  });

  it("apêndice A: o A.1 lido pelo OCR abre o bloco", () => {
    const pages = [opener(1), opener(2), opener(3), ...fx2["hillAp"]!];
    const found = buildProposal(pages.map((raw) => buildLines(raw)), captureProfile("book-hill-econometrics-v1")!).items.filter((item) => item.kind === "EXERCISE");
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(found[0]!.text).toMatch(/Express each of the following sums/);
  });
});

describe("Maddala: a lista dentro do enunciado e a lista de variáveis não são exercícios", () => {
  const maddala = (set: string) =>
    buildProposal(fx2[set]!.map((raw) => buildLines(raw)), captureProfile("book-maddala-econometrics-v1")!)
      .items.filter((item) => item.kind === "EXERCISE")
      .map((item) => item.text.replace(/\s+/g, " "));

  it("capítulo 3: \"1. Annual data\" e \"2. Moving average data\" ficam dentro do 19, e o *20 abre exercício", () => {
    const found = maddala("maddalaCap3");
    expect(found).toHaveLength(20);
    expect(found.some((text) => /^[12]?\.? ?(Annual data|Moving average data)/.test(text))).toBe(false);
    expect(found[19]).toMatch(/^\*20\. Given data on y and x/);
  });

  it("capítulo 8: o 4 (\"Inthe model\") e o 7 (a marca é \"he\") abrem exercício, e o \"Y =\" da lista de variáveis não", () => {
    const found = maddala("maddalaCap8");
    expect(found).toHaveLength(10);
    expect(found[3]).toMatch(/model Y, = Bix/);
    expect(found[6]).toMatch(/^You are asked to estimate/);
    expect(found.some((text) => /^interest rate on/.test(text))).toBe(false);
  });

  it("o bloco \"Exercises\" é só o recipiente: não fica à espera de leitura da visão, mesmo com símbolo ilegível no texto (o do capítulo 13)", () => {
    const line = (text: string, baseline: number) => ({ text, x0: 79, x1: 330, baseline, size: 8, fontName: "F", endsLine: true });
    const body: RawPage = {
      pageNumber: 101,
      width: 462,
      height: 705,
      graphics: [],
      spans: [line("1. Consider the stationary series X\uF8FF = 0.7X\uF8FF with errors that are normal. Explain how the", 100), line("series is generated and estimate the model from the data.", 112), line("2. Explain the meaning of each of the terms in the model and why they are needed.", 130)],
    };
    const items = buildProposal([heading(100, "Exercises"), body].map((raw) => buildLines(raw)), captureProfile("book-maddala-econometrics-v1")!).items;
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group).toBeDefined();
    expect(group.needsMath).toBe(false);
    expect(items.filter((item) => item.kind === "EXERCISE" && item.needsMath).length).toBeGreaterThan(0);
  });
});
