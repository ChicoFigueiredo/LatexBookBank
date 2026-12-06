/**
 * Os endereços e os metadados do servidor MCP e do seu servidor de autorização OAuth (ADR 0015).
 *
 * Tudo parte de **uma** base — `PUBLIC_BASE_URL` —, nunca do `Host` do pedido: o Caddy o reescreve
 * para `127.0.0.1:<porta>` (`proxy.ts`, SEC-01), e um URL público derivado dele sairia errado em
 * todo metadado. A base entra como parâmetro, e o domínio não lê o ambiente.
 *
 * Os documentos são os que o MCP manda os clientes procurarem: o do recurso protegido (RFC 9728)
 * e o do servidor de autorização (RFC 8414). O claude.ai depende dos dois, do registro dinâmico
 * (RFC 7591) e do Client ID Metadata Document.
 */

/** O único escopo: usar as ferramentas do servidor MCP. */
export const OAUTH_SCOPE = "mcp";

/** O código de autorização vale pouco: o cliente o troca assim que o navegador volta. */
export const CODE_TTL_MS = 5 * 60 * 1000;
/** O token de acesso: 1 hora. Quem precisa de mais volta com o refresh. */
export const ACCESS_TTL_MS = 60 * 60 * 1000;
/** O refresh renova a cada uso; uma conexão abandonada vence em 90 dias. */
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** A tela de consentimento aberta há mais que isto precisa ser pedida de novo pelo app. */
export const CONSENT_TTL_MS = 15 * 60 * 1000;

export interface OAuthEndpoints {
  /** O `iss` do servidor de autorização. */
  readonly issuer: string;
  /** O recurso protegido: o endereço do servidor MCP (RFC 8707). */
  readonly resource: string;
  readonly protectedResourceMetadata: string;
  readonly authorization: string;
  readonly token: string;
  readonly registration: string;
  readonly revocation: string;
}

export function endpointsFor(baseUrl: string): OAuthEndpoints {
  return {
    issuer: baseUrl,
    resource: `${baseUrl}/api/mcp`,
    protectedResourceMetadata: `${baseUrl}/.well-known/oauth-protected-resource/api/mcp`,
    authorization: `${baseUrl}/oauth/autorizar`,
    token: `${baseUrl}/api/oauth/token`,
    registration: `${baseUrl}/api/oauth/register`,
    revocation: `${baseUrl}/api/oauth/revoke`,
  };
}

/** Aceita o `resource` do cliente, com ou sem barra final (RFC 8707). */
export function isMcpResource(baseUrl: string, value: string): boolean {
  return value.replace(/\/+$/, "") === endpointsFor(baseUrl).resource;
}

/** RFC 9728: de quem o recurso exige token e como pedi-lo. */
export function protectedResourceDocument(baseUrl: string) {
  const endpoints = endpointsFor(baseUrl);
  return {
    resource: endpoints.resource,
    authorization_servers: [endpoints.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [OAUTH_SCOPE],
    resource_name: "LatexBookBank",
  };
}

/** RFC 8414 (e a descoberta do OpenID, que os clientes também sondam): o servidor de autorização. */
export function authorizationServerDocument(baseUrl: string) {
  const endpoints = endpointsFor(baseUrl);
  return {
    issuer: endpoints.issuer,
    authorization_endpoint: endpoints.authorization,
    token_endpoint: endpoints.token,
    registration_endpoint: endpoints.registration,
    revocation_endpoint: endpoints.revocation,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // Só S256: o PKCE simples (`plain`) devolve o segredo no próprio pedido.
    code_challenge_methods_supported: ["S256"],
    // Todo cliente é público: o que o protege é o PKCE e o consentimento do dono.
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [OAUTH_SCOPE],
    client_id_metadata_document_supported: true,
    // RFC 9207: toda resposta de autorização, a de erro também, leva `iss`.
    authorization_response_iss_parameter_supported: true,
  };
}
