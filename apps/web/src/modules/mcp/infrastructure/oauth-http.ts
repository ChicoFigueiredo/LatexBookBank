import { revokeByToken } from "../application/connections";
import type { OAuthStore } from "../application/oauth-store";
import { registerClient } from "../application/register-client";
import { handleTokenRequest, type TokenInput } from "../application/token";
import {
  authorizationServerDocument,
  protectedResourceDocument,
} from "../domain/oauth-endpoints";

/**
 * As pontas HTTP do OAuth fora da senha do Caddy (ADR 0015): `/api/oauth/{register,token,revoke}` e
 * os documentos `/.well-known/*`. Funções de `Request` para `Response`, sem Next: as rotas de `app/`
 * só as chamam, e os testes as exercitam direto.
 *
 * Nenhuma delas emite credencial por si. Quem emite o **código** é o clique do dono na tela de
 * consentimento (`decideAuthorization`); aqui o código só é trocado por token, com o PKCE.
 */

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;
const BODY_MAX_CHARS = 32 * 1024;

export interface OAuthHttpDeps {
  readonly store: OAuthStore;
  readonly baseUrl: string;
  readonly now: () => Date;
}

const json = (body: unknown, status = 200, headers: HeadersInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...NO_STORE, ...headers },
  });

const oauthError = (status: number, error: string, description: string): Response =>
  json({ error, error_description: description }, status);

/** O corpo como texto, com teto: um POST sem fim não pode ocupar a memória. */
async function readBody(request: Request): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > BODY_MAX_CHARS * 4) return null;
  const text = await request.text();
  return text.length > BODY_MAX_CHARS ? null : text;
}

/** O corpo `application/x-www-form-urlencoded` (ou JSON, que alguns clientes mandam). */
async function readParams(request: Request): Promise<Record<string, string> | "too_large"> {
  const text = await readBody(request);
  if (text === null) return "too_large";

  const type = request.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === "string") out[key] = value;
        }
      }
    } catch {
      // Corpo ilegível vira "sem parâmetros", e a validação do passo seguinte responde.
    }
    return out;
  }
  for (const [key, value] of new URLSearchParams(text)) {
    // O primeiro valor vale; parâmetro repetido não troca o que veio antes.
    if (!(key in out)) out[key] = value;
  }
  return out;
}

export async function handleTokenHttp(request: Request, deps: OAuthHttpDeps): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError(405, "invalid_request", "Use POST.");
  }
  const params = await readParams(request);
  if (params === "too_large") return oauthError(413, "invalid_request", "Corpo grande demais.");

  const input: TokenInput = {
    grant_type: params["grant_type"],
    code: params["code"],
    redirect_uri: params["redirect_uri"],
    client_id: params["client_id"],
    code_verifier: params["code_verifier"],
    refresh_token: params["refresh_token"],
    resource: params["resource"],
  };

  const result = await handleTokenRequest(deps, input);
  return result.ok ? json(result.body) : oauthError(result.status, result.error, result.description);
}

export async function handleRegisterHttp(request: Request, deps: OAuthHttpDeps): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError(405, "invalid_request", "Use POST.");
  }
  const text = await readBody(request);
  if (text === null) return oauthError(413, "invalid_client_metadata", "Corpo grande demais.");

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return oauthError(400, "invalid_client_metadata", "O corpo precisa ser JSON.");
  }

  const result = await registerClient(deps, body);
  return result.ok
    ? json(result.client, 201)
    : oauthError(result.status, result.error, result.description);
}

/** RFC 7009: responde 200 conhecido o token ou não, e só revoga o do cliente que o apresenta. */
export async function handleRevokeHttp(request: Request, deps: OAuthHttpDeps): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError(405, "invalid_request", "Use POST.");
  }
  const params = await readParams(request);
  if (params === "too_large") return oauthError(413, "invalid_request", "Corpo grande demais.");

  const token = params["token"];
  if (token === undefined || token === "") {
    return oauthError(400, "invalid_request", "token é obrigatório.");
  }
  await revokeByToken(deps.store, token, params["client_id"], deps.now());
  return new Response(null, { status: 200, headers: NO_STORE });
}

const WELL_KNOWN_DOCS = ["oauth-protected-resource", "oauth-authorization-server", "openid-configuration"] as const;

/** Os metadados são públicos de propósito: o app cliente os lê antes de ter credencial nenhuma. */
const CORS = { "Access-Control-Allow-Origin": "*" } as const;

/**
 * Responde `/.well-known/<doc>` e as variantes com o caminho do recurso: `…/api/mcp`
 * (RFC 9728 e RFC 8414 acrescentam o caminho) e `/api/mcp/.well-known/<doc>` (como o OpenID
 * Connect Discovery faz). `rest` é o que vem depois do nome do documento.
 */
export function handleWellKnownHttp(
  baseUrl: string,
  doc: string,
  rest: readonly string[],
): Response {
  const known = (WELL_KNOWN_DOCS as readonly string[]).includes(doc);
  const viaMcpPath = rest.length === 0 || (rest.length === 2 && rest[0] === "api" && rest[1] === "mcp");
  if (!known || !viaMcpPath) {
    return json({ error: "not_found" }, 404, CORS);
  }

  const body =
    doc === "oauth-protected-resource"
      ? protectedResourceDocument(baseUrl)
      : authorizationServerDocument(baseUrl);
  return json(body, 200, { ...CORS, "Cache-Control": "public, max-age=300" });
}

export const wellKnownPreflight = (): Response =>
  new Response(null, {
    status: 204,
    headers: {
      ...CORS,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, MCP-Protocol-Version",
    },
  });
