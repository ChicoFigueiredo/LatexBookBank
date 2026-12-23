import { describe, expect, it } from "vitest";

import { ThermalGatedTranscriber } from "@modules/math-derive/application/thermal-gated-transcriber";
import { batchesOf, conferPublication } from "@modules/math-derive/application/confer-publication";
import { databaseFileName, guardDatabase } from "@modules/math-derive/application/database-guard";
import type {
  CellRecord,
  CellTranscriber,
  ConferenceStore,
  ItemRecord,
  PreviousItem,
} from "@modules/math-derive/application/ports";
import { parsePublicationMap } from "@modules/math-derive/domain/acervo";
import type { ConferCell, EngineProfile, EngineResult, EngineSession, MathEngine } from "@modules/math-derive/domain/engine";
import type { NumericConvention } from "@modules/math-derive/domain/numeric-convention";
import type { BuiltItem, MathItem, TreeRow } from "@modules/math-derive/domain/item";

describe("a trava do lote", () => {
  it("só grava em banco com 'copia' no nome, a menos que receba --aplicar", () => {
    expect(guardDatabase("file:/mnt/bak/ensaios/copia-conferencia-2026-12-07.db", false).allowed).toBe(true);
    expect(guardDatabase("file:/mnt/bak/ensaios/cópia.db", false).allowed).toBe(true);
    const real = guardDatabase("file:./data/latexbookbank.db", false);
    expect(real.allowed).toBe(false);
    expect(guardDatabase("file:./data/latexbookbank.db", true).allowed).toBe(true);
    // A pasta não conta: o nome do arquivo é que diz.
    expect(guardDatabase("file:/copia/real.db", false).allowed).toBe(false);
    expect(guardDatabase("postgresql://x/copia", false).allowed).toBe(false);
    expect(databaseFileName("file:./a/b.db?mode=rw")).toBe("b.db");
  });
});

describe("os lotes da IA", () => {
  const built = (id: string, size = 10): BuiltItem => ({
    nodeId: id,
    chapter: 1,
    item: { id, tipo: "exercicio", rotulo: id, latex: "x".repeat(size), hash: "h" },
  });

  it("junta itens da mesma seção, até o teto de itens e de caracteres", () => {
    const items = [built("cap01-s01.e1"), built("cap01-s01.e2"), built("cap01-s01.e3"), built("cap01-s02.e1")];
    expect(batchesOf(items, 2, 10_000).map((b) => b.map((x) => x.item.id))).toEqual([
      ["cap01-s01.e1", "cap01-s01.e2"],
      ["cap01-s01.e3"],
      ["cap01-s02.e1"],
    ]);
    expect(batchesOf([built("a.1", 400), built("a.2", 400)], 10, 600)).toHaveLength(2);
    expect(batchesOf([], 4, 100)).toEqual([]);
  });

  it("exemplo e abertura de capítulo vão em pedidos próprios: os pedidos já respondidos não mudam", () => {
    const old = [built("cap01-s01.intro"), built("cap01-s01.e1"), built("cap01-s01.e2"), built("cap01-s01.e3")];
    const [intro, ...exercises] = old as [BuiltItem, ...BuiltItem[]];
    const withExamples = [built("cap01-s00.intro"), intro, built("cap01-s01.x1"), built("cap01-s01.x2~2"), ...exercises];
    const ids = batchesOf(withExamples, 2, 10_000).map((b) => b.map((x) => x.item.id));
    expect(ids.slice(0, 2)).toEqual(batchesOf(old, 2, 10_000).map((b) => b.map((x) => x.item.id)));
    expect(ids.slice(2)).toEqual([["cap01-s00.intro"], ["cap01-s01.x1", "cap01-s01.x2~2"]]);
  });

  it("o exercício das negações vai inteiro com o que classifica as negações, senão o V/F não chega à IA", () => {
    const neg = (id: string): BuiltItem => ({
      ...built(id),
      item: { ...built(id).item, enunciado_geral: "Diga qual é a negação de cada proposição abaixo." },
    });
    const classifies = (id: string): BuiltItem => ({
      ...built(id),
      item: { ...built(id).item, latex: "Classifique em V ou F as negações construídas no exercício anterior." },
    });
    const items = [
      built("cap01-s10.t18"),
      ...["a", "b", "c", "d", "e", "f"].map((l) => neg(`cap01-s10.e9${l}`)),
      classifies("cap01-s10.e10"),
      built("cap01-s11.e1"),
    ];
    expect(batchesOf(items, 4, 10_000).map((b) => b.map((x) => x.item.id.replace("cap01-", "")))).toEqual([
      ["s10.t18"],
      ["s10.e9a", "s10.e9b", "s10.e9c", "s10.e9d", "s10.e9e", "s10.e9f", "s10.e10"],
      ["s11.e1"],
    ]);
    // Se o exercício que classifica também tem alíneas, elas ficam juntas.
    const withParts = [neg("cap01-s10.e9a"), neg("cap01-s10.e9b"), classifies("cap01-s10.e10a"), classifies("cap01-s10.e10b")];
    expect(batchesOf(withParts, 1, 10_000)).toHaveLength(1);
  });
});

