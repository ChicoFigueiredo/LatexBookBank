import { hashToken } from "../domain/tokens";
import type { GrantRecord, OAuthStore } from "./oauth-store";

/**
 * As conexões de IA: conferir o token de cada pedido, listar o que está ativo e revogar.
 *
 * **Todo token é conferido no banco**, a cada pedido: não há token que valha por conta própria,
 * então revogar vale na hora (ADR 0015).
 */

/** O `lastUsedAt` só é regravado depois deste intervalo: o app em rajada não vira escrita por pedido. */
const TOUCH_EVERY_MS = 60 * 1000;

export interface McpPrincipal {
  readonly grantId: string;
  readonly clientName: string;
}

/** Quem é o dono deste token de acesso, ou `null` — inexistente, vencido ou revogado. */
export async function authenticateAccessToken(
  store: OAuthStore,
  token: string | null,
  now: Date,
): Promise<McpPrincipal | null> {
  if (token === null || token.length > 512) return null;

  const grant = await store.findGrantByAccessHash(hashToken(token));
  if (grant === null || grant.revokedAt !== null) return null;
  if (grant.accessExpiresAt.getTime() <= now.getTime()) return null;
  if (grant.refreshExpiresAt.getTime() <= now.getTime()) return null;

  if (grant.lastUsedAt === null || now.getTime() - grant.lastUsedAt.getTime() >= TOUCH_EVERY_MS) {
    await store.touchGrant(grant.id, now);
  }
  return { grantId: grant.id, clientName: grant.clientName };
}

export const listConnections = (store: OAuthStore, now: Date): Promise<readonly GrantRecord[]> =>
  store.listActiveGrants(now);

/** Revoga uma conexão pelo id, a partir da tela. */
export async function revokeConnection(
  store: OAuthStore,
  grantId: string,
  now: Date,
): Promise<void> {
  await store.revokeGrant(grantId, now);
}

/**
 * A revogação do protocolo (RFC 7009): o app entrega o token que quer descartar.
 *
 * Sempre "deu certo", conhecido o token ou não — o RFC manda não revelar o que existe. O token
 * só vale se for do cliente que o pediu.
 */
export async function revokeByToken(
  store: OAuthStore,
  token: string,
  clientId: string | undefined,
  now: Date,
): Promise<void> {
  if (token === "" || token.length > 512) return;

  const grant = await store.findGrantByAnyTokenHash(hashToken(token));
  if (grant === null || grant.revokedAt !== null) return;
  if (clientId === undefined || grant.clientId !== clientId) return;

  await store.revokeGrant(grant.id, now);
}
