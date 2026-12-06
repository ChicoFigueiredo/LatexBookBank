import { createHash, randomBytes } from "node:crypto";

/**
 * Os segredos do OAuth: gerados aqui, mostrados uma vez e **guardados só como hash** (ADR 0015).
 *
 * São aleatórios de 256 bits, e por isso um SHA-256 simples basta como hash — não há senha de
 * humano para quebrar por força bruta, e a busca no banco é pelo hash. O prefixo diz o que o
 * segredo é: um token colado num chat pelo engano se reconhece, e o log de um proxy não o confunde
 * com outra coisa.
 */

export type TokenKind = "code" | "access" | "refresh";

const PREFIX: Readonly<Record<TokenKind, string>> = {
  code: "lbr_ac_",
  access: "lbr_at_",
  refresh: "lbr_rt_",
};

export const generateToken = (kind: TokenKind): string =>
  `${PREFIX[kind]}${randomBytes(32).toString("base64url")}`;

export const hashToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** O identificador de um cliente registrado dinamicamente. */
export const generateClientId = (): string => `lbr_cli_${randomBytes(18).toString("base64url")}`;

/** O token do cabeçalho `Authorization: Bearer …`, ou `null`. */
export function bearerFromHeader(header: string | null): string | null {
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return match?.[1] ?? null;
}
