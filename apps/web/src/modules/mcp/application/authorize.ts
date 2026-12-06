import {
  signConsentTicket,
  verifyConsentTicket,
  type ConsentSubject,
} from "../domain/consent-ticket";
import {
  CODE_TTL_MS,
  CONSENT_TTL_MS,
  endpointsFor,
  isMcpResource,
} from "../domain/oauth-endpoints";
import { isValidCodeChallenge } from "../domain/pkce";
import { matchesRegisteredRedirect } from "../domain/redirect-uri";
import { generateToken, hashToken } from "../domain/tokens";
import {
  CLIENT_METADATA_MAX_AGE_MS,
  ClientMetadataError,
  isMetadataDocumentClientId,
  parseClientMetadata,
  type ClientMetadataFetcher,
} from "./client-metadata";
import type { ClientRecord, OAuthStore } from "./oauth-store";

/**
 * O pedido de autorização (RFC 6749 §4.1.1, PKCE, RFC 8707) e a emissão do código de uso único.
 *
 * **O código só nasce em `decideAuthorization`**, que é o que a rota do clique de "Permitir"
 * chama — e essa rota fica atrás da senha do Caddy (ADR 0015). Nenhuma das rotas abertas
 * (`/api/mcp`, `/api/oauth/*`, `/.well-known/*`) importa este caso de uso para emitir coisa
 * alguma: o `/token` só **troca** um código que já existe.
 */

const PARAM_NAMES = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;
const STATE_MAX = 2048;

export type AuthorizeParams = Partial<Record<(typeof PARAM_NAMES)[number], string>> & {
  readonly duplicated?: readonly string[];
};

/** Lê os parâmetros do pedido. Parâmetro repetido é inválido (RFC 6749 §3.1): vai em `duplicated`. */
export function extractAuthorizeParams(raw: URLSearchParams | FormData): AuthorizeParams {
  const out: Record<string, string | readonly string[]> = {};
  const duplicated: string[] = [];

  for (const name of PARAM_NAMES) {
    const values = raw.getAll(name).filter((value): value is string => typeof value === "string");
    if (values.length > 1) duplicated.push(name);
    if (values[0] !== undefined) out[name] = values[0];
  }
  if (duplicated.length > 0) out["duplicated"] = duplicated;
  return out as AuthorizeParams;
}

/** Os pares `[nome, valor]` do pedido, para os campos ocultos do formulário. */
export const authorizeFields = (params: AuthorizeParams): [string, string][] =>
  PARAM_NAMES.flatMap((name) => {
    const value = params[name];
    return value === undefined ? [] : [[name, value] as [string, string]];
  });

export interface ValidAuthorizeRequest {
  readonly client: ClientRecord;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string | undefined;
  readonly resource: string;
}

export type AuthorizeCheck =
  | { readonly ok: true; readonly request: ValidAuthorizeRequest }
  /** Cliente ou endereço de volta inválido: o erro fica na página, sem redirecionar. */
  | { readonly ok: false; readonly kind: "page"; readonly message: string }
  /** Os demais erros voltam ao cliente com `error` e `state`. */
  | {
      readonly ok: false;
      readonly kind: "redirect";
      readonly redirectUri: string;
      readonly state: string | undefined;
      readonly error: string;
      readonly description: string;
    };

export interface AuthorizeDeps {
  readonly store: OAuthStore;
  /** `PUBLIC_BASE_URL`: o emissor, o `resource` e o `iss`. */
  readonly baseUrl: string;
  readonly now: () => Date;
  /** O segredo do bilhete de consentimento (nasce com o processo). */
  readonly consentSecret: string;
  readonly metadata?: ClientMetadataFetcher;
}

/**
 * Acha o cliente do pedido. O documento de metadados só é lido quando `fetchMetadata` — a tela de
 * consentimento —, e nunca no clique nem no `/token`.
 */
async function resolveClient(
  deps: AuthorizeDeps,
  clientId: string,
  fetchMetadata: boolean,
): Promise<{ client: ClientRecord | null; problem?: string }> {
  const known = await deps.store.findClient(clientId);

  if (!isMetadataDocumentClientId(clientId)) return { client: known };

  const fresh =
    known !== null &&
    deps.now().getTime() - known.updatedAt.getTime() < CLIENT_METADATA_MAX_AGE_MS;
  if (fresh || !fetchMetadata) return { client: known };
  if (deps.metadata === undefined) return { client: known };

  try {
    const meta = parseClientMetadata(clientId, await deps.metadata.fetch(clientId));
    return {
      client: await deps.store.saveClient({
        clientId,
        name: meta.name,
        source: "cimd",
        redirectUris: meta.redirectUris,
      }),
    };
  } catch (error) {
    // O documento fora do ar não derruba quem já foi lido antes; para um desconhecido, é o fim.
    if (known !== null) return { client: known };
    return {
      client: null,
      problem:
        error instanceof ClientMetadataError
          ? error.message
          : "Não foi possível ler o documento de metadados do aplicativo.",
    };
  }
}

