import { describe, expect, it } from "vitest";

import { StructureArbiterService, arbitrationKey, type ArbitrationCache } from "@modules/recognition/application/arbitrate-structure";
import {
  parseArbitration,
  resolveDoubtful,
  type Arbitration,
} from "@modules/questions/domain/subquestion-arbitration";
import { decideSubquestions, type SplitInput } from "@modules/questions/domain/subquestion-split";

/**
 * O árbitro das listas que o texto não decide: a regra de uso da resposta da IA (sem rede) e o
 * serviço com o cache. A IA só classifica a estrutura; nunca escreve texto da questão.
 */

const input = (over: Partial<SplitInput> & Pick<SplitInput, "statementLatex">): SplitInput => ({
  type: "DISCURSIVE",
  answerLatex: "",
  solutionLatex: "",
  options: [],
  ...over,
});

const LISTA = "(Uneb-BA) O valor de $x$ é:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$";

function doubtful(question: SplitInput) {
  const decision = decideSubquestions(question);
  if (decision.kind !== "doubtful") throw new Error(`esperava doubtful, veio ${decision.kind}`);
  return decision;
}

const ai = (natureza: Arbitration["natureza"], rotulos: string, confianca: number): Arbitration => ({
  natureza,
  rotulos: [...rotulos],
  confianca,
});

describe("parseArbitration", () => {
  it("lê o JSON estrito e normaliza os rótulos", () => {
    expect(parseArbitration('{"natureza":"subquestoes","rotulos":["A)","b","C."],"confianca":0.9}')).toEqual({
      natureza: "subquestoes",
      rotulos: ["a", "b", "c"],
      confianca: 0.9,
    });
  });

  it("aceita a cerca de código que o modelo põe sem ser pedido", () => {
    expect(parseArbitration('```json\n{"natureza":"nenhuma","rotulos":[],"confianca":1}\n```')).toMatchObject({ natureza: "nenhuma" });
  });

  it.each([
    ["texto solto", "não sei"],
    ["natureza inventada", '{"natureza":"talvez","rotulos":[],"confianca":0.9}'],
    ["confiança fora de 0..1", '{"natureza":"nenhuma","rotulos":[],"confianca":1.5}'],
    ["rótulos que não são lista", '{"natureza":"nenhuma","rotulos":"abc","confianca":0.9}'],
    ["sem confiança", '{"natureza":"nenhuma","rotulos":[]}'],
    ["array", "[]"],
  ])("recusa %s", (_, raw) => {
    expect(parseArbitration(raw)).toBeNull();
  });
});

