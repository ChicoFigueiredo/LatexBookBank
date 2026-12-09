import { topicsOfPublication, type PublicationMap, type TranscriptionTopic } from "../domain/acervo";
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
  prepare(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): PreparedOrder;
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
  /** Só na retranscrição: o que a IA devolveu antes para os itens do pedido (o array `itens` do cache, como está). */
  readonly celulas_antigas?: unknown;
  /** Só na retranscrição: o que o revisor apontou nos itens do pedido. */
  readonly problemas_revisor?: readonly RetranscribeProblem[];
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
  /** Só na retranscrição: o adendo EXTRA do export (não entra na chave do cache); vai depois do `adendo`. */
  readonly adendoExtra?: string;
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
  /** Retranscrever estes itens, mesmo que estejam no cache (o export comum só pede o que o cache não tem). */
  readonly retranscribe?: readonly RetranscribeItem[];
}

/** Um problema que o revisor apontou: `celula` é a posição na lista de células do item (a partir de 0), ou `null`. */
export interface RetranscribeProblem {
  readonly item: string;
  readonly celula: number | null;
  readonly tipo: string;
  readonly detalhe: string;
}

/** Um item a retranscrever e o que se sabe de errado nele. */
export interface RetranscribeItem {
  readonly id: string;
  readonly problemas: readonly Omit<RetranscribeProblem, "item">[];
}

/**
 * O arquivo de itens da retranscrição: um array de `{id, problemas?: [{celula?, tipo?, detalhe?}]}` (ou só o
 * id, em texto), ou `{itens: [...]}`. O mesmo id repetido junta os problemas.
 */
export function parseRetranscribeItems(text: string): { items: RetranscribeItem[]; problems: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  } catch (error) {
    return { items: [], problems: [`o arquivo de itens não é JSON (${error instanceof Error ? error.message : String(error)})`] };
  }
  const list = Array.isArray(json) ? json : isRecord(json) && Array.isArray(json["itens"]) ? json["itens"] : null;
  if (list === null) return { items: [], problems: ["o arquivo de itens não é um array"] };
  const byId = new Map<string, Omit<RetranscribeProblem, "item">[]>();
  const problems: string[] = [];
  for (const raw of list) {
    const entry = typeof raw === "string" ? { id: raw } : raw;
    if (!isRecord(entry) || typeof entry["id"] !== "string" || entry["id"] === "") {
      problems.push(`entrada sem id: ${JSON.stringify(raw).slice(0, 80)}`);
      continue;
    }
    const mine = byId.get(entry["id"]) ?? [];
    byId.set(entry["id"], mine);
    const listed = Array.isArray(entry["problemas"]) ? entry["problemas"] : [];
    for (const p of listed) {
      if (!isRecord(p)) continue;
      mine.push({
        celula: typeof p["celula"] === "number" ? p["celula"] : null,
        tipo: String(p["tipo"] ?? ""),
        detalhe: String(p["detalhe"] ?? ""),
      });
    }
  }
  return { items: [...byId].map(([id, ps]) => ({ id, problemas: ps })), problems };
}

/**
 * O adendo EXTRA do export de retranscrição (pedido do dono, 08/12/2026). Fica de fora da chave do cache:
 * a resposta nova entra sob a chave do pedido original, calculada com o adendo de sempre.
 */
export const RETRANSCRIBE_ADDENDUM = [
  "",
  "## Adendo da retranscrição (só neste export; vale depois do adendo do livro)",
  "",
  "Este pedido REFAZ uma transcrição que um revisor reprovou. Cada pedido traz, ao lado da `mensagem`:",
  "`celulas_antigas` (o que a IA devolveu antes, item a item) e `problemas_revisor` (o que o revisor ou a triagem",
  "apontou: `item`, `celula` = posição na lista `celulas` do item a partir de 0 (ou `null`), `tipo` e `detalhe`).",
  "",
  "1. **Corrija o que o revisor apontou.** Releia o item na `mensagem`, confira cada célula apontada contra o livro e",
  "   refaça-a. Transcrição infiel (fator perdido, enunciado reformulado, alínea trocada) volta ao que o livro",
  "   imprime. Termo geral `a_n` sem definição: declare-o (`a_n := …`) numa célula antes de usá-lo, ou escreva a",
  "   expressão do termo. Não invente gabarito: o `esperado` continua sendo só o que o livro diz.",
  "2. **Devolva o pedido inteiro**, todos os itens da `mensagem`, no formato de sempre. Os itens que",
  "   `problemas_revisor` não cita: copie as `celulas_antigas` sem mudar nada, a menos que estejam erradas.",
  "   Nos itens citados, mexa só no que o apontamento pede; o que já estava certo fica igual.",
  "3. **Regra nova: comando nunca dentro de uma expressão.** Comando (`resolver`, `finite_set`, `interval`,",
  "   `element_of`) não pode vir embutido numa expressão maior (por exemplo `resolver(…) = 3/2`, `x ∈ resolver(…)`,",
  "   `finite_set(…) ∪ …`, `intervalo(…) ∩ …`). Ele vai numa célula própria, com o `esperado` do livro nessa mesma",
  "   célula. Para `resolver`, o esperado é o conjunto: `{\"tipo\":\"valor\",\"valor\":\"{-2; 2}\"}` (a forma",
  "   `x = -2 ou x = 2` reprova). Não use atribuição (`S := resolver(…)` dá erro) nem referência a outra célula",
  "   (`#1`, nome do resultado). Uma célula que é só o comando, com o `esperado` do livro, está certa e não se reescreve.",
  "   Exceções que o motor já resolve, deixe como estão: `y = E` (a igualdade que define ou isola uma variável) e",
  "   `b = 20` (atribuição de valor).",
  "4. **Não reescreva** células do tipo `d/dx f = g`, `lim … = v`, nem células com ∫ ou ∑ em Unicode: o motor passa",
  "   a aceitá-las como estão.",
  "5. A paridade LaTeX × Unicode e a resposta (`respostas.json`) seguem as regras de sempre.",
].join("\n");

