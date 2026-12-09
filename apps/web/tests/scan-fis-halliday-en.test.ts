import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Halliday, Resnick e Walker, *Fundamentals of Physics* (11ª ed. estendida, inglês): o corpo (`book-halliday-fundamentos-en-v1`) e as
 * respostas dos ímpares do fim (`book-halliday-fundamentos-en-respostas-v1`, ADR 0017).
 *
 * As páginas das fixtures são recortes **reais** do PDF, lidos pelo pdf.js: `fis-halliday-en.json` (abertura do capítulo 2, teoria,
 * Sample Problem, Questions, Problems) e `fis-halliday-en-respostas.json` (as duas primeiras páginas das respostas).
 */

const load = (file: string, profileId: string) => {
  const profile = captureProfile(profileId)!;
  const fixture = JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${file}.json`), "utf8")) as Record<string, RawPage[]>;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { profile, itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

describe("Halliday — Fundamentals of Physics (corpo)", () => {
  const { profile, itemsOf } = load("fis-halliday-en", "book-halliday-fundamentos-en-v1");

  it("o capítulo, a seção e o módulo abrem com número e título", () => {
    const items = itemsOf("abertura", "teoria");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("2");
    expect(chapter.title).toBe("Motion Along a Straight Line");
    expect(items.find((item) => item.kind === "SECTION")!.title).toBe("Position, Displacement, and Average Velocity");
  });

  it("a teoria é capturada em parágrafos, e os que têm fórmula vão à visão com o prompt de física", () => {
    const content = itemsOf("abertura", "teoria").filter((item) => item.kind === "CONTENT");
    expect(content.length).toBeGreaterThan(5);
    const withMath = content.find((item) => item.needsMath)!;
    expect(visionPromptFor(withMath.metadata["visionPrompt"] as string, null)).toMatch(/ONE passage/);
  });

  it("o Sample Problem vira um exemplo único, de título e número estáveis, sem o texto do desenho", () => {
    const example = itemsOf("abertura", "exemplo").find((item) => item.kind === "EXAMPLE")!;
    expect(example.key).toBe("EXAMPLE:2.01");
    expect(example.title).toMatch(/pickup truck/);
    expect(example.text).toMatch(/beat-up pickup truck/);
    expect(example.text).toMatch(/KEY IDEA/);
    expect(example.text).not.toMatch(/Driving ends, walking starts/);
    expect(visionPromptFor(example.metadata["visionPrompt"] as string, null)).toMatch(/ONE sample problem/);
  });

  it("as figuras da teoria saem como figura, ligadas à legenda", () => {
    const figures = itemsOf("abertura", "exemplo").filter((item) => item.kind === "FIGURE");
    expect(figures.length).toBeGreaterThan(0);
    expect(figures.some((figure) => /Driving/.test(figure.title ?? ""))).toBe(true);
  });

  it("Questions e Problems são listas à parte, uma questão por número, com a chave do capítulo", () => {
    const items = itemsOf("abertura", "questoes", "problemas");
    const groups = items.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key);
    expect(groups).toEqual(expect.arrayContaining(["GROUP:2.Q", "GROUP:2.P"]));
    const problems = items.filter((item) => item.kind === "EXERCISE" && item.parentKey === "GROUP:2.P");
    const numbers = problems.map((item) => Number(item.number));
    expect(numbers.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1)).toBe(true);
    const first = problems.find((item) => item.number === "1")!;
    expect(first.key).toBe("EXERCISE:2.P:1");
    expect(first.text).not.toMatch(/^\s*•/);
    expect(visionPromptFor(first.metadata["visionPrompt"] as string, first.number)).toMatch(/the item numbered 1/);
  });

  it("a figura de um problema pertence a ele", () => {
    const items = itemsOf("abertura", "questoes", "problemas");
    const figure = items.find((item) => item.kind === "FIGURE" && /^Problem \d+/.test(item.title ?? ""));
    expect(figure).toBeDefined();
    expect(figure!.parentKey).toMatch(/^(EXERCISE|QUESTION):/);
  });

  it("o perfil pontua o livro pelo corpo, e não pelas páginas das respostas", () => {
    const { itemsOf: respostas } = load("fis-halliday-en-respostas", "book-halliday-fundamentos-en-respostas-v1");
    expect(respostas("respostas").length).toBeGreaterThan(0);
    const body = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/fis-halliday-en.json"), "utf8")) as Record<string, RawPage[]>;
    const sample = body["questoes"]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
    expect(profile.score(sample).score).toBeGreaterThan(0.3);
  });
});

describe("Halliday — respostas dos ímpares", () => {
  const { itemsOf } = load("fis-halliday-en-respostas", "book-halliday-fundamentos-en-respostas-v1");

  it("cada resposta leva o capítulo, a lista e o número impresso", () => {
    const answers = itemsOf("respostas").filter((item) => item.kind === "ANSWER");
    const first = answers.find((item) => item.key === "ANSWER:1.P:1")!;
    expect(first.metadata["answerGroup"]).toBe("1.P");
    expect(first.text).toMatch(/4\.00/);
    // 3 e 5 dividem a linha com outras respostas: nenhuma engole a vizinha.
    const three = answers.find((item) => item.key === "ANSWER:1.P:3")!;
    expect(three.text).toMatch(/109/);
    expect(three.text).not.toMatch(/160 rods/);
    expect(answers.map((item) => item.metadata["answerGroup"])).toContain("2.CP");
  });

  it("a resposta com número e unidade vai à visão, com o prompt da resposta", () => {
    const answer = itemsOf("respostas").find((item) => item.key === "ANSWER:1.P:1")!;
    expect(answer.needsMath).toBe(true);
    expect(visionPromptFor(answer.metadata["visionPrompt"] as string, answer.number)).toMatch(/crop of the ANSWER/);
    expect(visionPromptFor(answer.metadata["visionPrompt"] as string, answer.number)).toMatch(/\\mathrm/);
  });

  it("a chave da lista casa com a do livro: Checkpoints, Questions e Problems", () => {
    expect(groupKeyOf("Checkpoints 2")).toBe("2.CP");
    expect(groupKeyOf("Questions 13")).toBe("13.Q");
    expect(groupKeyOf("Problems 44")).toBe("44.P");
    expect(groupKeyOf("2.P")).toBe("2.P");
    expect(groupKeyOf("2.CP")).toBe("2.CP");
  });
});
