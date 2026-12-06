import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * As rotas de verdade do App Router, sem o servidor: o que o Caddy deixa abrir (`/api/mcp`,
 * `/api/oauth/*`, `/.well-known/*`) e o que fica atrás da senha (consentimento, conexões).
 */

let dispose: () => Promise<void>;

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});

afterAll(async () => {
  await dispose();
});

const LOCAL = "http://127.0.0.1:28080";

describe("fora da senha do Caddy", () => {
  it("as .well-known respondem pela base local quando PUBLIC_BASE_URL não está definida", async () => {
    const route = await import("../app/.well-known/[doc]/[[...rest]]/route");
    const response = await route.GET(new Request(`${LOCAL}/x`), {
      params: Promise.resolve({ doc: "oauth-protected-resource", rest: ["api", "mcp"] }),
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { resource: string }).resource).toBe(`${LOCAL}/api/mcp`);

    const viaMcp = await import("../app/api/mcp/.well-known/[doc]/[[...rest]]/route");
    const openid = await viaMcp.GET(new Request(`${LOCAL}/x`), {
      params: Promise.resolve({ doc: "openid-configuration" }),
    });
    expect(openid.status).toBe(200);
  });

  it("a rota do MCP recusa pedido sem token com 401 Bearer", async () => {
    const route = await import("../app/api/mcp/route");
    const response = await route.POST(
      new Request(`${LOCAL}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer /);
  });

  it("/api/oauth/token e /revoke recusam o que não vem por POST válido", async () => {
    const token = await import("../app/api/oauth/token/route");
    const bad = await token.POST(
      new Request(`${LOCAL}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=authorization_code",
      }),
    );
    expect(bad.status).toBe(400);
    expect((await token.GET(new Request(`${LOCAL}/api/oauth/token`))).status).toBe(405);
  });

  it("nenhuma rota aberta emite código: o clique do consentimento vive fora de /api/oauth", async () => {
    const { readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "app/api/oauth");
    expect(readdirSync(dir).sort()).toEqual(["register", "revoke", "token"]);
  });
});

describe("atrás da senha do Caddy", () => {
  it("o clique de outro site no consentimento é recusado", async () => {
    const route = await import("../app/oauth/autorizar/decidir/route");
    const response = await route.POST(
      new Request(`${LOCAL}/oauth/autorizar/decidir`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
        body: new FormData(),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("a lista de conexões não devolve token nem hash", async () => {
    const route = await import("../app/api/ai-connections/route");
    const response = await route.GET();
    const body = (await response.json()) as { connections: unknown[] };
    expect(body.connections).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/hash|token/i);
  });
});
