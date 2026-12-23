import { describe, expect, it } from "vitest";

import type { CauseCell, CauseStore } from "@modules/math-derive/application/cause-ports";
import { exportCauses } from "@modules/math-derive/application/export-causes";
import { markCauses, type MarkDeps, type MarkOptions } from "@modules/math-derive/application/mark-causes";
import { proposeCauses } from "@modules/math-derive/application/propose-causes";
import { causeOf, parseProposals, proofCaseText, sampleOf } from "@modules/math-derive/domain/cause-proposal";
import { buildItems, type TreeRow } from "@modules/math-derive/domain/item";
import type { QuestionRepository, QuestionSnapshot } from "@modules/questions/domain/question-repository";

const node = (id: string, parentId: string | null, kind: string, label: string, statement?: string): TreeRow => ({
  id,
  parentId,
  kind,
  title: null,
  originalLabel: label,
  bodyLatex: "",
  sortKey: id,
  question: statement === undefined ? null : { statementLatex: statement, answerLatex: "$3$", solutionLatex: "", correctOptions: [] },
});

const ROWS = [node("c", null, "CHAPTER", "1"), node("s", "c", "SECTION", "1"), node("q", "s", "QUESTION", "1", "$1+1$")];
const HASH = buildItems(ROWS)[0]!.item.hash;

const cell = (chave: string, over: Partial<CauseCell> = {}): CauseCell => ({
  id: chave,
  chave,
  nodeId: "q",
  questionId: "Q",
  itemHash: HASH,
  cellJson: JSON.stringify({ papel: "calculo", latex: "1+1", unicode: "1+1", esperado: { tipo: "valor", valor: "3" }, origem: "" }),
  verdict: "falhou",
  parity: null,
  suspicion: null,
  level: null,
  engineUnicode: "1+1",
  engineLatex: "1+1",
  expectedJson: null,
  unicodeOutput: "2",
  latexOutput: "2",
  comparison: null,
  notes: [],
  suggestedCause: null,
  cause: null,
  causeNote: null,
  proposal: null,
  ...over,
});

const KEY = "cap01-s01.e1#1";

function world(cells: CauseCell[]) {
  const log: string[] = [];
  const state = new Map(cells.map((c) => [c.chave, c]));
  const store: CauseStore = {
    loadPublication: async () => ({ id: "P", title: "Larson", convention: { decimal: ".", thousands: "," }, rows: ROWS }) as never,
    loadCells: async () => [...state.values()],
    saveProposal: async (id, proposal) => void state.set(id, { ...state.get(id)!, proposal }),
    markCause: async (id, mark) => {
      log.push(`marca ${id} ${mark.cause} ${mark.by}${mark.redo ? " refazer" : ""}`);
      state.set(id, { ...state.get(id)!, cause: mark.cause, causeNote: mark.note });
    },
    saveErrata: async (note) => void log.push(`errata ${note.bookAnswer}->${note.correctAnswer}`),
  };
  let question = { id: "Q", statementLatex: "$1+1$", answerLatex: "$3$", solutionLatex: "", updatedAt: new Date(0) } as QuestionSnapshot;
  const questions: QuestionRepository = {
    findById: async () => question,
    updateIfUnchanged: async (_id, _at, edit) => {
      log.push(`salva ${JSON.stringify(edit)}`);
      question = { ...question, ...edit, updatedAt: new Date(question.updatedAt.getTime() + 1) } as QuestionSnapshot;
      return question;
    },
  };
  const deps: MarkDeps = { store, questions, recordRevision: async () => void log.push("revisão") };
  return { deps, store, log, state };
}

const options: MarkOptions = { publicationId: "P", keys: [KEY], by: "Chico", apply: true, confirmTextChanges: false };

const propose = (store: CauseStore, proposal: object) =>
  proposeCauses({ store }, { publicationId: "P", by: "ajudante", json: JSON.stringify([{ chaveCelula: KEY, justificativa: "vi", ...proposal }]) });

describe("propor não marca", () => {
  it("guarda a proposta com o texto anterior, sem causa", async () => {
    const { store, state, log } = world([cell(KEY)]);
    await expect(propose(store, { causa: "captura", textoCorrigido: "$1+2$" })).resolves.toMatchObject({ saved: 1 });
    expect(state.get(KEY)).toMatchObject({ cause: null, proposal: { cause: "CAPTURA", fix: { textoAnterior: "$1+1$" } } });
    expect(log).toEqual([]);
  });

  it("recusa célula marcada, item mudado, causa e errata incompletas", async () => {
    await expect(propose(world([cell(KEY, { cause: "MOTOR" })]).store, { causa: "motor" })).resolves.toMatchObject({ saved: 0 });
    await expect(propose(world([cell(KEY, { itemHash: "velho" })]).store, { causa: "motor" })).resolves.toMatchObject({ saved: 0 });
    expect(parseProposals('[{"chaveCelula":"a","causa":"errata","justificativa":"x"}]').proposals).toEqual([]);
    expect(causeOf("Transcrição")).toBe("TRANSCRICAO");
    expect(causeOf("outra")).toBeNull();
  });
});

