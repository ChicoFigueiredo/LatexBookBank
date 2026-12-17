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
