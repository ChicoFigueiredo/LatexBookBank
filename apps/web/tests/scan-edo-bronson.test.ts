import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * O *Schaum's Outline of Differential Equations* de Bronson e Costa (`book-bronson-edo-v1`). As páginas da fixture são recortes
 * **reais** do PDF, lidos pelo leitor do pdf.js (`fixtures/scan/edo-bronson.json`): a abertura do capítulo 1 (p. 18), os problemas
 * resolvidos (p. 20-21), os complementares (p. 23), uma grade de duas colunas com a marca d'água colada ao número (p. 59 e 65) e as
 * respostas do fim do livro, em duas colunas (p. 382, 383 e 386).
 */

const profile = captureProfile("book-bronson-edo-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/edo-bronson.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
/** Cada recorte vem depois da abertura do capítulo 1 (sem ela as zonas do livro e o capítulo não existem). */
const itemsOf = (name: string) => buildProposal(name === "abertura" || name === "grade" ? pagesOf(name) : [pagesOf("abertura")[0]!, ...pagesOf(name)], profile).items;

describe("Bronson e Costa — Schaum, Equações Diferenciais", () => {
  it("está registrado e se reconhece pelas páginas do livro", () => {
    expect(profile).not.toBeNull();
    expect(profile.score(pagesOf("resolvidos")).score).toBeGreaterThan(0.2);
  });

  it("a abertura é o capítulo 1, com a seção e os exemplos numerados", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toMatch(/Basic Concepts/);
    expect(items.some((item) => item.kind === "SECTION")).toBe(true);
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.number)).toEqual(expect.arrayContaining(["1.1", "1.2"]));
  });

  it("os problemas resolvidos são questões com resolução, de chave N.S", () => {
    const items = itemsOf("resolvidos");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toMatch(/Solved Problems/);
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThan(3);
    for (const question of questions) {
      expect(question.metadata["solved"]).toBe(1);
      expect(question.metadata["exercise"]).toBe("1.S");
      expect(question.metadata["visionPrompt"]).toBe("edo-resolvido");
      expect(question.needsMath).toBe(true);
    }
  });

  it("os problemas complementares são questões de chave N.P, e a numeração segue a dos resolvidos", () => {
    const items = itemsOf("complementares");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toMatch(/Supplementary Problems/);
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThan(10);
    expect(questions.every((item) => item.metadata["exercise"] === "1.P" && item.metadata["solved"] === undefined)).toBe(true);
    expect(questions.every((item) => item.metadata["visionPrompt"] === "edo-item")).toBe(true);
    const numbers = questions.map((item) => item.number!);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("a grade de duas colunas dá uma questão por número, mesmo com a marca d'água colada a ele", () => {
    const questions = itemsOf("grade").filter((item) => item.kind === "QUESTION");
    const numbers = questions.map((item) => item.number);
    for (const wanted of ["6.20", "6.21", "6.24", "6.25", "6.28", "6.29"]) expect(numbers).toContain(wanted);
    expect(questions.some((item) => /jamarana|universitarios|t\.me/i.test(item.text))).toBe(false);
  });

  it("as respostas do fim, em duas colunas, abrem um ANSWER por número, ligado a uma questão", () => {
    const answers = itemsOf("respostas").filter((item) => item.kind === "ANSWER");
    const numbers = answers.map((item) => item.number);
    // A coluna da esquerda traz os pares e a da direita os ímpares: as duas aparecem, e a resposta que atravessa a calha não as mistura.
    expect(numbers).toEqual(expect.arrayContaining(["1.14", "1.15", "1.16", "1.17", "3.15", "3.16", "6.20", "6.21"]));
    expect(answers.length).toBeGreaterThan(60);
    for (const answer of answers) {
      expect(answer.metadata["answersTo"]).toBe("QUESTION");
      expect(answer.metadata["visionPrompt"]).toBe("edo-resposta");
    }
  });

  it("os prompts da visão estão registrados e pedem o número impresso", () => {
    for (const name of ["edo-item", "edo-resolvido", "edo-resposta"]) {
      expect(visionPromptFor(name, "3.15")).toContain("3.15");
    }
    expect(visionPromptFor("edo-resolvido", "1.29")).toContain("SOLUTION");
    expect(visionPromptFor("edo-texto", null)).toBeDefined();
  });
});
