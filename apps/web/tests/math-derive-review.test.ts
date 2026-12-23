import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { conferPublication } from "@modules/math-derive/application/confer-publication";
import { exportReview } from "@modules/math-derive/application/export-review";
import type { CellTranscriber, ConferenceStore, ItemRecord, PreviousItem } from "@modules/math-derive/application/ports";
import { parseReview, refusalsFrom, reviewLots, snapshotOf } from "@modules/math-derive/application/review";
import type { MathCell } from "@modules/math-derive/domain/cell";
import type { ConferCell, EngineResult, MathEngine } from "@modules/math-derive/domain/engine";
import type { MathItem, TreeRow } from "@modules/math-derive/domain/item";
import { readReviewLots, writeReviewLots } from "@modules/math-derive/infrastructure/review-files";

class FakeEngine implements MathEngine {
  async run(): Promise<never> {
    throw new Error("a Conferência não roda célula sem gabarito");
  }

  async version(): Promise<string> {
    return "fake@1";
  }
  async confer(_t: string, _p: unknown, cells: readonly ConferCell[]): Promise<ReadonlyMap<string, EngineResult>> {
    const out = new Map<string, EngineResult>();
    for (const c of cells) {
      if (c.tipo !== "calculo") continue;
      const sum = /^(\d+) \+ (\d+)$/.exec(c.fonte);
      const natural = sum ? String(Number(sum[1]) + Number(sum[2])) : c.fonte;
      const ok = c.esperado !== null && "valor" in c.esperado && natural === c.esperado.valor;
      out.set(c.chave, {
        chave: c.chave, item: c.item, unicode: null, latex: null, esperado: null, gabarito_motor: null,
        selo_unicode: null, selo_latex: null, saida_unicode: natural, saida_latex: natural, notas: ["nota do motor"],
        veredito: ok ? "ok" : "falhou", paridade: true, suspeita: null,
      } as EngineResult);
    }
    return out;
  }
}

class FakeTranscriber implements CellTranscriber {
  readonly model = "fake-model";
  readonly instructionsDigest = "abc";
  calls = 0;
  constructor(private readonly cells: Record<string, unknown[]>) {}
  async transcribe(items: readonly MathItem[]) {
    this.calls += 1;
    return {
      parsed: {
        items: items.flatMap((item) => (this.cells[item.id] ? [{ id: item.id, celulas: this.cells[item.id] as never }] : [])),
        problems: [],
      },
      cached: true,
      elapsedMs: 0,
    };
  }
}

class FakeStore implements ConferenceStore {
  saved: ItemRecord[] = [];
  previous = new Map<string, PreviousItem>();
  constructor(private readonly rows: TreeRow[]) {}
  async loadPublication() {
    return { id: "p1", title: "Livro", convention: { decimal: ".", thousands: "," } as const, rows: this.rows };
  }
  async previousItems() {
    return this.previous;
  }
  async saveItem(record: ItemRecord) {
    this.saved.push(record);
  }
}

const row = (id: string, parentId: string | null, kind: string, sortKey: string, extra: Partial<TreeRow> = {}): TreeRow => ({
  id, parentId, kind, title: null, originalLabel: null, bodyLatex: "", sortKey, question: null, ...extra,
});
const q = (statement: string, answer: string): TreeRow["question"] => ({ statementLatex: statement, answerLatex: answer, solutionLatex: "", correctOptions: [] });
const calc = (unicode: string, valor: string) => ({
  papel: "calculo", unicode, latex: unicode, esperado: { tipo: "valor", valor }, origem: "resposta",
});

const rows: TreeRow[] = [
  row("c", null, "CHAPTER", "a0", { originalLabel: "I" }),
  row("s", "c", "SECTION", "a0", { originalLabel: "I" }),
  row("q1", "s", "QUESTION", "a0", { originalLabel: "1", question: q("1 + 1", "2") }),
  row("q2", "s", "QUESTION", "a1", { originalLabel: "2", question: q("2 + 2", "4") }),
  row("q3", "s", "QUESTION", "a2", { originalLabel: "3", question: q("3 + 3", "6") }),
];

const cells = {
  "cap01-s01.e1": [{ papel: "texto", markdown: "**Exercício 1**" }, calc("1 + 1", "2"), calc("1 + 2", "3")],
  "cap01-s01.e2": [calc("2 + 2", "4")],
  "cap01-s01.e3": [calc("3 + 3", "6")],
};

