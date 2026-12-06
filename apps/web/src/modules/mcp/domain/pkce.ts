import { createHash, timingSafeEqual } from "node:crypto";

/** `code_challenge` S256: SHA-256 em base64url, sempre com 43 caracteres. */
const CHALLENGE_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** `code_verifier` (RFC 7636 §4.1): de 43 a 128 caracteres não reservados. */
const VERIFIER_SHAPE = /^[A-Za-z0-9\-._~]{43,128}$/;

export const isValidCodeChallenge = (value: string): boolean => CHALLENGE_SHAPE.test(value);

export const challengeFromVerifier = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url");

/** Confere o verifier contra o challenge guardado, em tempo constante. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER_SHAPE.test(verifier)) return false;
  const expected = Buffer.from(challenge, "utf8");
  const actual = Buffer.from(challengeFromVerifier(verifier), "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
