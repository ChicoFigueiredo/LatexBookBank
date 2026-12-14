import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OpenAiCompatibleProvider,
  parseCompletion,
} from "@infrastructure/ai/openai-compatible/openai-compatible-provider";
import { runAgentTurn } from "@modules/agents/application/run-agent-turn";
import { EMPTY_CONTEXT } from "@modules/agents/domain/agent-context";
import type { AgentTool } from "@modules/agents/domain/tool-contract";
import { AiCredentialMissingError, AiProviderError } from "@/shared/ports";

/**
 * Testes de contrato com **respostas gravadas**.
 *
 * As cargas abaixo são recortes reais do que cada endpoint devolve. É o único jeito de cobrir os
 * quatro perfis sem depender de quatro serviços no ar — e de continuar cobrindo quando o Chico
 * estiver offline, que é o modo primário (D21).
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Grava o que foi pedido e devolve a resposta combinada. */
function stubFetch(response: unknown, init: { status?: number; body?: string } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, requestInit: RequestInit) => {
      calls.push({ url, init: requestInit });
      return Promise.resolve(
        new Response(init.body ?? JSON.stringify(response), {
          status: init.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  return calls;
}

const OPENROUTER = { baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-teste" };
const OLLAMA = { baseUrl: "http://127.0.0.1:11434/v1", apiKey: null };

/** Resposta de texto — recorte de `POST /chat/completions` do OpenRouter. */
const TEXT_COMPLETION = {
  id: "gen-1",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "A alternativa correta é a **C**." },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 412, completion_tokens: 37, total_tokens: 449 },
};

/** Resposta com tool calling — o mesmo formato em OpenAI e OpenRouter. */
const TOOL_COMPLETION = {
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_a1",
            type: "function",
            function: { name: "buscar_questao", arguments: '{"id":"q-42"}' },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
};

describe("credencial", () => {
  it("perfil remoto sem chave falha na construção, não na terceira chamada", () => {
    expect(() => new OpenAiCompatibleProvider({ ...OPENROUTER, apiKey: null })).toThrow(
      AiCredentialMissingError,
    );
  });

  it("o Ollama sobe sem chave", () => {
    expect(new OpenAiCompatibleProvider(OLLAMA).id).toBe("ollama");
  });

  it("a chave vai no header, não na URL", () => {
    // Na URL ela vazaria para log de acesso, histórico e referer.
    const calls = stubFetch(TEXT_COMPLETION);
    const provider = new OpenAiCompatibleProvider(OPENROUTER);

    return provider.run({ model: "m", messages: [{ role: "user", content: "oi" }] }).then(() => {
      expect(calls[0]?.url).not.toContain("sk-or-teste");
      expect((calls[0]?.init.headers as Record<string, string>)["authorization"]).toBe(
        "Bearer sk-or-teste",
      );
    });
  });

  it("sem chave, nenhum header de autorização é inventado", async () => {
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider(OLLAMA).run({
      model: "qwen",
      messages: [{ role: "user", content: "oi" }],
    });

    expect((calls[0]?.init.headers as Record<string, string>)["authorization"]).toBeUndefined();
  });
});

describe("listagem de modelos", () => {
  it("lê a rota `/models`", async () => {
    const calls = stubFetch({ data: [{ id: "openai/gpt-4o" }, { id: "qwen/qwen3-30b" }] });
    const models = await new OpenAiCompatibleProvider(OPENROUTER).listModels();

    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/models");
    expect(models.map((m) => m.id)).toEqual(["openai/gpt-4o", "qwen/qwen3-30b"]);
  });

  it("as capacidades vêm do perfil — nenhuma API compatível as declara", async () => {
    stubFetch({ data: [{ id: "qwen3" }] });
    const [model] = await new OpenAiCompatibleProvider(OLLAMA).listModels();

    expect(model?.capabilities.toolCalling).toBe(false);
  });

  it("endpoint que não lista devolve vazio, sem chamar a rede", async () => {
    // A interface pede o nome do modelo; um seletor vazio pareceria defeito.
    const calls = stubFetch({});
    const models = await new OpenAiCompatibleProvider({
      baseUrl: "https://meu-endpoint.invalido/v1",
      apiKey: null,
    }).listModels();

    expect(models).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("entrada sem `id` é descartada em vez de virar modelo sem nome", async () => {
    stubFetch({ data: [{ id: "bom" }, { object: "model" }] });
    const models = await new OpenAiCompatibleProvider(OPENROUTER).listModels();

    expect(models.map((m) => m.id)).toEqual(["bom"]);
  });
});

describe("execução", () => {
  it("a barra final da baseURL não vira barra dupla", async () => {
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider({
      ...OPENROUTER,
      baseUrl: "https://openrouter.ai/api/v1/",
    }).run({ model: "m", messages: [{ role: "user", content: "oi" }] });

    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
  });

  it("resultado de tool vira mensagem `tool` com o id da chamada", async () => {
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider(OPENROUTER).run({
      model: "m",
      messages: [{ role: "tool", result: { toolCallId: "call_a1", output: "42" } }],
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as { messages: unknown[] };
    expect(body.messages[0]).toEqual({ role: "tool", tool_call_id: "call_a1", content: "42" });
  });

  it("tool que falhou vira **conteúdo**, não exceção", async () => {
    // O modelo precisa ler que a tool falhou para tentar outra coisa; abortar aqui transformaria
    // um erro recuperável em fim de fluxo.
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider(OPENROUTER).run({
      model: "m",
      messages: [
        { role: "tool", result: { toolCallId: "c1", output: "sem permissão", isError: true } },
      ],
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as { messages: { content: string }[] };
    expect(body.messages[0]?.content).toBe("ERRO: sem permissão");
  });

  it("campos opcionais ausentes não viram `undefined` no corpo", async () => {
    // `temperature: undefined` faz alguns endpoints devolverem 400.
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider(OPENROUTER).run({
      model: "m",
      messages: [{ role: "user", content: "oi" }],
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["messages", "model"]);
  });

  it("perfil sem tool calling **recusa** tools em vez de mandá-las", async () => {
    // Mandar para um endpoint que não as entende dá 400 em alguns e silêncio em outros — e o
    // silêncio é pior, porque vira texto onde o código espera uma chamada.
    stubFetch(TEXT_COMPLETION);
    const provider = new OpenAiCompatibleProvider(OLLAMA);

    await expect(
      provider.run({
        model: "qwen",
        messages: [{ role: "user", content: "oi" }],
        tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
      }),
    ).rejects.toThrow(/tool calling/);
  });

  it("a configuração pode corrigir o perfil quando o modelo sabe mais", async () => {
    // `qwen3-coder:30b` e `devstral` fazem tool calling de verdade. O perfil protege o caso comum;
    // sem esta saída ele bloquearia o caso bom.
    const calls = stubFetch(TOOL_COMPLETION);
    const provider = new OpenAiCompatibleProvider({
      ...OLLAMA,
      capabilities: { toolCalling: true },
    });

    await provider.run({
      model: "qwen3-coder:30b",
      messages: [{ role: "user", content: "oi" }],
      tools: [{ name: "t", description: "d", inputSchema: { type: "object" } }],
    });

    expect(JSON.parse(String(calls[0]?.init.body))).toHaveProperty("tools");
    // A correção é cirúrgica: o resto do perfil continua valendo.
    expect(provider.capabilities.vision).toBe(false);
  });

  it("perfil com tool calling manda as tools no formato `function`", async () => {
    const calls = stubFetch(TOOL_COMPLETION);
    await new OpenAiCompatibleProvider(OPENROUTER).run({
      model: "m",
      messages: [{ role: "user", content: "oi" }],
      tools: [{ name: "buscar_questao", description: "Busca", inputSchema: { type: "object" } }],
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as { tools: unknown[] };
    expect(body.tools).toEqual([
      {
        type: "function",
        function: { name: "buscar_questao", description: "Busca", parameters: { type: "object" } },
      },
    ]);
  });

  it("HTTP de erro vira `AiProviderError` com o corpo truncado", async () => {
    // Alguns endpoints devolvem uma página HTML inteira; jogar isso na mensagem enterraria a
    // única linha útil.
    stubFetch(null, { status: 429, body: "x".repeat(5_000) });

    await expect(
      new OpenAiCompatibleProvider(OPENROUTER).run({
        model: "m",
        messages: [{ role: "user", content: "oi" }],
      }),
    ).rejects.toThrow(/HTTP 429/);
  });

  it("com `retryMax`, o 429 de um endpoint remoto espera e tenta de novo; sem ele, o erro chega na hora", async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          attempts += 1;
          return Promise.resolve(
            attempts === 1
              ? new Response("devagar", { status: 429, headers: { "retry-after": "1" } })
              : new Response(JSON.stringify(TEXT_COMPLETION), { status: 200 }),
          );
        }),
      );

      const pending = new OpenAiCompatibleProvider({ ...OPENROUTER, retryMax: 2 }).run({
        model: "m",
        messages: [{ role: "user", content: "oi" }],
      });
      await vi.advanceTimersByTimeAsync(3_000);

      await expect(pending).resolves.toMatchObject({ text: expect.stringContaining("alternativa") });
      expect(attempts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("`extraBody` entra no corpo do pedido (OpenRouter: provider.data_collection)", async () => {
    const calls = stubFetch(TEXT_COMPLETION);

    await new OpenAiCompatibleProvider({ ...OPENROUTER, extraBody: { provider: { data_collection: "deny" } } }).run({
      model: "m",
      messages: [{ role: "user", content: "oi" }],
    });

    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ model: "m", provider: { data_collection: "deny" } });
  });

  it("falha de rede vira erro com o endereço, não um `TypeError: fetch failed`", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("ECONNREFUSED"))),
    );

    // O caso do Ollama desligado — o mais comum de todos.
    await expect(
      new OpenAiCompatibleProvider(OLLAMA).run({
        model: "qwen",
        messages: [{ role: "user", content: "oi" }],
      }),
    ).rejects.toThrow(/127\.0\.0\.1:11434/);
  });
});

describe("leitura da resposta", () => {
  it("texto, uso e parada", () => {
    const result = parseCompletion(TEXT_COMPLETION, "openrouter");

    expect(result.text).toBe("A alternativa correta é a **C**.");
    expect(result.toolCalls).toEqual([]);
    expect(result.usage).toEqual({ inputTokens: 412, outputTokens: 37 });
    expect(result.stopReason).toBe("end");
  });

  it("tool call com argumento decodificado", () => {
    const result = parseCompletion(TOOL_COMPLETION, "openrouter");

    expect(result.toolCalls).toEqual([
      { id: "call_a1", name: "buscar_questao", input: { id: "q-42" } },
    ]);
    expect(result.stopReason).toBe("tool_use");
    // `content: null` vira string vazia: quem consome não deve checar `null` a cada uso.
    expect(result.text).toBe("");
  });

  it("argumento que não é JSON vira objeto vazio, não exceção", () => {
    // Modelo faz isso. A validação de input da tool recusa com mensagem — melhor que derrubar o
    // turno inteiro.
    const result = parseCompletion(
      {
        choices: [
          {
            message: {
              tool_calls: [{ id: "c", function: { name: "t", arguments: "{id: q-42" } }],
            },
          },
        ],
      },
      "openrouter",
    );

    expect(result.toolCalls[0]?.input).toEqual({});
  });

  it("`finish_reason: length` é distinguido de fim normal", () => {
    // O painel precisa poder dizer "a resposta foi cortada" em vez de mostrar meia frase.
    const result = parseCompletion(
      { choices: [{ message: { content: "meia fra" }, finish_reason: "length" }] },
      "openrouter",
    );

    expect(result.stopReason).toBe("max_tokens");
  });

  it("Ollama sem `usage` não inventa contagem", () => {
    const result = parseCompletion(
      { choices: [{ message: { content: "oi" }, finish_reason: "stop" }] },
      "ollama",
    );

    expect(result.usage).toBeUndefined();
  });

  it("resposta sem escolha nenhuma é erro, não texto vazio", () => {
    expect(() => parseCompletion({ choices: [] }, "custom")).toThrow(AiProviderError);
  });
});

describe("turno com ferramenta, contra a regra da OpenAI", () => {
  /**
   * O endpoint como a OpenAI e o OpenRouter se comportam: uma mensagem `tool` só é aceita depois
   * de uma do assistente cujas `tool_calls` tragam aquele id. O Ollama é tolerante e aceita sem a
   * chamada — foi por isso que a verificação manual não pegou o 400.
   */
  function stubStrictEndpoint(responses: unknown[]) {
    const bodies: { messages: Record<string, unknown>[] }[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { messages: Record<string, unknown>[] };
        bodies.push(body);

        const answered = new Set<string>();
        for (const message of body.messages) {
          if (message["role"] === "assistant") {
            answered.clear();
            for (const call of (message["tool_calls"] ?? []) as { id: string }[]) {
              answered.add(call.id);
            }
          } else if (message["role"] === "tool" && !answered.has(String(message["tool_call_id"]))) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    message:
                      "Invalid parameter: messages with role 'tool' must be a response to a " +
                      "preceeding message with 'tool_calls'.",
                  },
                }),
                { status: 400, headers: { "content-type": "application/json" } },
              ),
            );
          }
        }

        return Promise.resolve(
          new Response(JSON.stringify(responses.shift()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );

    return bodies;
  }

  const readQuestion: AgentTool = {
    name: "buscar_questao",
    description: "Lê a questão pelo id, com enunciado e alternativas.",
    inputSchema: { type: "object" },
    execute: () => Promise.resolve("Enunciado: quanto é 2 + 2?"),
  };

  it("a segunda chamada leva as `tool_calls` do assistente, e o turno termina com resposta", async () => {
    const bodies = stubStrictEndpoint([TOOL_COMPLETION, TEXT_COMPLETION]);

    const outcome = await runAgentTurn({
      provider: new OpenAiCompatibleProvider(OPENROUTER),
      model: "openai/gpt-4o",
      tools: [readQuestion],
      context: EMPTY_CONTEXT,
      prompt: "Qual é a alternativa correta?",
    });

    expect(outcome.record.error).toBeUndefined();
    expect(outcome.record.state).toBe("DONE");
    expect(outcome.answer).toBe("A alternativa correta é a **C**.");

    // Sem texto, o assistente vai com `content: null`, que é o que a API documenta para a
    // mensagem que só chama ferramenta.
    const assistant = bodies[1]?.messages.find((message) => message["role"] === "assistant");
    expect(assistant).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_a1",
          type: "function",
          function: { name: "buscar_questao", arguments: '{"id":"q-42"}' },
        },
      ],
    });
  });

  it("o assistente que responde em texto continua indo sem `tool_calls`", async () => {
    const calls = stubFetch(TEXT_COMPLETION);
    await new OpenAiCompatibleProvider(OPENROUTER).run({
      model: "m",
      messages: [{ role: "assistant", content: "Olá." }],
    });

    const body = JSON.parse(String(calls[0]?.init.body)) as { messages: unknown[] };
    expect(body.messages[0]).toEqual({ role: "assistant", content: "Olá." });
  });
});