/** Um motor de mentira: soma de inteiros, `<`, e o veredito pela igualdade do texto com o esperado. */
class FakeEngine implements MathEngine {
  async run(): Promise<never> {
    throw new Error("a Conferência não roda célula sem gabarito");
  }

  readonly runs: ConferCell[][] = [];
  profiles: string[] = [];
  sessions: (EngineSession | undefined)[] = [];
  async version(): Promise<string> {
    return "fake@1";
  }
  async confer(
    _title: string,
    profile: EngineProfile,
    cells: readonly ConferCell[],
    session?: EngineSession,
  ): Promise<ReadonlyMap<string, EngineResult>> {
    this.sessions.push(session);
    this.runs.push([...cells]);
    this.profiles.push(profile);
    const out = new Map<string, EngineResult>();
    for (const c of cells) {
      if (c.tipo === "figura") {
        out.set(c.chave, this.result(c.chave, { veredito: "figura", saida_unicode: "figura" }));
        continue;
      }
      const sum = /^(\d+) \+ (\d+)$/.exec(c.fonte);
      const natural = sum ? String(Number(sum[1]) + Number(sum[2])) : c.fonte === "1 < 2" ? "1 < 2   [V]" : c.fonte;
      const esperado = c.esperado;
      const matches =
        esperado === null
          ? null
          : esperado.tipo === "verdade"
            ? natural.endsWith(`[${esperado.valor}]`)
            : "valor" in esperado && natural === esperado.valor;
      const veredito = matches === null ? "sem_gabarito" : matches ? "ok" : c.livro_suspeito ? "gabarito_suspeito" : "falhou";
      out.set(c.chave, this.result(c.chave, { veredito, saida_unicode: natural, saida_latex: natural, paridade: true }));
    }
    return out;
  }
  private result(chave: string, extra: Partial<EngineResult>): EngineResult {
    return {
      chave, item: chave.split("#")[0] as string, unicode: null, latex: null, esperado: null, gabarito_motor: null,
      selo_unicode: null, selo_latex: null, saida_unicode: null, saida_latex: null, notas: [],
      veredito: "falhou", paridade: null, suspeita: null, ...extra,
    };
  }
}

