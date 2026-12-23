import { describe, expect, it } from "vitest";

import { confirmChapterCells, markChapterCells, type ActDeps } from "@modules/math-derive/application/act-on-panel";
import { loadChapterReview } from "@modules/math-derive/application/chapter-review";
import type { Reconference, StoredPanelCell } from "@modules/math-derive/application/panel-ports";
import { reconferQuestion } from "@modules/math-derive/application/reconfer-question";
import { chapterSample, needsCause } from "@modules/math-derive/domain/cause-proposal";
import type { CalcCell } from "@modules/math-derive/domain/cell";
import type { EngineResult } from "@modules/math-derive/domain/engine";
import { buildItems, type TreeRow } from "@modules/math-derive/domain/item";
import { cellIsObsolete } from "@modules/math-derive/domain/reconference";

const row = (id: string, parentId: string | null, kind: string, label: string, statement?: string, answer = "$4$"): TreeRow => ({
  id,
  parentId,
  kind,
  title: kind === "CHAPTER" ? "Limites" : null,
  originalLabel: label,
  bodyLatex: "",
  sortKey: id,
  question: statement === undefined ? null : { statementLatex: statement, answerLatex: answer, solutionLatex: "", correctOptions: [] },
});

const ROWS = [
  row("c", null, "CHAPTER", "1"),
  row("s", "c", "SECTION", "1"),
  row("q1", "s", "QUESTION", "1", "Calcule $2+2$."),
  row("q2", "s", "QUESTION", "2", "Explique."),
  row("q3", "s", "QUESTION", "3", "Calcule $5+5$."),
];
const items = buildItems(ROWS);
const itemOf = (nodeId: string) => items.find((b) => b.nodeId === nodeId)!.item;

const calc = (latex: string, value = "4"): CalcCell => ({
  papel: "calculo",
  latex,
  unicode: latex,
  esperado: { tipo: "valor", valor: value },
  origem: "",
});

const stored = (n: number, over: Partial<StoredPanelCell> = {}): StoredPanelCell => ({
  id: `id${n}`,
  chave: `cap01-s01.e1#${n}`,
  nodeId: "q1",
  itemKey: "cap01-s01.e1",
  itemHash: itemOf("q1").hash,
  itemJson: JSON.stringify(itemOf("q1")),
  cellJson: JSON.stringify(calc("2+2")),
  position: n - 1,
  role: "calculo",
  bookLatex: "2+2",
  unicode: "2+2",
  latex: "2+2",
  expected: { tipo: "valor", valor: "4" },
  suspicion: null,
  storedVerdict: "ok",
  storedOutput: "4",
  parity: true,
  redo: false,
  level: "CONFERIDA",
  confirmedBy: null,
  cause: null,
  causeNote: null,
  suggestedCause: null,
  proposal: null,
  ...over,
});

function world(cells: StoredPanelCell[], rows = ROWS) {
  const saved: Reconference[] = [];
  const marked: string[] = [];
  const confirmed: unknown[] = [];
  const publication = { id: "p", title: "Livro", convention: { decimal: ",", thousands: "." } as const, rows };
  const deps: ActDeps = {
    publications: { loadPublication: async () => publication },
    panel: {
      cellsOf: async (ids) => cells.filter((c) => ids.includes(c.nodeId)),
      cellsOfChapter: async () => cells,
      transcribedNodes: async () => new Map([["q1", itemOf("q1").hash], ["q2", itemOf("q2").hash]]),
      errataOf: async () => [],
      errataOfPublication: async () => [{ chave: "cap02-s01.e1#1", bookAnswer: "", correctAnswer: "", note: "" }],
      saveEditedCell: async () => undefined,
      saveReconference: async (r) => void saved.push(r),
    },
    send: async () => ({
      store: {
        confirmCells: async (input: { positions: number[] }) => {
          confirmed.push(input);
          return { publicationId: "p", confirmed: input.positions.length };
        },
        eligibleCells: async () => [],
        queueOf: async () => new Map(),
      } as never,
      client: {} as never,
      publications: new Map(),
    }),
    mark: {
      store: {
        loadPublication: async () => publication,
        loadCells: async () =>
          cells.map((c) => ({ ...c, questionId: "Q", verdict: c.storedVerdict, comparison: null, engineUnicode: c.unicode }) as never),
        saveProposal: async () => undefined,
        markCause: async (id) => void marked.push(id),
        saveErrata: async () => undefined,
      },
      questions: {} as never,
      recordRevision: async () => undefined,
    },
  };
  return { deps, saved, marked, confirmed };
}