export async function checkAuthorizeRequest(
  deps: AuthorizeDeps,
  params: AuthorizeParams,
  options: { readonly fetchMetadata: boolean },
): Promise<AuthorizeCheck> {
  const page = (message: string): AuthorizeCheck => ({ ok: false, kind: "page", message });
  const duplicated = new Set(params.duplicated ?? []);

  if (!params.client_id || duplicated.has("client_id")) {
    return page("O pedido não informa qual aplicativo quer acessar o LatexBookBank.");
  }
  const { client, problem } = await resolveClient(deps, params.client_id, options.fetchMetadata);
  if (client === null) {
    return page(
      problem ??
        "Não reconhecemos o aplicativo que fez este pedido. Volte a ele e tente conectar de novo.",
    );
  }

  let redirectUri = params.redirect_uri;
  if (duplicated.has("redirect_uri")) return page("O endereço de retorno do pedido é inválido.");
  if (!redirectUri) {
    const only = client.redirectUris[0];
    if (client.redirectUris.length !== 1 || only === undefined) {
      return page("O pedido não informa o endereço de retorno do aplicativo.");
    }
    redirectUri = only;
  } else if (!matchesRegisteredRedirect(redirectUri, client.redirectUris)) {
    return page(
      "O endereço de retorno deste pedido não é o que o aplicativo registrou. Por segurança, não vamos continuar.",
    );
  }

  const resolvedRedirect = redirectUri;
  const state =
    params.state !== undefined && params.state.length <= STATE_MAX && !duplicated.has("state")
      ? params.state
      : undefined;
  const bad = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    kind: "redirect",
    redirectUri: resolvedRedirect,
    state,
    error,
    description,
  });

  if (duplicated.size > 0) return bad("invalid_request", "Parâmetro repetido no pedido.");
  if (params.state !== undefined && params.state.length > STATE_MAX) {
    return bad("invalid_request", "state grande demais.");
  }
  if (params.response_type !== "code") {
    return bad("unsupported_response_type", "Só response_type=code é aceito.");
  }
  if (!params.code_challenge) return bad("invalid_request", "code_challenge é obrigatório (PKCE).");
  if (params.code_challenge_method !== "S256") {
    return bad("invalid_request", "code_challenge_method precisa ser S256.");
  }
  if (!isValidCodeChallenge(params.code_challenge)) {
    return bad("invalid_request", "code_challenge inválido.");
  }
  if (params.resource !== undefined && !isMcpResource(deps.baseUrl, params.resource)) {
    return bad("invalid_target", `resource precisa ser ${endpointsFor(deps.baseUrl).resource}.`);
  }

  // Escopo desconhecido é ignorado: o único que existe é `mcp`.
  return {
    ok: true,
    request: {
      client,
      redirectUri: resolvedRedirect,
      codeChallenge: params.code_challenge,
      state,
      resource: endpointsFor(deps.baseUrl).resource,
    },
  };
}

/** A URL de volta ao cliente, sempre com `iss` (RFC 9207). */
export function buildRedirect(
  baseUrl: string,
  redirectUri: string,
  params: Readonly<Record<string, string | undefined>>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  url.searchParams.set("iss", endpointsFor(baseUrl).issuer);
  return url.toString();
}

export const errorRedirect = (
  baseUrl: string,
  check: Extract<AuthorizeCheck, { kind: "redirect" }>,
): string =>
  buildRedirect(baseUrl, check.redirectUri, {
    error: check.error,
    error_description: check.description,
    state: check.state,
  });

const subjectOf = (request: ValidAuthorizeRequest): ConsentSubject => ({
  clientId: request.client.clientId,
  redirectUri: request.redirectUri,
  codeChallenge: request.codeChallenge,
  state: request.state ?? "",
  resource: request.resource,
});

/** O bilhete que a tela de consentimento leva no formulário. */
export function issueConsentTicket(deps: AuthorizeDeps, request: ValidAuthorizeRequest): string {
  return signConsentTicket(
    deps.consentSecret,
    subjectOf(request),
    deps.now().getTime() + CONSENT_TTL_MS,
  );
}

export type DecisionOutcome =
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "page"; readonly message: string };

/**
 * A decisão do dono: **o único lugar onde um código de autorização nasce**.
 *
 * O pedido inteiro é validado de novo — nada que veio do formulário é confiável — contra o cliente
 * que o banco já tem, e o bilhete precisa casar com o que a tela mostrou.
 */
export async function decideAuthorization(
  deps: AuthorizeDeps,
  input: {
    readonly params: AuthorizeParams;
    readonly ticket: string;
    readonly intent: "allow" | "deny";
  },
): Promise<DecisionOutcome> {
  const check = await checkAuthorizeRequest(deps, input.params, { fetchMetadata: false });
  if (!check.ok) {
    return check.kind === "redirect"
      ? { kind: "redirect", url: errorRedirect(deps.baseUrl, check) }
      : { kind: "page", message: check.message };
  }

  const { request } = check;
  if (
    !verifyConsentTicket(deps.consentSecret, subjectOf(request), input.ticket, deps.now().getTime())
  ) {
    return {
      kind: "page",
      message:
        "Esta tela de autorização venceu ou não é a que o app abriu. Volte ao aplicativo e peça para conectar de novo.",
    };
  }

  if (input.intent === "deny") {
    return {
      kind: "redirect",
      url: buildRedirect(deps.baseUrl, request.redirectUri, {
        error: "access_denied",
        error_description: "O dono não autorizou o acesso.",
        state: request.state,
      }),
    };
  }

  const now = deps.now();
  // Limpeza barata: os códigos vencidos (e, portanto, os usados) saem a cada autorização nova.
  await deps.store.deleteExpiredCodes(now);

  const code = generateToken("code");
  await deps.store.createCode({
    clientRowId: request.client.id,
    codeHash: hashToken(code),
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
  });

  return {
    kind: "redirect",
    url: buildRedirect(deps.baseUrl, request.redirectUri, { code, state: request.state }),
  };
}
