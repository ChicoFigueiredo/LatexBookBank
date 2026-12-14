import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { costOf } from "@modules/math-derive/domain/ai-cost";
import type { MathItem } from "@modules/math-derive/domain/item";
import { BRAZILIAN_CONVENTION } from "@modules/math-derive/domain/numeric-convention";
import { OUTPUT_FORMAT } from "@modules/math-derive/infrastructure/structured-output";
import { OpenRouterCellTranscriber } from "@modules/math-derive/infrastructure/openrouter-cell-transcriber";
import { ReserveCellTranscriber } from "@modules/math-derive/application/reserve-transcriber";
import { SplittingCellTranscriber } from "@modules/math-derive/application/splitting-transcriber";
import { IaHubGenerationTimeout, IaHubModelUnavailable, openRouterModelOf } from "@modules/agents/domain/ia-hub";

const KEY = "sk-or-chave-secreta-de-teste";

const item = (id: string, latex: string): MathItem =>
  ({ id, tipo: "exercicio", rotulo: id, latex, hash: "0000" }) as unknown as MathItem;

const content = (id: string): string =>
  JSON.stringify({
    itens: [{ id, celulas: [{ papel: "calculo", latex: "1 + 1", unicode: "1 + 1", esperado: { tipo: "valor", valor: "2" }, origem: "" }] }],
  });

function completion(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    choices: [{ finish_reason: "stop", message: { content: content(id) } }],
    usage: {
      prompt_tokens: 7000,
      completion_tokens: 400,
      cost: 0.00091,
      prompt_tokens_details: { cached_tokens: 6000, cache_write_tokens: 0 },
    },
    ...extra,
  };
}

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- o corpo é inspecionado à vontade nos testes
  readonly body: Record<string, any>;
}

