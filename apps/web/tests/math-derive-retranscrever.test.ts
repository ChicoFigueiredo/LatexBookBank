import { describe, expect, it } from "vitest";

import {
  importDecision,
  parseRetranscribeItems,
  planAgentLots,
  readmeOf,
  RETRANSCRIBE_ADDENDUM,
  type OrderPreparer,
} from "@modules/math-derive/application/agent-batches";
import type { TreeRow } from "@modules/math-derive/domain/item";

/** As regras da retranscrição (sem disco): o plano usa um cache em memória e um preparador que monta a chave como o transcritor. */

const row = (id: string, parentId: string | null, kind: string, sortKey: string, extra: Partial<TreeRow> = {}): TreeRow => ({
  id, parentId, kind, title: null, originalLabel: null, bodyLatex: "", sortKey, question: null, ...extra,
});
const q = (statement: string, answer: string): TreeRow["question"] => ({ statementLatex: statement, answerLatex: answer, solutionLatex: "", correctOptions: [] });

const rows: TreeRow[] = [
  row("c", null, "CHAPTER", "a0", { originalLabel: "I" }),
  row("s", "c", "SECTION", "a0", { originalLabel: "I" }),
  row("q1", "s", "QUESTION", "a0", { originalLabel: "1", question: q("1 + 1", "2") }),
  row("q2", "s", "QUESTION", "a1", { originalLabel: "2", question: q("1 < 2", "V") }),
  row("q3", "s", "QUESTION", "a2", { originalLabel: "3", question: q("2 + 3", "5") }),
  row("q4", "s", "QUESTION", "a3", { originalLabel: "4", question: q("1 + 2", "3") }),
];
const store = {
  async loadPublication() {
    return { id: "p1", title: "Livro", convention: { decimal: ".", thousands: "," } as const, rows };
  },
};

const INSTRUCTIONS = "INSTRUÇÕES";
const ADENDO = "\n## adendo do livro";

/** A chave só depende dos ids dos itens, como a do transcritor depende do texto deles. */
const preparer: OrderPreparer = {
  model: "m",
  prepare: (items) => ({
    key: `${"0".repeat(60)}${items.map((i) => i.id.slice(-1)).join("")}`.slice(-64),
    ids: items.map((i) => i.id),
    body: {
      messages: [
        { role: "system", content: INSTRUCTIONS + ADENDO },
        { role: "user", content: JSON.stringify(items.map((i) => i.id)) },
      ],
    },
  }),
};

const planOptions = { publicationId: "p1", batchItems: 2, lotItems: 8 } as const;

const idsOfBatches = async (): Promise<string[][]> => {
  const plan = await planAgentLots(deps(new Map()), planOptions);
  return plan.lots.flatMap((l) => l.pedidos.map((p) => [...p.itens]));
};

const deps = (cache: Map<string, string>) => ({
  store,
  preparer,
  instructions: INSTRUCTIONS,
  outputSchema: { type: "object" },
  cachePathOf: (key: string) => `/cache/${key}.json`,
  isCached: async (key: string) => cache.has(key),
  readCached: async (key: string) => cache.get(key) ?? null,
});

const oldAnswer = (ids: readonly string[]): string =>
  JSON.stringify(ids.map((id) => ({ id, celulas: [{ papel: "calculo", latex: "x", unicode: "x", esperado: null, origem: "antes" }] })));

