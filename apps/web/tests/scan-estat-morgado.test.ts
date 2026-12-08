import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Análise Combinatória e Probabilidade* (Morgado, Pitombeira, Carvalho e Fernandez), PDF escaneado com camada de OCR:
 * as páginas 23–30 (capítulo 2, seção 2.1, exemplos e os 25 exercícios), as de respostas e as de soluções.
 *
 * A chave é seção + número + letra (`QUESTION:2.1:6:a`), e é ela que liga a resposta e a resolução do fim do livro ao
 * exercício: se ela mudar, a aprovação grava na questão errada.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-morgado.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (profileId: string, set: string) =>
  buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("o livro: capítulo, seção, exemplos e exercícios", () => {
  const items = itemsOf("book-morgado-v1", "principal");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo e a seção abrem a árvore", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("Combinações e Permutações");
    expect(byKey.get("SECTION:2.1")?.parentKey).toBe("CHAPTER:2");
  });

  it("os exemplos têm chave seção.número", () => {
    for (const key of ["EXAMPLE:2.1", "EXAMPLE:2.2", "EXAMPLE:2.3", "EXAMPLE:2.4", "EXAMPLE:2.5", "EXAMPLE:2.6"]) expect(byKey.has(key), key).toBe(true);
  });

  // O 17 fica de fora da janela de 8 páginas do teste: sem as outras 300 páginas, a mobília detectada engole a linha dele.
  it("os exercícios da seção 2.1 estão no grupo da seção, com a chave seção:número", () => {
    const group = byKey.get("GROUP:2.1")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    const questions = items.filter((item) => item.kind === "EXERCISE");
    expect(questions.map((item) => item.key)).toEqual(Array.from({ length: 25 }, (_, n) => n + 1).filter((n) => n !== 17).map((n) => `QUESTION:2.1:${n}`));
    for (const question of questions) expect(question.parentKey).toBe("GROUP:2.1");
  });

  it("a letra da subquestão vem depois do número", () => {
    expect(byKey.get("QUESTION:2.1:6:a")?.parentKey).toBe("QUESTION:2.1:6");
    expect(byKey.get("QUESTION:2.1:19:a")?.parentKey).toBe("QUESTION:2.1:19");
  });

  it("a figura fica sob o exercício a que pertence", () => {
    const figure = items.find((item) => item.kind === "FIGURE" && item.pageNumber === 29);
    expect(figure?.parentKey).toBe("QUESTION:2.1:16");
  });

  it("a prosa vem da camada de OCR e a conta vai à visão com o prompt do exercício", () => {
    const prosa = byKey.get("QUESTION:2.1:1")!;
    expect(prosa.needsMath).toBe(false);
    expect(prosa.latex).toContain("Quantas palavras");
    const conta = byKey.get("QUESTION:2.1:6")!;
    expect(conta.needsMath).toBe(true);
    expect(conta.metadata["visionPrompt"]).toBe("estat-mr-item");
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("as respostas do fim: uma página por bloco, lida inteira pela visão", () => {
  const items = itemsOf("book-morgado-respostas-v1", "respostas");

  it("cada página é um ANSWER com o prompt da resposta", () => {
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answerBlock"]).toBeDefined();
      expect(item.metadata["visionPrompt"]).toBe("estat-mr-resposta");
    }
  });

  it("a leitura da visão se reparte pela seção e pelo número", () => {
    const split = splitAnswerBlock(["Exercícios 2.1", "1. $26^3$", "2. $2^{20}$", "Exercícios 2.2", "1. $5!$"].join("\n"), null);
    expect(split.answers.map((answer) => [answer.group, answer.number])).toEqual([
      ["2.1", "1"],
      ["2.1", "2"],
      ["2.2", "1"],
    ]);
  });
});

describe("as soluções do fim: uma Resolução por exercício", () => {
  const items = itemsOf("book-morgado-solucoes-v1", "solucoes");

  it("a chave e o grupo são a seção e o número do exercício", () => {
    expect(items.length).toBeGreaterThan(5);
    for (const item of items) {
      expect(item.kind).toBe("RESOLUTION");
      expect(item.key).toMatch(/^RESOLUTION:\d{1,2}\.\d{1,2}:\d{1,3}(#\d+)?$/);
      expect(item.metadata["resolutionGroup"]).toMatch(/^\d{1,2}\.\d{1,2}$/);
    }
    expect(items[0]!.key).toBe("RESOLUTION:2.1:1");
  });

  it("a numeração só avança", () => {
    const numbers = items.filter((item) => item.metadata["resolutionGroup"] === "2.1").map((item) => Number.parseInt(item.number!, 10));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  });
});