describe("a leitura da revisão", () => {
  it("lê o array com ou sem cerca de código e separa o que não se lê", () => {
    const text = '```json\n[{"id":"a","ok":true,"problemas":[]},{"id":"b","ok":false,"problemas":[{"celula":1,"tipo":"infiel","detalhe":"trocou o sinal"}]},{"ok":true},3]\n```';
    const parsed = parseReview(text);
    expect(parsed.verdicts.map((v) => [v.id, v.ok])).toEqual([["a", true], ["b", false]]);
    expect(parsed.problems).toHaveLength(2);
    expect(parseReview("não é json").problems).toEqual(["a revisão não é JSON"]);
    expect(parseReview('{"id":"a"}').problems).toEqual(["a revisão não é um array"]);
  });

  it("item reprovado recusa só as células citadas; sem célula citada, as de cálculo todas; item ok não recusa nada", () => {
    const refusals = refusalsFrom([
      { id: "a", ok: true, problemas: [{ celula: 1, tipo: "sobrou", detalhe: "" }] },
      { id: "b", ok: false, problemas: [{ celula: 2, tipo: "faltou", detalhe: "sem esperado" }, { celula: 0, tipo: "sobrou", detalhe: "" }] },
      { id: "c", ok: false, problemas: [{ celula: null, tipo: "infiel", detalhe: "" }] },
    ]);
    expect(refusals.has("a")).toBe(false);
    expect([...(refusals.get("b")?.reasons ?? [])]).toEqual([[2, "faltou — sem esperado"]]);
    expect(refusals.get("c")?.reasons.get("*")).toMatch(/item reprovado/);
  });
});

describe("a exportação dos lotes", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lbb-revisao-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("numera as células como o revisor devolve e parte os lotes em 20 itens", () => {
    const items = Array.from({ length: 45 }, (_, i) => ({
      item: { id: `i${i}`, tipo: "exercicio", rotulo: String(i), latex: "x", resposta: "r", hash: "h" } as MathItem,
      cells: [{ papel: "texto", markdown: "t" }, calc("1 + 1", "2")] as unknown as MathCell[],
    }));
    const lots = reviewLots(items);
    expect(lots.map((l) => [l.name, l.pairs.length])).toEqual([["lote-01", 20], ["lote-02", 20], ["lote-03", 5]]);
    const first = lots[0]?.pairs[0];
    expect(first?.item).toEqual({ id: "i0", tipo: "exercicio", rotulo: "0", latex: "x", resposta: "r" });
    expect(first?.celulas.map((c) => [c.indice, c.papel])).toEqual([[0, "texto"], [1, "calculo"]]);
  });

  it("--so-divergentes: só os itens pedidos vão para os lotes", async () => {
    const exported = await exportReview(
      { store: new FakeStore(rows), transcriber: new FakeTranscriber(cells) },
      { publicationId: "p1", onlyItems: new Set(["cap01-s01.e2"]) },
    );
    expect(exported.items).toBe(1);
    expect(exported.lots[0]?.pairs.map((p) => p.item.id)).toEqual(["cap01-s01.e2"]);
  });

  it("item sem resposta no cache fica fora dos lotes, sem derrubar a exportação", async () => {
    const inner = new FakeTranscriber(cells);
    const transcriber = {
      model: inner.model,
      instructionsDigest: inner.instructionsDigest,
      transcribe: async (items: readonly MathItem[]) => {
        if (items.some((i) => i.id === "cap01-s01.e3")) throw new Error("Sem resposta no cache para cap01-s01.e3 (abc): a IA não foi chamada");
        return inner.transcribe(items);
      },
    };
    const exported = await exportReview({ store: new FakeStore(rows), transcriber }, { publicationId: "p1", batchItems: 1 });
    expect(exported.withoutCells).toEqual(["cap01-s01.e3"]);
    expect(exported.items).toBe(2);
  });

  it("exporta do transcritor (cache), grava pares.json e lê a revisão de volta", async () => {
    const transcriber = new FakeTranscriber(cells);
    const exported = await exportReview({ store: new FakeStore(rows), transcriber }, { publicationId: "p1" });
    expect(exported.items).toBe(3);
    expect(exported.lots).toHaveLength(1);
    await writeReviewLots(dir, exported.lots);
    const pares = JSON.parse(await readFile(join(dir, "lote-01", "pares.json"), "utf8")) as { item: { id: string }; celulas: { indice: number }[] }[];
    expect(pares.map((p) => p.item.id)).toEqual(["cap01-s01.e1", "cap01-s01.e2", "cap01-s01.e3"]);
    expect(pares[0]?.celulas.map((c) => c.indice)).toEqual([0, 1, 2]);

    // Sem revisao.json ainda: nada recusado, e o aviso aparece.
    const empty = await readReviewLots(dir);
    expect(empty.refusals.size).toBe(0);
    expect(empty.problems).toEqual(["lote-01: sem revisao.json"]);

    await writeFile(
      join(dir, "lote-01", "revisao.json"),
      JSON.stringify([
        { id: "cap01-s01.e1", ok: false, problemas: [{ celula: 2, tipo: "esperado_errado", detalhe: "1 + 2 = 3, não 4" }] },
        { id: "cap01-s01.e2", ok: true, problemas: [] },
      ]),
      "utf8",
    );
    const review = await readReviewLots(dir);
    expect(review).toMatchObject({ lots: 1, reviewedItems: 2, reprovedItems: 1 });
    expect(review.refusals.get("cap01-s01.e1")?.snapshot).toBe(snapshotOf(cells["cap01-s01.e1"] as MathCell[]));
  });
});

