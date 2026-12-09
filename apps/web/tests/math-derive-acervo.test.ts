import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { ItemRecord } from "@modules/math-derive/application/ports";
import type { AcervoStore } from "@modules/math-derive/application/acervo-ports";
import type { AcervoClient } from "@modules/math-derive/application/acervo-ports";
import type * as SendModule from "@modules/math-derive/application/send-to-acervo";
import type { PrismaConferenceStore } from "@modules/math-derive/infrastructure/prisma-conference-store";
import {
  buildAcervoCell,
  cellIdOf,
  isInvalid,
  parsePublicationMap,
  type AcervoCellSource,
  type PublicationMap,
} from "@modules/math-derive/domain/acervo";
import { AcervoHttpClient } from "@modules/math-derive/infrastructure/acervo-http-client";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * O envio ao Acervo de Células do Math Derive, contra um SQLite real e um `fetch` simulado: blocos de
 * 200, 413 que divide, 5xx que tenta de novo, 422 que não repete, `confirmado_por` nulo na Conferida
 * e preenchido na Confirmada, a chave fora de tudo o que se grava ou imprime, e a fila que retoma.
 * Nenhum teste fala com a rede: o `fetch` é sempre o simulado.
 */

const KEY = "acv_chave-secreta-do-teste-0123456789";
const PUBLICATION_ID = "pub-fme-v01";
const UNMAPPED_ID = "pub-sem-mapeamento";

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let send: typeof SendModule;
let store: AcervoStore;
let conferenceStore: PrismaConferenceStore;

const publications: PublicationMap = parsePublicationMap(
  JSON.stringify({ formato: 1, publicacoes: { [PUBLICATION_ID]: "fme/v01", outro: { pasta: "baldor/algebra", perfil: "pt-BR-escolar" } } }),
);

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  send = await import("@modules/math-derive/application/send-to-acervo");
  const { PrismaAcervoStore } = await import("@modules/math-derive/infrastructure/prisma-acervo-store");
  const { PrismaConferenceStore } = await import("@modules/math-derive/infrastructure/prisma-conference-store");
  store = new PrismaAcervoStore();
  conferenceStore = new PrismaConferenceStore();

  const workspace = await prisma.workspace.create({ data: { name: "Acervo", slug: "acervo" } });
  await prisma.publication.create({ data: { id: PUBLICATION_ID, workspaceId: workspace.id, title: "FME vol. 1" } });
  await prisma.publication.create({ data: { id: UNMAPPED_ID, workspaceId: workspace.id, title: "Livro novo" } });
  await prisma.documentNode.create({
    data: { publicationId: PUBLICATION_ID, kind: "CHAPTER", sortKey: "a0", originalLabel: "I", title: "Noções de lógica" },
  });
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await prisma.mathDeriveAcervoEnvio.deleteMany();
  await prisma.mathDeriveItem.deleteMany();
});

/** Um item com uma célula de cálculo `capNN-sRR.eK#1` já Conferida (ou não, com `verdict`). */
function itemRecord(publicationId: string, index: number, options: { chapter?: number; verdict?: "ok" | "falhou"; conferredAt?: Date } = {}): ItemRecord {
  const chapter = String(options.chapter ?? 1).padStart(2, "0");
  const id = `cap${chapter}-s01.e${index}`;
  const verdict = options.verdict ?? "ok";
  return {
    publicationId,
    nodeId: `${publicationId}-node-${chapter}-${index}`,
    item: { id, tipo: "exercicio", rotulo: `Exercício ${index}`, latex: `$${index} + 1$`, hash: `h${index}` },
    aiModel: "claude-haiku-5-5",
    instructionsDigest: "d1",
    engineVersion: "rodada_livro@x",
    cells: [
      {
        position: 0,
        chave: `${id}#1`,
        cell: { papel: "calculo", unicode: `${index} + 1`, latex: `${index} + 1`, esperado: { tipo: "valor", valor: String(index + 1) }, origem: "resposta" },
        engineUnicode: `${index} + 1`,
        engineLatex: `${index} + 1`,
        expectedJson: JSON.stringify({ tipo: "valor", valor: String(index + 1) }),
        verdict,
        unicodeOutput: String(index + 1),
        latexOutput: String(index + 1),
        unicodeSeal: null,
        latexSeal: null,
        parity: true,
        notes: [],
        suspicion: null,
        comparison: null,
        level: verdict === "ok" ? "CONFERIDA" : null,
        suggestedCause: null,
        carried: null,
      },
    ],
  };
}