const result = (chave: string, veredito: EngineResult["veredito"]) =>
  ({ chave, item: "", veredito, saida_unicode: "4", saida_latex: "4", selo_unicode: null, selo_latex: null, paridade: true, notas: [] }) as unknown as EngineResult;

describe("o que segura o envio", () => {
  const base = { verdict: "ok", parity: true, level: null, cause: null, proposed: false, output: "4", suspected: false };
  it("falha, gabarito suspeito, paridade falsa, recusada e sem veredito, enquanto sem causa", () => {
    expect(needsCause(base)).toBe(false);
    for (const over of [{ verdict: "falhou" }, { verdict: "gabarito_suspeito" }, { parity: false }, { level: "RECUSADA" }, { verdict: null }]) {
      expect(needsCause({ ...base, ...over })).toBe(true);
      expect(needsCause({ ...base, ...over, cause: "MOTOR" })).toBe(false);
    }
  });

  it("causa proposta, e sem gabarito com erro do motor ou suspeita, também faltam decidir", () => {
    const sem = { ...base, verdict: "sem_gabarito" };
    expect(needsCause(sem)).toBe(false);
    expect(needsCause({ ...base, proposed: true })).toBe(true);
    expect(needsCause({ ...sem, output: "Erro: equação fora das classes" })).toBe(true);
    expect(needsCause({ ...sem, suspected: true })).toBe(true);
    expect(needsCause({ ...sem, suspected: true, cause: "MOTOR" })).toBe(false);
  });

  it("confirmar uma célula da amostra não muda o sorteio", () => {
    const cells = Array.from({ length: 100 }, (_, i) => ({ chave: `k${i}`, verdict: "ok", level: "CONFERIDA" }));
    const drawn = chapterSample("p", 1, cells).map((c) => c.chave);
    expect(drawn).toHaveLength(5);
    const after = cells.map((c) => (c.chave === drawn[0] ? { ...c, level: "CONFIRMADA" } : c));
    expect(chapterSample("p", 1, after).map((c) => c.chave)).toEqual(drawn);
  });
});

describe("a tela do capítulo", () => {
  it("conta o placar, separa divergências e amostra, e diz o que falta", async () => {
    const { deps } = world([
      stored(1),
      stored(2, { storedVerdict: "falhou", level: null, proposal: { cause: "CAPTURA", reason: "x", fix: {} } }),
      stored(3, { parity: false, level: null }),
    ]);
    const data = (await loadChapterReview(deps, "p", 1))!;
    expect(data.chapters).toEqual([{ number: 1, title: "Capítulo 1 Limites" }]);
    expect(data.divergent).toEqual(["cap01-s01.e1#2", "cap01-s01.e1#3"]);
    expect(data.sample).toEqual(["cap01-s01.e1#1"]);
    expect(data.errata).toEqual([]);
    expect(data.board).toMatchObject({ cells: 3, checked: 1, confirmed: 0, uncaused: 2, proposed: 1, withoutFormula: 1, withoutCells: 1, ready: false });
  });

  it("fica pronto com toda divergência com causa e a amostra confirmada", async () => {
    const { deps } = world([
      stored(1, { level: "CONFIRMADA", confirmedBy: "dono" }),
      stored(2, { storedVerdict: "falhou", level: null, cause: "MOTOR" }),
    ]);
    expect((await loadChapterReview(deps, "p", 1))!.board).toMatchObject({ ready: true, missing: [] });
  });

  it("capítulo sem resposta nenhuma avisa que nada foi comparado", async () => {
    const semGabarito = { storedVerdict: "sem_gabarito" as const, level: null, expected: null };
    const { deps } = world([stored(1, semGabarito), stored(2, { ...semGabarito, storedOutput: "Erro: x" })]);
    const data = (await loadChapterReview(deps, "p", 1))!;
    expect(data.board).toMatchObject({ noAnswers: true, checked: 0, uncaused: 1, ready: false });
    expect(data.divergent).toEqual(["cap01-s01.e1#2"]);
  });

  it("confirma e marca em lote só células do capítulo", async () => {
    const { deps, marked, confirmed } = world([stored(1), stored(2, { storedVerdict: "falhou", level: null })]);
    const target = { publicationId: "p", chapter: 1, by: "dono" };
    expect((await confirmChapterCells(deps, target, ["cap01-s01.e1#1", "cap01-s01.e1#2"])).confirmed).toBe(2);
    expect(confirmed).toEqual([expect.objectContaining({ nodeId: "q1", positions: [0, 1] })]);
    await markChapterCells(deps, target, ["cap01-s01.e1#2"], { cause: "MOTOR", confirmTextChanges: false });
    expect(marked).toEqual(["id2"]);
    await expect(confirmChapterCells(deps, target, ["cap09-s01.e1#1"])).rejects.toThrow("não é deste capítulo");
  });
});