describe("resolveDoubtful: o que a resposta da IA muda", () => {
  const lista = input({ statementLatex: LISTA });

  it("subquestões com confiança e rótulos que casam: divide", () => {
    const result = resolveDoubtful(lista, doubtful(lista), ai("subquestoes", "abcd", 0.9));
    expect(result.outcome).toBe("resolved");
    expect(result.decision.kind).toBe("split");
    expect(result.marks?.tags).toEqual(["subquestoes-auto"]);
    expect(result.marks?.invalid).toBe(false);
    expect(result.marks?.note).toContain("conforme a IA");
  });

  it("alternativas sem resposta: converte, mas fica para revisão (a certa não se sabe)", () => {
    const result = resolveDoubtful(lista, doubtful(lista), ai("alternativas", "abcd", 0.95));
    expect(result.outcome).toBe("resolved");
    if (result.decision.kind !== "toMultipleChoice") throw new Error(result.decision.kind);
    expect(result.decision.options.map((option) => option.isCorrect)).toEqual([false, false, false, false]);
    expect(result.marks?.tags).toEqual(["subquestoes-auto", "subquestoes-revisar"]);
    expect(result.marks?.invalid).toBe(true);
  });

  it("confiança abaixo de 0,8: fica como está, para revisão", () => {
    const result = resolveDoubtful(lista, doubtful(lista), ai("subquestoes", "abcd", 0.79));
    expect(result.outcome).toBe("denied");
    expect(result.decision.kind).toBe("doubtful");
    expect(result.marks).toMatchObject({ tags: ["subquestoes-revisar"], invalid: true });
  });

  it("'nenhuma' mantém a dúvida", () => {
    const result = resolveDoubtful(lista, doubtful(lista), ai("nenhuma", "", 0.99));
    expect(result.outcome).toBe("denied");
    expect(result.marks?.note).toContain("natureza=nenhuma");
  });

  it("rótulos que não são sequência contígua, ou não casam com o texto: mantém a dúvida", () => {
    const pulado = resolveDoubtful(lista, doubtful(lista), ai("subquestoes", "acd", 0.99));
    expect(pulado.outcome).toBe("denied");
    const sobrando = resolveDoubtful(lista, doubtful(lista), ai("subquestoes", "abcde", 0.99));
    expect(sobrando.outcome).toBe("denied");
    expect(sobrando.marks?.tags).toEqual(["subquestoes-revisar"]);
  });

  it("alternativas, mas a resposta não é uma letra: mantém a dúvida e a resposta intacta", () => {
    const question = input({ statementLatex: "Letra faltando:\n\na) $1$\nb) $2$\nd) $4$", answerLatex: "$x = 2$" });
    const result = resolveDoubtful(question, doubtful(question), ai("alternativas", "abd", 0.99));
    expect(result.outcome).toBe("denied");
  });

  it("sem resposta da IA: a dúvida fica, marcada", () => {
    const result = resolveDoubtful(lista, doubtful(lista), null);
    expect(result.outcome).toBe("unavailable");
    expect(result.marks).toMatchObject({ tags: ["subquestoes-revisar"], invalid: true });
  });
});

describe("StructureArbiterService", () => {
  const memory = (): ArbitrationCache & { saves: number; entries: Map<string, Arbitration> } => {
    const entries = new Map<string, Arbitration>();
    return {
      entries,
      saves: 0,
      get: (key) => entries.get(key),
      set: (key, value) => void entries.set(key, value),
      async save() {
        this.saves++;
      },
    };
  };
  const question = { nodeId: "n1", questionId: "q1", statementLatex: LISTA };

  it("a segunda pergunta sobre o mesmo enunciado sai do cache, sem chamar a IA", async () => {
    let calls = 0;
    const cache = memory();
    const service = new StructureArbiterService({ classify: async () => (calls++, ai("subquestoes", "abcd", 0.9)) }, cache);

    expect(await service.arbitrate(question)).toMatchObject({ cached: false, arbitration: { natureza: "subquestoes" } });
    expect(await service.arbitrate(question)).toMatchObject({ cached: true, arbitration: { natureza: "subquestoes" } });
    expect(calls).toBe(1);
    expect(cache.saves).toBe(1);
  });

  it("o enunciado que mudou é outra pergunta", async () => {
    let calls = 0;
    const service = new StructureArbiterService({ classify: async () => (calls++, ai("nenhuma", "", 1)) }, memory());
    await service.arbitrate(question);
    await service.arbitrate({ ...question, statementLatex: `${LISTA}\n\ne) $5$` });
    expect(calls).toBe(2);
    expect(arbitrationKey("q1", LISTA)).not.toBe(arbitrationKey("q1", `${LISTA} `));
  });

  it("falha da rede e resposta fora do formato não vão para o cache", async () => {
    const cache = memory();
    const falha = new StructureArbiterService({ classify: async () => Promise.reject(new Error("rede caiu")) }, cache);
    expect(await falha.arbitrate(question)).toMatchObject({ arbitration: null, error: "rede caiu" });
    const lixo = new StructureArbiterService({ classify: async () => null }, cache);
    expect(await lixo.arbitrate(question)).toMatchObject({ arbitration: null });
    expect(cache.entries.size).toBe(0);
  });
});