describe("a Conferência com a revisão aplicada", () => {
  const refusals = (snapshot: string | null) =>
    new Map([["cap01-s01.e1", { reasons: new Map<number | "*", string>([[2, "infiel — somou outra coisa"]]), snapshot }]]);

  it("a célula recusada sai de Conferida, guarda o motivo e entra no relatório", async () => {
    const store = new FakeStore(rows);
    const report = await conferPublication(
      { store, transcriber: new FakeTranscriber(cells), engine: new FakeEngine() },
      { publicationId: "p1", save: true, refusals: refusals(snapshotOf(cells["cap01-s01.e1"] as MathCell[])) },
    );
    expect(report.reviewRefused).toEqual(["cap01-s01.e1#2"]);
    expect(report.details.find((d) => d.chave === "cap01-s01.e1#2")?.refused).toBe("infiel — somou outra coisa");
    expect(report.details.find((d) => d.chave === "cap01-s01.e1#1")?.refused).toBeNull();

    const saved = (store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord).cells;
    expect(saved[1]).toMatchObject({ verdict: "ok", level: "CONFERIDA" });
    expect(saved[2]).toMatchObject({ verdict: "ok", level: "RECUSADA" });
    expect(saved[2]?.notes).toEqual(["nota do motor", "recusada pela revisão: infiel — somou outra coisa"]);
    // O que a revisão não tocou segue Conferido.
    expect((store.saved.find((s) => s.item.id === "cap01-s01.e2") as ItemRecord).cells[0]).toMatchObject({ level: "CONFERIDA" });
  });

  it("uma célula ok recusada deixa de ser Conferida (era o que o placar contava)", async () => {
    const all = new Map([["cap01-s01.e2", { reasons: new Map<number | "*", string>([["*", "item reprovado"]]), snapshot: null }]]);
    const store = new FakeStore(rows);
    const report = await conferPublication(
      { store, transcriber: new FakeTranscriber(cells), engine: new FakeEngine() },
      { publicationId: "p1", save: true, refusals: all },
    );
    expect(report.byVerdict["ok"]).toBe(4);
    expect(report.reviewRefused).toEqual(["cap01-s01.e2#1"]);
    expect((store.saved.find((s) => s.item.id === "cap01-s01.e2") as ItemRecord).cells[0]).toMatchObject({ verdict: "ok", level: "RECUSADA" });
  });

  it("recusa de lote desatualizado (a transcrição mudou) fica de fora", async () => {
    const report = await conferPublication(
      { store: new FakeStore(rows), transcriber: new FakeTranscriber(cells), engine: new FakeEngine() },
      { publicationId: "p1", save: false, refusals: refusals('[{"papel":"outra coisa"}]') },
    );
    expect(report.reviewRefused).toEqual([]);
    expect(report.reviewStale).toEqual(["cap01-s01.e1"]);
  });

  it("a célula que uma pessoa confirmou não é tocada pela revisão", async () => {
    const store = new FakeStore(rows);
    const transcriber = new FakeTranscriber(cells);
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const first = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    const target = first.cells[2];
    store.previous.set(first.nodeId, {
      itemHash: first.item.hash,
      cells: [
        {
          position: 2, cellJson: JSON.stringify(target?.cell), confirmedBy: "ana@x", confirmedAt: new Date("2026-12-08"),
          cause: null, causeNote: null, causeBy: null, causeAt: null,
        },
      ],
    });
    store.saved = [];
    const report = await conferPublication(
      { store, transcriber, engine: new FakeEngine() },
      { publicationId: "p1", save: true, refusals: refusals(null) },
    );
    expect(report.reviewRefused).toEqual([]);
    expect((store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord).cells[2]).toMatchObject({ level: "CONFIRMADA" });
  });
});
