import { parseItemCells } from "../domain/cell";
import type { MathItem } from "../domain/item";
import type { NumericConvention } from "../domain/numeric-convention";
import { planTranscription, type ConferOptions } from "./confer-publication";
import type { CellTranscriber, ConferenceStore, TranscribeOutcome } from "./ports";

/**
 * A transcrição das células por agentes (subagentes Haiku da assinatura, lançados fora do app), em vez de
 * uma API. O app só faz as duas pontas, como na revisão da transcrição:
 *
 * - **exportar os pedidos**: para cada chamada que a rodada comum faria e que o cache ainda não tem,
 *   um pedido com as instruções, a mensagem e o formato de saída, agrupados em lotes de uns 20 itens;
 * - **importar as respostas**: cada resposta passa pelo mesmo leitor (`parseItemCells`) que a resposta da
 *   API e entra no cache sob a MESMA chave do transcritor, de modo que a rodada comum com `--cache` só lê.
 *
 * Este arquivo é a regra, sem disco; o disco está em `infrastructure/agent-batch-files.ts`.
 */

/** A resposta que o cache em disco não tem: o transcritor só-do-cache não chama a IA. */
export class CacheMissError extends Error {
  constructor(
    readonly itemIds: readonly string[],
    readonly key: string,
  ) {
    super(`Sem resposta no cache para ${itemIds.join(", ")} (${key.slice(0, 12)}): a IA não foi chamada`);
    this.name = "CacheMissError";
  }
}

/** O pedido de uma chamada à IA, como o transcritor o monta (o do OpenRouter cabe aqui). */
export interface PreparedOrder {
  readonly key: string;
  readonly ids: readonly string[];
  readonly body: Record<string, unknown>;
}

export interface OrderPreparer {
  readonly model: string;
  prepare(items: readonly MathItem[], convention: NumericConvention): PreparedOrder;
}

/** Um pedido do lote: o que uma chamada à API receberia, menos o que vale para o lote inteiro. */
export interface AgentOrder {
  /** `p1`, `p2`, …: a chave da resposta no `respostas.json`. */
  readonly pedido: string;
  readonly itens: readonly string[];
  /** A mensagem do usuário: o JSON dos itens, exatamente como a API a receberia. */
  readonly mensagem: string;
  /** A chave do cache (a mesma do transcritor) e o arquivo onde a resposta importada cai. */
  readonly chave: string;
  readonly cache: string;
}

export interface AgentLot {
  readonly name: string;
  readonly modelo: string;
  /** O system prompt de todo pedido é `instrucoes` + `adendo`. Fica uma vez por lote: repeti-lo custaria ~8 mil tokens por pedido. */
  readonly instrucoes: string;
  /** O que o app acrescenta às instruções para este livro (a Convenção numérica, a mesma em todos os pedidos); vai depois delas. */
  readonly adendo: string;
  /** O JSON Schema do objeto `{itens: [...]}`; a resposta de um pedido é o array `itens`. */
  readonly formatoSaida: unknown;
  readonly pedidos: readonly AgentOrder[];
}

export const AGENT_LOT_ITEMS = 20;

/** O texto do system do pedido (a mensagem pode vir em partes, nos modelos `anthropic/*`). */
export function systemTextOf(body: Record<string, unknown>): string {
  const messages = body["messages"] as readonly { role: string; content: unknown }[] | undefined;
  const content = messages?.find((m) => m.role === "system")?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part: { text?: string }) => part.text ?? "").join("");
  throw new Error("o pedido não tem mensagem de sistema");
}

export function userTextOf(body: Record<string, unknown>): string {
  const messages = body["messages"] as readonly { role: string; content: unknown }[] | undefined;
  const content = messages?.find((m) => m.role === "user")?.content;
  if (typeof content !== "string") throw new Error("o pedido não tem mensagem de usuário");
  return content;
}

export interface PlanAgentOptions extends Pick<ConferOptions, "publicationId" | "chapter" | "limit" | "batchItems" | "batchChars"> {
  readonly lotItems?: number;
}

