import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf, splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { youngAnswerBlocks, youngAnswersToBlocks } from "@modules/scan/domain/profiles/book-young-fisica-respostas-v1";
import { normalizeYoungLead, prepareYoung, youngReasons } from "@modules/scan/domain/profiles/young-kit";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * O *University Physics* de Young e Freedman (`book-young-fisica-v1`) e as respostas dos ímpares do fim
 * (`book-young-fisica-respostas-v1`, ADR 0017).
 *
 * As páginas das fixtures são **reais**, lidas pelo leitor do pdf.js (`fixtures/scan/fisica-young.json`): `abertura` (a abertura do
 * capítulo 2 e a primeira página de texto), `exemplo` (o fim de uma seção, com o Example 2.1), `fim` (o Bridging Problem e as
 * Discussion Questions, e a primeira página de Exercises), `problemas` (Challenge Problems) e `respostas` (a página A-10).
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/fisica-young.json"), "utf8")) as Record<string, RawPage[]>;
const load = (profileId: string) => {
  const profile = captureProfile(profileId)!;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { profile, pagesOf, itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

describe("Young e Freedman — University Physics", () => {
  const { itemsOf, pagesOf } = load("book-young-fisica-v1");

  it("o capítulo vem do algarismo de 88 pt e do título de 21 pt", () => {
    const chapter = itemsOf("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("2");
    expect(chapter.title).toBe("MOTION ALONG A STRAIGHT LINE");
    expect(chapter.key).toBe("CHAPTER:2");
  });

  it("a seção \"2.1\" tem o número no trecho de 12 pt e o título em 15 pt", () => {
    const section = itemsOf("abertura").find((item) => item.kind === "SECTION")!;
    expect(section.key).toBe("SECTION:2.1");
    expect(section.title).toBe("Displacement, Time, and Average Velocity");
  });

  it("a marca d'água de 36 pt não entra no texto de nenhum item", () => {
    const items = itemsOf("abertura", "exemplo", "fim", "problemas");
    expect(items.some((item) => /jamarana|universitarios/.test(item.text))).toBe(false);
  });

  it("o exemplo abre no rótulo, leva a chave do capítulo e fecha na régua verde: o texto de baixo é teoria", () => {
    const items = itemsOf("abertura", "exemplo");
    const example = items.find((item) => item.kind === "EXAMPLE")!;
    expect(example.key).toBe("EXAMPLE:2.1");
    expect(example.title).toBe("Average and instantaneous velocities");
    expect(example.text).toMatch(/cheetah/);
    // "Finding Velocity on an x-t Graph" abre uma subseção depois da régua, e o parágrafo que a segue não é do exemplo.
    expect(items.find((item) => item.kind === "SUBSECTION")!.title).toBe("Finding Velocity on an x-t Graph");
    expect(example.text).not.toMatch(/We can also find the x-velocity of a particle from the graph/);
    expect(items.some((item) => item.kind === "CONTENT" && /We can also find the x-velocity of a particle from the graph/.test(item.text))).toBe(true);
  });

  it("a régua larga corta a página em faixas e deixa a marca de fim de exemplo no fim da faixa de cima", () => {
    const bands = prepareYoung(pagesOf("exemplo").filter((page) => page.pageNumber === 66));
    expect(bands.length).toBeGreaterThanOrEqual(2);
    expect(bands.some((band) => band.lines.some((line) => /EXAMPLE_END/.test(line.text)))).toBe(true);
  });

  it("os itens são questões numeradas por capítulo: grupo \"2\", número 7, rótulo impresso \"2.7\"", () => {
    const items = itemsOf("abertura", "fim");
    const groups = items.filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups.map((group) => group.key)).toEqual(expect.arrayContaining(["GROUP:2.BP", "GROUP:2.Q", "GROUP:2"]));
    const question = items.find((item) => item.key === "QUESTION:2:7")!;
    expect(question.number).toBe("7");
    expect(question.originalLabel).toBe("2.7");
    expect(question.text).toMatch(/A\w+/);
    expect(question.metadata["visionPrompt"]).toBe("young-item:2.7");
    // O prompt leva o número impresso: o modelo escreve "2.7", e o rótulo sai do enunciado na aprovação.
    expect(visionPromptFor(question.metadata["visionPrompt"], question.number)).toMatch(/item numbered 2\.7/);
  });

  it("as Discussion Questions têm grupo \"2.Q\" e número que recomeça em 1 (\"Q2.1\")", () => {
    const items = itemsOf("abertura", "fim");
    const first = items.find((item) => item.key === "QUESTION:2.Q:1")!;
    expect(first.originalLabel).toBe("Q2.1");
    expect(first.text).toMatch(/speedometer/);
    expect(items.find((item) => item.key === "QUESTION:2.Q:2")!.text).not.toMatch(/Q2\.3/);
  });

  it("o Bridging Problem é a questão 1 do grupo \"2.BP\" e o guia de solução fica fora", () => {
    const items = itemsOf("abertura", "fim");
    const bridging = items.find((item) => item.key === "QUESTION:2.BP:1")!;
    expect(bridging.text).toMatch(/Green Lantern/);
    expect(bridging.text).not.toMatch(/IDENTIFY and SET UP|SOLUTION GUIDE/);
  });

  it("a faixa \"Section 2.1 …\" dentro da lista não é item, e Exercises, Problems e Challenge dividem a contagem do capítulo", () => {
    const items = itemsOf("abertura", "fim", "problemas");
    const numbers = items.filter((item) => item.key.startsWith("QUESTION:2:")).map((item) => Number(item.number));
    expect(numbers.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(items.some((item) => item.kind === "QUESTION" && /^Section 2\.\d/.test(item.text))).toBe(false);
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP" && item.key.startsWith("GROUP:2")).length).toBeGreaterThanOrEqual(3);
    // O Challenge Problem (p. 67) é a questão 2.83 do mesmo capítulo.
    expect(items.some((item) => item.key === "QUESTION:2:83")).toBe(true);
  });

  it("o item com símbolo, vetor ou \">\" no lugar da barra vai à visão; a pergunta só de palavras fica com a camada", () => {
    const items = itemsOf("abertura", "fim");
    expect(items.find((item) => item.key === "QUESTION:2:7")!.needsMath).toBe(true);
    const plain = items.find((item) => item.key === "QUESTION:2.Q:1")!;
    expect(plain.needsMath).toBe(false);
    expect(plain.latex).toMatch(/speedometer/);
  });

  it("o motivo \"fonte de matemática\", o \">\" no lugar da barra e a potência de dez em pedaços são vistos; prosa pura não", () => {
    const draftOf = (text: string, fontName = "Times-Roman") => ({ lines: [{ text, spans: [{ text, fontName }] }] }) as unknown as Parameters<typeof youngReasons>[0];
    expect(youngReasons(draftOf("A bird flies at 20 m>s due east"))).toContain("barra ou vezes trocados (> e *)");
    expect(youngReasons(draftOf("3.0 * 10 5 N")).length).toBeGreaterThan(0);
    expect(youngReasons(draftOf("the cheetah", "WWDOC08"))).toContain("fonte de matemática do livro");
    expect(youngReasons(draftOf("Does the speedometer of a car measure speed or velocity?"))).toEqual([]);
  });

  it("o rótulo, os pontos de dificuldade e a sigla saem do começo da leitura do exercício", () => {
    expect(normalizeYoungLead("2.15 •• CALC A turtle crawls", "2.15")).toBe("2.15 A turtle crawls");
    expect(normalizeYoungLead("$2.15$ .. BIO Prevention of Hip Fractures. Falls", "2.15")).toBe("2.15 Prevention of Hip Fractures. Falls");
    expect(normalizeYoungLead("Q2.1 Does the speedometer", "Q2.1")).toBe("Q2.1 Does the speedometer");
    expect(normalizeYoungLead("A turtle crawls", "2.15")).toBe("A turtle crawls");
  });

  it("o resumo e as respostas dos Test Your Understanding ficam de fora (item descartado)", () => {
    const items = itemsOf("abertura", "fim");
    expect(items.some((item) => /CHAPTER 2 SUMMARY|Straight-line motion with constant acceleration:/.test(item.text) && item.kind !== "QUESTION")).toBe(false);
  });
});

describe("Young e Freedman — respostas dos ímpares", () => {
  const { itemsOf, pagesOf } = load("book-young-fisica-respostas-v1");

  it("a página de três colunas dá um bloco por coluna, cortado nos títulos \"Chapter N\"", () => {
    const blocks = youngAnswerBlocks(pagesOf("respostas")[0]!);
    const columns = new Set(blocks.map((block) => block.column));
    expect(columns.size).toBe(3);
    expect(blocks.some((block) => block.lines[0]!.text.trim() === "Chapter 5")).toBe(true);
    expect(blocks.every((block) => block.lines.length >= 1)).toBe(true);
  });

  it("cada bloco é um ANSWER que vai à visão, com o grupo \"bloco\" e o prompt do livro", () => {
    const items = itemsOf("respostas");
    expect(items.length).toBeGreaterThanOrEqual(6);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answerBlock"]).toBe(1);
      expect(item.metadata["answersTo"]).toBe("QUESTION");
    }
    expect(visionPromptFor(items[0]!.metadata["visionPrompt"], null)).toMatch(/ANSWERS/);
  });

  it("a leitura com o rótulo impresso (\"5.17 …\") vira \"Exercises 5\" e \"17. …\", e o plano de aprovação a reparte por capítulo e número", () => {
    const reading = "4.61 $7.78\\ \\mathrm{m}$\nChapter 5\n5.1 a) $25.0\\ \\mathrm{N}$ b) $50.0\\ \\mathrm{N}$\n5.3 a) $990\\ \\mathrm{N}$,\n$735\\ \\mathrm{N}$\n5.5 $48^\\circ$";
    const blocks = youngAnswersToBlocks(reading);
    expect(blocks).toBe("Exercises 4\n61. $7.78\\ \\mathrm{m}$\nExercises 5\n1. a) $25.0\\ \\mathrm{N}$ b) $50.0\\ \\mathrm{N}$\n3. a) $990\\ \\mathrm{N}$,\n$735\\ \\mathrm{N}$\n5. $48^\\circ$");
    const split = splitAnswerBlock(blocks, null);
    expect(split.answers.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["4:61", "5:1", "5:3", "5:5"]);
    expect(split.answers[2]!.text).toBe("a) $990\\ \\mathrm{N}$,\n$735\\ \\mathrm{N}$");
    // O grupo da resposta é o do capítulo, o mesmo da questão do livro.
    expect(groupKeyOf("5")).toBe("5");
  });

  it("o bloco que abre sem título continua o capítulo do bloco anterior", () => {
    const first = splitAnswerBlock(youngAnswersToBlocks("Chapter 5\n5.1 25 N"), null);
    const second = splitAnswerBlock("3. 30 N", first.section);
    expect(second.answers[0]!.group).toBe("5");
  });
});
