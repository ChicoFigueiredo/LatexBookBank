import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CacheOnlyTranscriber, checkAnswer, parseAnswerFile } from "@modules/math-derive/application/agent-batches";
import { planTranscription, transcribeBatches } from "@modules/math-derive/application/confer-publication";
import type { TreeRow } from "@modules/math-derive/domain/item";
import { exportAgentOrders, importAgentAnswers } from "@modules/math-derive/infrastructure/agent-batch-files";
import { OpenRouterCellTranscriber } from "@modules/math-derive/infrastructure/openrouter-cell-transcriber";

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

const noNetwork = (() => {
  throw new Error("a rede não pode ser chamada");
}) as unknown as typeof fetch;

const calc = (unicode: string, valor: string) => ({
  papel: "calculo", latex: unicode, unicode, esperado: { tipo: "valor", valor }, origem: "resposta",
});
const answerFor = (ids: readonly string[]) => ids.map((id) => ({ id, celulas: [calc("1 + 1", "2")] }));

let dir: string;
let cache: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lbb-agentes-"));
  cache = join(dir, "cache");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const transcriber = (cacheOnly = false) =>
  new OpenRouterCellTranscriber({ apiKey: "x", model: "z-ai/glm-5.3-flash", instructions: "INSTRUÇÕES", cacheDir: cache, fetch: noNetwork, cacheOnly });

const exportOrders = (lotItems = 2, batchItems = 2) =>
  exportAgentOrders(
    { store, preparer: transcriber(), instructions: "INSTRUÇÕES", cacheDir: cache },
    { publicationId: "p1", batchItems, lotItems, dir: join(dir, "pedidos") },
  );

const readLot = async (name: string) => JSON.parse(await readFile(join(dir, "pedidos", name, "pedidos.json"), "utf8"));

const answerLot = async (name: string, pedidos: readonly string[] = ["p1"]) => {
  const lot = await readLot(name);
  await writeFile(
    join(dir, "pedidos", name, "respostas.json"),
    JSON.stringify(
      lot.pedidos
        .filter((p: { pedido: string }) => pedidos.includes(p.pedido))
        .map((p: { pedido: string; itens: string[] }) => ({ pedido: p.pedido, itens: answerFor(p.itens) })),
    ),
  );
};

describe("exportar os pedidos", () => {
  it("grava pedidos.json e LEIA.md por lote, com a chave e o cache que o transcritor usaria", async () => {
    const report = await exportOrders();
    expect(report).toMatchObject({ calls: 2, alreadyCached: 0, pending: 2, items: 4, lots: 2 });
    expect((await readdir(join(dir, "pedidos"))).sort()).toEqual(["lote-01", "lote-02"]);

    const lot = await readLot("lote-01");
    expect(lot.instrucoes).toBe("INSTRUÇÕES");
    expect(lot.formato_saida.properties.itens).toBeDefined();
    const pedido = lot.pedidos[0];
    expect(pedido.itens).toEqual(["cap01-s01.e1", "cap01-s01.e2"]);
    expect(pedido.chave).toMatch(/^[0-9a-f]{64}$/);
    expect(pedido.cache).toBe(join(cache, `${pedido.chave}.json`));
    // O system do pedido é instrucoes + adendo; a mensagem é a do usuário, igual à da API.
    expect(lot.adendo).toContain("Adendo do LatexBookBank");
    expect(JSON.parse(pedido.mensagem).map((i: { id: string }) => i.id)).toEqual(pedido.itens);
    expect(await readFile(join(dir, "pedidos", "lote-01", "LEIA.md"), "utf8")).toContain("respostas.json");
  });

  it("a chave do pedido é a de uma chamada da rodada comum (mesmos lotes de itens)", async () => {
    await exportOrders();
    const { publication, batches } = await planTranscription(store, { publicationId: "p1", batchItems: 2 });
    const keys = batches.map((b) => transcriber().prepare(b.map((x) => x.item), publication.convention).key);
    const exported = [...(await readLot("lote-01")).pedidos, ...(await readLot("lote-02")).pedidos].map((p: { chave: string }) => p.chave);
    expect(exported).toEqual(keys);
  });

  it("agrupa os pedidos até o tamanho do lote", async () => {
    expect((await exportOrders(8, 2)).lots).toBe(1);
  });
});

