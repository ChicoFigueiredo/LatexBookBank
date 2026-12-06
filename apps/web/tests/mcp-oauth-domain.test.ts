import { describe, expect, it } from "vitest";

import {
  ClientMetadataError,
  isMetadataDocumentClientId,
  parseClientMetadata,
} from "@modules/mcp/application/client-metadata";
import { signConsentTicket, verifyConsentTicket } from "@modules/mcp/domain/consent-ticket";
import {
  authorizationServerDocument,
  endpointsFor,
  isMcpResource,
  protectedResourceDocument,
} from "@modules/mcp/domain/oauth-endpoints";
import { challengeFromVerifier, isValidCodeChallenge, verifyPkce } from "@modules/mcp/domain/pkce";
import {
  isAcceptableRedirectUri,
  matchesRegisteredRedirect,
} from "@modules/mcp/domain/redirect-uri";
import { bearerFromHeader, generateToken, hashToken } from "@modules/mcp/domain/tokens";
import { isPublicAddress } from "@modules/mcp/infrastructure/https-client-metadata-fetcher";

/**
 * As regras puras do OAuth do servidor MCP (ADR 0015): PKCE, endereço de retorno, bilhete do
 * consentimento, documentos de descoberta e o que um documento de metadados de app precisa trazer.
 */

const BASE = "https://lbr.chicofigueiredo.com.br";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

describe("PKCE S256", () => {
  it("aceita o verifier que gerou o challenge e recusa outro", () => {
    const challenge = challengeFromVerifier(VERIFIER);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(verifyPkce(VERIFIER, challenge)).toBe(true);
    expect(verifyPkce(`${VERIFIER}x`, challenge)).toBe(false);
  });

  it("recusa verifier curto demais e challenge malformado", () => {
    expect(verifyPkce("curto", challengeFromVerifier("curto"))).toBe(false);
    expect(isValidCodeChallenge("plain")).toBe(false);
  });
});

describe("redirect_uri", () => {
  it("só aceita https ou http em loopback, sem fragmento nem credencial", () => {
    expect(isAcceptableRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAcceptableRedirectUri("http://localhost:33418/callback")).toBe(true);
    expect(isAcceptableRedirectUri("http://127.0.0.1/cb")).toBe(true);
    expect(isAcceptableRedirectUri("http://exemplo.com/cb")).toBe(false);
    expect(isAcceptableRedirectUri("https://exemplo.com/cb#frag")).toBe(false);
    expect(isAcceptableRedirectUri("https://u:p@exemplo.com/cb")).toBe(false);
    expect(isAcceptableRedirectUri("javascript:alert(1)")).toBe(false);
  });

  it("compara de forma exata; só a porta de loopback varia", () => {
    const registered = ["https://claude.ai/cb", "http://localhost:1111/callback"];
    expect(matchesRegisteredRedirect("https://claude.ai/cb", registered)).toBe(true);
    expect(matchesRegisteredRedirect("https://claude.ai/cb/", registered)).toBe(false);
    expect(matchesRegisteredRedirect("https://claude.ai/cb?x=1", registered)).toBe(false);
    expect(matchesRegisteredRedirect("http://localhost:9999/callback", registered)).toBe(true);
    expect(matchesRegisteredRedirect("http://localhost:9999/outro", registered)).toBe(false);
    expect(matchesRegisteredRedirect("https://evil.example/cb", registered)).toBe(false);
  });
});

