import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { withoutWatermark } from "@modules/scan/domain/profiles/book-larson-alglin-v1";
import { sentenceCase } from "@modules/scan/domain/profiles/alglin-sl-kit";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * A biblioteca Álgebra Linear: o *Schaum* de Lipschutz e Lipson (`book-schaum-alglin-v1`) e os *Fundamentos de Álgebra
 * Lineal* de Larson (`book-larson-alglin-v1` e `book-larson-alglin-respuestas-v1`).
 *
 * As páginas das fixtures são recortes **reais** dos PDFs, lidos pelo leitor do pdf.js (`fixtures/scan/schaum-alglin.json` e
 * `larson-alglin.json`).
 */

const load = (file: string) => JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan", file), "utf8")) as Record<string, RawPage[]>;

// ---------------------------------------------------------------------------------------------
// Schaum
// ---------------------------------------------------------------------------------------------

describe("Schaum — Lipschutz e Lipson, Álgebra Linear", () => {
  const profile = captureProfile("book-schaum-alglin-v1")!;
  const fixture = load("schaum-alglin.json");
  const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
  /** Cada recorte vem depois da abertura do capítulo 1 (sem ela nada tem onde se encaixar). */
  const itemsOf = (name: string) => buildProposal(name === "abertura" ? pagesOf(name) : [pagesOf("abertura")[0]!, ...pagesOf(name)], profile).items;

  it("está registrado e se reconhece pelas páginas do livro", () => {
    expect(profile).not.toBeNull();
    expect(profile.score(pagesOf("resolvidos")).score).toBeGreaterThan(0.2);
  });

  it("a abertura é o capítulo 1, com a seção em frase (a caixa-alta do livro some) e o resto como teoria", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toMatch(/^Vetores em Rn e Cn/);
    const sections = items.filter((item) => item.kind === "SECTION");
    expect(sections.length).toBeGreaterThanOrEqual(1);
    for (const section of sections) expect(section.title).not.toBe(section.title!.toUpperCase());
  });

  it("os problemas resolvidos são questões com resolução: a linha SOLUÇÃO vem sozinha, e a resolução longa não é cortada", () => {
    const items = itemsOf("resolvidos");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toBe("Problemas Resolvidos");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(expect.arrayContaining(["1.1", "1.2", "1.3", "1.4", "1.5"]));
    for (const question of questions) {
      expect(question.parentKey).toBe(group.key);
      expect(question.needsMath).toBe(true);
      expect(question.metadata["solved"]).toBe(1);
      expect(question.metadata["exercise"]).toBe("1.S");
      expect(question.metadata["visionPrompt"]).toBe("schaum-al-resolvido");
      // A conta é desenho: a resolução que a visão lê depois da prosa é a do livro, e não cauda inventada.
      expect(question.metadata["keepTail"]).toBe(1);
      expect(question.originalLabel).toBe(question.number);
    }
  });

  it("os problemas complementares são questões de chave própria, e a numeração segue a dos resolvidos", () => {
    const items = itemsOf("complementares");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toBe("Problemas Complementares");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThan(15);
    expect(questions.map((item) => item.number)).toContain("1.41");
    expect(questions.every((item) => item.metadata["exercise"] === "1.P" && item.metadata["solved"] === undefined)).toBe(true);
    expect(questions.every((item) => item.metadata["visionPrompt"] === "schaum-al-item")).toBe(true);
  });

  it("as respostas do fim do capítulo abrem um ANSWER por número (o desenho da conta não as junta numa só)", () => {
    const items = itemsOf("respostas");
    const answers = items.filter((item) => item.kind === "ANSWER");
    expect(answers.map((item) => item.number)).toEqual(expect.arrayContaining(["1.41", "1.42", "1.43", "1.44", "1.59"]));
    expect(answers.length).toBeGreaterThanOrEqual(19);
    for (const answer of answers) {
      expect(answer.metadata["answersTo"]).toBe("QUESTION");
      expect(answer.metadata["visionPrompt"]).toBe("schaum-al-resposta");
    }
  });

  it("os prompts da visão estão registrados e pedem o número impresso", () => {
    for (const name of ["schaum-al-item", "schaum-al-resolvido", "schaum-al-resposta"]) {
      expect(visionPromptFor(name, "1.43")).toContain("1.43");
    }
    expect(visionPromptFor("schaum-al-resolvido", "1.29")).toContain("SOLUÇÃO");
    expect(visionPromptFor("schaum-al-texto", null)).toBeDefined();
  });

  it("sentenceCase: o título em caixa-alta vira frase, e o símbolo (Rn, Cn) fica", () => {
    expect(sentenceCase("VETORES DE Rn")).toBe("Vetores de Rn");
    expect(sentenceCase("Combinações lineares")).toBe("Combinações lineares");
  });
});