describe("importar as respostas", () => {
  it("valida, grava no cache e a rodada comum só lê: nenhuma chamada", async () => {
    await exportOrders();
    await answerLot("lote-01");
    await answerLot("lote-02");
    const report = await importAgentAnswers(join(dir, "pedidos"));
    expect(report).toMatchObject({ lots: 2, imported: 2, invalid: [], unanswered: [] });

    // Depois do import não há mais pedido a exportar.
    expect(await exportOrders()).toMatchObject({ calls: 2, alreadyCached: 2, pending: 0, lots: 0 });

    const { publication, batches } = await planTranscription(store, { publicationId: "p1", batchItems: 2 });
    const done = await transcribeBatches({ transcriber: transcriber(true) }, publication, batches);
    expect(done.aiCalls).toBe(2);
    expect(done.aiCached).toBe(2);
    expect([...done.cellsByItem.keys()]).toHaveLength(4);
    expect(done.problems).toEqual([]);
  });

  it("recusa o que faltou item e o que não é JSON; grava invalidas.json", async () => {
    await exportOrders();
    const lot = await readLot("lote-01");
    await writeFile(
      join(dir, "pedidos", "lote-01", "respostas.json"),
      JSON.stringify([
        { pedido: "p1", itens: answerFor([lot.pedidos[0].itens[0]]) },
        { pedido: "p9", itens: [] },
      ]),
    );
    await writeFile(join(dir, "pedidos", "lote-02", "respostas.json"), "isto não é json");
    const report = await importAgentAnswers(join(dir, "pedidos"));
    expect(report.imported).toBe(0);
    expect(report.invalid.map((i) => `${i.lote}/${i.pedido}`).sort()).toEqual(["lote-01/p1", "lote-01/p9", "lote-02/*"]);
    const saved = JSON.parse(await readFile(join(dir, "pedidos", "invalidas.json"), "utf8"));
    expect(saved).toHaveLength(3);
    expect(saved.find((i: { pedido: string }) => i.pedido === "p1").motivos[0]).toContain("o item não veio");
    expect(await readdir(cache).catch(() => [])).toEqual([]);
  });

  it("pedido de um lote sem respostas.json fica como sem resposta", async () => {
    await exportOrders();
    const report = await importAgentAnswers(join(dir, "pedidos"));
    expect(report.unanswered).toEqual(["lote-01/p1", "lote-02/p1"]);
  });

  it("não sobrescreve resposta que o cache já tem", async () => {
    await exportOrders();
    await answerLot("lote-01");
    expect((await importAgentAnswers(join(dir, "pedidos"))).imported).toBe(1);
    expect(await importAgentAnswers(join(dir, "pedidos"))).toMatchObject({ imported: 0, alreadyCached: 1 });
  });
});

