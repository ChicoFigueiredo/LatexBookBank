import { describe, expect, it, vi } from "vitest";

import { watchHubQueue } from "@infrastructure/ai/ia-hub-queue";

import {
  describeHubQueue,
  iaHubErrorKind,
  isIaHubUrl,
  isTailnetHost,
  localEquivalent,
  pausedWaitMs,
} from "@modules/agents/domain/ia-hub";

/** O IA Hub do cerebro: endereço na tailnet, erros próprios e o modelo local de reserva. */

describe("a tailnet", () => {
  it("100.64.0.0/10 e *.ts.net são a tailnet; o resto não", () => {
    for (const host of ["100.82.105.82", "100.64.0.1", "100.127.255.255", "cerebro.tailaf0880.ts.net"]) {
      expect(isTailnetHost(host), host).toBe(true);
    }
    for (const host of ["100.63.0.1", "100.128.0.1", "10.0.0.1", "127.0.0.1", "openrouter.ai", "100.82.105"]) {
      expect(isTailnetHost(host), host).toBe(false);
    }
    expect(isIaHubUrl("http://100.82.105.82:4000/v1")).toBe(true);
    expect(isIaHubUrl("http://cerebro.tailaf0880.ts.net:4000/v1")).toBe(true);
    expect(isIaHubUrl("https://openrouter.ai/api/v1")).toBe(false);
    expect(isIaHubUrl("não é url")).toBe(false);
  });
});

describe("os erros do Hub", () => {
  it("404 model_not_available: o modelo da nuvem sem chave (o corpo real do Hub)", () => {
    const body = JSON.stringify({
      error: {
        message: "litellm.NotFoundError: The model 'nuvem-claude-haiku-5-5' is not available",
        type: "invalid_request_error",
        code: "404",
        provider_specific_fields: { code: "model_not_available" },
      },
    });
    expect(iaHubErrorKind(404, body)).toBe("model_not_available");
  });

  it("403 é falta de permissão; 503 project_paused é o modo foco; o resto é erro comum", () => {
    expect(iaHubErrorKind(403, JSON.stringify({ error: { code: "cloud_not_allowed" } }))).toBe("not_allowed");
    expect(iaHubErrorKind(403, JSON.stringify({ error: { provider_specific_fields: { code: "permission_denied" } } }))).toBe("not_allowed");
    expect(iaHubErrorKind(503, JSON.stringify({ error: { message: "project_paused: modo foco" } }))).toBe("paused");
    expect(iaHubErrorKind(503, "Service Unavailable")).toBeNull();
    expect(iaHubErrorKind(404, "not found")).toBeNull();
    expect(iaHubErrorKind(400, JSON.stringify({ error: { message: "Invalid model name" } }))).toBeNull();
  });

  it("o modo foco espera o Retry-After, ou 30 s", () => {
    expect(pausedWaitMs("45")).toBe(45_000);
    expect(pausedWaitMs(null)).toBe(30_000);
    expect(pausedWaitMs("lixo")).toBe(30_000);
  });
});

describe("o modelo local de reserva", () => {
  it("um nuvem-* vira a Capacidade local de texto ou de visão; o local fica", () => {
    expect(localEquivalent("nuvem-claude-haiku-5-5", false)).toBe("llm-qwen3-14b");
    expect(localEquivalent("nuvem-qwen4-35b-a3b", true)).toBe("llm-visao-qwen3-vl");
    expect(localEquivalent("nuvem-x", true, { text: "a", vision: "b" })).toBe("b");
    expect(localEquivalent("llm-qwen3-14b", false)).toBeNull();
  });
});

describe("o teto e a fila do Hub", () => {
  it("504 generation_timeout é o teto de 900 s; 504 sem esse código é erro comum", () => {
    expect(iaHubErrorKind(504, JSON.stringify({ error: { code: "generation_timeout" } }))).toBe("generation_timeout");
    expect(iaHubErrorKind(504, "Gateway Timeout")).toBeNull();
  });

  it("descreve a espera: na fila, carregando o modelo, gerando", () => {
    expect(describeHubQueue({ loaded: ["llm-qwen3-14b"], queue: [{ mine: false }, { mine: false }, { mine: true }], ahead_of_you: 2 }, "llm-visao-qwen3-vl")).toBe("na fila (2 à frente)");
    expect(describeHubQueue({ loaded: ["llm-qwen3-14b"], queue: [{ mine: true }], ahead_of_you: 0 }, "llm-visao-qwen3-vl")).toBe("carregando o modelo");
    expect(describeHubQueue({ loaded: [{ model: "llm-visao-qwen3-vl" }], running: { mine: true }, queue: [] }, "llm-visao-qwen3-vl")).toBe("gerando");
    expect(describeHubQueue({ loaded: [], running: { mine: true }, queue: [] }, "llm-visao-qwen3-vl")).toBe("carregando o modelo");
    expect(describeHubQueue({ loaded: [], running: { mine: false }, queue: [] }, "x")).toBeNull();
  });
});

describe("o vigia da fila", () => {
  it("diz só quando muda, e para em silêncio quando a fila não existe (404)", async () => {
    vi.useFakeTimers();
    try {
      const filas = [
        { queue: [{ mine: false }, { mine: true }], ahead_of_you: 1 },
        { queue: [{ mine: false }, { mine: true }], ahead_of_you: 1 },
        { loaded: [], running: { mine: true }, queue: [] },
      ];
      let call = 0;
      const fakeFetch = (async () => {
        const fila = filas[call++];
        return fila ? new Response(JSON.stringify(fila), { status: 200 }) : new Response("{}", { status: 404 });
      }) as unknown as typeof fetch;
      const seen: string[] = [];
      watchHubQueue({ url: "http://hub/v1/fila", key: "k", onStatus: (s) => seen.push(s) }, "m", { firstDelayMs: 10, everyMs: 10, fetch: fakeFetch });
      await vi.advanceTimersByTimeAsync(200);
      expect(seen).toEqual(["na fila (1 à frente)", "carregando o modelo"]);
      expect(call).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