describe("resposta em JSON Schema (o árbitro de estrutura)", () => {
  it("manda o `response_format` quando o pedido traz o schema, e só então", async () => {
    const calls = stubFetch(TEXT_COMPLETION);
    const provider = new OpenAiCompatibleProvider(OLLAMA);
    const schema = { type: "object", properties: { natureza: { type: "string" } }, required: ["natureza"] };

    await provider.run({ model: "gemma3:12b", messages: [{ role: "user", content: "oi" }], jsonSchema: { name: "estrutura", schema } });
    await provider.run({ model: "gemma3:12b", messages: [{ role: "user", content: "oi" }] });

    const bodies = calls.map((call) => JSON.parse(String(call.init.body)) as Record<string, unknown>);
    expect(bodies[0]?.["response_format"]).toEqual({ type: "json_schema", json_schema: { name: "estrutura", strict: true, schema } });
    expect(bodies[1]).not.toHaveProperty("response_format");
  });
});

describe("o IA Hub", () => {
  const HUB = { baseUrl: "http://100.82.105.82:4000/v1", apiKey: "sk-hub-teste" };
  const hubError = (status: number, code: string) =>
    new Response(JSON.stringify({ error: { message: `erro ${code}`, code: String(status), provider_specific_fields: { code } } }), { status });

  /** Responde em sequência: cada chamada pega a próxima resposta. */
  function sequence(...responses: (() => Response)[]) {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Promise.resolve(responses[Math.min(bodies.length - 1, responses.length - 1)]!());
      }),
    );
    return bodies;
  }

  it("sem chave, o Hub falha na construção", () => {
    expect(() => new OpenAiCompatibleProvider({ ...HUB, apiKey: null })).toThrow(AiCredentialMissingError);
  });

  it("404 model_not_available: avisa e pede uma vez ao modelo local equivalente", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bodies = sequence(
      () => hubError(404, "model_not_available"),
      () => new Response(JSON.stringify(TEXT_COMPLETION), { status: 200 }),
    );
    const result = await new OpenAiCompatibleProvider({ ...HUB, localModels: { text: "llm-qwen3-14b", vision: "llm-visao-qwen3-vl" } }).run({
      model: "nuvem-claude-haiku-5-5",
      messages: [{ role: "user", content: "oi" }],
    });
    expect(result.text).toContain("alternativa");
    expect(bodies.map((body) => body["model"])).toEqual(["nuvem-claude-haiku-5-5", "llm-qwen3-14b"]);
    expect(warn.mock.calls[0]?.[0]).toContain("modelo indisponível no IA Hub");
    warn.mockRestore();
  });

  it("com imagem, a reserva é o modelo de visão", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bodies = sequence(
      () => hubError(404, "model_not_available"),
      () => new Response(JSON.stringify(TEXT_COMPLETION), { status: 200 }),
    );
    await new OpenAiCompatibleProvider(HUB).run({
      model: "nuvem-gemini-2-5-flash",
      messages: [{ role: "user", content: "leia", images: [{ mimeType: "image/png", data: new Uint8Array([1, 2]) }] }],
    });
    expect(bodies[1]?.["model"]).toBe("llm-visao-qwen3-vl");
  });

  it("403 de permissão não tenta de novo, mesmo com retryMax", async () => {
    const bodies = sequence(() => hubError(403, "cloud_not_allowed"));
    await expect(
      new OpenAiCompatibleProvider({ ...HUB, retryMax: 3 }).run({ model: "nuvem-gpt-4o", messages: [{ role: "user", content: "oi" }] }),
    ).rejects.toThrow(/não tem permissão/);
    expect(bodies).toHaveLength(1);
  });

  it("503 project_paused espera o Retry-After e tenta de novo, sem gastar as tentativas do 5xx", async () => {
    vi.useFakeTimers();
    try {
      const bodies = sequence(
        () => new Response(JSON.stringify({ error: { message: "project_paused" } }), { status: 503, headers: { "retry-after": "5" } }),
        () => new Response(JSON.stringify(TEXT_COMPLETION), { status: 200 }),
      );
      const pending = new OpenAiCompatibleProvider({ ...HUB, retryMax: 0 }).run({ model: "llm-qwen3-14b", messages: [{ role: "user", content: "oi" }] });
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(pending).resolves.toMatchObject({ text: expect.stringContaining("alternativa") });
      expect(bodies).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("504 generation_timeout não repete o mesmo pedido, mesmo com retryMax, e pede para dividir", async () => {
    const bodies = sequence(() => hubError(504, "generation_timeout"));
    await expect(
      new OpenAiCompatibleProvider({ ...HUB, retryMax: 3 }).run({ model: "llm-qwen3-14b", messages: [{ role: "user", content: "oi" }] }),
    ).rejects.toThrow(/900 s.*divida/);
    expect(bodies).toHaveLength(1);
  });

  it("a mensagem de erro do Hub nunca leva a chave", async () => {
    sequence(() => hubError(403, "permission_denied"));
    const error = await new OpenAiCompatibleProvider(HUB)
      .run({ model: "llm-forte", messages: [{ role: "user", content: "oi" }] })
      .then(() => null, (caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(AiProviderError);
    expect(String(error?.message)).not.toContain("sk-hub-teste");
  });
});
