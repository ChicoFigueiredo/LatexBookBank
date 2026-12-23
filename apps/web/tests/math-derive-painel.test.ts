import { describe, expect, it, vi } from "vitest";

import {
  confirmCells,
  markCells,
  saveEditedCell,
  type ActDeps,
} from "@modules/math-derive/application/act-on-panel";
import { loadPanel, scopeRows } from "@modules/math-derive/application/load-panel";
import type { EditedCell, StoredPanelCell } from "@modules/math-derive/application/panel-ports";
import type { EngineResult } from "@modules/math-derive/domain/engine";
import { buildItems, type TreeRow } from "@modules/math-derive/domain/item";
import {
  cellsForFormula,
  enginePlan,
  formulasOf,
  type PanelCell,
} from "@modules/math-derive/domain/panel";
import {
  workerEngineCall,
  type EngineWorker,
} from "@modules/math-derive/infrastructure/browser-engine";
import { nodeWasmEngine } from "@modules/math-derive/infrastructure/wasm-node-engine";
import { buildPreviewModel } from "@modules/preview/domain/build-preview-model";

const row = (
  id: string,
  parentId: string | null,
  kind: string,
  label: string,
  statement?: string,
): TreeRow => ({
  id,
  parentId,
  kind,
  title: null,
  originalLabel: label,
  bodyLatex: "",
  sortKey: id,
  question:
    statement === undefined
      ? null
      : { statementLatex: statement, answerLatex: "$2x$", solutionLatex: "", correctOptions: [] },
});

const rows = [
  row("c", null, "CHAPTER", "1"),
  row("s", "c", "SECTION", "1"),
  row("q", "s", "QUESTION", "1", "Derive $x^2$."),
  row("r", "s", "QUESTION", "2", "Outra."),
];
const hash = buildItems(rows).find((b) => b.nodeId === "q")!.item.hash;

const stored = (over: Partial<StoredPanelCell> = {}): StoredPanelCell => ({
  id: "cell-1",
  itemHash: hash,
  itemJson: "{}",
  cellJson: JSON.stringify({
    papel: "calculo",
    latex: "x^2",
    unicode: "x^2",
    esperado: null,
    origem: "",
  }),
  chave: "cap01-s01.e1#1",
  nodeId: "q",
  itemKey: "cap01-s01.e1",
  position: 0,
  role: "calculo",
  bookLatex: "x^{2}",
  unicode: "derivar(x^2)",
  latex: "\\frac{d}{dx}x^2",
  expected: { tipo: "valor", valor: "2x" },
  suspicion: null,
  storedVerdict: "falhou",
  storedOutput: null,
  parity: null,
  redo: false,
  level: null,
  confirmedBy: null,
  cause: null,
  causeNote: null,
  suggestedCause: null,
  proposal: null,
  ...over,
});

function deps(cells: StoredPanelCell[] = [stored()]) {
  const saved: EditedCell[] = [];
  const confirmed: unknown[] = [];
  const marked: unknown[] = [];
  const errata: unknown[] = [];
  const value: ActDeps = {
    publications: {
      loadPublication: async () => ({
        id: "p",
        title: "Livro",
        convention: { decimal: ",", thousands: "." },
        rows,
      }),
    },
    panel: {
      cellsOf: async (ids) => cells.filter((c) => ids.includes(c.nodeId)),
      errataOf: async () => [],
      errataOfPublication: async () => [],
      cellsOfChapter: async () => cells,
      transcribedNodes: async () => new Map(),
      saveReconference: async () => undefined,
      saveEditedCell: async (edit) => void saved.push(edit),
    },
    send: async () => ({
      store: {
        confirmCells: async (input: unknown) => {
          confirmed.push(input);
          return { publicationId: "p", confirmed: 1 };
        },
        eligibleCells: async () => [],
        queueOf: async () => new Map(),
      } as never,
      client: {} as never,
      publications: new Map(),
    }),
    mark: {
      store: {
        loadPublication: async () => ({
          id: "p",
          title: "Livro",
          convention: { decimal: ",", thousands: "." },
          rows,
        }),
        loadCells: async () =>
          cells.map(
            (c) =>
              ({
                ...c,
                questionId: "question-1",
                comparison: null,
                engineUnicode: c.unicode,
              }) as never,
          ),
        saveProposal: async () => undefined,
        markCause: async (id, mark) => void marked.push([id, mark]),
        saveErrata: async (note) => void errata.push(note),
      },
      questions: {} as never,
      recordRevision: async () => undefined,
    },
  };
  return { value, saved, confirmed, marked, errata };
}

const target = { publicationId: "p", nodeId: "q", by: "dono@exemplo" };

describe("o que o painel mostra", () => {
  it("só o nó aberto e as filhas dele que são questão", async () => {
    expect(scopeRows(rows, "s").map((r) => r.id)).toEqual(["s"]);
    const { value } = deps();
    const data = await loadPanel(value, "p", "q");
    expect(data!.cells).toHaveLength(1);
    expect(data!.cells[0]).toMatchObject({ bookAnswer: "$2x$", stale: false });
    expect(await loadPanel(value, "p", "de-outro-livro")).toBeNull();
  });

  it("avisa quando a questão mudou depois da Conferência", async () => {
    const { value } = deps([stored({ itemHash: "velho" })]);
    expect((await loadPanel(value, "p", "q"))!.cells[0]!.stale).toBe(true);
  });
});