describe("reconferir sem IA", () => {
  const item = (latex: string, resposta = "$4$") => ({ latex, resposta });

  it("a fórmula que sumiu do texto é velha; a que ficou, não", () => {
    expect(cellIsObsolete(calc("x^2+1", "5"), item("Ache $x^2+1$ hoje."), item("Ache $x^2+1$ agora."))).toBe(false);
    expect(cellIsObsolete(calc("x^2+1", "5"), item("Ache $x^2+1$."), item("Ache $x^3+1$."))).toBe(true);
  });

  it("a célula composta pela IA cai quando alguma fórmula do texto muda", () => {
    const cell = calc("\\lim_{x \\to 2} x^2", "4");
    expect(cellIsObsolete(cell, item("Limite de $x^2$ em $2$."), item("O limite de $x^2$ em $2$."))).toBe(false);
    expect(cellIsObsolete(cell, item("Limite de $x^2$ em $2$."), item("Limite de $x^2$ em $3$."))).toBe(true);
  });

  it("resposta corrigida: o esperado velho cai", () => {
    expect(cellIsObsolete(calc("2+2+2", "400"), item("$2+2+2$", "$400$"), item("$2+2+2$", "$6$"))).toBe(true);
  });

  const changed = [...ROWS.slice(0, 2), row("q1", "s", "QUESTION", "1", "Calcule o valor de $2+2$."), ...ROWS.slice(3)];

  it("grava o veredito novo e passa o item para o texto de hoje", async () => {
    const { deps, saved } = world([stored(1, { storedVerdict: "falhou", level: null })], changed);
    const done = await reconferQuestion(deps, "p", "q1", [result("cap01-s01.e1#1", "ok")]);
    expect(done).toEqual({ updated: 1, redo: [] });
    expect(saved[0]!.item!.hash).toBe(buildItems(changed)[0]!.item.hash);
    expect(saved[0]!.cells[0]).toMatchObject({ id: "id1", level: "CONFERIDA" });
  });

  it("com célula na fila de refazer, o item continua antigo", async () => {
    const gone = [...ROWS.slice(0, 2), row("q1", "s", "QUESTION", "1", "Calcule $3+3$."), ...ROWS.slice(3)];
    const { deps, saved } = world([stored(1)], gone);
    expect(await reconferQuestion(deps, "p", "q1", [])).toEqual({ updated: 0, redo: ["cap01-s01.e1#1"] });
    expect(saved[0]).toMatchObject({ item: null, redo: ["id1"] });
  });

  it("exige o resultado do motor de cada célula que fica", async () => {
    const { deps } = world([stored(1)], changed);
    await expect(reconferQuestion(deps, "p", "q1", [])).rejects.toThrow("falta o resultado");
  });

  it("item que não mudou não é tocado", async () => {
    const { deps, saved } = world([stored(1)]);
    expect(await reconferQuestion(deps, "p", "q1", [])).toEqual({ updated: 0, redo: [] });
    expect(saved).toEqual([]);
  });
});
