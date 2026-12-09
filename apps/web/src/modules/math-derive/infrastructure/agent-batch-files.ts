import { access, copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import {
  checkAnswer,
  importDecision,
  parseAnswerFile,
  parseRetranscribeItems,
  planAgentLots,
  readmeOf,
  type AgentLot,
  type AgentOrder,
  type OrderPreparer,
  type PlanAgentOptions,
  type RetranscribeItem,
} from "../application/agent-batches";
import type { ConferenceStore } from "../application/ports";
import type { PublicationMap } from "../domain/acervo";
import { OUTPUT_FORMAT } from "./structured-output";
import { readCache, writeCache } from "./transcription-cache";

/** O disco da transcrição por agentes: `DIR/lote-NN/{pedidos.json,LEIA.md,respostas.json}` e `DIR/invalidas.json`. */

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** O `pedidos.json` do lote, com as chaves em português que o agente lê. */
export const lotFileOf = (lot: AgentLot): Record<string, unknown> => ({
  lote: lot.name,
  ...(lot.adendoExtra === undefined ? {} : { modo: "retranscrever" }),
  modelo: lot.modelo,
  instrucoes: lot.instrucoes,
  adendo: lot.adendo,
  ...(lot.adendoExtra === undefined ? {} : { adendo_extra: lot.adendoExtra }),
  formato_saida: lot.formatoSaida,
  pedidos: lot.pedidos,
});

/** Lê o arquivo de itens da retranscrição (`--retranscrever-itens`). */
export async function readRetranscribeItems(path: string): Promise<RetranscribeItem[]> {
  const parsed = parseRetranscribeItems(await readFile(path, "utf8"));
  if (parsed.problems.length > 0) throw new Error(`${path}: ${parsed.problems.slice(0, 3).join("; ")}`);
  if (parsed.items.length === 0) throw new Error(`${path}: nenhum item`);
  return parsed.items;
}

export interface ExportOrdersReport {
  readonly publicationTitle: string;
  readonly calls: number;
  readonly alreadyCached: number;
  readonly pending: number;
  readonly items: number;
  readonly lots: number;
  /** Os tamanhos, em caracteres, do que o agente lê (pedidos.json + LEIA.md), por lote. */
  readonly lotChars: readonly number[];
  /** Só na retranscrição: itens pedidos, os que nenhuma chamada tem e os que não estavam no cache. */
  readonly retranscribe?: { readonly requested: number; readonly missing: readonly string[]; readonly uncached: readonly string[] };
}

export async function exportAgentOrders(
  deps: { store: Pick<ConferenceStore, "loadPublication">; preparer: OrderPreparer; instructions: string; cacheDir: string; publications?: PublicationMap },
  options: PlanAgentOptions & { readonly dir: string },
): Promise<ExportOrdersReport> {
  const cacheDir = resolve(deps.cacheDir);
  const cachePathOf = (key: string): string => join(cacheDir, `${key}.json`);
  const plan = await planAgentLots(
    {
      store: deps.store,
      preparer: deps.preparer,
      ...(deps.publications === undefined ? {} : { publications: deps.publications }),
      instructions: deps.instructions,
      outputSchema: OUTPUT_FORMAT.schema,
      cachePathOf,
      isCached: (key) => exists(cachePathOf(key)),
      readCached: async (key) => (await readCache(cachePathOf(key)))?.response ?? null,
    },
    options,
  );
  const lotChars: number[] = [];
  for (const lot of plan.lots) {
    const folder = join(options.dir, lot.name);
    await mkdir(folder, { recursive: true });
    const pedidos = JSON.stringify(lotFileOf(lot), null, 1);
    const readme = readmeOf(lot);
    await writeFile(join(folder, "pedidos.json"), pedidos, "utf8");
    await writeFile(join(folder, "LEIA.md"), readme, "utf8");
    lotChars.push(pedidos.length + readme.length);
  }
  return {
    publicationTitle: plan.publicationTitle,
    calls: plan.calls,
    alreadyCached: plan.alreadyCached,
    pending: plan.calls - plan.alreadyCached,
    items: plan.items,
    lots: plan.lots.length,
    lotChars,
    ...(plan.retranscribe === undefined ? {} : { retranscribe: plan.retranscribe }),
  };
}

export interface InvalidAnswer {
  readonly lote: string;
  readonly pedido: string;
  readonly motivos: readonly string[];
  readonly itens?: unknown;
}

export interface ImportAnswersReport {
  readonly lots: number;
  readonly imported: number;
  /** Com `sobrescrever`: pedidos cuja resposta antiga foi trocada (e guardada em `<cache>/_antes-retranscricao/`). */
  readonly overwritten: number;
  /** Com `sobrescrever`: pedidos cuja resposta nova é igual à que o cache já tinha. */
  readonly unchanged: number;
  readonly alreadyCached: number;
  readonly invalid: readonly InvalidAnswer[];
  /** Pedidos sem resposta (lote sem `respostas.json` ou pedido de fora do arquivo). */
  readonly unanswered: readonly string[];
  readonly warnings: readonly string[];
}

/** Onde a resposta antiga de uma chave fica antes de ser trocada: ao lado do cache, numa pasta que o transcritor não lê. */
export const BACKUP_FOLDER = "_antes-retranscricao";

/** O backup da resposta antiga: o arquivo do cache, como estava. Nunca apaga um backup anterior (o primeiro é o original). */
async function backUp(cachePath: string, key: string): Promise<string> {
  const folder = join(dirname(cachePath), BACKUP_FOLDER);
  await mkdir(folder, { recursive: true });
  let target = join(folder, `${key}.json`);
  if (await exists(target)) target = join(folder, `${key}.${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await copyFile(cachePath, target);
  return target;
}

/**
 * Valida cada `respostas.json` com o leitor da resposta da API e grava no cache; o que não vale vai para
 * `DIR/invalidas.json`. Com `overwrite` (a retranscrição), a resposta nova troca a que o cache tem sob a MESMA chave
 * (a do pedido original), e a antiga fica em `<cache>/_antes-retranscricao/<chave>.json`.
 */
export async function importAgentAnswers(dir: string, options: { readonly overwrite?: boolean } = {}): Promise<ImportAnswersReport> {
  const overwrite = options.overwrite === true;
  const names = (await readdir(dir)).filter((name) => /^lote-\d+$/.test(name)).sort();
  const invalid: InvalidAnswer[] = [];
  const unanswered: string[] = [];
  const warnings: string[] = [];
  let lots = 0;
  let imported = 0;
  let overwritten = 0;
  let unchanged = 0;
  let alreadyCached = 0;

  for (const name of names) {
    const folder = join(dir, name);
    let orders: { modelo: string; modo?: string; pedidos: AgentOrder[] };
    try {
      orders = JSON.parse(await readFile(join(folder, "pedidos.json"), "utf8")) as typeof orders;
    } catch {
      warnings.push(`${name}: sem pedidos.json legível`);
      continue;
    }
    let text: string;
    try {
      text = await readFile(join(folder, "respostas.json"), "utf8");
    } catch {
      unanswered.push(...orders.pedidos.map((p) => `${name}/${p.pedido}`));
      continue;
    }
    lots += 1;
    const file = parseAnswerFile(text);
    for (const problem of file.problems) invalid.push({ lote: name, pedido: "*", motivos: [problem] });
    const answered = new Set<string>();
    for (const entry of file.entries) {
      const order = orders.pedidos.find((p) => p.pedido === entry.pedido);
      if (order === undefined) {
        invalid.push({ lote: name, pedido: entry.pedido, motivos: ["pedido que o lote não tem"], itens: entry.itens });
        continue;
      }
      answered.add(order.pedido);
      const check = checkAnswer(order, entry.itens);
      if (!check.ok) {
        invalid.push({ lote: name, pedido: order.pedido, motivos: check.reasons, itens: entry.itens });
        continue;
      }
      // O arquivo do cache só pode ser `<chave>.json`: nada de caminho vindo de um pedidos.json adulterado.
      if (!/^[0-9a-f]{64}$/.test(order.chave) || basename(order.cache) !== `${order.chave}.json`) {
        invalid.push({ lote: name, pedido: order.pedido, motivos: ["chave ou caminho de cache fora do padrão"] });
        continue;
      }
      const existing = (await exists(order.cache)) ? await readCache(order.cache) : null;
      // Arquivo de cache que existe mas não se lê: tratado como presente (nunca se sobrescreve às cegas).
      const decision = (await exists(order.cache)) && existing === null ? "skip" : importDecision(existing?.response ?? null, check.response, overwrite);
      if (decision === "skip") {
        alreadyCached += 1;
        continue;
      }
      if (decision === "unchanged") {
        unchanged += 1;
        continue;
      }
      if (decision === "overwrite") await backUp(order.cache, order.chave);
      await writeCache(order.cache, {
        model: orders.modelo,
        ids: order.itens,
        response: check.response,
        elapsedMs: existing?.elapsedMs ?? 0,
        usage: existing?.usage ?? null,
        origem: decision === "overwrite" || orders.modo === "retranscrever" ? "agente-retranscricao" : "agente",
      });
      if (decision === "overwrite") overwritten += 1;
      else imported += 1;
      for (const warning of check.warnings) warnings.push(`${name}/${order.pedido}: ${warning}`);
    }
    unanswered.push(...orders.pedidos.filter((p) => !answered.has(p.pedido)).map((p) => `${name}/${p.pedido}`));
  }

  if (invalid.length > 0) await writeFile(join(dir, "invalidas.json"), JSON.stringify(invalid, null, 1), "utf8");
  return { lots, imported, overwritten, unchanged, alreadyCached, invalid, unanswered, warnings };
}
