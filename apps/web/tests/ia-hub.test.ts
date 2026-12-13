import { describe, expect, it } from "vitest";

import {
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
