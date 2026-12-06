import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * O bilhete da tela de consentimento (ADR 0015).
 *
 * A página que pede "Permitir" e a rota que recebe o clique ficam atrás da senha do Caddy, e o
 * navegador do dono guarda essa senha: um formulário de **outro site**, auto-enviado, chegaria à
 * rota com a credencial dele. O `proxy.ts` já barra o `Origin` estranho; o bilhete é a segunda
 * trava, e não depende do proxy: só a página legítima o conhece. É um HMAC, com um segredo que
 * nasce com o processo, sobre **exatamente** o que o dono viu — cliente, endereço de volta,
 * desafio, `state` — e a hora em que a tela vence. Mudar qualquer um desses campos entre a tela e
 * o clique invalida o bilhete.
 */

export interface ConsentSubject {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string;
  readonly resource: string;
}

const payloadOf = (subject: ConsentSubject, expiresAtMs: number): string =>
  JSON.stringify([
    subject.clientId,
    subject.redirectUri,
    subject.codeChallenge,
    subject.state,
    subject.resource,
    expiresAtMs,
  ]);

const mac = (secret: string, payload: string): string =>
  createHmac("sha256", secret).update(payload, "utf8").digest("base64url");

export function signConsentTicket(
  secret: string,
  subject: ConsentSubject,
  expiresAtMs: number,
): string {
  return `${expiresAtMs}.${mac(secret, payloadOf(subject, expiresAtMs))}`;
}

export function verifyConsentTicket(
  secret: string,
  subject: ConsentSubject,
  ticket: string,
  nowMs: number,
): boolean {
  const dot = ticket.indexOf(".");
  if (dot <= 0) return false;

  const expiresAtMs = Number(ticket.slice(0, dot));
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs) return false;

  const expected = Buffer.from(mac(secret, payloadOf(subject, expiresAtMs)), "utf8");
  const actual = Buffer.from(ticket.slice(dot + 1), "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
