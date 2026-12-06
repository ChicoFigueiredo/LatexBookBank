import "server-only";

import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";

import type { ClientMetadataFetcher } from "../application/client-metadata";
import { ClientMetadataError } from "../application/client-metadata";

/**
 * Lê o documento de metadados de um app (CIMD) — **sem deixar o app ser usado para alcançar a rede
 * de casa** (SSRF).
 *
 * O endereço vem de um cliente que ninguém verificou, e este servidor roda numa rede doméstica:
 * `https://impressora.local/…` ou um domínio que aponta para `192.168.x.x` não pode ser lido. As
 * travas:
 *
 * - só https, na porta 443, sem IP literal nem credencial no endereço;
 * - o nome é resolvido **no momento de conectar** (`lookup` do próprio socket) e **todo** endereço
 *   que ele devolver precisa ser público — resolver antes e conectar depois deixaria o DNS
 *   mudar de resposta no meio (rebinding);
 * - nada de redirecionamento, prazo de 5 s, no máximo 64 KB, e só JSON.
 */

const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;

/** O endereço é público? Recusa loopback, rede privada, link-local, CGNAT, multicast e reservados. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0) return false; // protocolo/documentação
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmark
    if (a >= 224) return false; // multicast, reservado, broadcast
    return true;
  }
  if (version === 6) {
    const text = address.toLowerCase();
    if (text === "::" || text === "::1") return false;
    // IPv4 embutido (`::ffff:a.b.c.d`): vale a regra do IPv4.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (mapped?.[1] !== undefined) return isPublicAddress(mapped[1]);
    if (/^f[cd]/.test(text)) return false; // fc00::/7, local única
    if (/^fe[89ab]/.test(text)) return false; // fe80::/10, link-local
    if (text.startsWith("ff")) return false; // multicast
    if (text.startsWith("2001:db8")) return false; // documentação
    return true;
  }
  return false;
}

/** `dns.lookup` que só devolve endereço público: a conexão não tem como ir para dentro de casa. */
const safeLookup: typeof dnsLookup = ((hostname: string, options: unknown, callback: unknown) => {
  const cb = (typeof options === "function" ? options : callback) as (
    error: Error | null,
    address?: unknown,
    family?: number,
  ) => void;
  const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;

  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) return cb(error);
    if (addresses.length === 0 || !addresses.every((entry) => isPublicAddress(entry.address))) {
      return cb(new ClientMetadataError("O endereço do app aponta para uma rede que não é pública."));
    }
    if (wantsAll) return cb(null, addresses);
    const first = addresses[0]!;
    return cb(null, first.address, first.family);
  });
}) as typeof dnsLookup;

export class HttpsClientMetadataFetcher implements ClientMetadataFetcher {
  fetch(target: string): Promise<unknown> {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return Promise.reject(new ClientMetadataError("O client_id não é um endereço válido."));
    }
    if (
      url.protocol !== "https:" ||
      (url.port !== "" && url.port !== "443") ||
      isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0 ||
      !url.hostname.includes(".")
    ) {
      return Promise.reject(
        new ClientMetadataError("O client_id precisa ser um endereço https com nome de domínio."),
      );
    }

    return new Promise((resolve, reject) => {
      const fail = (message: string) => reject(new ClientMetadataError(message));

      const req = request(
        url,
        {
          method: "GET",
          lookup: safeLookup,
          timeout: TIMEOUT_MS,
          headers: { accept: "application/json", "user-agent": "LatexBookBank-MCP" },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            return fail(`O documento do app respondeu ${response.statusCode ?? "sem status"}.`);
          }
          const type = String(response.headers["content-type"] ?? "");
          if (!/json/i.test(type)) {
            response.resume();
            return fail("O documento do app não é JSON.");
          }

          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BYTES) {
              req.destroy();
              fail("O documento do app é grande demais.");
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
              fail("O documento do app não é JSON válido.");
            }
          });
          response.on("error", () => fail("A leitura do documento do app falhou."));
        },
      );

      req.on("timeout", () => {
        req.destroy();
        fail("O documento do app demorou demais para responder.");
      });
      req.on("error", (error) => {
        fail(
          error instanceof ClientMetadataError
            ? error.message
            : "Não foi possível ler o documento de metadados do aplicativo.",
        );
      });
      req.end();
    });
  }
}
