import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { simonAnswersToBlocks } from "@modules/scan/domain/profiles/book-simon-blume-respostas-v1";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * *Mathematics for Economists* (Simon e Blume), PDF só imagem reconhecido pelo OCR. O fixture são páginas reais da camada: a abertura do capítulo 2
 * ("C H A P T E R" com o número), seções e exercícios (o número do exercício corre pelo capítulo), a abertura do capítulo 10 SEM a linha
 * "C H A P T E R" (o OCR a perdeu: vale o título do sumário), exercícios em duas listas do mesmo capítulo, e as páginas das respostas.
 */
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/simon-blume.json"), "utf8")) as Record<string, RawPage[]>;
const proposalOf = (set: string, profileId: string) => buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("Simon & Blume: o livro", () => {
  const items = proposalOf("principal", "book-simon-blume-v1");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo vem do título do sumário quando o número se perde", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("One-Variable Calculus: Foundations");
    expect(byKey.get("CHAPTER:10")?.title).toBe("Euclidean Spaces");
  });

  it("a seção é capítulo.seção, em maiúsculas, e fica no capítulo", () => {
    expect(byKey.get("SECTION:2.1")?.parentKey).toBe("CHAPTER:2");
    expect(byKey.get("SECTION:2.2")).toBeDefined();
  });

  it("o exercício é capítulo.número, num grupo por capítulo, e a letra é filha do exercício", () => {
    const exercise = byKey.get("QUESTION:2:7");
    expect(exercise?.kind).toBe("EXERCISE");
    expect(exercise?.parentKey).toBe("GROUP:2");
    expect(byKey.get("QUESTION:2:8:a")?.kind).toBe("ITEM");
  });

  it("o número sozinho na linha (e o enunciado ao lado) também abre o exercício, e a segunda lista do capítulo cai no mesmo grupo", () => {
    expect(byKey.get("QUESTION:17:3")?.parentKey).toBe("GROUP:17");
    expect(byKey.get("QUESTION:17:4")?.parentKey).toBe("GROUP:17");
    expect(byKey.get("QUESTION:17:12")).toBeDefined();
    expect(items.filter((item) => item.key.startsWith("GROUP:17"))).toHaveLength(1);
  });

  it("todo exercício vai à visão com o prompt do livro", () => {
    const exercise = byKey.get("QUESTION:2:7")!;
    expect(exercise.needsMath).toBe(true);
    expect(exercise.metadata["visionPrompt"]).toBe("simon-item");
    expect(visionPromptFor("simon-item", "7")).toContain("item numbered 7");
  });
});

describe("Simon & Blume: as respostas", () => {
  it("cada página é um bloco lido pela visão, com o prompt próprio", () => {
    const items = proposalOf("respostas", "book-simon-blume-respostas-v1");
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.kind === "ANSWER" && item.metadata["answerBlock"] === 1 && item.metadata["visionPrompt"] === "simon-resposta")).toBe(true);
  });

  it("a leitura vira Exercises <capítulo> e 'n. resposta', e o plano a reparte por capítulo e número", () => {
    const reading = ["Chapter 8 Answers", "8.1 c) $CD = \\begin{pmatrix} 4 & 3 \\end{pmatrix}$", "8.5 a) $AB = BA$.", "8.7 $x = 3.5$ units", "8.10 a) yes. b) no.", "Chapter 10 Answers", "10.1 (a) one."].join("\n");
    const blocks = simonAnswersToBlocks(reading);
    expect(blocks.split("\n")).toEqual(["Exercises 8", "1. c) $CD = \\begin{pmatrix} 4 & 3 \\end{pmatrix}$", "5. a) $AB = BA$.", "7. $x = 3.5$ units", "10. a) yes. b) no.", "Exercises 10", "1. (a) one."]);
    const split = splitAnswerBlock(blocks, null);
    expect(split.answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["8-1", "8-5", "8-7", "8-10", "10-1"]);
  });

  it("o número no meio da resposta ('3.5 units') não abre outra resposta: o rótulo só vale se sobe dentro do capítulo", () => {
    const blocks = simonAnswersToBlocks(["Chapter 8 Answers", "8.7 the price is", "3.5 per unit", "8.9 yes"].join("\n"));
    expect(blocks.split("\n")).toEqual(["Exercises 8", "7. the price is", "3.5 per unit", "9. yes"]);
  });

  it("a resposta que continua da página anterior (sem rótulo) fica como está", () => {
    expect(simonAnswersToBlocks("and so on.\n8.11 b) 2")).toBe("and so on.\nExercises 8\n11. b) 2");
  });
});

describe("Simon & Blume: o que o OCR perde", () => {
  const items = proposalOf("perdas", "book-simon-blume-v1");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o título de seção que o OCR estragou é seção, e a teoria dele não entra no último exercício", () => {
    expect(byKey.get("SECTION:5.3")?.kind).toBe("SECTION");
    expect(items.filter((item) => item.kind === "EXERCISE").every((item) => !/^\s*5\.3\s+THE/im.test(item.text))).toBe(true);
  });

  it("o número de margem lido errado abre o exercício na sequência do capítulo", () => {
    expect(byKey.get("QUESTION:5:11")?.parentKey).toBe("GROUP:5");
  });

  it("o número de margem lido abaixo da linha leva o enunciado junto (nada de recorte só com o número)", () => {
    for (const key of ["QUESTION:8:22", "QUESTION:8:31"]) expect(byKey.get(key)!.text.replace(/^\W*[\d.]+\s*/, "").length).toBeGreaterThan(20);
  });
});
