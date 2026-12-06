import { isAcceptableRedirectUri } from "../domain/redirect-uri";
import { CLIENT_NAME_MAX, cleanClientName, MAX_REDIRECT_URIS } from "./register-client";

/**
 * O Client ID Metadata Document: o `client_id` é uma URL https, e o que está nela diz quem o app é.
 *
 * O claude.ai depende disto. Quem **lê** a URL é o servidor, e só na tela de consentimento — atrás
 * da senha —: o `/token`, que é aberto, nunca sai para a rede; ele usa o cliente que a tela já
 * guardou. Assim um desconhecido não faz o app buscar endereço nenhum.
 */

/** A leitura do documento, por trás de uma porta: a rede, a resolução de nomes e os limites vivem lá. */
export interface ClientMetadataFetcher {
  /** O JSON do documento, ou lança. */
  fetch(url: string): Promise<unknown>;
}

export class ClientMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientMetadataError";
  }
}

/** O documento é relido depois de um dia: o app pode ter mudado de nome ou de endereço. */
export const CLIENT_METADATA_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** É um `client_id` desse tipo? https, com caminho, sem fragmento, consulta nem credenciais. */
export function isMetadataDocumentClientId(clientId: string): boolean {
  if (clientId.length > 2048 || /[\u0000-\u001f\u007f\s\\]/.test(clientId)) return false;
  try {
    const url = new URL(clientId);
    return (
      url.protocol === "https:" &&
      url.pathname !== "/" &&
      url.hash === "" &&
      url.search === "" &&
      url.username === "" &&
      url.password === "" &&
      !url.pathname.split("/").some((segment) => segment === "." || segment === "..") &&
      !clientId.includes("#")
    );
  } catch {
    return false;
  }
}

export interface ClientMetadata {
  readonly name: string;
  readonly redirectUris: readonly string[];
}

/** Confere o documento: o `client_id` dele é a própria URL, e os endereços de volta valem. */
export function parseClientMetadata(clientId: string, document: unknown): ClientMetadata {
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new ClientMetadataError("O documento do app não é um objeto JSON.");
  }
  const doc = document as Record<string, unknown>;

  if (doc["client_id"] !== clientId) {
    throw new ClientMetadataError("O client_id do documento não confere com o endereço dele.");
  }

  const uris = doc["redirect_uris"];
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((entry): entry is string => typeof entry === "string" && isAcceptableRedirectUri(entry))
  ) {
    throw new ClientMetadataError("O documento do app não traz redirect_uris válidos.");
  }

  const rawName = doc["client_name"];
  const fallback = new URL(clientId).hostname;
  const name =
    typeof rawName === "string" && cleanClientName(rawName) !== ""
      ? cleanClientName(rawName).slice(0, CLIENT_NAME_MAX)
      : fallback;

  return { name, redirectUris: [...new Set(uris)] };
}
