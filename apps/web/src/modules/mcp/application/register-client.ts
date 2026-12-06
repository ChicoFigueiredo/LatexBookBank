import { isAcceptableRedirectUri } from "../domain/redirect-uri";
import { generateClientId } from "../domain/tokens";
import type { OAuthStore } from "./oauth-store";

/**
 * O registro dinâmico de clientes (RFC 7591).
 *
 * Aberto, fora da senha do Caddy — o claude.ai o chama sozinho —, e por isso o **cliente nasce sem
 * poder algum**: registrar só dá direito a pedir consentimento, e quem consente é o dono, atrás da
 * senha. O que sobra do endpoint aberto é lixo na tabela, limitado por um teto por hora e pela
 * limpeza dos registros que ninguém usou.
 */

export const MAX_REDIRECT_URIS = 10;
export const CLIENT_NAME_MAX = 100;
export const DEFAULT_CLIENT_NAME = "Aplicativo sem nome";
export const MAX_REGISTRATIONS_PER_HOUR = 100;
const STALE_CLIENT_MS = 7 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type RegistrationResult =
  | { readonly ok: true; readonly client: Record<string, unknown> }
  | { readonly ok: false; readonly status: number; readonly error: string; readonly description: string };

const fail = (error: string, description: string, status = 400): RegistrationResult => ({
  ok: false,
  status,
  error,
  description,
});

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Texto de exibição: sem caracteres de controle nem de direção, e sem espaço repetido. */
export function cleanClientName(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function registerClient(
  deps: { readonly store: OAuthStore; readonly now: () => Date },
  body: unknown,
): Promise<RegistrationResult> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return fail("invalid_client_metadata", "O corpo precisa ser um objeto JSON com os metadados do cliente.");
  }
  const meta = body as Record<string, unknown>;

  const uris = meta["redirect_uris"];
  if (!isStringArray(uris) || uris.length === 0) {
    return fail("invalid_redirect_uri", "redirect_uris é obrigatório: informe ao menos um endereço.");
  }
  if (uris.length > MAX_REDIRECT_URIS) {
    return fail("invalid_redirect_uri", `redirect_uris aceita até ${MAX_REDIRECT_URIS} endereços.`);
  }
  if (!uris.every(isAcceptableRedirectUri)) {
    return fail(
      "invalid_redirect_uri",
      "Cada redirect_uri precisa usar https, ou http em localhost/127.0.0.1, sem fragmento.",
    );
  }

  let name = DEFAULT_CLIENT_NAME;
  const rawName = meta["client_name"];
  if (rawName !== undefined && rawName !== null) {
    if (typeof rawName !== "string") {
      return fail("invalid_client_metadata", "client_name precisa ser um texto.");
    }
    if (rawName.length > CLIENT_NAME_MAX) {
      return fail("invalid_client_metadata", `client_name pode ter até ${CLIENT_NAME_MAX} caracteres.`);
    }
    name = cleanClientName(rawName) || DEFAULT_CLIENT_NAME;
  }

  const grants = meta["grant_types"];
  if (grants !== undefined && (!isStringArray(grants) || !grants.includes("authorization_code"))) {
    return fail("invalid_client_metadata", "grant_types precisa incluir authorization_code.");
  }
  const responses = meta["response_types"];
  if (responses !== undefined && (!isStringArray(responses) || !responses.includes("code"))) {
    return fail("invalid_client_metadata", "response_types precisa incluir code.");
  }

  const now = deps.now();
  const recent = await deps.store.countClientsCreatedSince(new Date(now.getTime() - HOUR_MS));
  if (recent >= MAX_REGISTRATIONS_PER_HOUR) {
    return fail("temporarily_unavailable", "Muitos registros recentes. Tente de novo mais tarde.", 429);
  }

  await deps.store.deleteStaleClients(new Date(now.getTime() - STALE_CLIENT_MS));

  const saved = await deps.store.saveClient({
    clientId: generateClientId(),
    name,
    source: "dcr",
    redirectUris: [...new Set(uris)],
  });

  return {
    ok: true,
    client: {
      client_id: saved.clientId,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      client_name: saved.name,
      redirect_uris: saved.redirectUris,
      // O método é sempre `none`, qualquer que seja o pedido: não há segredo de cliente.
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "mcp",
    },
  };
}
