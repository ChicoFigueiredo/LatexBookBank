import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  checkAnswer,
  parseAnswerFile,
  planAgentLots,
  readmeOf,
  type AgentLot,
  type AgentOrder,
  type OrderPreparer,
  type PlanAgentOptions,
} from "../application/agent-batches";
import type { ConferenceStore } from "../application/ports";
import { OUTPUT_FORMAT } from "./structured-output";
import { writeCache } from "./transcription-cache";

/** O disco da transcrição por agentes: `DIR/lote-NN/{pedidos.json,LEIA.md,respostas.json}` e `DIR/invalidas.json`. */

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** O `pedidos.json` do lote, com as chaves em português que o agente lê. */
export const lotFileOf = (lot: AgentLot): Record<string, unknown> => ({
  lote: lot.name,
  modelo: lot.modelo,
  instrucoes: lot.instrucoes,
  adendo: lot.adendo,
  formato_saida: lot.formatoSaida,
  pedidos: lot.pedidos,
});

export interface ExportOrdersReport {
  readonly publicationTitle: string;
  readonly calls: number;
  readonly alreadyCached: number;
  readonly pending: number;
  readonly items: number;
  readonly lots: number;
  /** Os tamanhos, em caracteres, do que o agente lê (pedidos.json + LEIA.md), por lote. */
  readonly lotChars: readonly number[];
}

export async function exportAgentOrders(
  deps: { store: Pick<ConferenceStore, "loadPublication">; preparer: OrderPreparer; instructions: string; cacheDir: string },
  options: PlanAgentOptions & { readonly dir: string },
): Promise<ExportOrdersReport> {
  const cacheDir = resolve(deps.cacheDir);
  const cachePathOf = (key: string): string => join(cacheDir, `${key}.json`);
  const plan = await planAgentLots(
    {
      store: deps.store,
      preparer: deps.preparer,
      instructions: deps.instructions,
      outputSchema: OUTPUT_FORMAT.schema,
      cachePathOf,
      isCached: (key) => exists(cachePathOf(key)),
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
  readonly alreadyCached: number;
  readonly invalid: readonly InvalidAnswer[];
  /** Pedidos sem resposta (lote sem `respostas.json` ou pedido de fora do arquivo). */
  readonly unanswered: readonly string[];
  readonly warnings: readonly string[];
}

/** Valida cada `respostas.json` com o leitor da resposta da API e grava no cache; o que não vale vai para `DIR/invalidas.json`. */
export async function importAgentAnswers(dir: string): Promise<ImportAnswersReport> {
  const names = (await readdir(dir)).filter((name) => /^lote-\d+$/.test(name)).sort();
  const invalid: InvalidAnswer[] = [];
  const unanswered: string[] = [];
  const warnings: string[] = [];
  let lots = 0;
  let imported = 0;
  let alreadyCached = 0;

  for (const name of names) {
    const folder = join(dir, name);
    let orders: { modelo: string; pedidos: AgentOrder[] };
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
      if (await exists(order.cache)) {
        alreadyCached += 1;
        continue;
      }
      await writeCache(order.cache, {
        model: orders.modelo,
        ids: order.itens,
        response: check.response,
        elapsedMs: 0,
        usage: null,
        origem: "agente",
      });
      imported += 1;
      for (const warning of check.warnings) warnings.push(`${name}/${order.pedido}: ${warning}`);
    }
    unanswered.push(...orders.pedidos.filter((p) => !answered.has(p.pedido)).map((p) => `${name}/${p.pedido}`));
  }

  if (invalid.length > 0) await writeFile(join(dir, "invalidas.json"), JSON.stringify(invalid, null, 1), "utf8");
  return { lots, imported, alreadyCached, invalid, unanswered, warnings };
}
