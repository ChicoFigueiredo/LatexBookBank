import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "../proxy";

/**
 * O `proxy.ts` diante do servidor MCP (ADR 0015).
 *
 * O Caddy da VPS reescreve `Host` e `Origin` para o endereço local antes de chegar aqui. O que o
 * proxy precisa deixar passar: o pedido do claude.ai (servidor para servidor, **sem** `Origin`) em
 * `/api/mcp`, `/api/oauth/*` e `/.well-known/*`, e o POST do consentimento (do navegador do dono,
 * com o `Origin` já reescrito). O que continua barrado: `Host` e `Origin` de fora.
 */

const LOCAL = "127.0.0.1:28080";

function request(
  path: string,
  init: { method?: string; headers?: Record<string, string> } = {},
): NextRequest {
  return new NextRequest(`http://${LOCAL}${path}`, {
    method: init.method ?? "GET",
    headers: { host: LOCAL, ...init.headers },
  });
}

const passes = (response: Response) => response.headers.get("x-middleware-next") === "1";

describe("o que o servidor MCP precisa que passe", () => {
  it("POST sem Origin (claude.ai e Claude Code) passa em /api/mcp e /api/oauth/*", () => {
    for (const path of ["/api/mcp", "/api/oauth/token", "/api/oauth/register", "/api/oauth/revoke"]) {
      expect(passes(proxy(request(path, { method: "POST" }))), path).toBe(true);
    }
  });

  it("os documentos .well-known passam, com e sem o sufixo /api/mcp", () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/api/mcp",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/api/mcp",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/api/mcp",
      "/api/mcp/.well-known/openid-configuration",
    ]) {
      expect(passes(proxy(request(path))), path).toBe(true);
    }
  });

  it("o POST do consentimento passa com o Origin que o Caddy reescreveu", () => {
    const response = proxy(
      request("/oauth/autorizar/decidir", {
        method: "POST",
        headers: { origin: `http://${LOCAL}`, "sec-fetch-site": "same-origin" },
      }),
    );
    expect(passes(response)).toBe(true);
  });

  it("a navegação de outro site até a tela de consentimento (GET) passa", () => {
    const response = proxy(
      request("/oauth/autorizar?client_id=x", { headers: { "sec-fetch-site": "cross-site" } }),
    );
    expect(passes(response)).toBe(true);
  });
});

describe("o que continua barrado", () => {
  it("Host que não é desta máquina: 403, mesmo em /api/mcp", () => {
    const response = proxy(
      new NextRequest("http://evil.example/api/mcp", { method: "POST", headers: { host: "evil.example" } }),
    );
    expect(response.status).toBe(403);
  });

  it("POST do consentimento com Origin de outro site: 403", () => {
    const response = proxy(
      request("/oauth/autorizar/decidir", { method: "POST", headers: { origin: "https://evil.example" } }),
    );
    expect(response.status).toBe(403);
  });

  it("POST do consentimento marcado como cross-site pelo navegador: 403", () => {
    const response = proxy(
      request("/oauth/autorizar/decidir", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }),
    );
    expect(response.status).toBe(403);
  });
});