export interface AgentPlanDeps {
  readonly store: Pick<ConferenceStore, "loadPublication">;
  readonly preparer: OrderPreparer;
  /** O mapa publicação → coleção/livro: dele vêm os assuntos (Física, EDO) do prompt. Sem ele, o prompt é o comum. */
  readonly publications?: PublicationMap;
  readonly instructions: string;
  readonly outputSchema: unknown;
  /** O caminho do arquivo de cache da chave, e se ele já tem resposta. */
  readonly cachePathOf: (key: string) => string;
  readonly isCached: (key: string) => Promise<boolean>;
  /** O texto guardado no cache sob a chave (o array `itens`), ou `null`. Só a retranscrição o usa. */
  readonly readCached?: (key: string) => Promise<string | null>;
}

export interface AgentPlan {
  readonly lots: readonly AgentLot[];
  readonly publicationTitle: string;
  /** Chamadas que a rodada comum faria, e quantas já estavam no cache. */
  readonly calls: number;
  readonly alreadyCached: number;
  readonly items: number;
  /** Só na retranscrição: os ids pedidos que nenhuma chamada tem, e os cujo pedido não está no cache. */
  readonly retranscribe?: {
    readonly requested: number;
    readonly missing: readonly string[];
    readonly uncached: readonly string[];
  };
}

/** As chamadas que a rodada comum faria (os mesmos lotes de itens), menos as que o cache já tem, em lotes de uns 20 itens. */
export async function planAgentLots(deps: AgentPlanDeps, options: PlanAgentOptions): Promise<AgentPlan> {
  const { publication, batches } = await planTranscription(deps.store, options);
  const size = options.lotItems ?? AGENT_LOT_ITEMS;
  const topics = topicsOfPublication(deps.publications, publication.id);
  const seen = new Set<string>();
  let calls = 0;
  let alreadyCached = 0;
  let items = 0;
  const pending: { request: PreparedOrder; mensagem: string; antigas?: unknown; problemas?: RetranscribeProblem[] }[] = [];
  let adendo: string | null = null;
  const redo = options.retranscribe === undefined ? null : new Map(options.retranscribe.map((r) => [r.id, r]));
  const foundIds = new Set<string>();
  const uncached = new Set<string>();
  for (const batch of batches) {
    if (redo !== null && !batch.some((b) => redo.has(b.item.id))) continue;
    const request = deps.preparer.prepare(
      batch.map((b) => b.item),
      publication.convention,
      topics,
    );
    if (seen.has(request.key)) continue;
    seen.add(request.key);
    calls += 1;
    let antigas: unknown;
    let problemas: RetranscribeProblem[] | undefined;
    if (redo === null) {
      if (await deps.isCached(request.key)) {
        alreadyCached += 1;
        continue;
      }
    } else {
      const cited = request.ids.filter((id) => redo.has(id));
      for (const id of cited) foundIds.add(id);
      // O que o lote não devolveu a rodada comum pede sozinho (outra chave): as células antigas desses itens estão lá.
      const found = new Map<string, unknown>();
      const read = async (key: string, ids: readonly string[]): Promise<void> => {
        const text = deps.readCached === undefined ? null : await deps.readCached(key);
        if (text !== null) for (const entry of oldItemsOf(text, ids)) found.set(entry["id"] as string, entry);
      };
      await read(request.key, request.ids);
      for (const { item } of batch) {
        if (found.has(item.id) || batch.length === 1) continue;
        await read(deps.preparer.prepare([item], publication.convention, topics).key, [item.id]);
      }
      if (!cited.some((id) => found.has(id))) {
        for (const id of cited) uncached.add(id);
        continue;
      }
      antigas = request.ids.flatMap((id) => (found.has(id) ? [found.get(id)] : []));
      problemas = cited.flatMap((id) => (redo.get(id)?.problemas ?? []).map((p) => ({ item: id, ...p })));
    }
    const system = systemTextOf(request.body);
    if (!system.startsWith(deps.instructions)) throw new Error("o system do pedido não começa pelas instruções do Math Derive");
    items += request.ids.length;
    const extra = system.slice(deps.instructions.length);
    if (adendo !== null && adendo !== extra) throw new Error("o adendo das instruções muda de um pedido para o outro");
    adendo = extra;
    pending.push({
      request,
      mensagem: userTextOf(request.body),
      ...(redo === null ? {} : { antigas, problemas: problemas ?? [] }),
    });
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
      ...(redo === null ? {} : { adendoExtra: RETRANSCRIBE_ADDENDUM }),
    });
    current = [];
    count = 0;
  };
  for (const { request, mensagem, antigas, problemas } of pending) {
    current.push({
      pedido: `p${current.length + 1}`,
      itens: request.ids,
      mensagem,
      chave: request.key,
      cache: deps.cachePathOf(request.key),
      ...(problemas === undefined ? {} : { celulas_antigas: antigas, problemas_revisor: problemas }),
    });
    count += request.ids.length;
    if (count >= size) close();
  }
  close();
  return {
    lots,
    publicationTitle: publication.title,
    calls,
    alreadyCached,
    items,
    ...(redo === null
      ? {}
      : {
          retranscribe: {
            requested: redo.size,
            missing: [...redo.keys()].filter((id) => !foundIds.has(id)),
            uncached: [...uncached],
          },
        }),
  };
}