async function seed(count: number, options: { publicationId?: string; chapter?: number; conferredAt?: Date } = {}): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    await conferenceStore.saveItem(itemRecord(options.publicationId ?? PUBLICATION_ID, i, options));
  }
}

interface Call {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: { notebook: Record<string, string>; celulas: Array<Record<string, unknown>>; apagar_ausentes?: unknown };
}

/** Um `fetch` que responde pelo `handler` e guarda o que recebeu. */
function fakeFetch(handler: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      headers: { ...(init?.headers as Record<string, string>) },
      body: init?.body ? JSON.parse(String(init.body)) : { notebook: {}, celulas: [] },
    };
    calls.push(call);
    return handler(call, calls.length);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

/** O que o acervo devolve para um pedido aceito. */
function accepted(call: Call, notebookId = "11111111-1111-4111-8111-111111111111"): Response {
  return Response.json({
    notebook_id: notebookId,
    notebook_novo: false,
    celulas: call.body.celulas.map((c) => ({ cell_id: c["cell_id"], celula_id: "x", versao: 1, versao_nova: true, execucao: "nova" })),
    apagadas: 0,
  });
}

function deps(fetchFn: typeof fetch, extra: { maxAttempts?: number; sleep?: (ms: number) => Promise<void>; log?: (m: string) => void; map?: PublicationMap } = {}) {
  const client: AcervoClient = new AcervoHttpClient({
    baseUrl: "https://acervo.exemplo.test",
    apiKey: KEY,
    fetchFn,
    sleep: extra.sleep ?? (async () => undefined),
    ...(extra.maxAttempts !== undefined ? { maxAttempts: extra.maxAttempts } : {}),
  });
  return { store, client, publications: extra.map ?? publications, ...(extra.log ? { log: extra.log } : {}) };
}