describe("bilhete do consentimento", () => {
  const subject = {
    clientId: "lbr_cli_x",
    redirectUri: "https://claude.ai/cb",
    codeChallenge: "c".repeat(43),
    state: "abc",
    resource: `${BASE}/api/mcp`,
  };

  it("vale para o pedido que a tela mostrou e só até vencer", () => {
    const ticket = signConsentTicket("segredo", subject, 2000);
    expect(verifyConsentTicket("segredo", subject, ticket, 1000)).toBe(true);
    expect(verifyConsentTicket("segredo", subject, ticket, 2001)).toBe(false);
  });

  it("não vale com outro segredo nem com qualquer campo trocado", () => {
    const ticket = signConsentTicket("segredo", subject, 2000);
    expect(verifyConsentTicket("outro", subject, ticket, 1000)).toBe(false);
    for (const changed of [
      { ...subject, redirectUri: "https://evil.example/cb" },
      { ...subject, codeChallenge: "d".repeat(43) },
      { ...subject, state: "outro" },
      { ...subject, clientId: "lbr_cli_y" },
    ]) {
      expect(verifyConsentTicket("segredo", changed, ticket, 1000)).toBe(false);
    }
    expect(verifyConsentTicket("segredo", subject, "lixo", 1000)).toBe(false);
  });
});

describe("tokens", () => {
  it("têm prefixo, são únicos e guardam-se por hash", () => {
    const access = generateToken("access");
    expect(access.startsWith("lbr_at_")).toBe(true);
    expect(generateToken("access")).not.toBe(access);
    expect(hashToken(access)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(access)).not.toContain(access);
  });

  it("lê o Bearer do cabeçalho e nada além dele", () => {
    expect(bearerFromHeader("Bearer abc")).toBe("abc");
    expect(bearerFromHeader("bearer abc")).toBe("abc");
    expect(bearerFromHeader("Basic abc")).toBeNull();
    expect(bearerFromHeader(null)).toBeNull();
  });
});

describe("documentos de descoberta", () => {
  it("usam sempre a base pública, e o recurso é /api/mcp", () => {
    const endpoints = endpointsFor(BASE);
    expect(endpoints.resource).toBe(`${BASE}/api/mcp`);
    expect(isMcpResource(BASE, `${BASE}/api/mcp/`)).toBe(true);
    expect(isMcpResource(BASE, `${BASE}/api/outro`)).toBe(false);

    const resource = protectedResourceDocument(BASE);
    expect(resource.resource).toBe(`${BASE}/api/mcp`);
    expect(resource.authorization_servers).toEqual([BASE]);

    const server = authorizationServerDocument(BASE);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.authorization_endpoint).toBe(`${BASE}/oauth/autorizar`);
    expect(server.token_endpoint).toBe(`${BASE}/api/oauth/token`);
    expect(server.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(server.client_id_metadata_document_supported).toBe(true);
  });
});

describe("metadados de cliente (CIMD)", () => {
  const id = "https://app.exemplo.com/oauth/client.json";

  it("reconhece só https com caminho, sem consulta, fragmento nem credencial", () => {
    expect(isMetadataDocumentClientId(id)).toBe(true);
    expect(isMetadataDocumentClientId("https://app.exemplo.com/")).toBe(false);
    expect(isMetadataDocumentClientId("http://app.exemplo.com/c.json")).toBe(false);
    expect(isMetadataDocumentClientId(`${id}?x=1`)).toBe(false);
    expect(isMetadataDocumentClientId("lbr_cli_abc")).toBe(false);
  });

  it("exige client_id igual ao endereço e redirect_uris válidos", () => {
    const parsed = parseClientMetadata(id, {
      client_id: id,
      client_name: "App  Exemplo",
      redirect_uris: ["https://app.exemplo.com/cb"],
    });
    expect(parsed.name).toBe("App Exemplo");

    expect(() =>
      parseClientMetadata(id, { client_id: "https://outro.com/c.json", redirect_uris: ["https://a.com/cb"] }),
    ).toThrow(ClientMetadataError);
    expect(() =>
      parseClientMetadata(id, { client_id: id, redirect_uris: ["http://a.com/cb"] }),
    ).toThrow(ClientMetadataError);
  });
});

describe("busca de metadados: só endereço público", () => {
  it("barra loopback, rede privada, link-local, CGNAT e reservados", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.0.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "fe80::1",
      "fd00::1",
      "::ffff:192.168.0.1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it("deixa passar endereço público", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });
});