export interface AgentPlanDeps {
  readonly store: Pick<ConferenceStore, "loadPublication">;
  readonly preparer: OrderPreparer;
  readonly instructions: string;
  readonly outputSchema: unknown;
  /** O caminho do arquivo de cache da chave, e se ele já tem resposta. */
  readonly cachePathOf: (key: string) => string;
  readonly isCached: (key: string) => Promise<boolean>;
}

export interface AgentPlan {
  readonly lots: readonly AgentLot[];
  readonly publicationTitle: string;
  /** Chamadas que a rodada comum faria, e quantas já estavam no cache. */
  readonly calls: number;
  readonly alreadyCached: number;
  readonly items: number;
}

/** As chamadas que a rodada comum faria (os mesmos lotes de itens), menos as que o cache já tem, em lotes de uns 20 itens. */
export async function planAgentLots(deps: AgentPlanDeps, options: PlanAgentOptions): Promise<AgentPlan> {
  const { publication, batches } = await planTranscription(deps.store, options);
  const size = options.lotItems ?? AGENT_LOT_ITEMS;
  const seen = new Set<string>();
  let calls = 0;
  let alreadyCached = 0;
  let items = 0;
  const pending: { request: PreparedOrder; mensagem: string }[] = [];
  let adendo: string | null = null;
  for (const batch of batches) {
    const request = deps.preparer.prepare(
      batch.map((b) => b.item),
      publication.convention,
    );
    if (seen.has(request.key)) continue;
    seen.add(request.key);
    calls += 1;
    if (await deps.isCached(request.key)) {
      alreadyCached += 1;
      continue;
    }
    const system = systemTextOf(request.body);
    if (!system.startsWith(deps.instructions)) throw new Error("o system do pedido não começa pelas instruções do Math Derive");
    items += request.ids.length;
    const extra = system.slice(deps.instructions.length);
    if (adendo !== null && adendo !== extra) throw new Error("o adendo das instruções muda de um pedido para o outro");
    adendo = extra;
    pending.push({ request, mensagem: userTextOf(request.body) });
  }

  const lots: AgentLot[] = [];
  let current: AgentOrder[] = [];
  let count = 0;
  const close = (): void => {
    if (current.length === 0) return;
    lots.push({
      name: `lote-${String(lots.length + 1).padStart(2, "0")}`,
      modelo: deps.preparer.model,
      instrucoes: deps.instructions,
      adendo: adendo ?? "",
      formatoSaida: deps.outputSchema,
      pedidos: current,
    });
    current = [];
    count = 0;
  };
  for (const { request, mensagem } of pending) {
    current.push({
      pedido: `p${current.length + 1}`,
      itens: request.ids,
      mensagem,
      chave: request.key,
      cache: deps.cachePathOf(request.key),
    });
    count += request.ids.length;
    if (count >= size) close();
  }
  close();
  return { lots, publicationTitle: publication.title, calls, alreadyCached, items };
}

/** O `LEIA.md` do lote: curto, para o agente que vai transcrever. */
export function readmeOf(lot: AgentLot): string {
  const items = lot.pedidos.reduce((n, p) => n + p.itens.length, 0);
  return [
    `# ${lot.name}: ${lot.pedidos.length} pedidos, ${items} itens`,
    "",
    "Você monta as células do Math Derive para cada pedido, como uma IA de transcrição faria.",
    "",
    "1. Leia `pedidos.json` desta pasta. `instrucoes` + `adendo` formam o system prompt (valem para todos os pedidos);",
    "   o `adendo` vem depois das instruções e vale sobre a seção 4 (não converta números).",
    "   `formato_saida` é o JSON Schema do objeto `{\"itens\": [...]}`.",
    "2. Para cada pedido, `mensagem` é o JSON dos itens a transcrever. Siga as instruções e devolva,",
    "   para cada item da mensagem, um objeto `{\"id\": ..., \"celulas\": [...]}` com o mesmo `id`, na ordem deles.",
    "3. Escreva `respostas.json` nesta pasta, neste formato (o `itens` de cada pedido é o array `itens` do schema,",
    "   sem o objeto de fora):",
    "",
    "```json",
    "[",
    '  { "pedido": "p1", "itens": [ { "id": "cap01-s01.e1", "celulas": [ { "papel": "calculo", "latex": "...", "unicode": "...", "esperado": null, "origem": "..." } ] } ] },',
    '  { "pedido": "p2", "itens": [ ... ] }',
    "]",
    "```",
    "",
    "- Um pedido sem resposta fica de fora; um pedido com item faltando, sobrando ou fora do schema é recusado.",
    "- É JSON de verdade: cada barra invertida do LaTeX vai dobrada (`\\\\frac`), e nada fora do array.",
    "- Não grave nada além de `respostas.json`; o app importa as respostas e grava o cache.",
    "",
  ].join("\n");
}