describe("o pedido de uma célula", () => {
  const source: AcervoCellSource = {
    publicationId: PUBLICATION_ID,
    nodeId: "no-1",
    chave: "cap01-s01.t1#1",
    position: 3,
    entrada: "9 ≠ 5",
    latex: "9 \\neq 5",
    expectedJson: '{"tipo":"verdade","valor":"V"}',
    verdict: "ok",
    unicodeOutput: "9 ≠ 5   [V]",
    latexOutput: "9 ≠ 5   [V]",
    unicodeSeal: "V",
    latexSeal: "V",
    parity: true,
    cause: null,
    confirmedBy: null,
    confirmedAt: null,
    conferredAt: new Date("2026-12-08T10:00:00Z"),
    engineVersion: "0.42.0",
  };

  it("monta o cell_id, o confere e o origem_ref no formato do acervo", () => {
    const built = buildAcervoCell(source);
    if (isInvalid(built)) throw new Error(built.invalid);
    expect(built.cell).toMatchObject({
      cell_id: "lbb-cap01-s01.t1-1",
      origem: "latexbookbank",
      tipo: "calc",
      posicao: 3,
      entrada: "9 ≠ 5",
      em: "2026-12-08T10:00:00.000Z",
      origem_ref: { chave: "cap01-s01.t1#1", item: "cap01-s01.t1", publicacao: PUBLICATION_ID, no: "no-1", confirmado_por: null },
      metadados: { latex: "9 \\neq 5", gabarito: { tipo: "verdade", valor: "V" } },
      execucao: { motor_versao: "0.42.0", estado: "ok", confere: "bateu", causa: null, em: "2026-12-08T10:00:00.000Z" },
    });
    expect(built.chapter).toBe(1);
  });

  it("a Conferida leva confirmado_por nulo (nunca string vazia); a Confirmada, a pessoa e a data do aceite", () => {
    const conferida = buildAcervoCell({ ...source, confirmedBy: "   " });
    if (isInvalid(conferida)) throw new Error("inválida");
    expect(conferida.cell.origem_ref.confirmado_por).toBeNull();

    const confirmada = buildAcervoCell({ ...source, confirmedBy: "ana@exemplo.com", confirmedAt: new Date("2026-12-09T09:00:00Z"), cause: "ERRATA", verdict: "falhou" });
    if (isInvalid(confirmada)) throw new Error("inválida");
    expect(confirmada.cell.origem_ref.confirmado_por).toBe("ana@exemplo.com");
    expect(confirmada.cell.em).toBe("2026-12-09T09:00:00.000Z");
    expect(confirmada.cell.execucao).toMatchObject({ confere: "falhou", causa: "errata" });
  });

  it("o hash não depende da data: reconferir sem mudar o resultado não reenvia", () => {
    const a = buildAcervoCell(source);
    const b = buildAcervoCell({ ...source, conferredAt: new Date("2027-01-01T00:00:00Z") });
    const c = buildAcervoCell({ ...source, confirmedBy: "ana@exemplo.com" });
    if (isInvalid(a) || isInvalid(b) || isInvalid(c)) throw new Error("inválida");
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
  });

  it("gabarito suspeito e figura levam o veredito em `causa`, com confere sem_gabarito", () => {
    const built = buildAcervoCell({ ...source, verdict: "gabarito_suspeito" });
    if (isInvalid(built)) throw new Error("inválida");
    expect(built.cell.execucao).toMatchObject({ confere: "sem_gabarito", causa: "gabarito_suspeito" });
  });

  it("dá cell_id seguro a toda chave e recusa a que não tem capítulo", () => {
    expect(cellIdOf("cap01-s01.e1#1")).toBe("lbb-cap01-s01.e1-1");
    // A subquestão, o espaço e o acento viram `_` + 8 hex da chave; duas chaves parecidas não colidem.
    expect(cellIdOf("cap01-s01.e13(a#1")).toMatch(/^lbb-cap01-s01\.e13_a-1_[0-9a-f]{8}$/);
    expect(cellIdOf("cap01-s06.tCorollary 1~2#1")).toMatch(/^lbb-cap01-s06\.tCorollary_1_2-1_[0-9a-f]{8}$/);
    expect(cellIdOf("cap02-s01.eExercício 3#1")).toMatch(/^lbb-cap02-s01\.eExercicio_3-1_[0-9a-f]{8}$/);
    expect(cellIdOf("cap01-s01.e13(a#1")).not.toBe(cellIdOf("cap01-s01.e13 a#1"));
    expect(cellIdOf("cap01-s01.e13(a#1")).toBe(cellIdOf("cap01-s01.e13(a#1"));
    expect(isInvalid(buildAcervoCell({ ...source, chave: "semcapitulo#1" }))).toBe(true);
  });

  it("lê o publicacoes.json, com a pasta em texto ou em objeto", () => {
    expect(publications.get(PUBLICATION_ID)).toEqual({ colecao: "fme", grupo: "v01" });
    expect(publications.get("outro")).toEqual({ colecao: "baldor", grupo: "algebra" });
    expect(parsePublicationMap('{"publicacoes":{"x":"sem-barra"}}').size).toBe(0);
  });
});