/** Do que o cache guarda (o array `itens`), os itens destes ids, como estão; vazio se o texto não vale. */
function oldItemsOf(cached: string, ids: readonly string[]): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cached);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is Record<string, unknown> => isRecord(entry) && typeof entry["id"] === "string" && ids.includes(entry["id"]),
  );
}

/** O `LEIA.md` do lote: curto, para o agente que vai transcrever. */
export function readmeOf(lot: AgentLot): string {
  const items = lot.pedidos.reduce((n, p) => n + p.itens.length, 0);
  if (lot.adendoExtra !== undefined) return retranscribeReadmeOf(lot, items);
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

/** O `LEIA.md` de um lote de retranscrição. */
function retranscribeReadmeOf(lot: AgentLot, items: number): string {
  return [
    `# ${lot.name}: RETRANSCRIÇÃO de ${lot.pedidos.length} pedidos, ${items} itens`,
    "",
    "Um revisor reprovou células destes itens. Você refaz a transcrição, como uma IA de transcrição faria, corrigindo o que ele apontou.",
    "",
    "1. Leia `pedidos.json` desta pasta. O system prompt é `instrucoes` + `adendo` + `adendo_extra` (valem para todos os pedidos;",
    "   o `adendo` vale sobre a seção 4 e o `adendo_extra` traz a regra da retranscrição). `formato_saida` é o JSON Schema",
    "   do objeto `{\"itens\": [...]}`.",
    "2. Cada pedido tem a `mensagem` (o JSON dos itens do livro), as `celulas_antigas` (o que a IA devolveu antes) e os",
    "   `problemas_revisor` (o que apontaram). Devolva, para CADA item da `mensagem`, `{\"id\": ..., \"celulas\": [...]}`, na ordem.",
    "   Item que o revisor não citou: repita as células antigas, a menos que estejam erradas.",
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
    "- Não grave nada além de `respostas.json`; o app importa as respostas (`--sobrescrever`) e guarda as antigas num backup.",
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
 * O que fazer com uma resposta válida, dado o que o cache já tem sob a chave:
 * `write` (não havia nada), `skip` (já havia e não se sobrescreve), `unchanged` (a mesma resposta; nada a gravar) ou
 * `overwrite` (a resposta nova troca a antiga, que vai para o backup).
 */
export function importDecision(
  existing: string | null,
  next: string,
  overwrite: boolean,
): "write" | "skip" | "unchanged" | "overwrite" {
  if (existing === null) return "write";
  if (!overwrite) return "skip";
  return existing === next ? "unchanged" : "overwrite";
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

  async transcribe(items: readonly MathItem[], convention: NumericConvention, topics?: readonly TranscriptionTopic[]): Promise<TranscribeOutcome> {
    try {
      return await this.inner.transcribe(items, convention, topics);
    } catch (error) {
      if (!(error instanceof CacheMissError)) throw error;
      this.misses.push({ itemIds: error.itemIds, key: error.key });
      return { parsed: { items: [], problems: [error.message] }, cached: true, elapsedMs: 0 };
    }
  }
}
