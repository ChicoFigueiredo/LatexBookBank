import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { costOf, sumUsage } from "@modules/math-derive/domain/ai-cost";
import type { MathItem } from "@modules/math-derive/domain/item";
import { BRAZILIAN_CONVENTION } from "@modules/math-derive/domain/numeric-convention";
import { collectBatch, submitBatches, type AnthropicBatchLike } from "@modules/math-derive/infrastructure/anthropic-batch";
import {
  AnthropicCellTranscriber,
  type AnthropicLike,
} from "@modules/math-derive/infrastructure/anthropic-cell-transcriber";

const item = (id: string, latex: string): MathItem =>
  ({ id, tipo: "exercicio", rotulo: id, latex, hash: "0000" }) as unknown as MathItem;

const answer = (id: string): string =>
  JSON.stringify({
    itens: [{ id, celulas: [{ papel: "calculo", latex: "1 + 1", unicode: "1 + 1", esperado: { tipo: "valor", valor: "2" }, origem: "" }] }],
  });

function message(partial: Partial<Anthropic.Message> & { text?: string }): Anthropic.Message {
  const { text, ...rest } = partial;
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: text ?? "" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 120, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 6000 },
    ...rest,
  } as unknown as Anthropic.Message;
}

class FakeClient implements AnthropicLike {
  readonly calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  next: (params: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.Message | Error = (params) =>
    message({ text: answer(JSON.parse(String(params.messages[0]?.content))[0].id) });
  readonly messages = {
    create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
      this.calls.push(params);
      const result = this.next(params);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lbb-anthropic-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const make = (client: AnthropicLike, cacheDir: string | null = dir) =>
  new AnthropicCellTranscriber({ client, model: "claude-haiku-5-5", effort: "low", instructions: "INSTRUÇÕES", cacheDir });

describe("a IA da Anthropic (Haiku 5.5)", () => {
  it("pede com o system em cache, saída estruturada e sem o que dá 400 no modelo", async () => {
    const client = new FakeClient();
    const transcriber = make(client);
    await transcriber.transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    await transcriber.transcribe([item("a.e2", "2 + 2")], BRAZILIAN_CONVENTION);

    const [first, second] = client.calls as [Anthropic.MessageCreateParamsNonStreaming, Anthropic.MessageCreateParamsNonStreaming];
    expect(first.model).toBe("claude-haiku-5-5");
    expect(first.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    const system = first.system as Anthropic.TextBlockParam[];
    expect(system[0]).toMatchObject({ type: "text", cache_control: { type: "ephemeral" } });
    expect(system[0]?.text.startsWith("INSTRUÇÕES")).toBe(true);
    // O prefixo (system) é byte a byte o mesmo entre chamadas; só a mensagem do usuário muda.
    expect(second.system).toEqual(first.system);
    expect(second.messages).not.toEqual(first.messages);
    for (const forbidden of ["temperature", "thinking", "top_p", "top_k"]) expect(first).not.toHaveProperty(forbidden);
    expect(JSON.stringify(first)).not.toContain("budget_tokens");
    expect(JSON.stringify(first.system)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("lê o objeto {itens}, devolve o usage e guarda no cache com ele", async () => {
    const client = new FakeClient();
    const transcriber = make(client);
    const items = [item("a.e1", "1 + 1")];
    const first = await transcriber.transcribe(items, BRAZILIAN_CONVENTION);
    expect(first.cached).toBe(false);
    expect(first.parsed.items[0]?.celulas).toHaveLength(1);
    expect(first.usage).toEqual({ inputTokens: 120, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 6000, batch: false });

    const again = await transcriber.transcribe(items, BRAZILIAN_CONVENTION);
    expect(again.cached).toBe(true);
    expect(again.usage).toEqual(first.usage);
    expect(client.calls).toHaveLength(1);
  });

  it("a chave do cache muda com o esforço e com as instruções", async () => {
    const client = new FakeClient();
    const low = make(client);
    const medium = new AnthropicCellTranscriber({ client, model: "claude-haiku-5-5", effort: "medium", instructions: "INSTRUÇÕES", cacheDir: dir });
    const other = new AnthropicCellTranscriber({ client, model: "claude-haiku-5-5", effort: "low", instructions: "OUTRAS", cacheDir: dir });
    const items = [item("a.e1", "1 + 1")];
    const key = (t: AnthropicCellTranscriber) => t.prepare(items, BRAZILIAN_CONVENTION).key;
    expect(new Set([key(low), key(medium), key(other)]).size).toBe(3);
  });

  it("recusa (stop_reason refusal) marca os itens e não vai para o cache", async () => {
    const client = new FakeClient();
    client.next = () => message({ stop_reason: "refusal", content: [], stop_details: { type: "refusal", category: "cyber", explanation: "x" } } as never);
    const outcome = await make(client).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(outcome.refused).toBe(true);
    expect(outcome.parsed.items).toEqual([]);
    expect(outcome.parsed.problems[0]).toMatch(/a\.e1: a IA recusou responder \(cyber\)/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("resposta cortada por tamanho é problema, sem cache", async () => {
    const client = new FakeClient();
    client.next = () => message({ stop_reason: "max_tokens", text: '{"itens":[{"id":"a.e1"' });
    const outcome = await make(client).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(outcome.parsed.problems[0]).toMatch(/cortada/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("sem credencial, a mensagem diz o que fazer", async () => {
    const client = new FakeClient();
    client.next = () => new Error('Could not resolve authentication method. Expected either apiKey or authToken to be set.');
    await expect(make(client).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toThrow(/ANTHROPIC_API_KEY.*ant auth login/);
  });
});

describe("o custo pelo usage", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000, batch: false };
  it("Haiku 5.5: US$ 0,10 de entrada e US$ 0,50 de saída por milhão, cache lido 0,1x e escrito 1,25x", () => {
    expect(costOf("claude-haiku-5-5", usage)).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125, 6);
    expect(costOf("claude-haiku-5-5", { ...usage, batch: true })).toBeCloseTo((0.1 + 0.5 + 0.01 + 0.125) / 2, 6);
    expect(costOf("outro-modelo", usage)).toBeNull();
    expect(sumUsage([usage, usage]).outputTokens).toBe(2_000_000);
  });
});

describe("a Message Batches API", () => {
  class FakeBatches implements AnthropicBatchLike {
    readonly created: Anthropic.Messages.Batches.BatchCreateParams[] = [];
    statuses = ["in_progress", "ended"];
    results: unknown[] = [];
    readonly messages = {
      batches: {
        create: async (params: Anthropic.Messages.Batches.BatchCreateParams) => {
          this.created.push(params);
          return { id: `batch_${this.created.length}`, processing_status: "in_progress" } as Anthropic.Messages.MessageBatch;
        },
        retrieve: async () =>
          ({ id: "batch_1", processing_status: this.statuses.shift() ?? "ended", request_counts: { processing: 1 } }) as Anthropic.Messages.MessageBatch,
        results: async () => {
          const all = this.results;
          return (async function* () {
            for (const entry of all) yield entry as Anthropic.Messages.MessageBatchIndividualResponse;
          })();
        },
      },
    };
  }

  it("manda só o que o cache não tem, espera e grava no mesmo cache da chamada direta", async () => {
    const transcriber = make(new FakeClient());
    const one = transcriber.prepare([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    const two = transcriber.prepare([item("a.e2", "2 + 2")], BRAZILIAN_CONVENTION);
    const pathOf = (key: string) => transcriber.cachePathOf(key);

    const batches = new FakeBatches();
    const sent = await submitBatches(batches, [one, two, one], pathOf);
    expect(sent).toMatchObject({ submitted: 2, alreadyCached: 0 });
    expect(batches.created[0]?.requests.map((r) => r.custom_id)).toEqual([one.key, two.key]);
    expect(batches.created[0]?.requests[0]?.custom_id).toMatch(/^[0-9a-f]{64}$/);

    batches.results = [
      { custom_id: one.key, result: { type: "succeeded", message: message({ text: answer("a.e1") }) } },
      { custom_id: two.key, result: { type: "succeeded", message: message({ stop_reason: "refusal", content: [] } as never) } },
    ];
    const waits: number[] = [];
    const collected = await collectBatch(batches, "batch_1", new Map([one, two].map((r) => [r.key, r])), "claude-haiku-5-5", pathOf, {
      wait: async (ms) => void waits.push(ms),
    });
    expect(waits).toHaveLength(1);
    expect(collected).toMatchObject({ status: "ended", saved: 1, refused: 1, failed: 0 });

    // Depois do lote, a Conferência lê do cache: sem chamada direta, com o usage do lote.
    const client = new FakeClient();
    const outcome = await make(client).transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(outcome.cached).toBe(true);
    expect(outcome.usage?.batch).toBe(true);
    expect(client.calls).toHaveLength(0);

    // Reenviar não repete o que já está no cache.
    expect(await submitBatches(new FakeBatches(), [one, two], pathOf)).toMatchObject({ submitted: 1, alreadyCached: 1 });
  });
});