describe("a fórmula clicada", () => {
  const cell = (chave: string, bookLatex: string) =>
    ({
      ...stored({ chave, bookLatex, unicode: "", latex: "" }),
      bookAnswer: "",
      stale: false,
    }) as PanelCell;

  it("acha a igual antes da que só a contém, sem ligar para tipografia", () => {
    const cells = [
      cell("a", "f(x) = \\dfrac{x^{2}}{2}"),
      cell("b", "\\frac{x^2}{2}."),
      cell("c", "y"),
    ];
    expect(cellsForFormula("\\displaystyle \\frac{x^2}{2}", cells).map((c) => c.chave)).toEqual([
      "b",
      "a",
    ]);
    expect(cellsForFormula("x", cells)).toEqual([]);
    expect(cellsForFormula("y = x^3", [cell("d", "y := x^3")])).toHaveLength(1);
  });

  it("lista as fórmulas da questão sem repetir", () => {
    const model = buildPreviewModel({
      statementLatex: "Se $x^2$ e $x^2$: \\[y = 1\\]",
      solutionLatex: "$z$",
      complementLatex: "",
      options: [],
    });
    expect(formulasOf(model)).toEqual(["x^2", "y = 1", "z"]);
  });
});

describe("confirmar, marcar e guardar", () => {
  it("recusa célula que não é da questão e quem não se identifica", async () => {
    const { value } = deps();
    await expect(confirmCells(value, target, ["cap09#1"])).rejects.toThrow("não é desta questão");
    await expect(confirmCells(value, { ...target, by: " " }, ["cap01-s01.e1#1"])).rejects.toThrow(
      "quem está",
    );
  });

  it("confirma pela função da aplicação, com a posição da célula", async () => {
    const { value, confirmed } = deps();
    expect((await confirmCells(value, target, ["cap01-s01.e1#1"])).confirmed).toBe(1);
    expect(confirmed[0]).toMatchObject({ nodeId: "q", positions: [0], by: "dono@exemplo" });
  });

  it("marca a errata escolhida pela pessoa, com o que o certo seria, e cria a Nota de errata", async () => {
    const { value, marked, errata } = deps();
    const [outcome] = await markCells(value, target, ["cap01-s01.e1#1"], {
      cause: "ERRATA",
      correctAnswer: "3x",
      confirmTextChanges: false,
    });
    expect(outcome).toMatchObject({ marked: true, cause: "ERRATA" });
    expect(errata[0]).toMatchObject({ correctAnswer: "3x" });
    expect(marked).toHaveLength(1);
  });

  it("guarda a fonte editada como editada e confirma", async () => {
    const { value, saved, confirmed } = deps();
    const result = {
      chave: "cap01-s01.e1#1",
      veredito: "ok",
      notas: [],
    } as unknown as EngineResult;
    await saveEditedCell(value, target, {
      chave: "cap01-s01.e1#1",
      unicode: "2x",
      latex: "2x",
      result,
    });
    expect(JSON.parse(saved[0]!.cellJson)).toMatchObject({ unicode: "2x", editada: true });
    expect(confirmed).toHaveLength(1);
    await expect(
      saveEditedCell(value, target, {
        chave: "cap01-s01.e1#1",
        unicode: "2x",
        latex: "2x",
        result: { ...result, chave: "x" },
      }),
    ).rejects.toThrow("Rode a célula");
  });
});

describe("o motor no navegador", () => {
  it("roda a fonte editada e dá o veredito do próprio Math Derive (wasm de verdade)", async () => {
    const data = {
      convention: { decimal: ",", thousands: "." } as const,
      cells: [{ ...stored(), bookAnswer: "", stale: false } as PanelCell],
    };
    const plan = enginePlan(data, "cap01-s01.e1", {
      chave: "cap01-s01.e1#1",
      unicode: "derivar(x^2)",
      latex: "\\frac{d}{dx}x^2",
    });
    const results = await nodeWasmEngine().confer("t", "pt-BR-escolar", plan.cells);
    expect(results.get("cap01-s01.e1#1")?.veredito).toBe("ok");
  });

  it("quem passa do tempo morre com o Worker, e a próxima chamada cria outro", async () => {
    vi.useFakeTimers();
    const made: (EngineWorker & { dead: boolean })[] = [];
    const call = workerEngineCall(() => {
      const worker = {
        dead: false,
        onmessage: null as EngineWorker["onmessage"],
        onerror: null,
        terminate: () => void (worker.dead = true),
        postMessage: (message: unknown) => {
          const { id } = message as { id: number };
          if (made.length > 1)
            queueMicrotask(() => worker.onmessage?.({ data: { id, resultado: "ok" } }));
        },
      };
      made.push(worker);
      return worker;
    }, 1000);
    const first = expect(call("versao", "")).rejects.toThrow("passou de 1 s");
    const second = call("versao", "");
    await vi.advanceTimersByTimeAsync(1001);
    await first;
    await expect(second).resolves.toBe("ok");
    expect(made[0]!.dead).toBe(true);
    vi.useRealTimers();
  });
});