describe("retranscrever com sobrescrita", () => {
  it("exporta o pedido que o cache já tem, e a resposta nova cai na mesma chave com a antiga em backup", async () => {
    await exportOrders();
    await answerLot("lote-01");
    await answerLot("lote-02");
    await importAgentAnswers(join(dir, "pedidos"));
    const original = await readLot("lote-01");
    const chave = original.pedidos[0].chave as string;
    const before = await readFile(join(cache, `${chave}.json`), "utf8");

    const redo = join(dir, "refazer");
    const report = await exportAgentOrders(
      { store, preparer: transcriber(), instructions: "INSTRUÇÕES", cacheDir: cache },
      { publicationId: "p1", batchItems: 2, lotItems: 2, dir: redo, retranscribe: [{ id: original.pedidos[0].itens[0], problemas: [{ celula: 0, tipo: "infiel", detalhe: "x" }] }] },
    );
    expect(report).toMatchObject({ pending: 1, lots: 1, retranscribe: { requested: 1, missing: [], uncached: [] } });
    const lot = JSON.parse(await readFile(join(redo, "lote-01", "pedidos.json"), "utf8"));
    expect(lot.modo).toBe("retranscrever");
    expect(lot.pedidos[0].chave).toBe(chave);
    expect(lot.pedidos[0].celulas_antigas).toHaveLength(2);

    const novo = lot.pedidos[0].itens.map((id: string) => ({ id, celulas: [calc("2 + 2", "4")] }));
    await writeFile(join(redo, "lote-01", "respostas.json"), JSON.stringify([{ pedido: "p1", itens: novo }]));

    // Sem --sobrescrever o cache fica como está.
    expect(await importAgentAnswers(redo)).toMatchObject({ imported: 0, overwritten: 0, alreadyCached: 1 });
    expect(await readFile(join(cache, `${chave}.json`), "utf8")).toBe(before);

    expect(await importAgentAnswers(redo, { overwrite: true })).toMatchObject({ imported: 0, overwritten: 1, invalid: [] });
    const after = JSON.parse(await readFile(join(cache, `${chave}.json`), "utf8"));
    expect(after.response).toContain("2 + 2");
    expect(await readFile(join(cache, "_antes-retranscricao", `${chave}.json`), "utf8")).toBe(before);

    // Repetir não troca nada, e o backup original segue intacto.
    expect(await importAgentAnswers(redo, { overwrite: true })).toMatchObject({ overwritten: 0, unchanged: 1 });
    expect(await readdir(join(cache, "_antes-retranscricao"))).toEqual([`${chave}.json`]);

    // A rodada comum com o cache lê a versão corrigida, pela mesma chave.
    const { publication, batches } = await planTranscription(store, { publicationId: "p1", batchItems: 2 });
    const done = await transcribeBatches({ transcriber: transcriber(true) }, publication, batches);
    expect(done.aiCached).toBe(2);
  });
});

describe("validação da resposta", () => {
  it("aceita célula descartada como a API aceita, mas exige todos os itens", () => {
    const ok = checkAnswer({ itens: ["a"] }, [{ id: "a", celulas: [calc("1", "1"), { papel: "inventado" }] }]);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.warnings.join()).toContain("papel desconhecido");
    expect(checkAnswer({ itens: ["a", "b"] }, [{ id: "a", celulas: [] }])).toMatchObject({ ok: false });
    expect(checkAnswer({ itens: ["a"] }, [{ id: "a", celulas: [] }, { id: "z", celulas: [] }])).toMatchObject({ ok: false });
    expect(checkAnswer({ itens: ["a"] }, { itens: [] })).toMatchObject({ ok: false });
  });

  it("lê o respostas.json em array, em {respostas}, e com cerca", () => {
    expect(parseAnswerFile('[{"pedido":"p1","itens":[]}]').entries).toHaveLength(1);
    expect(parseAnswerFile('{"respostas":[{"pedido":"p1","itens":[]}]}').entries).toHaveLength(1);
    expect(parseAnswerFile('```json\n[{"pedido":"p1","itens":[]}]\n```').entries).toHaveLength(1);
    expect(parseAnswerFile('[{"itens":[]}]').problems).toHaveLength(1);
  });
});

describe("a rodada só do cache", () => {
  it("pula a chamada que falta, sem rede, e conta as faltas", async () => {
    await exportOrders();
    await answerLot("lote-01");
    await importAgentAnswers(join(dir, "pedidos"));

    const only = new CacheOnlyTranscriber(transcriber(true));
    const { publication, batches } = await planTranscription(store, { publicationId: "p1", batchItems: 2 });
    const done = await transcribeBatches({ transcriber: only }, publication, batches);
    expect([...done.cellsByItem.keys()].sort()).toEqual(["cap01-s01.e1", "cap01-s01.e2"]);
    // O lote 2 falta; os itens dele ainda ganham a segunda tentativa, sozinhos, e também faltam.
    expect(only.misses.length).toBeGreaterThanOrEqual(1);
    expect(done.problems.join()).toContain("Sem resposta no cache");
  });

  it("o transcritor cacheOnly puro continua falhando (a exportação da revisão depende disso)", async () => {
    const { publication, batches } = await planTranscription(store, { publicationId: "p1", batchItems: 2 });
    await expect(transcribeBatches({ transcriber: transcriber(true) }, publication, batches)).rejects.toThrow(/Sem resposta no cache/);
  });
});