function fakeFetch(respond: (sent: Sent, call: number) => Response) {
  const sent: Sent[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const call: Sent = { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
    sent.push(call);
    return respond(call, sent.length);
  }) as unknown as typeof fetch;
  return { sent, fn };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lbb-openrouter-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const make = (fetchFn: typeof fetch, model = "deepseek/deepseek-v4.1-flash-1017", cacheDir: string | null = dir) =>
  new OpenRouterCellTranscriber({ apiKey: KEY, model, instructions: "INSTRUÇÕES", cacheDir, fetch: fetchFn, wait: async () => undefined });

describe("o schema da saída estruturada", () => {
  it("a célula de cálculo não pode omitir o esperado (null é a resposta de quem não tem)", () => {
    const variants = OUTPUT_FORMAT.schema.properties.itens.items.properties.celulas.items.anyOf;
    const calc = variants.find((v) => (v.properties.papel as unknown as { enum: readonly string[] }).enum[0] === "calculo");
    expect(calc?.required).toEqual(["papel", "latex", "unicode", "esperado", "origem"]);
    expect(JSON.stringify((calc?.properties as Record<string, unknown>)["esperado"])).toContain('"type":"null"');
    // Cada papel é um objeto fechado: o modelo não inventa campo (como o "para" que apareceu num texto).
    expect(variants.every((v) => v.additionalProperties === false)).toBe(true);
    expect(variants.find((v) => (v.properties.papel as unknown as { enum: readonly string[] }).enum[0] === "texto")?.required).toEqual(["papel", "markdown"]);
  });

  it("o schema entra na chave do cache: mudar de versão não reaproveita resposta antiga", async () => {
    const { fn } = fakeFetch(() => json({}));
    const t = make(fn);
    const request = t.prepare([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(request.key).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(request.body["response_format"])).toContain('"required":["papel","latex","unicode","esperado","origem"]');
  });
});

describe("a IA pelo OpenRouter", () => {
  it("pede o schema estrito, só provedor que o aceita e não guarda os dados, com a instrução primeiro", async () => {
    const { sent, fn } = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    const transcriber = make(fn);
    await transcriber.transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    await transcriber.transcribe([item("a.e2", "2 + 2")], BRAZILIAN_CONVENTION);

    const [first, second] = sent as [Sent, Sent];
    expect(first.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(first.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(first.body["model"]).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(first.body["response_format"]).toMatchObject({
      type: "json_schema",
      json_schema: { name: expect.any(String), strict: true, schema: { type: "object", additionalProperties: false } },
    });
    expect(first.body["provider"]).toEqual({ require_parameters: true, data_collection: "deny" });
    // Fora do Anthropic, o system é texto simples e idêntico entre chamadas (o prefixo que o provedor cacheia).
    expect(typeof first.body["messages"][0].content).toBe("string");
    expect(first.body["messages"][0].content.startsWith("INSTRUÇÕES")).toBe(true);
    expect(second.body["messages"][0]).toEqual(first.body["messages"][0]);
    expect(second.body["messages"][1]).not.toEqual(first.body["messages"][1]);
  });

  it("no modelo da Anthropic o texto do system leva cache_control", async () => {
    const { sent, fn } = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    await make(fn, "anthropic/claude-haiku-5.5").transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(sent[0]?.body["messages"][0].content).toEqual([
      { type: "text", text: expect.stringMatching(/^INSTRUÇÕES/), cache_control: { type: "ephemeral" } },
    ]);
  });

  it("num servidor OpenAI-compatível (llama-server) vai para a base dele, sem provider nem cache_control, e respeita o teto", async () => {
    const { sent, fn } = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    const local = new OpenRouterCellTranscriber({
      apiKey: "local", model: "qwen4-35b-a3b", instructions: "INSTRUÇÕES", cacheDir: dir, fetch: fn,
      baseUrl: "http://127.0.0.1:28091/v1/", openaiCompatible: true, maxTokens: 12_000,
    });
    const outcome = await local.transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(outcome.parsed.items).toHaveLength(1);
    const [call] = sent as [Sent];
    expect(call.url).toBe("http://127.0.0.1:28091/v1/chat/completions");
    expect(call.body["model"]).toBe("qwen4-35b-a3b");
    expect(call.body["max_tokens"]).toBe(12_000);
    expect(call.body).not.toHaveProperty("provider");
    expect(call.body["response_format"]).toMatchObject({ type: "json_schema" });
    // Mesmo com nome de modelo da Anthropic, o system segue texto simples.
    const anthropicNamed = new OpenRouterCellTranscriber({
      apiKey: "local", model: "anthropic/x", instructions: "INSTRUÇÕES", cacheDir: null, fetch: fn, baseUrl: "http://127.0.0.1:28091/v1", openaiCompatible: true,
    });
    await anthropicNamed.transcribe([item("a.e2", "2")], BRAZILIAN_CONVENTION);
    expect(typeof sent[1]?.body["messages"][0].content).toBe("string");
  });

  it("o esforço de raciocínio vai no pedido e na chave do cache; sem ele, nada muda", () => {
    const { fn } = fakeFetch(() => json({}));
    const base = { apiKey: KEY, model: "qwen/qwen4-35b-a3b", instructions: "INSTRUÇÕES", cacheDir: null, fetch: fn } as const;
    const items = [item("a.e1", "x")];
    const plain = new OpenRouterCellTranscriber(base).prepare(items, BRAZILIAN_CONVENTION);
    const low = new OpenRouterCellTranscriber({ ...base, reasoningEffort: "low" }).prepare(items, BRAZILIAN_CONVENTION);
    expect(plain.body).not.toHaveProperty("reasoning");
    expect(low.body["reasoning"]).toEqual({ effort: "low" });
    expect(low.key).not.toBe(plain.key);
  });

  it("lê o {itens}, o usage e o custo em dólares, e guarda tudo no cache sem a chave", async () => {
    const { sent, fn } = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    const transcriber = make(fn);
    const items = [item("a.e1", "1 + 1")];
    const first = await transcriber.transcribe(items, BRAZILIAN_CONVENTION);
    expect(first.parsed.items[0]?.celulas).toHaveLength(1);
    // prompt_tokens inclui o cache lido: a entrada nova é a diferença.
    expect(first.usage).toEqual({ inputTokens: 1000, outputTokens: 400, cacheReadTokens: 6000, cacheWriteTokens: 0, batch: false, costUsd: 0.00091 });
    expect(costOf("deepseek/deepseek-v4.1-flash-1017", first.usage!)).toBe(0.00091);

    const again = await transcriber.transcribe(items, BRAZILIAN_CONVENTION);
    expect(again.cached).toBe(true);
    expect(again.usage?.costUsd).toBe(0.00091);
    expect(sent).toHaveLength(1);

    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    expect(await readFile(join(dir, files[0] as string), "utf8")).not.toContain(KEY);
  });

  it("a chave do cache muda com o modelo e com o texto das instruções", () => {
    const { fn } = fakeFetch(() => json({}));
    const items = [item("a.e1", "x")];
    const key = (t: OpenRouterCellTranscriber) => t.prepare(items, BRAZILIAN_CONVENTION).key;
    const other = new OpenRouterCellTranscriber({ apiKey: KEY, model: "deepseek/deepseek-v4.1-flash-1017", instructions: "OUTRAS", cacheDir: dir, fetch: fn });
    expect(new Set([key(make(fn)), key(make(fn, "z-ai/glm-5.3-flash")), key(other)]).size).toBe(3);
  });

  it("content_filter marca os itens e length é problema; nenhum vai para o cache", async () => {
    const filtered = fakeFetch(() => json({ choices: [{ finish_reason: "content_filter", message: { content: "" } }] }));
    const refused = await make(filtered.fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(refused.refused).toBe(true);
    expect(refused.parsed.problems[0]).toMatch(/a\.e1: a IA recusou responder/);

    const cut = fakeFetch(() => json({ choices: [{ finish_reason: "length", message: { content: '{"itens":[' } }] }));
    const cutOutcome = await make(cut.fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(cutOutcome.parsed.problems[0]).toMatch(/cortada/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("tenta de novo no 429 e no 5xx, e desiste com mensagem sem a chave", async () => {
    const flaky = fakeFetch((s, call) => (call < 3 ? json({ error: { message: "limite" } }, 429) : json(completion("a.e1"))));
    const ok = await make(flaky.fn, undefined, null).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    expect(ok.parsed.items).toHaveLength(1);
    expect(flaky.sent).toHaveLength(3);

    const down = fakeFetch(() => json({ error: { message: "fora do ar" } }, 503));
    const failure = make(down.fn, undefined, null).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION);
    await expect(failure).rejects.toThrow(/3 tentativas/);
    await expect(failure).rejects.not.toThrow(KEY);
  });

  it("chave recusada (401) e sem crédito (402) dizem o que fazer", async () => {
    const unauthorized = fakeFetch(() => json({ error: { message: "No auth" } }, 401));
    await expect(make(unauthorized.fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toThrow(/OPENROUTER_API_KEY.*\.env\.local/);
    const broke = fakeFetch(() => json({ error: { message: "Insufficient credits" } }, 402));
    await expect(make(broke.fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toThrow(/sem crédito/);
  });

  it("em modo só-cache lê o que há no disco e falha, sem chamar a IA, quando não há", async () => {
    const { sent, fn } = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    await make(fn).transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(sent).toHaveLength(1);

    const cacheOnly = new OpenRouterCellTranscriber({
      apiKey: "so-cache", model: "deepseek/deepseek-v4.1-flash-1017", instructions: "INSTRUÇÕES", cacheDir: dir, cacheOnly: true, fetch: fn,
    });
    const hit = await cacheOnly.transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(hit.cached).toBe(true);
    await expect(cacheOnly.transcribe([item("a.e2", "2 + 2")], BRAZILIAN_CONVENTION)).rejects.toThrow(/Sem resposta no cache.*a IA não foi chamada/);
    expect(sent).toHaveLength(1);
  });
});

describe("o IA Hub na Conferência", () => {
  const HUB = "http://100.82.105.82:4000/v1";
  const hub = (fetchFn: typeof fetch, model = "nuvem-qwen4-35b-a3b") =>
    new OpenRouterCellTranscriber({
      apiKey: "sk-hub-teste", model, instructions: "INSTRUÇÕES", cacheDir: null, fetch: fetchFn,
      baseUrl: HUB, openaiCompatible: true, wait: async () => undefined,
    });
  const hubError = (status: number, code: string) =>
    json({ error: { message: `erro ${code}`, code: String(status), provider_specific_fields: { code } } }, status);

  it("404 model_not_available vira IaHubModelUnavailable na hora, sem gastar tentativas", async () => {
    const { sent, fn } = fakeFetch(() => hubError(404, "model_not_available"));
    await expect(hub(fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toBeInstanceOf(IaHubModelUnavailable);
    expect(sent).toHaveLength(1);
  });

  it("403 é falta de permissão no Hub, e não a chave do OpenRouter", async () => {
    const { fn } = fakeFetch(() => hubError(403, "cloud_not_allowed"));
    await expect(hub(fn).transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toThrow(/IA Hub recusou.*permissão/);
  });

  it("503 project_paused espera e tenta de novo", async () => {
    const { sent, fn } = fakeFetch((s, call) =>
      call === 1
        ? new Response(JSON.stringify({ error: { message: "project_paused" } }), { status: 503, headers: { "retry-after": "1" } })
        : json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)),
    );
    const outcome = await hub(fn, "llm-qwen3-14b").transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(outcome.parsed.items).toHaveLength(1);
    expect(sent).toHaveLength(2);
  });

  it("a reserva assume no primeiro 404 e fica até o fim da rodada", async () => {
    const primary = fakeFetch(() => hubError(404, "model_not_available"));
    const reserve = fakeFetch((s) => json(completion(JSON.parse(String(s.body.messages[1].content))[0].id)));
    const logs: string[] = [];
    const both = new ReserveCellTranscriber(hub(primary.fn), make(reserve.fn, "qwen/qwen4-35b-a3b", null), (m) => logs.push(m));
    expect(both.model).toBe("nuvem-qwen4-35b-a3b");
    await both.transcribe([item("a.e1", "1 + 1")], BRAZILIAN_CONVENTION);
    await both.transcribe([item("a.e2", "1 + 1")], BRAZILIAN_CONVENTION);
    expect(primary.sent).toHaveLength(1);
    expect(reserve.sent).toHaveLength(2);
    expect(both.model).toBe("qwen/qwen4-35b-a3b");
    expect(logs[0]).toContain("modelo indisponível no IA Hub");
  });

  it("504 generation_timeout vira IaHubGenerationTimeout, sem repetir o mesmo pedido", async () => {
    const { sent, fn } = fakeFetch(() => hubError(504, "generation_timeout"));
    await expect(hub(fn, "llm-qwen3-14b").transcribe([item("a.e1", "x")], BRAZILIAN_CONVENTION)).rejects.toBeInstanceOf(IaHubGenerationTimeout);
    expect(sent).toHaveLength(1);
  });

  it("o lote que estoura o teto é dividido ao meio; o item sozinho que ainda estoura é erro", async () => {
    // Estoura com mais de um item; um item por vez passa.
    const { sent, fn } = fakeFetch((s) => {
      const ids = JSON.parse(String(s.body.messages[1].content)) as { id: string }[];
      return ids.length > 1 ? hubError(504, "generation_timeout") : json(completion(ids[0]!.id));
    });
    const logs: string[] = [];
    const split = new SplittingCellTranscriber(hub(fn, "llm-qwen3-14b"), (m) => logs.push(m));
    const outcome = await split.transcribe([item("a.e1", "1"), item("a.e2", "2"), item("a.e3", "3")], BRAZILIAN_CONVENTION);
    expect(outcome.parsed.items.map((cells) => cells.id)).toEqual(["a.e1", "a.e2", "a.e3"]);
    expect(sent.length).toBe(5);
    expect(logs[0]).toContain("dividindo o lote de 3");
    const alone = fakeFetch(() => hubError(504, "generation_timeout"));
    await expect(new SplittingCellTranscriber(hub(alone.fn, "llm-qwen3-14b")).transcribe([item("a.e1", "1")], BRAZILIAN_CONVENTION)).rejects.toBeInstanceOf(IaHubGenerationTimeout);
  });

  it("o modelo do OpenRouter de cada nuvem-* conhecido", () => {
    expect(openRouterModelOf("nuvem-qwen4-35b-a3b")).toBe("qwen/qwen4-35b-a3b");
    expect(openRouterModelOf("nuvem-glm-5-3-flash")).toBe("z-ai/glm-5.3-flash");
    expect(openRouterModelOf("nuvem-desconhecido")).toBeNull();
  });
});
