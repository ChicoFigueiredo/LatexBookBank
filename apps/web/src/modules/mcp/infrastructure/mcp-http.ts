import "server-only";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { authenticateAccessToken } from "../application/connections";
import type { OAuthStore } from "../application/oauth-store";
import { endpointsFor } from "../domain/oauth-endpoints";
import { bearerFromHeader } from "../domain/tokens";
import { buildMcpServer } from "../tools/mcp-server";
import type { McpServices } from "./mcp-services";

/**
 * A ponta HTTP do MCP (ADR 0015): Streamable HTTP **sem sessão**, uma instância do servidor por
 * pedido, respostas em JSON simples (sem SSE), que passam bem pelo túnel e pelo Caddy.
 *
 * O que decide é o token, e só ele: este caminho está **fora** da senha do Caddy. Por isso:
 *
 * - todo pedido leva `Authorization: Bearer`, conferido no banco (hash, validade, revogação);
 * - o 401 é sempre `Bearer` — nunca `Basic`: o fail2ban da VPS bane por 401 com `Basic realm`;
 * - chave na URL (`?token=`, `?key=`…) é recusada, não aceita: URL vai para log e histórico.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

const JSON_HEADERS = { "Content-Type": "application/json", ...NO_STORE } as const;

/** Nomes de parâmetro que quem põe segredo na URL costuma usar. */
const SECRET_IN_URL = /^(access_?token|token|api_?key|key|secret|auth(orization)?|bearer)$/i;

const rpcError = (status: number, code: number, message: string, headers: HeadersInit = {}) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });

export interface McpHttpDeps {
  readonly store: OAuthStore;
  readonly baseUrl: string;
  readonly now: () => Date;
  /** Montado só depois da autenticação: um pedido sem token não toca o banco de questões. */
  readonly services: () => McpServices;
  readonly version?: string;
}

export async function handleMcpRequest(request: Request, deps: McpHttpDeps): Promise<Response> {
  const url = new URL(request.url);
  for (const name of url.searchParams.keys()) {
    if (SECRET_IN_URL.test(name)) {
      return rpcError(
        400,
        -32600,
        "Não envie a chave na URL: use o cabeçalho Authorization: Bearer.",
      );
    }
  }

  // Sem sessão, não há fluxo iniciado pelo servidor (GET) nem sessão a encerrar (DELETE).
  if (request.method !== "POST") {
    return rpcError(405, -32000, "Método não permitido: use POST.", { Allow: "POST" });
  }

  const token = bearerFromHeader(request.headers.get("authorization"));
  const principal = await authenticateAccessToken(deps.store, token, deps.now());
  if (principal === null) {
    const metadata = `resource_metadata="${endpointsFor(deps.baseUrl).protectedResourceMetadata}"`;
    return rpcError(401, -32001, "Token ausente, inválido, vencido ou revogado.", {
      // Sempre `Bearer`. Com um token apresentado e recusado, `invalid_token` (RFC 6750 §3.1).
      "WWW-Authenticate":
        token === null ? `Bearer ${metadata}` : `Bearer error="invalid_token", ${metadata}`,
    });
  }

  const server = buildMcpServer(deps.services(), deps.version ?? "1.0.0");
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}