// ---------------------------------------------------------------------------------------------
// Larson
// ---------------------------------------------------------------------------------------------

describe("Larson — Fundamentos de Álgebra Lineal", () => {
  const profile = captureProfile("book-larson-alglin-v1")!;
  const answersProfile = captureProfile("book-larson-alglin-respuestas-v1")!;
  const fixture = load("larson-alglin.json");
  const pagesOf = (name: string, id = profile.id): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(captureProfile(id)!.decodeSpanText)(raw));
  const itemsOf = (name: string) => buildProposal(name === "abertura" ? pagesOf(name) : [pagesOf("abertura")[0]!, pagesOf("abertura")[1]!, ...pagesOf(name)], profile).items;

  it("os dois perfis estão registrados e se reconhecem pelas páginas", () => {
    expect(profile).not.toBeNull();
    expect(answersProfile).not.toBeNull();
    expect(profile.score(pagesOf("exercicios")).score).toBeGreaterThan(0.2);
    expect(answersProfile.score(pagesOf("respuestas", answersProfile.id)).score).toBeGreaterThan(0.3);
  });

  it("a abertura é o capítulo 1 (número em 72 pt e título em 36) e a seção 1.1", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.originalLabel).toBe("Capítulo 1");
    expect(chapter.title).toBe("Sistemas de ecuaciones lineales");
    expect(items.find((item) => item.kind === "SECTION")!.number).toBe("1.1");
  });

  it("a marca d'água de links não vira texto, e o número do exercício colado a ela continua inteiro", () => {
    const clean = pagesOf("exercicios").map((page) => withoutWatermark([page])[0]!);
    for (const page of clean) {
      expect(page.lines.some((line) => /jamarana|t\.me|https?:/i.test(line.text))).toBe(false);
    }
    const items = itemsOf("exemplo");
    expect(items.some((item) => /jamarana|universitarios|t\.me/i.test(item.text))).toBe(false);
  });

  it("a aba \"EJEMPLO N\" abre um exemplo com o título ao lado (que vem antes da aba na ordem das linhas)", () => {
    const examples = itemsOf("exemplo").filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.originalLabel)).toEqual(expect.arrayContaining(["Ejemplo 7", "Ejemplo 8"]));
    const seven = examples.find((item) => item.originalLabel === "Ejemplo 7")!;
    expect(seven.title).toMatch(/^Uso de la eliminación gaussiana/);
    expect(seven.metadata["visionPrompt"]).toBe("larson-al-texto");
  });

  it("o conjunto \"1.1 Ejercicios\" tem as questões 1, 2, 3… em grade de duas colunas, cada uma com o prompt da Álgebra", () => {
    const items = itemsOf("exercicios");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.number).toBe("1.1");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.length).toBeGreaterThanOrEqual(60);
    expect(questions.slice(0, 6).map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(questions.every((item) => item.parentKey === group.key)).toBe(true);
    expect(questions.every((item) => item.metadata["visionPrompt"] === "larson-al-item")).toBe(true);
  });

  it("os \"Ejercicios de repaso\" do capítulo são o conjunto 1.R, e \"Proyectos\" o fecham", () => {
    const items = itemsOf("repaso");
    const review = items.find((item) => item.kind === "EXERCISE_GROUP" && item.number === "1.R");
    expect(review).toBeDefined();
  });

  it("as respostas dos ímpares têm a chave conjunto + número, mesmo quando o número não é negrito", () => {
    const answers = buildProposal(pagesOf("respuestas", answersProfile.id), answersProfile).items.filter((item) => item.kind === "ANSWER");
    expect(answers.length).toBeGreaterThan(20);
    const first = answers.filter((item) => item.metadata["answerGroup"] === "1.1").map((item) => item.number);
    expect(first.slice(0, 6)).toEqual(["1", "3", "5", "7", "9", "11"]);
    for (const answer of answers) {
      expect(answer.metadata["answersTo"]).toBe("QUESTION");
      expect(answer.metadata["visionPrompt"]).toBe("larson-al-resposta");
    }
  });

  it("os prompts da Álgebra estão registrados: item, texto e resposta", () => {
    expect(visionPromptFor("larson-al-item", "7")).toContain("7");
    expect(visionPromptFor("larson-al-resposta", "9")).toContain("9");
    expect(visionPromptFor("larson-al-texto", null)).toContain("jamarana");
  });
});
