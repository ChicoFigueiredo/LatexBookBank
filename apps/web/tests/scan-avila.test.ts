import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import { AVILA_LAYOUT } from "@modules/scan/domain/profiles/avila-calculo-layout";
import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Cálculo*, vol. 1 (Geraldo Ávila), só imagem reconhecido pelo OCR. A fixture traz a abertura do capítulo 2 (p. 32), a lista "Exercícios" da seção 2.3 com as
 * respostas dela (p. 44 e 45), a lista 6.1 que continua na página seguinte (p. 134 e 135) e a 8.3 com figuras (p. 223 e 224).
 */
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/avila-calculo.json"), "utf8")) as { set: RawPage[] };
const pages = fixture.set.map((raw) => buildLines(raw));
const principal = buildProposal(pages, captureProfile("book-avila-calculo-v1")!).items;
const byKey = new Map(principal.map((item) => [item.key, item]));
const answers = buildProposal(pages, captureProfile("book-avila-calculo-respostas-v1")!).items;

describe("Ávila vol. 1: a lista de exercícios", () => {
  it("o capítulo, o grupo da seção e os exercícios numerados dentro da seção", () => {
    expect(byKey.get("CHAPTER:2")?.kind).toBe("CHAPTER");
    expect(byKey.get("GROUP:2.3")?.parentKey).toBe("CHAPTER:2");
    const numbers = principal.filter((item) => item.parentKey === "GROUP:2.3" && item.kind === "EXERCISE").map((item) => item.number);
    expect(numbers).toEqual(Array.from({ length: 28 }, (_, at) => String(at + 1)));
    expect(byKey.get("QUESTION:2.3:12")?.parentKey).toBe("GROUP:2.3");
  });

  it("cada exercício vai à visão, com o número impresso e o prompt do livro", () => {
    const exercise = byKey.get("QUESTION:2.3:12")!;
    expect(exercise.needsMath).toBe(true);
    expect(exercise.metadata["printed"]).toBe("12");
    expect(exercise.metadata["visionPrompt"]).toBe("avila-item");
  });

  it("a instrução do intervalo ('Nos Exercícios 1 a 3') vai por último e só vale para os números dela", () => {
    const first = byKey.get("QUESTION:2.3:1")!;
    expect(first.metadata["instructionRegions"]).toBe(1);
    expect(first.regions.at(-1)?.role).toBe("CONTINUATION");
    expect(byKey.get("QUESTION:2.3:3")?.metadata["instructionRegions"]).toBe(1);
    expect(byKey.get("QUESTION:2.3:4")?.metadata["instructionRegions"]).toBeUndefined();
  });

  it("o exercício que passa para a página seguinte tem duas regiões", () => {
    const exercise = byKey.get("QUESTION:6.1:15")!;
    expect(exercise.regions.map((region) => region.pageNumber)).toEqual([134, 135]);
    expect(exercise.regions[1]?.role).toBe("CONTINUATION");
  });

  it("a figura da lista é recortada e fica sob o exercício, nunca vira texto", () => {
    const figures = principal.filter((item) => item.kind === "FIGURE");
    expect(figures.map((item) => item.parentKey)).toContain("QUESTION:8.3:18");
    expect(figures.every((item) => item.regions[0]?.role === "ILLUSTRATION" && item.text === "")).toBe(true);
  });
});

describe("Ávila vol. 1: as respostas, sugestões e soluções", () => {
  it("um bloco por seção, com o grupo da lista e as faixas de linha da página", () => {
    const block = answers.find((item) => item.key === "ANSWER:2.3")!;
    expect(block.kind).toBe("ANSWER");
    expect(block.metadata["answerGroup"]).toBe("2.3");
    expect(block.metadata["answerBlock"]).toBe(1);
    expect(block.metadata["visionPrompt"]).toBe("avila-resposta");
    expect(block.regions.length).toBeGreaterThanOrEqual(1);
    expect(new Set(block.regions.map((region) => region.pageNumber))).toEqual(new Set([45]));
  });

  it("o 'Exercícios 2.3' na frente da leitura faz a aprovação repartir por número", () => {
    const parts = splitAnswerBlock("Exercícios 2.3\n1. $x = 2$.\n2. sem resposta\ncontinua a 2.\n5. $y = 3$.", null);
    expect(parts.answers.map((answer) => `${answer.group}/${answer.number}`)).toEqual(["2.3/1", "2.3/2", "2.3/5"]);
    expect(parts.answers[1]?.text).toContain("continua a 2.");
  });
});

describe("Ávila vol. 1: o reconhecimento", () => {
  it("a abertura da lista 'Exercícios' da planta indica o perfil do livro, e as respostas só pontuam nas aberturas delas", () => {
    const ranking = new Map(rankProfiles(pages).map((entry) => [entry.id, entry.score]));
    expect(ranking.get("book-avila-calculo-v1")).toBeGreaterThan(0.5);
    expect(ranking.get("book-avila-calculo-respostas-v1")).toBeGreaterThan(0);
    expect(ranking.get("book-avila-calculo-v1")!).toBeGreaterThan(ranking.get("book-hadley-linear-algebra-v1")!);
  });
});

describe("Ávila vol. 1: a planta de página", () => {
  const lists = AVILA_LAYOUT.lists;

  it("46 listas, 1.311 exercícios numerados em sequência dentro de cada seção, e as seções sem repetição", () => {
    expect(lists).toHaveLength(46);
    expect(lists.flatMap((list) => list.exercises)).toHaveLength(1311);
    expect(new Set(lists.map((list) => list.section)).size).toBe(46);
    for (const list of lists) expect(list.exercises.map((exercise) => exercise.n)).toEqual(list.exercises.map((_, at) => at + 1));
  });

  it("o número que o OCR leu confere com o da planta na grande maioria (o resto é erro de OCR, que a leitura da visão desempata)", () => {
    const read = lists.flatMap((list) => list.exercises).filter((exercise) => exercise.mark !== null);
    const agree = read.filter((exercise) => exercise.mark === exercise.n).length;
    expect(agree / read.length).toBeGreaterThan(0.93);
  });

  it("toda região está na página, tem área, e a instrução citada existe", () => {
    for (const list of lists) {
      for (const exercise of list.exercises) {
        expect(exercise.regions.length).toBeGreaterThan(0);
        if (exercise.instr !== null) expect(list.instructions[exercise.instr]).toBeDefined();
        for (const region of exercise.regions) {
          expect(region.page).toBeGreaterThanOrEqual(16);
          expect(region.page).toBeLessThanOrEqual(318);
          expect(region.box[2] - region.box[0]).toBeGreaterThan(10);
          expect(region.box[3] - region.box[1]).toBeGreaterThan(5);
        }
      }
    }
  });

  it("toda seção com resposta tem lista, e as listas sem resposta são as três do fim do capítulo 11", () => {
    const sections = new Set(lists.map((list) => list.section));
    for (const block of AVILA_LAYOUT.answers) expect(sections.has(block.section)).toBe(true);
    const withAnswers = new Set(AVILA_LAYOUT.answers.map((block) => block.section));
    expect(lists.filter((list) => !withAnswers.has(list.section)).map((list) => list.section)).toEqual(["11.7", "11.9", "11.10"]);
  });
});
