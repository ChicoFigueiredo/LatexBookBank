import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * O fluxo OAuth do servidor MCP de ponta a ponta, contra um SQLite descartável (ADR 0015):
 * registro → autorização com PKCE (o clique do dono) → token → chamada MCP → refresh rotativo →
 * revogação. E as recusas: sem token, vencido, revogado, PKCE errado, `redirect_uri` diferente,
 * código reusado.
 */

const BASE = "https://lbr.chicofigueiredo.com.br";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const SECRET = "segredo-do-teste";

let dispose: () => Promise<void>;
let clock = new Date("2026-12-05T12:00:00Z");

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});

afterAll(async () => {
  await dispose();
});

async function kit() {
  const { PrismaOAuthStore } = await import("@modules/mcp/infrastructure/prisma-oauth-store");
  const http = await import("@modules/mcp/infrastructure/oauth-http");
  const consent = await import("@modules/mcp/infrastructure/consent-http");
  const mcp = await import("@modules/mcp/infrastructure/mcp-http");
  const authorize = await import("@modules/mcp/application/authorize");
  const services = await import("@modules/mcp/infrastructure/mcp-services");
  const { challengeFromVerifier } = await import("@modules/mcp/domain/pkce");

  const store = new PrismaOAuthStore();
  const now = () => clock;
  const oauth = { store, baseUrl: BASE, now };
  const authorizeDeps = { store, baseUrl: BASE, now, consentSecret: SECRET };

  const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
    new Request(`http://127.0.0.1:28080${path}`, { method: "POST", body, headers });

  const form = (values: Record<string, string>) =>
    post("/api/oauth/token", new URLSearchParams(values).toString(), {
      "content-type": "application/x-www-form-urlencoded",
    });

  async function register(redirectUris = [CALLBACK]) {
    const response = await http.handleRegisterHttp(
      post("/api/oauth/register", JSON.stringify({ client_name: "Claude", redirect_uris: redirectUris }), {
        "content-type": "application/json",
      }),
      oauth,
    );
    return { response, body: (await response.json()) as Record<string, string> };
  }

  const challenge = challengeFromVerifier(VERIFIER);

  const authParams = (clientId: string, extra: Record<string, string> = {}) => ({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "estado-123",
    resource: `${BASE}/api/mcp`,
    ...extra,
  });

  /** A tela abre (GET) e o dono clica (POST): devolve a URL de volta ao app. */
  async function authorizeAs(
    params: Record<string, string>,
    intent: "allow" | "deny" = "allow",
    headers: Record<string, string> = { "sec-fetch-site": "same-origin" },
  ) {
    const check = await authorize.checkAuthorizeRequest(
      authorizeDeps,
      authorize.extractAuthorizeParams(new URLSearchParams(params)),
      { fetchMetadata: false },
    );
    if (!check.ok) return { check, response: null, location: null };

    const ticket = authorize.issueConsentTicket(authorizeDeps, check.request);
    const body = new FormData();
    for (const [name, value] of Object.entries(params)) body.set(name, value);
    body.set("ticket", ticket);
    body.set("intent", intent);

    const response = await consent.handleDecisionHttp(
      post("/oauth/autorizar/decidir", body, headers),
      authorizeDeps,
    );
    return { check, response, location: response.headers.get("location") };
  }

  async function connect() {
    const { body: client } = await register();
    const clientId = client["client_id"] as string;
    const { location } = await authorizeAs(authParams(clientId));
    const code = new URL(location as string).searchParams.get("code") as string;
    const response = await http.handleTokenHttp(
      form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: VERIFIER,
        resource: `${BASE}/api/mcp`,
      }),
      oauth,
    );
    return {
      clientId,
      code,
      response,
      tokens: (await response.clone().json()) as Record<string, string | number>,
    };
  }

  const callMcp = (token: string | null, message: unknown, path = "/api/mcp") =>
    mcp.handleMcpRequest(
      new Request(`http://127.0.0.1:28080${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(message),
      }),
      { store, baseUrl: BASE, now, services: services.mcpServices },
    );

  const listLibraries = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "listar_bibliotecas", arguments: {} },
  };

  return { http, oauth, store, register, authParams, authorizeAs, connect, form, callMcp, listLibraries, post, mcp, consent };
}

describe("o fluxo completo", () => {
  it("registra, autoriza com PKCE, troca por token, chama o MCP, renova e revoga", async () => {
    clock = new Date("2026-12-05T12:00:00Z");
    const k = await kit();

    // 1. Registro dinâmico: cliente público, sem segredo.
    const { response: registered, body: client } = await k.register();
    expect(registered.status).toBe(201);
    expect(client["client_id"]).toMatch(/^lbr_cli_/);
    expect(client["token_endpoint_auth_method"]).toBe("none");

    // 2. O dono clica em Permitir: volta ao app com código, state e iss.
    const authorized = await k.authorizeAs(k.authParams(client["client_id"] as string));
    expect(authorized.response?.status).toBe(303);
    const back = new URL(authorized.location as string);
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("estado-123");
    expect(back.searchParams.get("iss")).toBe(BASE);
    const code = back.searchParams.get("code") as string;
    expect(code).toMatch(/^lbr_ac_/);

    // 3. Troca o código por tokens.
    const exchanged = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: client["client_id"] as string,
        code_verifier: VERIFIER,
        resource: `${BASE}/api/mcp`,
      }),
      k.oauth,
    );
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("cache-control")).toBe("no-store");
    const tokens = (await exchanged.json()) as Record<string, string | number>;
    expect(tokens["token_type"]).toBe("Bearer");
    expect(tokens["expires_in"]).toBe(3600);
    const access = tokens["access_token"] as string;
    const refresh = tokens["refresh_token"] as string;

    // 4. O MCP responde com o token.
    const called = await k.callMcp(access, k.listLibraries);
    expect(called.status).toBe(200);
    const result = (await called.json()) as { result: { content: { text: string }[] } };
    expect(result.result.content[0]?.text).toContain("biblioteca");

    // 5. Refresh rotativo: o token novo vale, o antigo deixa de valer.
    const refreshed = await k.http.handleTokenHttp(
      k.form({ grant_type: "refresh_token", refresh_token: refresh, client_id: client["client_id"] as string }),
      k.oauth,
    );
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as Record<string, string>;
    expect(next["access_token"]).not.toBe(access);
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(401);
    expect((await k.callMcp(next["access_token"] as string, k.listLibraries)).status).toBe(200);

    // Reusar o refresh antigo é sinal de vazamento: nega e derruba a conexão inteira.
    const replay = await k.http.handleTokenHttp(
      k.form({ grant_type: "refresh_token", refresh_token: refresh, client_id: client["client_id"] as string }),
      k.oauth,
    );
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as Record<string, string>)["error"]).toBe("invalid_grant");
    expect((await k.callMcp(next["access_token"] as string, k.listLibraries)).status).toBe(401);
  });

  it("revoga pelo endpoint do protocolo, e só o cliente dono do token revoga", async () => {
    const k = await kit();
    const { clientId, tokens } = await k.connect();
    const access = tokens["access_token"] as string;

    const other = (await k.register()).body["client_id"] as string;
    const foreign = await k.http.handleRevokeHttp(
      k.post("/api/oauth/revoke", new URLSearchParams({ token: access, client_id: other }).toString(), {
        "content-type": "application/x-www-form-urlencoded",
      }),
      k.oauth,
    );
    expect(foreign.status).toBe(200);
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(200);

    const own = await k.http.handleRevokeHttp(
      k.post("/api/oauth/revoke", new URLSearchParams({ token: access, client_id: clientId }).toString(), {
        "content-type": "application/x-www-form-urlencoded",
      }),
      k.oauth,
    );
    expect(own.status).toBe(200);
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(401);
  });

  it("revogar pela tela (a conexão sai da lista) vale na hora", async () => {
    const k = await kit();
    const { listConnections, revokeConnection } = await import("@modules/mcp/application/connections");
    const { tokens } = await k.connect();

    const before = await listConnections(k.store, clock);
    const mine = before.find((grant) => grant.clientName === "Claude");
    expect(mine).toBeDefined();

    await revokeConnection(k.store, mine!.id, clock);
    expect((await k.callMcp(tokens["access_token"] as string, k.listLibraries)).status).toBe(401);
    expect((await listConnections(k.store, clock)).some((grant) => grant.id === mine!.id)).toBe(false);
  });
});

describe("recusas do MCP", () => {
  it("sem token: 401 com Bearer e o endereço dos metadados, nunca Basic", async () => {
    const k = await kit();
    const response = await k.callMcp(null, k.listLibraries);
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge.startsWith("Bearer ")).toBe(true);
    expect(challenge).not.toMatch(/basic/i);
    expect(challenge).toContain(`${BASE}/.well-known/oauth-protected-resource/api/mcp`);
  });

  it("token inventado ou de outro formato: 401 invalid_token", async () => {
    const k = await kit();
    const response = await k.callMcp("lbr_at_inventado", k.listLibraries);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("token vencido: 401", async () => {
    clock = new Date("2026-12-05T12:00:00Z");
    const k = await kit();
    const { tokens } = await k.connect();
    const access = tokens["access_token"] as string;
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(200);

    clock = new Date("2026-12-05T13:00:01Z");
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(401);
    clock = new Date("2026-12-05T12:00:00Z");
  });

  it("chave na URL é recusada; GET e DELETE não são aceitos", async () => {
    const k = await kit();
    const inUrl = await k.callMcp("qualquer", k.listLibraries, "/api/mcp?access_token=abc");
    expect(inUrl.status).toBe(400);

    const get = await k.mcp.handleMcpRequest(new Request("http://127.0.0.1:28080/api/mcp"), {
      store: k.store,
      baseUrl: BASE,
      now: () => clock,
      services: () => {
        throw new Error("não devia montar serviços");
      },
    });
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });
});

describe("recusas do OAuth", () => {
  it("PKCE errado: invalid_grant, e o código fica queimado", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { location } = await k.authorizeAs(k.authParams(clientId));
    const code = new URL(location as string).searchParams.get("code") as string;

    const wrong = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: `${VERIFIER}errado`,
      }),
      k.oauth,
    );
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as Record<string, string>)["error"]).toBe("invalid_grant");

    const retry = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: VERIFIER,
      }),
      k.oauth,
    );
    expect(retry.status).toBe(400);
  });

  it("redirect_uri diferente na troca: invalid_grant", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { location } = await k.authorizeAs(k.authParams(clientId));
    const code = new URL(location as string).searchParams.get("code") as string;

    const response = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://evil.example/cb",
        client_id: clientId,
        code_verifier: VERIFIER,
      }),
      k.oauth,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as Record<string, string>)["error"]).toBe("invalid_grant");
  });

  it("código reusado: invalid_grant e a conexão que ele abriu é derrubada", async () => {
    const k = await kit();
    const { clientId, code, tokens } = await k.connect();
    const access = tokens["access_token"] as string;
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(200);

    const again = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: VERIFIER,
      }),
      k.oauth,
    );
    expect(again.status).toBe(400);
    expect((await k.callMcp(access, k.listLibraries)).status).toBe(401);
  });

  it("código vencido: invalid_grant", async () => {
    clock = new Date("2026-12-05T12:00:00Z");
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { location } = await k.authorizeAs(k.authParams(clientId));
    const code = new URL(location as string).searchParams.get("code") as string;

    clock = new Date("2026-12-05T12:06:00Z");
    const response = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: VERIFIER,
      }),
      k.oauth,
    );
    expect(response.status).toBe(400);
    clock = new Date("2026-12-05T12:00:00Z");
  });

  it("client_id desconhecido na troca: 400 (nunca 401, que o fail2ban conta)", async () => {
    const k = await kit();
    const response = await k.http.handleTokenHttp(
      k.form({
        grant_type: "authorization_code",
        code: "lbr_ac_x",
        redirect_uri: CALLBACK,
        client_id: "lbr_cli_inexistente",
        code_verifier: VERIFIER,
      }),
      k.oauth,
    );
    expect(response.status).toBe(400);
  });

  it("registro recusa endereço de retorno inseguro", async () => {
    const k = await kit();
    const { response } = await k.register(["http://exemplo.com/cb"]);
    expect(response.status).toBe(400);
  });
});

describe("a tela de consentimento", () => {
  it("redirect_uri que não é o registrado: erro na página, sem redirecionar", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { check } = await k.authorizeAs(k.authParams(clientId, { redirect_uri: "https://evil.example/cb" }));
    expect(check.ok).toBe(false);
    expect(!check.ok && check.kind).toBe("page");
  });

  it("PKCE ausente ou plain: o erro volta ao app com state", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;

    const params = k.authParams(clientId);
    const { code_challenge: _drop, ...semPkce } = params;
    const missing = await k.authorizeAs(semPkce);
    expect(!missing.check.ok && missing.check.kind).toBe("redirect");

    const plain = await k.authorizeAs(k.authParams(clientId, { code_challenge_method: "plain" }));
    expect(!plain.check.ok && plain.check.kind).toBe("redirect");
  });

  it("resource de outro servidor é recusado", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { check } = await k.authorizeAs(k.authParams(clientId, { resource: "https://outro.example/mcp" }));
    expect(!check.ok && check.kind === "redirect" && check.error).toBe("invalid_target");
  });

  it("Negar volta com access_denied, state e iss, sem criar código", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;
    const { location } = await k.authorizeAs(k.authParams(clientId), "deny");
    const back = new URL(location as string);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("estado-123");
    expect(back.searchParams.get("iss")).toBe(BASE);
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("o clique de outro site ou sem bilhete válido não gera código", async () => {
    const k = await kit();
    const clientId = (await k.register()).body["client_id"] as string;

    const cross = await k.authorizeAs(k.authParams(clientId), "allow", { "sec-fetch-site": "cross-site" });
    expect(cross.response?.status).toBe(403);

    const body = new FormData();
    for (const [name, value] of Object.entries(k.authParams(clientId))) body.set(name, value);
    body.set("ticket", "bilhete-falso");
    body.set("intent", "allow");
    const forged = await k.consent.handleDecisionHttp(
      k.post("/oauth/autorizar/decidir", body, { "sec-fetch-site": "same-origin" }),
      { store: k.store, baseUrl: BASE, now: () => clock, consentSecret: SECRET },
    );
    expect(forged.status).toBe(400);
    expect(forged.headers.get("location")).toBeNull();
  });

  it("o bilhete de um pedido não serve para outro (PKCE ou state trocados)", async () => {
    const k = await kit();
    const { extractAuthorizeParams, checkAuthorizeRequest, issueConsentTicket } = await import(
      "@modules/mcp/application/authorize"
    );
    const clientId = (await k.register()).body["client_id"] as string;
    const deps = { store: k.store, baseUrl: BASE, now: () => clock, consentSecret: SECRET };

    const original = k.authParams(clientId);
    const check = await checkAuthorizeRequest(deps, extractAuthorizeParams(new URLSearchParams(original)), {
      fetchMetadata: false,
    });
    if (!check.ok) throw new Error("pedido válido recusado");
    const ticket = issueConsentTicket(deps, check.request);

    // O atacante troca o challenge pelo dele, mantendo o bilhete que o dono viu.
    const tampered = { ...original, code_challenge: "A".repeat(43) };
    const body = new FormData();
    for (const [name, value] of Object.entries(tampered)) body.set(name, value);
    body.set("ticket", ticket);
    body.set("intent", "allow");
    const response = await k.consent.handleDecisionHttp(
      k.post("/oauth/autorizar/decidir", body, { "sec-fetch-site": "same-origin" }),
      deps,
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("documentos de descoberta", () => {
  it("respondem em todas as URLs sondadas, com a base pública", async () => {
    const { handleWellKnownHttp } = await import("@modules/mcp/infrastructure/oauth-http");

    for (const [doc, rest] of [
      ["oauth-protected-resource", []],
      ["oauth-protected-resource", ["api", "mcp"]],
      ["oauth-authorization-server", []],
      ["oauth-authorization-server", ["api", "mcp"]],
      ["openid-configuration", []],
      ["openid-configuration", ["api", "mcp"]],
    ] as const) {
      const response = handleWellKnownHttp(BASE, doc, rest);
      expect(response.status, `${doc}/${rest.join("/")}`).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).toContain(BASE);
    }

    expect(handleWellKnownHttp(BASE, "outro", []).status).toBe(404);
    expect(handleWellKnownHttp(BASE, "openid-configuration", ["x"]).status).toBe(404);
  });
});