describe("o lote", () => {
  it("manda por capítulo, em blocos de 200, sem apagar_ausentes, com a chave só no cabeçalho", async () => {
    await seed(450);
    const { fn, calls } = fakeFetch((call) => accepted(call));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });

    expect(calls.map((c) => c.body.celulas.length)).toEqual([200, 200, 50]);
    expect(report).toMatchObject({ eligible: 450, queued: 450, sent: 450, pending: 0, refused: 0, requests: 3, aborted: false });
    for (const call of calls) {
      expect(call.url).toBe("https://acervo.exemplo.test/v1/registros");
      expect(call.headers["authorization"]).toBe(`Bearer ${KEY}`);
      expect(call.body.apagar_ausentes).toBeUndefined();
      expect(call.body.notebook).toMatchObject({
        colecao: "fme",
        colecao_nome: "Fundamentos da Matemática Elementar",
        grupo: "v01",
        grupo_tipo: "livro",
        grupo_nome: "FME vol. 1",
        slug: "cap01",
        titulo: "FME vol. 1 — Cap. I Noções de lógica",
        area: "ensino-medio",
        area_nome: "Ensino Médio",
      });
      expect(JSON.stringify(call.body)).not.toContain(KEY);
    }
    // Conferidas: ninguém confirmou.
    expect(calls[0]?.body.celulas.every((c) => (c["origem_ref"] as { confirmado_por: unknown }).confirmado_por === null)).toBe(true);

    const rows = await prisma.mathDeriveAcervoEnvio.findMany();
    expect(rows).toHaveLength(450);
    expect(rows.every((r) => r.state === "ENVIADA" && r.versao === 1 && r.versaoNova === true && r.execucao === "nova")).toBe(true);
    expect(rows[0]?.notebookId).toBe("11111111-1111-4111-8111-111111111111");
    expect(rows.every((r) => r.sentHash === r.payloadHash)).toBe(true);
  });

  it("um notebook por capítulo", async () => {
    await seed(3, { chapter: 1 });
    await seed(2, { chapter: 2 });
    const { fn, calls } = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
    expect(calls.map((c) => [c.body.notebook["slug"], c.body.celulas.length])).toEqual([["cap01", 3], ["cap02", 2]]);
  });

  it("só manda célula com nível: a que falhou e ninguém confirmou fica de fora", async () => {
    await seed(2);
    await conferenceStore.saveItem(itemRecord(PUBLICATION_ID, 3, { verdict: "falhou" }));
    const { fn, calls } = fakeFetch((call) => accepted(call));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
    expect(report.eligible).toBe(2);
    expect(calls[0]?.body.celulas).toHaveLength(2);
  });

  it("o 413 divide o bloco ao meio até caber", async () => {
    await seed(40);
    const { fn, calls } = fakeFetch((call) => (call.body.celulas.length > 12 ? new Response("grande", { status: 413 }) : accepted(call)));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
    // 40 → 20+20 → 10+10 cada (o pedido de 40 e os dois de 20 voltam 413).
    expect(calls.map((c) => c.body.celulas.length)).toEqual([40, 20, 10, 10, 20, 10, 10]);
    expect(report).toMatchObject({ sent: 40, pending: 0, refused: 0 });
    const ids = calls.filter((c) => c.body.celulas.length <= 12).flatMap((c) => c.body.celulas.map((x) => x["cell_id"]));
    expect(new Set(ids).size).toBe(40);
  });

  it("uma célula sozinha que o acervo acha grande vira erro, sem laço", async () => {
    await seed(1);
    const { fn, calls } = fakeFetch(() => new Response("grande", { status: 413 }));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
    expect(calls).toHaveLength(1);
    expect(report.refused).toBe(1);
    expect((await prisma.mathDeriveAcervoEnvio.findFirst())?.state).toBe("ERRO");
  });

  it("o 5xx tenta de novo com espera exponencial e depois passa", async () => {
    await seed(3);
    const sleeps: number[] = [];
    const { fn, calls } = fakeFetch((call, n) => (n <= 3 ? new Response("boom", { status: 503 }) : accepted(call)));
    const report = await send.sendQueued(deps(fn, { sleep: async (ms) => void sleeps.push(ms) }), { publicationId: PUBLICATION_ID });
    expect(calls).toHaveLength(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
    expect(report).toMatchObject({ sent: 3, pending: 0, aborted: false });
  });

  it("o 422 não repete e fica registrado na célula; só volta com --incluir-recusadas", async () => {
    await seed(3);
    const { fn, calls } = fakeFetch(() => new Response('{"erro":"cell_id repetido"}', { status: 422 }));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
    expect(calls).toHaveLength(1);
    expect(report).toMatchObject({ sent: 0, refused: 3 });
    const rows = await prisma.mathDeriveAcervoEnvio.findMany();
    expect(rows.every((r) => r.state === "ERRO" && r.errorKind === "RECUSADO" && (r.lastError ?? "").includes("422"))).toBe(true);

    // Reenviar sem pedir não tenta de novo as recusadas.
    const second = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(second.fn), {});
    expect(second.calls).toHaveLength(0);

    await send.sendQueued(deps(second.fn), { includeRefused: true });
    expect(second.calls).toHaveLength(1);
    expect((await prisma.mathDeriveAcervoEnvio.findMany()).every((r) => r.state === "ENVIADA")).toBe(true);
  });

  it("400, 403 e 404 também não repetem", async () => {
    for (const status of [400, 403, 404]) {
      await prisma.mathDeriveAcervoEnvio.deleteMany();
      await seed(1);
      const { fn, calls } = fakeFetch(() => new Response("não", { status }));
      await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });
      expect(calls).toHaveLength(1);
    }
  });

  it("a fila retoma: a rede cai, as células ficam pendentes, e só elas vão no reenvio", async () => {
    await seed(450);
    // Os dois primeiros blocos passam; o terceiro não tem rede.
    const first = fakeFetch((call, n) => {
      if (n <= 2) return accepted(call);
      throw new TypeError("fetch failed");
    });
    const report = await send.sendQueued(deps(first.fn, { maxAttempts: 2 }), { publicationId: PUBLICATION_ID });
    expect(report).toMatchObject({ sent: 400, pending: 50, aborted: true });
    expect(await prisma.mathDeriveAcervoEnvio.count({ where: { state: "ENVIADA" } })).toBe(400);
    const pending = await prisma.mathDeriveAcervoEnvio.findMany({ where: { state: "PENDENTE" } });
    expect(pending).toHaveLength(50);
    expect(pending.every((r) => (r.lastError ?? "").includes("rede") && r.attempts === 1)).toBe(true);

    // Voltou a rede: sem publicationId, varre as que têm fila, e manda só as 50.
    const second = fakeFetch((call) => accepted(call));
    const resent = await send.sendQueued(deps(second.fn), {});
    expect(second.calls.map((c) => c.body.celulas.length)).toEqual([50]);
    expect(resent).toMatchObject({ sent: 50, pending: 0 });
    expect(await prisma.mathDeriveAcervoEnvio.count({ where: { state: "ENVIADA" } })).toBe(450);

    // E agora não há mais nada a mandar.
    const third = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(third.fn), {});
    expect(third.calls).toHaveLength(0);
  });

  it("reconferir sem mudar o resultado não põe na fila de novo; mudar o resultado, sim", async () => {
    await seed(2);
    const { fn } = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID });

    // Reconferência no dia seguinte (a data muda, o resultado não).
    await seed(2, { conferredAt: new Date("2027-01-01T00:00:00Z") });
    const again = fakeFetch((call) => accepted(call));
    const same = await send.sendQueued(deps(again.fn), { publicationId: PUBLICATION_ID });
    expect(same.queued).toBe(0);
    expect(again.calls).toHaveLength(0);

    // O motor mudou a Saída de uma célula.
    const changed = itemRecord(PUBLICATION_ID, 1);
    const cell = changed.cells[0];
    if (cell === undefined) throw new Error("sem célula");
    await conferenceStore.saveItem({ ...changed, cells: [{ ...cell, unicodeOutput: "outra saída" }] });
    const third = fakeFetch((call) => accepted(call));
    const report = await send.sendQueued(deps(third.fn), { publicationId: PUBLICATION_ID });
    expect(report).toMatchObject({ queued: 1, sent: 1 });
    expect(third.calls[0]?.body.celulas).toHaveLength(1);
  });

  it("livro fora do publicacoes.json: não envia e registra \"livro sem mapeamento\"", async () => {
    await seed(2, { publicationId: UNMAPPED_ID });
    const { fn, calls } = fakeFetch((call) => accepted(call));
    const report = await send.sendQueued(deps(fn), { publicationId: UNMAPPED_ID });
    expect(calls).toHaveLength(0);
    expect(report.unmapped).toBe(2);
    const rows = await prisma.mathDeriveAcervoEnvio.findMany({ where: { publicationId: UNMAPPED_ID } });
    expect(rows.every((r) => r.state === "ERRO" && r.errorKind === "SEM_MAPEAMENTO" && r.lastError === "livro sem mapeamento")).toBe(true);

    // Entrou no mapeamento: o reenvio pega.
    const map = parsePublicationMap(JSON.stringify({ publicacoes: { [UNMAPPED_ID]: "fme/v02" } }));
    const later = fakeFetch((call) => accepted(call));
    const again = await send.sendQueued(deps(later.fn, { map }), {});
    expect(again.sent).toBe(2);
    expect(later.calls[0]?.body.notebook).toMatchObject({ grupo: "v02", grupo_nome: "FME vol. 2" });
  });

  it("o ensaio (dryRun) não envia nem grava a fila", async () => {
    await seed(250);
    const { fn, calls } = fakeFetch((call) => accepted(call));
    const report = await send.sendQueued(deps(fn), { publicationId: PUBLICATION_ID, dryRun: true });
    expect(calls).toHaveLength(0);
    expect(report).toMatchObject({ eligible: 250, plannedRequests: 2 });
    expect(await prisma.mathDeriveAcervoEnvio.count()).toBe(0);
  });
});

