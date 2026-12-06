import "server-only";

import { randomBytes } from "node:crypto";

import { env as appEnv } from "@/shared/config/env";

import type { AuthorizeDeps } from "../application/authorize";
import type { TokenDeps } from "../application/token";
import { mcpServices } from "./mcp-services";
import type { McpHttpDeps } from "./mcp-http";
import type { OAuthHttpDeps } from "./oauth-http";
import { HttpsClientMetadataFetcher } from "./https-client-metadata-fetcher";
import { PrismaOAuthStore } from "./prisma-oauth-store";

/**
 * As peças do OAuth e do MCP para as rotas, montadas a partir do ambiente (ADR 0015).
 *
 * O segredo do bilhete de consentimento nasce com o processo e fica no `globalThis`: no dev server
 * a página e a rota do clique são módulos separados, e cada um teria o seu segredo. Reiniciar o
 * servidor invalida as telas abertas — o app cliente só precisa pedir de novo.
 */

const holder = globalThis as typeof globalThis & { __lbbConsentSecret?: string };

function consentSecret(): string {
  holder.__lbbConsentSecret ??= randomBytes(32).toString("base64url");
  return holder.__lbbConsentSecret;
}

/** O endereço público do app: `PUBLIC_BASE_URL`, ou o local quando não foi configurado. */
export const publicBaseUrl = (): string => appEnv().publicBaseUrl;

export function oauthStore(): PrismaOAuthStore {
  return new PrismaOAuthStore();
}

export function authorizeDeps(): AuthorizeDeps {
  return {
    store: oauthStore(),
    baseUrl: publicBaseUrl(),
    now: () => new Date(),
    consentSecret: consentSecret(),
    metadata: new HttpsClientMetadataFetcher(),
  };
}

export function tokenDeps(): TokenDeps {
  return { store: oauthStore(), baseUrl: publicBaseUrl(), now: () => new Date() };
}

export function oauthHttpDeps(): OAuthHttpDeps {
  return { store: oauthStore(), baseUrl: publicBaseUrl(), now: () => new Date() };
}

export function mcpHttpDeps(): McpHttpDeps {
  return {
    store: oauthStore(),
    baseUrl: publicBaseUrl(),
    now: () => new Date(),
    services: mcpServices,
  };
}