describe("marcar e dar destino", () => {
  it("captura: sem CONFIRM não reescreve nem marca; com ele, salva com revisão uma vez só", async () => {
    const second = "cap01-s01.e1#2";
    const { deps, store, log } = world([cell(KEY), cell(second)]);
    await propose(store, { causa: "captura", textoCorrigido: "$1+2$" });
    await proposeCauses(
      { store },
      { publicationId: "P", by: "a", json: JSON.stringify([{ chaveCelula: second, causa: "captura", justificativa: "vi", textoCorrigido: "$1+2$" }]) },
    );
    expect((await markCauses(deps, options)).outcomes[0]).toMatchObject({ marked: false });
    expect(log).toEqual([]);
    await markCauses(deps, { ...options, keys: [KEY, second], confirmTextChanges: true });
    expect(log).toEqual(["revisão", 'salva {"statementLatex":"$1+2$"}', `marca ${KEY} CAPTURA Chico`, `marca ${second} CAPTURA Chico`]);
  });

  it("captura: questão que mudou depois da proposta não é sobrescrita", async () => {
    const proposal = { cause: "CAPTURA", reason: "r", by: "a", fix: { textoCorrigido: "novo", textoAnterior: "outro" } } as const;
    const { deps, log } = world([cell(KEY, { proposal })]);
    const report = await markCauses(deps, { ...options, confirmTextChanges: true });
    expect(report.outcomes[0]).toMatchObject({ marked: false });
    expect(log).toEqual([]);
  });

  it("errata vira Nota de errata, transcrição entra na fila, motor vira Caso de Prova", async () => {
    const errata = world([cell(KEY)]);
    await propose(errata.store, { causa: "errata", respostaCerta: "2" });
    await markCauses(errata.deps, options);
    expect(errata.log).toEqual(["errata 3->2", `marca ${KEY} ERRATA Chico`]);

    const redo = world([cell(KEY)]);
    await markCauses(redo.deps, { ...options, cause: "TRANSCRICAO" });
    expect(redo.log).toEqual([`marca ${KEY} TRANSCRICAO Chico refazer`]);

    const motor = world([cell(KEY), cell("cap01-s01.e1#2", { cause: "MOTOR" })]);
    const report = await markCauses(motor.deps, { ...options, cause: "MOTOR" });
    expect(report.proofCases.get(1)?.map((c) => c.chave)).toEqual([KEY, "cap01-s01.e1#2"]);
    expect(proofCaseText(report.proofCases.get(1)!)).toContain("Saída do motor:\n```\n2\n```");
  });

  it("todas as propostas do capítulo, em ensaio, não gravam nada; sem proposta não marca", async () => {
    const { deps, store, log } = world([cell(KEY)]);
    expect((await markCauses(deps, options)).outcomes[0]).toMatchObject({ marked: false });
    await propose(store, { causa: "motor" });
    const { keys: _keys, ...all } = options;
    const report = await markCauses(deps, { ...all, chapter: 1, apply: false });
    expect(report.outcomes).toHaveLength(1);
    expect(log).toEqual([]);
  });
});

describe("exportar e amostrar", () => {
  const crops = { cropsOf: async () => [{ name: "paginas/p1.png", png: new Uint8Array() }] };

  it("divergências sem causa, com o recorte; item mudado fica de fora", async () => {
    const { store } = world([
      cell(KEY),
      cell("b#1", { verdict: "ok" }),
      cell("c#1", { cause: "MOTOR" }),
      cell("d#1", { itemHash: "velho" }),
    ]);
    const out = await exportCauses({ store, crops }, { publicationId: "P", selection: "divergencias" });
    expect(out.cells.map((c) => c.chaveCelula)).toEqual([KEY]);
    expect(out.cells[0]).toMatchObject({ saida: "2", paginas: ["paginas/p1.png"], questao: { enunciado: "$1+1$" } });
    expect(out.stale).toEqual(["d#1"]);
  });

  it("a amostra é 5% para cima, sempre a mesma, só das Conferidas", async () => {
    const cells = Array.from({ length: 41 }, (_, i) => cell(`cap01-s01.e1#${i}`, { verdict: "ok", level: "CONFERIDA" }));
    const drawn = sampleOf("P:cap1", cells).map((c) => c.chave);
    expect(drawn).toHaveLength(3);
    expect(sampleOf("P:cap1", [...cells].reverse()).map((c) => c.chave)).toEqual(drawn);
    const { store } = world([...cells, cell("cap01-s01.e1#99")]);
    const out = await exportCauses({ store, crops }, { publicationId: "P", selection: "amostra" });
    expect(out.cells.map((c) => c.chaveCelula).sort()).toEqual([...drawn].sort());
  });
});