describe("a confirmação", () => {
  it("marca Confirmada, envia a questão na hora com confirmado_por, e reenvia a Conferida já mandada", async () => {
    await seed(1);
    const batch = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(batch.fn), { publicationId: PUBLICATION_ID });
    expect((batch.calls[0]?.body.celulas[0]?.["origem_ref"] as { confirmado_por: unknown }).confirmado_por).toBeNull();

    const nodeId = `${PUBLICATION_ID}-node-01-1`;
    const confirm = fakeFetch((call) => accepted(call));
    const at = new Date("2026-12-09T09:00:00Z");
    const result = await send.confirmarCelulas(deps(confirm.fn), { nodeId, by: "ana@exemplo.com", at });

    expect(result).toMatchObject({ confirmed: 1, sent: 1, notSent: 0, errors: [] });
    expect(confirm.calls).toHaveLength(1);
    const cell = confirm.calls[0]?.body.celulas[0];
    expect(cell?.["origem_ref"]).toMatchObject({ confirmado_por: "ana@exemplo.com", chave: "cap01-s01.e1#1" });
    expect(cell?.["em"]).toBe("2026-12-09T09:00:00.000Z");

    const row = await prisma.mathDeriveCell.findFirst({ where: { chave: "cap01-s01.e1#1" } });
    expect(row).toMatchObject({ level: "CONFIRMADA", confirmedBy: "ana@exemplo.com" });
    expect((await prisma.mathDeriveAcervoEnvio.findFirst())?.state).toBe("ENVIADA");
  });

  it("se o envio falha, a confirmação vale e a célula fica pendente na fila", async () => {
    await seed(2);
    const nodeId = `${PUBLICATION_ID}-node-01-1`;
    const down = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const result = await send.confirmarCelulas(deps(down.fn, { maxAttempts: 2 }), { nodeId, by: "ana@exemplo.com" });
    expect(result).toMatchObject({ confirmed: 1, sent: 0, notSent: 1 });
    expect(await prisma.mathDeriveCell.count({ where: { level: "CONFIRMADA" } })).toBe(1);
    const row = await prisma.mathDeriveAcervoEnvio.findFirst({ where: { nodeId } });
    expect(row).toMatchObject({ state: "PENDENTE" });

    // Depois, o reenvio leva a questão com a pessoa preenchida.
    const up = fakeFetch((call) => accepted(call));
    await send.sendQueued(deps(up.fn), {});
    const confirmed = up.calls.flatMap((c) => c.body.celulas).find((c) => (c["origem_ref"] as { no: string }).no === nodeId);
    expect((confirmed?.["origem_ref"] as { confirmado_por: string }).confirmado_por).toBe("ana@exemplo.com");
  });

  it("o acervo recusa: a confirmação vale e o erro vai para a célula, sem lançar", async () => {
    await seed(1);
    const refused = fakeFetch(() => new Response("proibido", { status: 403 }));
    const result = await send.confirmarCelulas(deps(refused.fn), { nodeId: `${PUBLICATION_ID}-node-01-1`, by: "ana@exemplo.com" });
    expect(result).toMatchObject({ confirmed: 1, sent: 0, notSent: 1 });
    expect(result.errors[0]).toContain("403");
    expect(await prisma.mathDeriveCell.count({ where: { level: "CONFIRMADA" } })).toBe(1);
  });

  it("quem confirmou não pode ser vazio, e item que não existe não confirma nada", async () => {
    const { fn } = fakeFetch((call) => accepted(call));
    await expect(send.confirmarCelulas(deps(fn), { nodeId: "x", by: "  " })).rejects.toThrow();
    expect(await send.confirmarCelulas(deps(fn), { nodeId: "nao-existe", by: "ana@exemplo.com" })).toMatchObject({ confirmed: 0 });
  });
});

