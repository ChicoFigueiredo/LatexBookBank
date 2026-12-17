import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { exerciseNumberOf, fianiSignals, lettersToParen } from "@modules/scan/domain/profiles/book-fiani-teoria-jogos-v1";
import { normalizePayoffCell } from "@modules/scan/domain/profiles/fiani-payoff-table";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Teoria dos Jogos* (Fiani, 3ª ed.), PDF escaneado com camada de OCR (Paper Capture): as páginas 51–52 (abertura do capítulo 2),
 * 60–61 (subseção e nota de rodapé), 82–89 (os exercícios 2.1 a 2.10) e 369–375 (as respostas do fim).
 *
 * A camada não distingue o corpo da fonte: o título de seção vem do sumário. A chave é capítulo + número (`QUESTION:2:10`), e é ela
 * que liga a resposta do fim do livro ao exercício.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/fiani-teoria-jogos.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (profileId: string, set: string) => buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("o livro: capítulo, seções do sumário e exercícios", () => {
  const items = itemsOf("book-fiani-teoria-jogos-v1", "texto");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo abre pelo algarismo gigante e leva o título do sumário", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("Modelos de Jogos: Representando uma Situação de Interação Estratégica");
  });

  it("a seção e a subseção vêm do sumário, mesmo com o título em duas linhas", () => {
    expect(byKey.get("SECTION:2.1")?.title).toBe("Introdução");
    expect(byKey.get("SUBSECTION:2.4")?.title).toBe("Empregando a Forma Estendida para Representar um Jogo Sequencial");
    expect(byKey.get("SUBSECTION:2.4")?.parentKey).toMatch(/^SECTION:2\./);
  });

  it("o EXEMPLO e a nota de rodapé são itens próprios", () => {
    expect(byKey.get("EXAMPLE:2.1")?.title).toBe("O problema da renovação dos empréstimos de dois bancos");
    expect(items.some((item) => item.kind === "NOTE" && item.text.startsWith("4 Também denominados"))).toBe(true);
  });

  it("os dez exercícios, com a chave capítulo:número (o 2.10 que o OCR lê '2.1 O' inclusive)", () => {
    const questions = items.filter((item) => item.kind === "EXERCISE");
    expect(questions.map((item) => item.key)).toEqual(Array.from({ length: 10 }, (_, n) => `QUESTION:2:${n + 1}`));
    for (const question of questions) expect(question.parentKey).toBe("GROUP:2");
    expect(byKey.get("GROUP:2")?.originalLabel).toBe("2");
    expect(byKey.get("QUESTION:2:10")?.metadata["printed"]).toBe("2.10");
  });

  it("as letras a., b., e.(c) do exercício viram a), b), c)", () => {
    const text = byKey.get("QUESTION:2:1")!.text;
    expect(text).toMatch(/^a\) f\(r\)/m);
    expect(text).toMatch(/^c\) /m);
    expect(text).toMatch(/^f\) /m);
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("o critério de visão: letra solta e chave são prosa; conta vai à visão", () => {
  it("o nó E, a estratégia {Investe} e o jogador A não pedem a visão", () => {
    expect(fianiSignals("Retroceder até o nó que antecede tanto E como F: o nó B, em que a Dominante {Investe} ou A")).toEqual([]);
  });
  it("a conta e a desigualdade pedem", () => {
    expect(fianiSignals("O lucro será (44 X 24) - (4 X 24) = 960")).toContain("relação");
    expect(fianiSignals("se p > 1/2 então")).toContain("relação");
  });
});

describe("o número do exercício que o OCR estraga", () => {
  it("2.1 O é o 2.10 e 5.l é o número seguinte", () => {
    expect(exerciseNumberOf("2.1 O Considere os jogos", "2", 9)?.number).toBe(10);
    expect(exerciseNumberOf("2.1 Seja um jogo", "2", 0)?.number).toBe(1);
    expect(exerciseNumberOf("5.l Considere o jogo de combinar", "5", 2)?.number).toBe(3);
    expect(exerciseNumberOf("6.3 o leitor é convidado", "6", 5)).toBeNull();
  });
  it("lettersToParen só mexe na lista que começa em a", () => {
    expect(lettersToParen("Seja:\na. x\nb. y\ne. z")).toBe("Seja:\na) x\nb) y\nc) z");
    expect(lettersToParen("a. só um")).toBe("a. só um");
  });
});

describe("a matriz de recompensas: o zero que o OCR lê como O", () => {
  it("normaliza o par e deixa o resto", () => {
    expect(normalizePayoffCell("O, 10")).toBe("0, 10");
    expect(normalizePayoffCell("- 1, - 1")).toBe("-1, -1");
    expect(normalizePayoffCell("(O, -50)")).toBe("(0, -50)");
    expect(normalizePayoffCell("Aborda")).toBe("Aborda");
  });
});

describe("as respostas do fim: uma por exercício", () => {
  const items = itemsOf("book-fiani-respostas-v1", "respostas");

  it("cada resposta é um ANSWER com o grupo (capítulo), o número e o prompt da resposta", () => {
    expect(items.length).toBeGreaterThan(10);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["visionPrompt"]).toBe("fiani-resposta");
    }
    const first = items.find((item) => item.key === "ANSWER:1.1")!;
    expect(first.metadata["answerGroup"]).toBe("1");
    expect(first.number).toBe("1");
    expect(items.find((item) => item.key === "ANSWER:2.10")?.number).toBe("10");
  });
});
