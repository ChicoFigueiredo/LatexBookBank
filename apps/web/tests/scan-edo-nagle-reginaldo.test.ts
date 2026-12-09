import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os dois livros de Equações Diferenciais do grupo `nagle-reginaldo`: Nagle, Saff e Snider (`book-edo-nagle-v1`, respostas em
 * `book-edo-nagle-respostas-v1`) e Reginaldo J. Santos (`book-edo-reginaldo-v1`, respostas e resoluções em
 * `book-edo-reginaldo-respostas-v1`). As páginas das fixtures são recortes reais dos PDFs, lidos pelo pdf.js
 * (`fixtures/scan/edo-*.json`): `abertura`, `exercicios` e `respostas`.
 */

const load = (book: string, profileId: string) => {
  const profile = captureProfile(profileId)!;
  const fixture = JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/edo-${book}.json`), "utf8")) as Record<string, RawPage[]>;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { profile, itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

const numbers = (items: readonly { kind: string; number: string | null }[]) => items.filter((item) => item.kind === "QUESTION").map((item) => item.number);

describe("Nagle, Saff e Snider — Equações Diferenciais", () => {
  const { itemsOf } = load("nagle", "book-edo-nagle-v1");

  it("o capítulo e a seção têm número e título", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Introdução");
    expect(items.find((item) => item.kind === "SECTION")!.key).toBe("SECTION:1.1");
  });

  it("a lista \"Exercícios\" vira o grupo da seção, e as duas colunas dão uma questão por número, na ordem", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1");
    expect(numbers(items).slice(0, 17)).toEqual(Array.from({ length: 17 }, (_, index) => String(index + 1)));
    expect(items.find((item) => item.kind === "QUESTION" && item.number === "13")!.key).toBe("QUESTION:1.1:13");
  });

  it("a camada perde as contas: o item de equação vai à visão com o prompt do livro, e o enunciado em prosa vem da camada", () => {
    const items = itemsOf("abertura", "exercicios");
    const equation = items.find((item) => item.key === "QUESTION:1.1:1")!;
    expect(equation.needsMath).toBe(true);
    expect(visionPromptFor(equation.metadata["visionPrompt"] as string, equation.number)).toMatch(/recorte de UM exercício/);
    const prose = items.find((item) => item.key === "QUESTION:1.1:15")!;
    expect(prose.text).toMatch(/temperatura/);
  });

  it("o título da seção seguinte fecha a lista", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.some((item) => item.key === "SECTION:1.2")).toBe(true);
    expect(items.find((item) => item.key === "QUESTION:1.1:17")!.text).not.toMatch(/Soluções e problemas/);
  });
});

describe("Nagle — respostas dos ímpares", () => {
  const { itemsOf } = load("nagle", "book-edo-nagle-respostas-v1");

  it("cada coluna de página é um bloco de respostas, lido pela visão com o prompt do livro", () => {
    const blocks = itemsOf("respostas").filter((item) => item.kind === "ANSWER");
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const block of blocks) {
      expect(block.needsMath).toBe(true);
      expect(block.metadata["answerBlock"]).toBeDefined();
      expect(visionPromptFor(block.metadata["visionPrompt"] as string, block.number)).toMatch(/RESPOSTAS dos exercícios/);
    }
  });

  it("a leitura do bloco se reparte por lista e número, e \"Problemas de revisão\" é a lista N.RE do capítulo anterior", () => {
    const reading = ["Exercícios 2.6", "1. Sim", "3. y = x", "Exercícios 0.RE", "1. Não", "3. (a) 2"].join("\n");
    const split = splitAnswerBlock(reading, "2.5").answers;
    expect(split.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["2.6:1", "2.6:3", "2.RE:1", "2.RE:3"]);
  });
});

describe("Reginaldo J. Santos — Introdução às Equações Diferenciais Ordinárias", () => {
  const { itemsOf } = load("reginaldo", "book-edo-reginaldo-v1");

  it("o capítulo (com a ordinal e o acento recompostos) e a seção têm número e título", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Equações Diferenciais de 1ª Ordem");
    expect(items.find((item) => item.kind === "SECTION")!.key).toBe("SECTION:1.1");
  });

  it("os exemplos têm chave pelo número do livro", () => {
    const keys = itemsOf("abertura").filter((item) => item.kind === "EXAMPLE").map((item) => item.key);
    expect(keys).toContain("EXAMPLE:1.1");
  });

  it("a lista \"Exercícios (respostas na página N)\" dá o grupo da seção, e a questão \"1.1.n.\" tem chave estável", () => {
    const items = itemsOf("abertura", "exercicios");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions).toHaveLength(1);
    expect(questions[0]!.needsMath).toBe(true);
    expect(questions[0]!.key).toBe("QUESTION:1.1:1");
    expect(numbers(items)).toEqual(["1"]);
  });
});

describe("Reginaldo — respostas e resoluções", () => {
  const { itemsOf } = load("reginaldo", "book-edo-reginaldo-respostas-v1");

  it("cada resposta é um item ligado à questão do grupo, lido pela visão com o prompt da resolução", () => {
    const answers = itemsOf("respostas").filter((item) => item.kind === "ANSWER");
    expect(answers.length).toBeGreaterThanOrEqual(2);
    const first = answers[0]!;
    expect(first.key).toBe("ANSWER:1.1:1");
    expect(first.metadata["answersTo"]).toBe("QUESTION");
    expect(first.metadata["answerGroup"]).toBe("1.1");
    expect(first.needsMath).toBe(true);
    expect(visionPromptFor(first.metadata["visionPrompt"] as string, first.number)).toMatch(/RESOLUÇÃO/);
  });
});