describe("a retranscrição: o pedido sai mesmo no cache", () => {
  it("exporta só os pedidos que contêm os itens citados, com as células antigas e os problemas", async () => {
    const [first, second] = await idsOfBatches();
    expect(first).toHaveLength(2);
    const cache = new Map<string, string>();
    for (const ids of [first, second] as string[][]) cache.set(preparer.prepare(ids.map((id) => ({ id }) as never), { decimal: ".", thousands: "," }).key, oldAnswer(ids));

    const plan = await planAgentLots(deps(cache), {
      ...planOptions,
      retranscribe: [{ id: (second as string[])[1] as string, problemas: [{ celula: 1, tipo: "infiel", detalhe: "fator perdido" }] }],
    });

    expect(plan.lots).toHaveLength(1);
    const lot = plan.lots[0]!;
    expect(lot.pedidos).toHaveLength(1);
    const order = lot.pedidos[0]!;
    expect(order.itens).toEqual(second);
    expect(order.celulas_antigas).toEqual(JSON.parse(oldAnswer(second as string[])));
    expect(order.problemas_revisor).toEqual([{ item: (second as string[])[1], celula: 1, tipo: "infiel", detalhe: "fator perdido" }]);
    expect(plan.retranscribe).toEqual({ requested: 1, missing: [], uncached: [] });
  });

  it("o adendo de sempre não muda (a chave do cache continua casando) e o extra vai à parte", async () => {
    const [first] = await idsOfBatches();
    const cache = new Map([[preparer.prepare((first as string[]).map((id) => ({ id }) as never), { decimal: ".", thousands: "," }).key, oldAnswer(first as string[])]]);
    const plan = await planAgentLots(deps(cache), { ...planOptions, retranscribe: [{ id: (first as string[])[0] as string, problemas: [] }] });
    const lot = plan.lots[0]!;
    expect(lot.adendo).toBe(ADENDO);
    expect(lot.adendoExtra).toBe(RETRANSCRIBE_ADDENDUM);
    expect(RETRANSCRIBE_ADDENDUM).toContain("nunca dentro de uma expressão");
    expect(RETRANSCRIBE_ADDENDUM).toContain("`y = E`");
    expect(RETRANSCRIBE_ADDENDUM).toContain("`d/dx f = g`");
    // A chave é a do pedido original: a mesma de uma exportação comum.
    expect(lot.pedidos[0]!.chave).toBe(preparer.prepare((first as string[]).map((id) => ({ id }) as never), { decimal: ".", thousands: "," }).key);
  });

  it("item que nenhuma chamada tem e pedido que não está no cache são relatados, não exportados", async () => {
    const [first] = await idsOfBatches();
    const plan = await planAgentLots(deps(new Map()), {
      ...planOptions,
      retranscribe: [
        { id: (first as string[])[0] as string, problemas: [] },
        { id: "outro-livro.e1", problemas: [] },
      ],
    });
    expect(plan.lots).toHaveLength(0);
    expect(plan.retranscribe).toEqual({ requested: 2, missing: ["outro-livro.e1"], uncached: [(first as string[])[0]] });
  });

  it("o item que o lote não devolveu e a rodada pediu sozinho: as células antigas vêm do cache dele", async () => {
    const [first] = (await idsOfBatches()) as [string[]];
    const conv = { decimal: ".", thousands: "," } as const;
    const [a, b] = first;
    // O lote só tem o `a`; o `b` foi pedido sozinho (outra chave).
    const cache = new Map([
      [preparer.prepare(first.map((id) => ({ id }) as never), conv).key, oldAnswer([a as string])],
      [preparer.prepare([{ id: b } as never], conv).key, oldAnswer([b as string])],
    ]);
    const plan = await planAgentLots(deps(cache), { ...planOptions, retranscribe: [{ id: b as string, problemas: [] }] });
    expect(plan.lots[0]!.pedidos[0]!.celulas_antigas).toEqual(JSON.parse(oldAnswer([a as string, b as string])));
    expect(plan.retranscribe?.uncached).toEqual([]);
  });

  it("sem retranscrição, o export comum segue pulando o que o cache tem e não leva campos novos", async () => {
    const [first] = await idsOfBatches();
    const cache = new Map([[preparer.prepare((first as string[]).map((id) => ({ id }) as never), { decimal: ".", thousands: "," }).key, oldAnswer(first as string[])]]);
    const plan = await planAgentLots(deps(cache), planOptions);
    expect(plan).toMatchObject({ calls: 2, alreadyCached: 1 });
    const order = plan.lots[0]!.pedidos[0]!;
    expect(order).not.toHaveProperty("celulas_antigas");
    expect(plan.lots[0]).not.toHaveProperty("adendoExtra");
    expect(readmeOf(plan.lots[0]!)).not.toContain("RETRANSCRIÇÃO");
  });

  it("o LEIA.md da retranscrição manda ler o adendo extra", async () => {
    const [first] = await idsOfBatches();
    const cache = new Map([[preparer.prepare((first as string[]).map((id) => ({ id }) as never), { decimal: ".", thousands: "," }).key, oldAnswer(first as string[])]]);
    const plan = await planAgentLots(deps(cache), { ...planOptions, retranscribe: [{ id: (first as string[])[0] as string, problemas: [] }] });
    expect(readmeOf(plan.lots[0]!)).toContain("adendo_extra");
  });
});

describe("o arquivo de itens da retranscrição", () => {
  it("lê array de objetos, ids soltos e {itens}; junta os problemas do mesmo id", () => {
    const parsed = parseRetranscribeItems(
      JSON.stringify([
        "a.e1",
        { id: "a.e2", problemas: [{ celula: 2, tipo: "faltou", detalhe: "d" }] },
        { id: "a.e2", problemas: [{ tipo: "infiel" }] },
      ]),
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.items).toEqual([
      { id: "a.e1", problemas: [] },
      {
        id: "a.e2",
        problemas: [
          { celula: 2, tipo: "faltou", detalhe: "d" },
          { celula: null, tipo: "infiel", detalhe: "" },
        ],
      },
    ]);
    expect(parseRetranscribeItems(JSON.stringify({ itens: ["x"] })).items).toEqual([{ id: "x", problemas: [] }]);
  });

  it("recusa o que não é JSON, não é array ou não tem id", () => {
    expect(parseRetranscribeItems("nada").problems[0]).toContain("não é JSON");
    expect(parseRetranscribeItems("{}").problems[0]).toContain("não é um array");
    expect(parseRetranscribeItems(JSON.stringify([{ celula: 1 }])).problems[0]).toContain("sem id");
  });
});

describe("a importação com sobrescrita", () => {
  it("sem --sobrescrever, o que o cache tem fica; com ele, só troca o que mudou", () => {
    expect(importDecision(null, "novo", false)).toBe("write");
    expect(importDecision(null, "novo", true)).toBe("write");
    expect(importDecision("velho", "novo", false)).toBe("skip");
    expect(importDecision("velho", "novo", true)).toBe("overwrite");
    expect(importDecision("igual", "igual", true)).toBe("unchanged");
  });
});
