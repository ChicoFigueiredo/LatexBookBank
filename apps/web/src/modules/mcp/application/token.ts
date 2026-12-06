import {
  ACCESS_TTL_MS,
  isMcpResource,
  OAUTH_SCOPE,
  REFRESH_TTL_MS,
} from "../domain/oauth-endpoints";
import { verifyPkce } from "../domain/pkce";
import { generateToken, hashToken } from "../domain/tokens";
import type { OAuthStore } from "./oauth-store";

/**
 * O `/token`: troca o código por um par de tokens, e o refresh por um par novo (RFC 6749 §4.1.3 e
 * §6; OAuth 2.1).
 *
 * Aberto, fora da senha do Caddy — e seguro porque **só troca**: um código só existe depois do
 * clique do dono, vale uma vez e poucos minutos, e exige o `code_verifier` do PKCE e o mesmo
 * `redirect_uri` do pedido. Nada aqui lê a rede: o cliente é o que a tela de consentimento
 * guardou.
 *
 * - O código é queimado **antes** das demais conferências: um código com o verifier errado não dá
 *   segunda chance a quem o roubou.
 * - O código usado de novo derruba a conexão que ele abriu (OAuth 2.1 §4.1.3).
 * - O refresh gira a cada uso. Apresentar o anterior de novo é reuso, e revoga a conexão.
 */

export interface TokenDeps {
  readonly store: OAuthStore;
  readonly baseUrl: string;
  readonly now: () => Date;
}

export interface TokenInput {
  readonly grant_type?: string | undefined;
  readonly code?: string | undefined;
  readonly redirect_uri?: string | undefined;
  readonly client_id?: string | undefined;
  readonly code_verifier?: string | undefined;
  readonly refresh_token?: string | undefined;
  readonly resource?: string | undefined;
}

export type TokenResult =
  | {
      readonly ok: true;
      readonly body: {
        readonly access_token: string;
        readonly token_type: "Bearer";
        readonly expires_in: number;
        readonly refresh_token: string;
        readonly scope: string;
      };
    }
  | { readonly ok: false; readonly status: number; readonly error: string; readonly description: string };

const fail = (error: string, description: string, status = 400): TokenResult => ({
  ok: false,
  status,
  error,
  description,
});

const INVALID_CODE = "Código inválido, vencido ou já usado.";

export async function handleTokenRequest(deps: TokenDeps, input: TokenInput): Promise<TokenResult> {
  if (!input.grant_type) return fail("invalid_request", "grant_type é obrigatório.");
  if (input.resource !== undefined && !isMcpResource(deps.baseUrl, input.resource)) {
    return fail("invalid_target", "resource inválido.");
  }
  if (!input.client_id) return fail("invalid_request", "client_id é obrigatório.");

  const client = await deps.store.findClient(input.client_id);
  // 400 e não 401: o 401 de um endpoint aberto é o que o fail2ban da VPS conta como senha errada.
  if (client === null) return fail("invalid_client", "Cliente desconhecido.");

  if (input.grant_type === "authorization_code") {
    return exchangeCode(deps, client.id, input);
  }
  if (input.grant_type === "refresh_token") {
    return refresh(deps, client.clientId, input);
  }
  return fail("unsupported_grant_type", "grant_type aceito: authorization_code ou refresh_token.");
}

async function exchangeCode(deps: TokenDeps, clientRowId: string, input: TokenInput): Promise<TokenResult> {
  const { code, redirect_uri: redirectUri, code_verifier: verifier } = input;
  if (!code || !redirectUri || !verifier) {
    return fail("invalid_request", "code, redirect_uri, client_id e code_verifier são obrigatórios.");
  }

  const now = deps.now();
  const claim = await deps.store.claimCode(hashToken(code), now);

  if (claim.status === "reused") {
    // O segundo portador de um código: a conexão que o primeiro abriu não é mais confiável.
    if (claim.grantId !== null) await deps.store.revokeGrant(claim.grantId, now);
    return fail("invalid_grant", INVALID_CODE);
  }
  if (claim.status === "invalid") return fail("invalid_grant", INVALID_CODE);

  if (claim.clientRowId !== clientRowId) return fail("invalid_grant", INVALID_CODE);
  if (claim.redirectUri !== redirectUri) {
    return fail("invalid_grant", "redirect_uri diferente do usado na autorização.");
  }
  if (!verifyPkce(verifier, claim.codeChallenge)) {
    return fail("invalid_grant", "code_verifier não confere com o code_challenge.");
  }

  const access = generateToken("access");
  const refreshToken = generateToken("refresh");
  await deps.store.createGrant({
    codeHash: hashToken(code),
    clientRowId,
    accessHash: hashToken(access),
    accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS),
    refreshHash: hashToken(refreshToken),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
  });

  return pair(access, refreshToken);
}

async function refresh(deps: TokenDeps, clientId: string, input: TokenInput): Promise<TokenResult> {
  if (!input.refresh_token) return fail("invalid_request", "refresh_token é obrigatório.");

  const now = deps.now();
  const access = generateToken("access");
  const next = generateToken("refresh");

  const rotated = await deps.store.rotateRefresh({
    clientId,
    presentedHash: hashToken(input.refresh_token),
    accessHash: hashToken(access),
    accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS),
    refreshHash: hashToken(next),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
    now,
  });

  if (rotated.status === "reused") {
    await deps.store.revokeGrant(rotated.grantId, now);
    return fail("invalid_grant", "Refresh token já usado: a conexão foi revogada. Conecte o app de novo.");
  }
  if (rotated.status === "invalid") {
    return fail("invalid_grant", "Refresh token inválido, vencido ou revogado: conecte o app de novo.");
  }
  return pair(access, next);
}

const pair = (access: string, refreshToken: string): TokenResult => ({
  ok: true,
  body: {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: refreshToken,
    scope: OAUTH_SCOPE,
  },
});
