import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { withoutModelChatter } from "@modules/scan/domain/recognition-drift";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Probabilidade: Um Curso Moderno com Aplicações* (Ross), PDF escaneado com camada de OCR: as páginas 16–18 (capítulo 1,
 * seções e exemplos) e 32–37 (resumo e os três blocos de exercícios), as de respostas e as de soluções.
 *
 * Cada capítulo tem três blocos que numeram de 1 em diante, e o número impresso ("1.7") se repete entre eles: a chave é
 * `QUESTION:<capítulo>.<bloco>:<número>`, com bloco 1 = problemas, 2 = exercícios teóricos, 3 = autoteste.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-ross.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (profileId: string, set: string) =>
  buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("o livro: capítulo, seções, exemplos e os três blocos de exercícios", () => {
  const items = itemsOf("book-ross-v1", "principal");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo não tem número na camada: vale a sequência", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("Análise Combinatória");
  });

  it("o exemplo é capítulo.seção+letra", () => {
    for (const key of ["EXAMPLE:1.2a", "EXAMPLE:1.2b", "EXAMPLE:1.2c", "EXAMPLE:1.2d", "EXAMPLE:1.2e"]) expect(byKey.has(key), key).toBe(true);
  });

  it("os três blocos viram grupos do capítulo, com o rótulo capítulo.bloco", () => {
    for (const [key, title] of [
      ["GROUP:1.1", "Problemas"],
      ["GROUP:1.2", "Exercícios teóricos"],
      ["GROUP:1.3", "Problemas de autoteste e exercícios"],
    ] as const) {
      const group = byKey.get(key)!;
      expect(group.kind).toBe("EXERCISE_GROUP");
      expect(group.title).toBe(title);
      expect(group.parentKey).toBe("CHAPTER:1");
      expect(group.originalLabel).toBe(key.replace("GROUP:", ""));
    }
  });

  it('o "1.7" dos problemas e o "1.7" dos teóricos são questões diferentes', () => {
    expect(byKey.get("QUESTION:1.1:7")?.parentKey).toBe("GROUP:1.1");
    expect(byKey.get("QUESTION:1.2:7")?.parentKey).toBe("GROUP:1.2");
    expect(byKey.get("QUESTION:1.1:7")?.text).not.toBe(byKey.get("QUESTION:1.2:7")?.text);
  });

  it("a coluna direita dos teóricos, lida depois do começo do autoteste, volta ao bloco certo", () => {
    expect(byKey.get("QUESTION:1.2:18")?.parentKey).toBe("GROUP:1.2");
    expect(byKey.get("QUESTION:1.2:19")?.parentKey).toBe("GROUP:1.2");
    expect(byKey.get("QUESTION:1.3:3")?.parentKey).toBe("GROUP:1.3");
  });

  it("a letra da subquestão vem depois do número", () => {
    expect(byKey.get("QUESTION:1.1:7:b")?.parentKey).toBe("QUESTION:1.1:7");
    expect(byKey.get("QUESTION:1.2:10:e")?.parentKey).toBe("QUESTION:1.2:10");
  });

  it("a prosa vem da camada de OCR e a conta vai à visão", () => {
    const prosa = byKey.get("QUESTION:1.1:9")!;
    expect(prosa.needsMath).toBe(false);
    expect(prosa.latex).toContain("Uma criança tem 12 blocos");
    const conta = byKey.get("QUESTION:1.1:24")!;
    expect(conta.needsMath).toBe(true);
    expect(conta.metadata["visionPrompt"]).toBe("estat-mr-item");
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("as respostas do fim: uma página por bloco, repartida por capítulo", () => {
  const items = itemsOf("book-ross-respostas-v1", "respostas");

  it("cada página é um ANSWER com o prompt das respostas do Ross", () => {
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(String(item.metadata["visionPrompt"])).toMatch(/^estat-mr-resposta-ross/);
      expect(item.metadata["answerBlock"]).toBeDefined();
    }
  });

  it('o "Exercícios N.1" da visão aponta o bloco dos problemas', () => {
    const split = splitAnswerBlock(["Exercícios 3.1", "1. $\\frac{1}{13}$", "2. $\\frac{1}{16}$; $\\frac{1}{15}$", "5. $\\frac{6}{91}$"].join("\n"), null);
    expect(split.answers.map((answer) => [answer.group, answer.number])).toEqual([
      ["3.1", "1"],
      ["3.1", "2"],
      ["3.1", "5"],
    ]);
  });
});

describe("as soluções do fim: uma Resolução por problema de autoteste", () => {
  const items = itemsOf("book-ross-solucoes-v1", "solucoes");

  it("a chave e o grupo são capítulo.3 e o número", () => {
    expect(items.length).toBeGreaterThan(8);
    for (const item of items) {
      expect(item.kind).toBe("RESOLUTION");
      expect(item.metadata["resolutionGroup"]).toBe("1.3");
      expect(item.key).toMatch(/^RESOLUTION:1\.3:\d{1,3}$/);
    }
    expect(items[0]!.key).toBe("RESOLUTION:1.3:1");
  });

  it('o marcador sem espaço ("1.5(3,2,2) = 210") não se perde', () => {
    expect(items.some((item) => item.key === "RESOLUTION:1.3:5")).toBe(true);
  });
});

describe("a conversa do modelo sobre o recorte (O texto fornecido...) não entra no enunciado", () => {
  it("corta a frase que descreve o recorte, depois da leitura", () => {
    const read = "2.10 Sessenta por cento dos estudantes de certa escola não usam nem anel nem co-\nO texto fornecido na imagem não contém o número do item.\nlar. Vinte por cento usam um anel.";
    expect(withoutModelChatter(read)).toBe("2.10 Sessenta por cento dos estudantes de certa escola não usam nem anel nem co-");
    expect(withoutModelChatter("3.4 Calcule $x$.\nCom base no recorte enviado, a transcrição é:\nfoo")).toBe("3.4 Calcule $x$.");
  });
});