class FakeTranscriber implements CellTranscriber {
  readonly model = "fake-model";
  readonly instructionsDigest = "abc";
  calls = 0;
  /** O que a IA recebeu em cada chamada: é daí que sai a chave do cache dela. */
  readonly received: { items: readonly MathItem[]; convention: NumericConvention }[] = [];
  constructor(private readonly cells: Record<string, unknown[]>) {}
  async transcribe(items: readonly MathItem[], convention: NumericConvention) {
    this.calls += 1;
    this.received.push({ items, convention });
    return {
      parsed: {
        items: items.flatMap((item) => (this.cells[item.id] ? [{ id: item.id, celulas: this.cells[item.id] as never }] : [])),
        problems: [],
      },
      cached: false,
      elapsedMs: 5,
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

const rows: TreeRow[] = [
  row("c", null, "CHAPTER", "a0", { originalLabel: "I" }),
  row("s", "c", "SECTION", "a0", { originalLabel: "I" }),
  row("q1", "s", "QUESTION", "a0", { originalLabel: "1", question: q("1 + 1", "2") }),
  row("q2", "s", "QUESTION", "a1", { originalLabel: "2", question: q("1 < 2", "V") }),
  row("q3", "s", "QUESTION", "a2", { originalLabel: "3", question: q("2.5 + 10,000", "10002.5") }),
  row("q4", "s", "QUESTION", "a3", { originalLabel: "4", question: q("1 + 2", "4") }),
];

const calc = (unicode: string, esperado: unknown, extra: object = {}) => ({
  papel: "calculo", unicode, latex: unicode, esperado, origem: "resposta", ...extra,
});

describe("a Conferência em lote", () => {
  const cells = {
    "cap01-s01.e1": [{ papel: "texto", markdown: "**Exercício 1**" }, calc("1 + 1", { tipo: "valor", valor: "2" })],
    "cap01-s01.e2": [calc("1 < 2", { tipo: "verdade", valor: "V" })],
    "cap01-s01.e3": [calc("2.5 + 10,000", { tipo: "valor", valor: "10002.5" })],
    "cap01-s01.e4": [calc("1 + 2", { tipo: "valor", valor: "4" }, { suspeita: "o livro diz 4" })],
  };

  it("monta, traduz os números, roda, compara e grava Células Conferidas", async () => {
    const engine = new FakeEngine();
    const store = new FakeStore(rows);
    const transcriber = new FakeTranscriber(cells);
    const report = await conferPublication({ store, transcriber, engine }, { publicationId: "p1", save: true });

    expect(report.items).toBe(4);
    expect(report.byVerdict).toMatchObject({ ok: 2, gabarito_suspeito: 1, falhou: 1 });
    // O Larson é ponto decimal: o perfil do motor muda, e o milhar (10,000) sai por código.
    expect(engine.profiles).toEqual(["en-US-highschool"]);
    expect(engine.runs[0]?.map((c) => (c.tipo === "calculo" ? c.fonte : ""))).toContain("2.5 + 10000");
    expect(store.saved).toHaveLength(4);

    const bySlot = (id: string): readonly CellRecord[] => (store.saved.find((s) => s.item.id === id) as ItemRecord).cells;
    expect(bySlot("cap01-s01.e1").map((c) => c.cell.papel)).toEqual(["texto", "calculo"]);
    expect(bySlot("cap01-s01.e1")[1]).toMatchObject({ chave: "cap01-s01.e1#1", verdict: "ok", level: "CONFERIDA" });
    expect(bySlot("cap01-s01.e4")[0]).toMatchObject({ verdict: "gabarito_suspeito", level: null });
    expect(store.saved[0]).toMatchObject({ aiModel: "fake-model", engineVersion: "fake@1" });
  });

  it("o número que a convenção do livro não explica vira divergência de transcrição, sem ir ao motor", async () => {
    const engine = new FakeEngine();
    const bad = { "cap01-s01.e1": [calc("3,14 + 1", { tipo: "valor", valor: "4" })] };
    const report = await conferPublication(
      { store: new FakeStore(rows), transcriber: new FakeTranscriber(bad), engine },
      { publicationId: "p1", save: false },
    );
    expect(report.details[0]).toMatchObject({ verdict: "falhou", suggestedCause: "TRANSCRICAO" });
    expect(engine.runs.flat()).toEqual([]);
  });

  it("não grava no modo de simulação", async () => {
    const store = new FakeStore(rows);
    await conferPublication({ store, transcriber: new FakeTranscriber(cells), engine: new FakeEngine() }, { publicationId: "p1", save: false });
    expect(store.saved).toEqual([]);
  });

  it("reconferir com o item igual carrega a confirmação de quem aceitou", async () => {
    const store = new FakeStore(rows);
    const transcriber = new FakeTranscriber(cells);
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const first = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    const calcCell = first.cells[1] as CellRecord;
    store.previous.set(first.nodeId, {
      itemHash: first.item.hash,
      cells: [
        {
          position: calcCell.position,
          cellJson: JSON.stringify(calcCell.cell),
          confirmedBy: "ana@x",
          confirmedAt: new Date("2026-12-08"),
          cause: null, causeNote: null, causeBy: null, causeAt: null,
        },
      ],
    });
    store.saved = [];
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const again = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    expect(again.cells[1]).toMatchObject({ level: "CONFIRMADA", carried: { confirmedBy: "ana@x" } });
  });

  it("a proposta do ajudante e o pedido de refazer ficam ao reconferir a célula que não mudou", async () => {
    const store = new FakeStore(rows);
    const transcriber = new FakeTranscriber(cells);
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const first = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    const calcCell = first.cells[1] as CellRecord;
    const proposal = {
      proposedCause: "ERRATA", proposedReason: "p. 43", proposedFixJson: "{}", proposedBy: "agente-sonnet",
      proposedAt: new Date("2026-12-23"), redoRequestedAt: new Date("2026-12-23"),
    };
    store.previous.set(first.nodeId, {
      itemHash: first.item.hash,
      cells: [
        {
          position: calcCell.position,
          cellJson: JSON.stringify(calcCell.cell),
          confirmedBy: null, confirmedAt: null, cause: null, causeNote: null, causeBy: null, causeAt: null,
          ...proposal,
        },
      ],
    });
    store.saved = [];
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const again = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    expect(again.cells[1]?.carried).toMatchObject(proposal);
  });

  it("a fonte que a pessoa editou e confirmou não é trocada pela da IA ao reconferir", async () => {
    const store = new FakeStore(rows);
    const transcriber = new FakeTranscriber(cells);
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const first = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    const edited = { ...calc("2 + 0", { tipo: "valor", valor: "2" }), editada: true };
    store.previous.set(first.nodeId, {
      itemHash: first.item.hash,
      cells: [
        {
          position: 1,
          cellJson: JSON.stringify(edited),
          confirmedBy: "ana@x",
          confirmedAt: new Date("2026-12-23"),
          cause: null, causeNote: null, causeBy: null, causeAt: null,
        },
      ],
    });
    store.saved = [];
    await conferPublication({ store, transcriber, engine: new FakeEngine() }, { publicationId: "p1", save: true });
    const again = store.saved.find((s) => s.item.id === "cap01-s01.e1") as ItemRecord;
    expect(again.cells[1]).toMatchObject({ engineUnicode: "2 + 0", level: "CONFIRMADA", carried: { confirmedBy: "ana@x" } });
  });

  it("com --paralelo as chamadas à IA se sobrepõem, e o resultado é o mesmo", async () => {
    const transcriber = new FakeTranscriber(cells);
    const original = transcriber.transcribe.bind(transcriber);
    let running = 0;
    let peak = 0;
    transcriber.transcribe = async (items, convention) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return original(items, convention);
    };
    const sequential = await conferPublication(
      { store: new FakeStore(rows), transcriber: new FakeTranscriber(cells), engine: new FakeEngine() },
      { publicationId: "p1", save: false, batchItems: 1 },
    );
    const parallel = await conferPublication(
      { store: new FakeStore(rows), transcriber, engine: new FakeEngine() },
      { publicationId: "p1", save: false, batchItems: 1, concurrency: 3 },
    );
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    expect(parallel.byVerdict).toEqual(sequential.byVerdict);
    expect(parallel.details.map((d) => d.chave)).toEqual(sequential.details.map((d) => d.chave));
  });

  it("a autopausa térmica segura a próxima chamada à IA enquanto a máquina está quente", async () => {
    const events: string[] = [];
    let hot = true;
    const gate = {
      async waitUntilCool() {
        events.push(hot ? "espera" : "livre");
        hot = false;
        return "clear" as const;
      },
      async rest() {},
    };
    const inner = new FakeTranscriber(cells);
    const original = inner.transcribe.bind(inner);
    inner.transcribe = async (items, convention) => {
      events.push("ia");
      return original(items, convention);
    };
    const gated = new ThermalGatedTranscriber(inner, gate);
    expect(gated.model).toBe("fake-model");
    await conferPublication({ store: new FakeStore(rows), transcriber: gated, engine: new FakeEngine() }, { publicationId: "p1", save: false, batchItems: 1 });
    expect(events.slice(0, 3)).toEqual(["espera", "ia", "livre"]);
  });

  it("o aluguel da IA local envolve só a montagem das células", async () => {
    const events: string[] = [];
    const lease = {
      async run<T>(work: () => Promise<T>): Promise<T> {
        events.push("pausa");
        try {
          return await work();
        } finally {
          events.push("devolve");
        }
      },
    };
    const engine = new FakeEngine();
    const transcriber = new FakeTranscriber(cells);
    const original = transcriber.transcribe.bind(transcriber);
    transcriber.transcribe = async (items, convention) => {
      events.push("ia");
      return original(items, convention);
    };
    const run = engine.confer.bind(engine);
    engine.confer = async (title, profile, c) => {
      events.push("motor");
      return run(title, profile, c);
    };
    await conferPublication({ store: new FakeStore(rows), transcriber, engine, lease }, { publicationId: "p1", save: false });
    expect(events.indexOf("devolve")).toBeLessThan(events.indexOf("motor"));
    expect(events.slice(0, 2)).toEqual(["pausa", "ia"]);
  });
});

describe("a área do motor", () => {
  const cells = { "cap01-s01.e1": [calc("1 + 1", { tipo: "valor", valor: "2" })] };
  const small = rows.slice(0, 3);
  const mapOf = (folder: string) => parsePublicationMap(JSON.stringify({ publicacoes: { p1: folder } }));

  it("vai ao motor quando a coleção da publicação tem área", async () => {
    const engine = new FakeEngine();
    await conferPublication(
      { store: new FakeStore(small), transcriber: new FakeTranscriber(cells), engine, publications: mapOf("stewart/v01") },
      { publicationId: "p1", save: false },
    );
    expect(engine.sessions).toEqual([{ area: "calculo" }]);
  });

  it("não vai quando a publicação não está no mapa, a coleção não tem área ou não há mapa", async () => {
    for (const publications of [mapOf("colecao-nova/v01"), parsePublicationMap('{"publicacoes":{"outra":"fme/v01"}}'), undefined]) {
      const engine = new FakeEngine();
      await conferPublication(
        { store: new FakeStore(small), transcriber: new FakeTranscriber(cells), engine, ...(publications ? { publications } : {}) },
        { publicationId: "p1", save: false },
      );
      expect(engine.sessions).toEqual([{}]);
    }
  });

  it("não muda o que a IA recebe, e portanto nem a chave do cache dela", async () => {
    const run = async (publications?: ReturnType<typeof mapOf>) => {
      const transcriber = new FakeTranscriber(cells);
      await conferPublication(
        { store: new FakeStore(small), transcriber, engine: new FakeEngine(), ...(publications ? { publications } : {}) },
        { publicationId: "p1", save: false },
      );
      return JSON.stringify(transcriber.received);
    };
    expect(await run(mapOf("stewart/v01"))).toBe(await run());
  });
});
