import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { AiUsage } from "../application/ports";

/** O cache em disco das respostas da IA: uma resposta por arquivo, pela chave do pedido. */
export interface CachedResponse {
  readonly response: string;
  readonly elapsedMs: number;
  readonly usage: AiUsage | null;
}

export async function readCache(path: string): Promise<CachedResponse | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as {
      response?: unknown;
      elapsedMs?: unknown;
      usage?: unknown;
    };
    if (typeof parsed.response !== "string") return null;
    return {
      response: parsed.response,
      elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : 0,
      usage: readUsage(parsed.usage),
    };
  } catch {
    return null;
  }
}

function readUsage(raw: unknown): AiUsage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const u = raw as Record<string, unknown>;
  const n = (v: unknown): number => (typeof v === "number" ? v : 0);
  return {
    inputTokens: n(u["inputTokens"]),
    outputTokens: n(u["outputTokens"]),
    cacheReadTokens: n(u["cacheReadTokens"]),
    cacheWriteTokens: n(u["cacheWriteTokens"]),
    batch: u["batch"] === true,
    ...(typeof u["costUsd"] === "number" ? { costUsd: u["costUsd"] } : {}),
  };
}

export async function writeCache(
  path: string,
  entry: CachedResponse & { readonly model: string; readonly ids: readonly string[]; readonly origem?: string },
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ ...entry, createdAt: new Date().toISOString() }), "utf8");
}
