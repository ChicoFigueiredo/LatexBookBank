import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf, splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os três livros-texto de Álgebra Linear: Anton e Rorres, Poole e Lay (`book-*-alglin-v1`) e as respostas dos ímpares do fim
 * (`book-*-alglin-respostas-v1`, ADR 0017).
 *
 * As páginas das fixtures são recortes **reais** dos PDFs, lidos pelo leitor do pdf.js (`fixtures/scan/alglin-*.json`):
 * `abertura` (a abertura do capítulo 1), `exercicios` (uma lista de duas colunas) e `respostas` (uma página das respostas).
 */

const load = (book: string, profileId: string) => {
  const profile = captureProfile(profileId)!;
  const fixture = JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/alglin-${book}.json`), "utf8")) as Record<string, RawPage[]>;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { profile, pagesOf, itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

const numbers = (items: readonly { kind: string; number: string | null }[]) => items.filter((item) => item.kind === "QUESTION").map((item) => item.number);

describe("Anton e Rorres — Álgebra Linear com Aplicações", () => {
  const { itemsOf } = load("anton", "book-anton-alglin-v1");

  it("o capítulo tem número e título inteiro", () => {
    const chapter = itemsOf("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Sistemas de Equações Lineares e Matrizes");
  });

  it("a lista \"Conjunto de exercícios 1.2\" dá uma questão por número, mesmo com dois itens lado a lado, e a chave é a da lista", () => {
    const items = itemsOf("abertura", "exercicios");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:1.2");
    expect(group.originalLabel).toBe("1.2");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(numbers(items).slice(0, 8)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    // 29 e 30 dividem a fileira: nenhum engole o outro.
    expect(numbers(items)).toEqual(expect.arrayContaining(["29", "30", "31", "32"]));
    expect(questions.find((item) => item.number === "29")!.key).toBe("QUESTION:1.2:29");
    expect(questions.find((item) => item.number === "29")!.text).not.toMatch(/31\./);
  });

  it("a matriz desenhada não vira figura solta, e o item vai à visão com o prompt do livro", () => {
    const items = itemsOf("abertura", "exercicios");
    const five = items.find((item) => item.key === "QUESTION:1.2:5")!;
    expect(five.needsMath).toBe(true);
    expect(visionPromptFor(five.metadata["visionPrompt"] as string, five.number)).toMatch(/bmatrix/);
    expect(items.filter((item) => item.kind === "FIGURE" && item.parentKey === "QUESTION:1.2:5")).toHaveLength(0);
  });

  it("a instrução de faixa (\"Nos Exercícios 5–8, …\") é um item à parte, e não texto do exercício anterior", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.some((item) => item.kind === "CONTENT" && /Nos Exercícios 5–8/.test(item.text))).toBe(true);
    expect(items.find((item) => item.key === "QUESTION:1.2:4")!.text).not.toMatch(/Nos Exercícios 5/);
  });
});

describe("Poole — Álgebra Linear: Uma Introdução Moderna", () => {
  const { itemsOf } = load("poole", "book-poole-alglin-v1");

  it("o capítulo vem do algarismo grande e do título em 48 pt", () => {
    const chapter = itemsOf("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toMatch(/^Vetores$/);
  });

  it("até três itens na mesma fileira são questões distintas, na ordem do número impresso", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.2");
    const list = numbers(items).map(Number);
    expect(list.slice(0, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(items.find((item) => item.key === "QUESTION:1.2:8")!.text).toBe("8. Exercício 2");
    expect(items.find((item) => item.key === "QUESTION:1.2:2")!.text).not.toMatch(/^3\./m);
  });

  it("os pedaços de matriz voltam ao item pela geometria, e a instrução \"Nos exercícios de 7 a 12\" abre um item à parte", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.find((item) => item.key === "QUESTION:1.2:3")!.text).toMatch(/^3\.|\n3\./);
    expect(items.find((item) => item.key === "QUESTION:1.2:3")!.needsMath).toBe(true);
    expect(items.some((item) => item.kind === "CONTENT" && /^Nos exercícios de 7 a 12/.test(item.text))).toBe(true);
  });
});

describe("Lay — Linear Algebra and Its Applications", () => {
  const { itemsOf } = load("lay", "book-lay-alglin-v1");

  it("o capítulo vem do Georgia de 25 pt, com o título nas duas linhas", () => {
    const chapter = itemsOf("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Linear Equations in Linear Algebra");
  });

  it("\"1.1 EXERCISES\" é a lista, o item lado a lado vira questão própria e a matriz fica com o item", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1");
    const list = numbers(items).map(Number);
    expect(list.slice(0, 14)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    const five = items.find((item) => item.key === "QUESTION:1.1:5")!;
    expect(five.needsMath).toBe(true);
    expect(five.text).not.toMatch(/\b6\. /);
    expect(visionPromptFor(five.metadata["visionPrompt"] as string, five.number)).toMatch(/bmatrix/);
  });
});

describe("as respostas dos ímpares do fim", () => {
  it.each([
    ["anton", "book-anton-alglin-respostas-v1"],
    ["poole", "book-poole-alglin-respostas-v1"],
    ["lay", "book-lay-alglin-respostas-v1"],
  ])("%s: cada coluna da página é um bloco de resposta, lido pela visão", (book, profileId) => {
    const { itemsOf } = load(book, profileId);
    const items = itemsOf("respostas");
    expect(items.length).toBeGreaterThanOrEqual(1);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answerBlock"]).toBe(1);
      expect(item.metadata["answersTo"]).toBe("QUESTION");
      expect(visionPromptFor(item.metadata["visionPrompt"] as string, null)).toMatch(/Exercícios N\.M/);
    }
  });

  it("os códigos de lista de álgebra linear (verdadeiro/falso, tecnologia, suplementares, revisão) são chaves de grupo", () => {
    for (const code of ["1.2", "1.2VF", "10.12T", "3.S", "1.RE", "1.1P"]) expect(groupKeyOf(code)).toBe(code);
    expect(groupKeyOf("Exercícios 1.2")).toBe("1.2");
  });

  it("a leitura reparte pelo título \"Exercícios N.MVF\" e pelo número, com as partes na mesma linha", () => {
    const reading = ["Exercícios 1.2", "1. (a) $\\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix}$", "3. (a) Não (b) Sim", "Exercícios 1.2VF", "1. (a) Verdadeira (b) Falsa", "Exercícios 1.S", "5. $x = 2$"].join("\n");
    const { answers } = splitAnswerBlock(reading, null);
    expect(answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["1.2-1", "1.2-3", "1.2VF-1", "1.S-5"]);
    expect(answers[2]!.text).toBe("(a) Verdadeira (b) Falsa");
  });

  it("a lista de revisão ou de suplementares do fim do capítulo leva o capítulo da última lista vista, mesmo quando a visão escreveu outro", () => {
    const reading = ["Exercícios 3.5", "1. $x$", "Exercícios 1.RE", "1. $y$", "Exercícios 1.S", "2. $z$"].join("\n");
    const { answers } = splitAnswerBlock(reading, null);
    expect(answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["3.5-1", "3.RE-1", "3.S-2"]);
  });
});
