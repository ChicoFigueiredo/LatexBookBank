import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf, splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { BOYCE_SECTIONS } from "@modules/scan/domain/profiles/edo-boyce-sections";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Boyce e DiPrima, *Equações Diferenciais Elementares e PVC* (`book-boyce-edo-v1`) e as respostas do fim
 * (`book-boyce-edo-respostas-v1`, ADR 0017). As páginas são recortes **reais** do PDF (`fixtures/scan/edo-boyce.json`): `abertura`
 * (pp. 17–19: capítulo 1, seção 1.1, exemplos), `exemplo` (pp. 47–48), `problemas` (seção 1.2), `imagens` (seção 1.1, problemas que são
 * imagem), `revisao` (seção 2.9), `icones` (seção 11.6, número ao lado do ícone de margem) e `respostas`.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/edo-boyce.json"), "utf8")) as Record<string, RawPage[]>;

const load = (profileId: string) => {
  const profile = captureProfile(profileId)!;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { profile, pagesOf, itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

const questionNumbers = (items: readonly { kind: string; number: string | null }[]) => items.filter((item) => item.kind === "QUESTION").map((item) => Number(item.number));

describe("Boyce e DiPrima — o corpo do livro", () => {
  const { itemsOf, profile } = load("book-boyce-edo-v1");

  it("o sumário vale 74 seções, uma por caixa desenhada", () => {
    expect(BOYCE_SECTIONS).toHaveLength(74);
    expect(new Set(BOYCE_SECTIONS.map((section) => section.page)).size).toBe(74);
  });

  it("o capítulo e a seção, que são desenho e imagem, saem do sumário com a chave do livro", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Introdução");
    const section = items.find((item) => item.kind === "SECTION")!;
    expect(section.key).toBe("SECTION:1.1");
    expect(section.title).toBe("Alguns Modelos Matemáticos Básicos; Campos de Direção");
    // O desenho do título não vira figura nem parágrafo.
    expect(items.some((item) => item.kind === "FIGURE" && item.pageNumber === 17)).toBe(false);
  });

  it("o exemplo leva o número, o título e a visão; o parágrafo depois da caixa é teoria, e a figura tem a legenda", () => {
    const items = itemsOf("abertura");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.key)).toEqual(["EXAMPLE:1.1:1", "EXAMPLE:1.1:2"]);
    expect(examples[0]!.title).toBe("Um Objeto em Queda");
    expect(examples[0]!.needsMath).toBe(true);
    expect(visionPromptFor(examples[0]!.metadata["visionPrompt"] as string, examples[0]!.number)).toContain("[EXEMPLO]");
    // "Para resolver a Eq. (4)…" é Times depois do corpo em Myriad do exemplo 1: abre teoria e fecha o exemplo.
    const theory = items.find((item) => item.kind === "CONTENT" && item.text.startsWith("Para resolver a Eq. (4)"))!;
    expect(theory.needsMath).toBe(true);
    expect(items.find((item) => item.kind === "FIGURE")!.title).toMatch(/Diagrama de forças/);
  });

  it("o exemplo da seção 2.1 abre depois da teoria, e a página que continua um exemplo não perde o resto", () => {
    const items = itemsOf("exemplo");
    expect(items.find((item) => item.kind === "CHAPTER")!.key).toBe("CHAPTER:2");
    expect(items.filter((item) => item.kind === "EXAMPLE").map((item) => item.key)).toEqual(["EXAMPLE:2.1:1", "EXAMPLE:2.1:2"]);
    expect(items.find((item) => item.key === "EXAMPLE:2.1:1")!.regions.length).toBeGreaterThanOrEqual(1);
  });

  it("a lista \"Problemas\" dá uma questão por número, a chave é a seção mais o número e o item vai à visão com o prompt do problema", () => {
    const items = itemsOf("problemas");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:1.2");
    expect(questionNumbers(items)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));
    const nine = items.find((item) => item.key === "QUESTION:1.2:9")!;
    expect(nine.needsMath).toBe(true);
    expect(visionPromptFor(nine.metadata["visionPrompt"] as string, nine.number)).toMatch(/recorte de UM exercício[\s\S]*número 9/);
    // A figura com legenda fica; a imagem da equação em destaque não vira figura.
    const figures = items.filter((item) => item.kind === "FIGURE" && item.pageNumber > 28);
    expect(figures).toHaveLength(1);
    expect(figures[0]!.title).toMatch(/circuito elétrico/);
  });

  it("o problema com ícone de margem (o número vem recuado, ou ao lado do ícone) também é uma questão", () => {
    expect(questionNumbers(load("book-boyce-edo-v1").itemsOf("problemas")).slice(0, 2)).toEqual([1, 2]);
    const items = itemsOf("icones");
    expect(questionNumbers(items).slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(items.find((item) => item.key === "QUESTION:11.6:2")!.text).toMatch(/Encontre os coeficientes/);
  });

  it("os problemas que são um bloco de imagem ganham um item por número, todos com o recorte do bloco", () => {
    const items = itemsOf("imagens");
    expect(questionNumbers(items)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const rows = items.filter((item) => item.kind === "QUESTION" && item.metadata["imageRow"] === 1);
    expect(rows.map((item) => item.number)).toEqual(["1", "2", "3", "4", "7", "8", "9", "10"]);
    expect(new Set(rows.slice(0, 4).map((item) => JSON.stringify(item.regions))).size).toBe(1);
    expect(rows[0]!.needsMath).toBe(true);
    expect(visionPromptFor(rows[1]!.metadata["visionPrompt"] as string, rows[1]!.number)).toMatch(/número 2/);
    // O bloco não aparece também como figura.
    expect(items.filter((item) => item.kind === "FIGURE" && item.pageNumber === 24)).toHaveLength(0);
  });

  it("a lista da seção 2.9 começa por um bloco de imagem de 1 a 4 e segue com os problemas de texto", () => {
    const items = itemsOf("revisao").filter((item) => item.parentKey === "GROUP:2.9");
    expect(questionNumbers(items).slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(items.find((item) => item.key === "QUESTION:2.9:5")!.text).toMatch(/Um investidor deposita/);
  });

  it("o perfil se reconhece pelo conteúdo e escolhe a visão para texto e problema, sem figura de legenda", () => {
    expect(profile.score(load("book-boyce-edo-v1").pagesOf("abertura", "problemas")).score).toBeGreaterThan(0.3);
  });
});

describe("Boyce e DiPrima — as respostas do fim", () => {
  const { itemsOf } = load("book-boyce-edo-respostas-v1");

  it("cada trecho entre dois títulos \"Seção N.M\" é um bloco lido pela visão, com o título no recorte", () => {
    const items = itemsOf("respostas");
    expect(items.every((item) => item.kind === "ANSWER" && item.needsMath)).toBe(true);
    const titles = items.map((item) => item.text).filter((text) => text !== "");
    expect(titles).toEqual(expect.arrayContaining(["Capítulo 1 Seção 1.1", "Seção 1.3", "Capítulo 2 Seção 2.1", "Seção 2.5", "Problemas Variados"]));
    const first = items[0]!;
    expect(first.metadata["answersTo"]).toBe("QUESTION");
    expect(visionPromptFor(first.metadata["visionPrompt"] as string, null)).toMatch(/RESPOSTAS dos exercícios/);
    // A região do bloco vai do título à última fatia de imagem, e nenhum bloco passa de uma página.
    for (const item of items) expect(item.regions[0]!.box.height).toBeLessThan(0.8);
  });

  it("o título que fica no pé da página vale para o primeiro bloco da seguinte (Seção 2.5 começa em p. 838)", () => {
    const items = itemsOf("respostas");
    const next = items.find((item) => item.pageNumber === 838)!;
    expect(next.text).toBe("Seção 2.5");
    expect(visionPromptFor(next.metadata["visionPrompt"] as string, null)).toContain("Exercícios 2.5");
  });

  it("\"Problemas Variados\" é a lista N.RE do capítulo em que o bloco está", () => {
    const items = itemsOf("respostas");
    const variados = items.find((item) => item.text === "Problemas Variados")!;
    expect(visionPromptFor(variados.metadata["visionPrompt"] as string, null)).toContain("Exercícios 2.RE");
    expect(groupKeyOf("2.RE")).toBe("2.RE");
  });

  it("a leitura \"Exercícios 2.3 / 1. (a) … / 4. (c) …\" se reparte por lista, número e letra", () => {
    const { answers } = splitAnswerBlock("Exercícios 2.3\n1. $t=100\\ln 100$\n3. (a) $Q(t)$ (b) x\n4. (c) $130{,}41$ s\nExercícios 2.RE\n1. $y=x$", null);
    expect(answers.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["2.3:1", "2.3:3", "2.3:4", "2.RE:1"]);
  });
  it("a visão que parte a resposta em \"3. (a) …\" e \"3. (c) …\" deixa uma resposta só, com as duas partes", () => {
    const { answers } = splitAnswerBlock("Exercícios 2.3\n3. (a) $Q(t)$\n3. (c) nível $=25$\n4. (c) $130{,}41$ s", null);
    expect(answers.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["2.3:3", "2.3:4"]);
    expect(answers[0]!.text).toMatch(/\(a\)[\s\S]*\(c\)/);
  });
});