describe("a chave fica fora de tudo", () => {
  it("não aparece no log, no relatório, nas mensagens de erro nem no banco, mesmo se o servidor a ecoar", async () => {
    await seed(3);
    const logs: string[] = [];
    // O servidor devolve a chave no corpo do erro; a rede falha com uma mensagem que a contém.
    const echo = fakeFetch(() => new Response(`token ${KEY} inválido`, { status: 403 }));
    const refusedReport = await send.sendQueued(deps(echo.fn, { log: (m) => logs.push(m) }), { publicationId: PUBLICATION_ID, includeRefused: true });

    await prisma.mathDeriveAcervoEnvio.updateMany({ data: { state: "PENDENTE", errorKind: null, lastError: null } });
    const leaky = fakeFetch(() => {
      throw new TypeError(`connect failed to host with ${KEY}`);
    });
    const netReport = await send.sendQueued(deps(leaky.fn, { maxAttempts: 2, log: (m) => logs.push(m) }), { publicationId: PUBLICATION_ID });

    const everything = JSON.stringify({
      logs,
      refusedReport,
      netReport,
      rows: await prisma.mathDeriveAcervoEnvio.findMany(),
    });
    expect(everything).not.toContain(KEY);
    expect(everything).toContain("***");
  });

  it("o cliente não expõe a chave nem serializado", () => {
    const client = new AcervoHttpClient({ baseUrl: "https://x.test", apiKey: KEY, fetchFn: fakeFetch(() => new Response("")).fn });
    expect(JSON.stringify(client)).not.toContain(KEY);
    expect(String(Object.values(client))).not.toContain(KEY);
  });

  it("recusa chave vazia", () => {
    expect(() => new AcervoHttpClient({ baseUrl: "https://x.test", apiKey: "  " })).toThrow();
  });
});