/** O que um arquivo `respostas.json` traz, ainda sem conferir contra os pedidos. */
export interface AnswerEntry {
  readonly pedido: string;
  readonly itens: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lê o `respostas.json`: um array de `{pedido, itens}` (ou `{respostas: [...]}`), com ou sem cerca ```json. */
export function parseAnswerFile(text: string): { entries: AnswerEntry[]; problems: string[] } {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch (error) {
    return { entries: [], problems: [`respostas.json não é JSON (${error instanceof Error ? error.message : String(error)})`] };
  }
  const list = Array.isArray(json) ? json : isRecord(json) && Array.isArray(json["respostas"]) ? json["respostas"] : null;
  if (list === null) return { entries: [], problems: ["respostas.json não é um array de {pedido, itens}"] };
  const entries: AnswerEntry[] = [];
  const problems: string[] = [];
  for (const raw of list) {
    if (!isRecord(raw) || typeof raw["pedido"] !== "string") {
      problems.push("entrada sem `pedido`");
      continue;
    }
    entries.push({ pedido: raw["pedido"], itens: raw["itens"] });
  }
  return { entries, problems };
}

export type AnswerCheck =
  | { readonly ok: true; readonly response: string; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * A mesma validação que a resposta da API passa: o texto vira `parseItemCells` e só vale com item
 * aproveitável. A diferença é a exigência de que TODOS os itens do pedido venham (a rodada comum
 * pediria o item que faltou sozinho, com outra chave; aqui o pedido inteiro é refeito).
 * O texto guardado é o array `itens`, como o transcritor do OpenRouter o guarda.
 */
export function checkAnswer(order: Pick<AgentOrder, "itens">, itens: unknown): AnswerCheck {
  if (!Array.isArray(itens)) return { ok: false, reasons: ["`itens` não é um array"] };
  const response = JSON.stringify(itens);
  const parsed = parseItemCells(response, order.itens);
  const missing = order.itens.filter((id) => !parsed.items.some((item) => item.id === id));
  const reasons: string[] = [];
  if (parsed.items.length === 0) reasons.push("nenhum item aproveitável");
  for (const id of missing) reasons.push(`${id}: o item não veio`);
  for (const problem of parsed.problems) {
    if (/a IA não devolveu o item/.test(problem)) continue;
    // Uma célula descartada não recusa a resposta (a API também a aceita); item que ninguém pediu, sim.
    if (/item que ninguém pediu|item sem id/.test(problem)) reasons.push(problem);
  }
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, response, warnings: parsed.problems };
}

/**
 * O transcritor da rodada sem rede: só lê o cache em disco e, onde ele não tem a resposta, devolve o
 * lote sem células (o item vai para "itens sem células") em vez de falhar a rodada inteira.
 */
export class CacheOnlyTranscriber implements CellTranscriber {
  readonly model: string;
  readonly instructionsDigest: string;
  /** As chamadas sem resposta no cache, na ordem em que a rodada as pediu. */
  readonly misses: { itemIds: readonly string[]; key: string }[] = [];

  constructor(private readonly inner: CellTranscriber) {
    this.model = inner.model;
    this.instructionsDigest = inner.instructionsDigest;
  }

  async transcribe(items: readonly MathItem[], convention: NumericConvention): Promise<TranscribeOutcome> {
    try {
      return await this.inner.transcribe(items, convention);
    } catch (error) {
      if (!(error instanceof CacheMissError)) throw error;
      this.misses.push({ itemIds: error.itemIds, key: error.key });
      return { parsed: { items: [], problems: [error.message] }, cached: true, elapsedMs: 0 };
    }
  }
}