describe("GET /healthz", () => {
  it("consulta só o healthz, sem a chave", async () => {
    const { fn, calls } = fakeFetch(() => new Response("ok"));
    const client = new AcervoHttpClient({ baseUrl: "https://acervo.exemplo.test/", apiKey: KEY, fetchFn: fn });
    expect(await client.health()).toEqual({ ok: true, status: 200 });
    expect(calls[0]?.url).toBe("https://acervo.exemplo.test/healthz");
    expect(calls[0]?.headers["authorization"]).toBeUndefined();
  });
});

describe("a configuração do acervo", () => {
  it("lê a origem sem barra no fim, e a chave do ambiente ou de um arquivo", async () => {
    const { loadEnv } = await import("@/shared/config/env");
    const { readAcervoKey } = await import("@modules/math-derive/infrastructure/acervo-config");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const base = { DATABASE_URL: "file:../data/test.db" };
    expect(loadEnv(base).mathAcervoUrl).toBeNull();
    expect(loadEnv({ ...base, MATH_ACERVO_URL: "https://acervo.exemplo.test/" }).mathAcervoUrl).toBe("https://acervo.exemplo.test");
    expect(() => loadEnv({ ...base, MATH_ACERVO_URL: "ftp://x" })).toThrow(/MATH_ACERVO_URL/);

    expect(await readAcervoKey(loadEnv({ ...base, MATH_ACERVO_KEY: " direto " }))).toBe("direto");

    const dir = mkdtempSync(join(tmpdir(), "lbb-chave-"));
    const file = join(dir, "latexbookbank.key");
    writeFileSync(file, `${KEY}\n`);
    expect(await readAcervoKey(loadEnv({ ...base, MATH_ACERVO_KEY_FILE: file }))).toBe(KEY);

    // O erro nomeia o caminho, nunca o conteúdo.
    await expect(readAcervoKey(loadEnv({ ...base, MATH_ACERVO_KEY_FILE: join(dir, "nao-existe.key") }))).rejects.toThrow(/nao-existe\.key/);
    await expect(readAcervoKey(loadEnv(base))).rejects.toThrow(/MATH_ACERVO_KEY_FILE/);
  });
});
