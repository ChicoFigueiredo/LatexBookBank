import { readFile, writeFile } from "node:fs/promises";

import { env as appEnv } from "../src/shared/config/env.ts";
import { exportReview } from "../src/modules/math-derive/application/export-review.ts";
import { conferPublication } from "../src/modules/math-derive/application/confer-publication.ts";
import type { CellTranscriber } from "../src/modules/math-derive/application/ports.ts";
import { costOf, sumUsage } from "../src/modules/math-derive/domain/ai-cost.ts";
import { HubCellTranscriber } from "../src/modules/math-derive/infrastructure/hub-cell-transcriber.ts";
import { guardDatabase } from "../src/modules/math-derive/application/database-guard.ts";
import { loadInstructions } from "../src/modules/math-derive/infrastructure/transcription-instructions.ts";
import { CacheOnlyTranscriber } from "../src/modules/math-derive/application/agent-batches.ts";
import { exportAgentOrders, importAgentAnswers, readRetranscribeItems } from "../src/modules/math-derive/infrastructure/agent-batch-files.ts";
import { ThermalGatedTranscriber } from "../src/modules/math-derive/application/thermal-gated-transcriber.ts";
import { ReserveCellTranscriber } from "../src/modules/math-derive/application/reserve-transcriber.ts";
import { SplittingCellTranscriber } from "../src/modules/math-derive/application/splitting-transcriber.ts";
import { IA_HUB_BASE_URL, IA_HUB_LOCAL_MODELS, isIaHubUrl } from "../src/modules/agents/domain/ia-hub.ts";
import { thermalGuard } from "../src/modules/thermal/infrastructure/thermal-deps.ts";
import { PrismaConferenceStore } from "../src/modules/math-derive/infrastructure/prisma-conference-store.ts";
import { sendQueued, type SendReport } from "../src/modules/math-derive/application/send-to-acervo.ts";
import type { PublicationMap } from "../src/modules/math-derive/domain/acervo.ts";
import { AcervoHttpClient } from "../src/modules/math-derive/infrastructure/acervo-http-client.ts";
import { loadPublicationMap, readAcervoKey } from "../src/modules/math-derive/infrastructure/acervo-config.ts";
import { PrismaAcervoStore } from "../src/modules/math-derive/infrastructure/prisma-acervo-store.ts";
import { readReviewLots, writeReviewLots } from "../src/modules/math-derive/infrastructure/review-files.ts";
import { DEFAULT_ENGINE_TIMEOUT_MS, nodeWasmEngine } from "../src/modules/math-derive/infrastructure/wasm-node-engine.ts";

/**
 * A Conferência do Math Derive em lote (ADRs 0018 e 0027): monta as células de cada trecho de teoria e de
 * cada questão de uma publicação (ou de um capítulo) com a IA do IA Hub, confere no motor do Math Derive
 * (o pacote `@chicofigueiredo/math-derive-wasm`), compara com a resposta do livro e grava o resultado como Célula Conferida.
 *
 *     bun --conditions=react-server run scripts/conferir-math-derive.ts <publicationId> [opções]
 *
 *     --capitulo N        só o capítulo N do livro (1 = "I"); sem ele, o livro inteiro
 *     --modelo M          a Capacidade do IA Hub (padrão: MATH_DERIVE_MODEL, depois AI_MODEL)
 *     --modelo-reserva M  a Capacidade que assume se um `nuvem-*` responder 404 (padrão: llm-qwen3-14b)
 *     --max-tokens N      o teto de tokens de saída por chamada (padrão: MATH_DERIVE_MAX_TOKENS, depois 32000)
 *     --estimar-itens N   para a estimativa de custo (padrão 20000, a onda 1)
 *     --cache DIR         onde guardar as respostas da IA (padrão: MATH_DERIVE_CACHE_DIR); refazer
 *                         a conferência com o mesmo cache não chama a IA
 *     --aplicar           grava num banco cujo nome não tem "copia" (o padrão é recusar)
 *     --simular           calcula e relata, sem gravar
 *     --limite N          só os N primeiros itens
 *     --timeout-motor S   segundos que o motor tem por capítulo antes de ser encerrado (padrão 600; capítulo com
 *                         muitas definições pode passar disso)
 *     --lote N            itens por chamada à IA (padrão 4)
 *     --paralelo N        chamadas à IA ao mesmo tempo (padrão 1; só para `nuvem-*`, a placa atende uma de cada vez)
 *     --relatorio ARQ     grava o relatório (JSON) neste arquivo
 *     --exportar-revisao DIR   monta, SEM chamar a IA (só o cache em disco), os pares item + células em
 *                         DIR/lote-NN/pares.json (20 itens por lote) para o revisor da transcrição;
 *                         não roda o motor nem grava nada
 *     --so-divergentes ARQ[,ARQ]  com --exportar-revisao: só os itens que têm célula "falhou" ou "gabarito suspeito"
 *                         nos relatórios (--relatorio) da Conferência; as chamadas seguem as mesmas, para o cache valer
 *     --aplicar-revisao DIR    lê DIR/lote-NN/revisao.json e marca como Recusadas pela revisão as células
 *                         reprovadas (saem de Conferida; o motivo vai nas notas da célula); o relatório
 *                         ganha o placar com e sem a revisão, e `ARQ.revisado.json` sai sem as recusadas
 *
 * Transcrição por agentes (subagentes Haiku da assinatura, lançados fora do app):
 *
 *     --exportar-pedidos DIR    SEM IA: para cada chamada que o cache ainda não tem, grava em
 *                         DIR/lote-NN/pedidos.json (uns 20 itens por lote) o system prompt, a mensagem e o formato
 *                         de saída, e o LEIA.md do agente; o agente escreve DIR/lote-NN/respostas.json
 *     --importar-respostas DIR  valida cada respostas.json com o leitor da API e grava no cache, sob a chave que o
 *                         transcritor usaria; o que não vale vai para DIR/invalidas.json. Não precisa de publicationId
 *     --retranscrever-itens ARQ.json  junto com --exportar-pedidos: exporta os pedidos que contêm esses itens MESMO
 *                         que estejam no cache, com as células antigas, os problemas apontados e um adendo extra
 *                         (comando em célula própria; corrija o que o revisor apontou). ARQ.json: array de
 *                         {id, problemas?: [{celula, tipo, detalhe}]}
 *     --sobrescrever      junto com --importar-respostas: a resposta nova troca a do cache sob a MESMA chave do pedido
 *                         original; a antiga fica em <cache>/_antes-retranscricao/<chave>.json (para desfazer)
 *     --so-cache          a rodada comum sem rede nem chave: lê só o cache e, onde faltar resposta, pula o item
 *
 * Acervo de Células do Math Derive (a VPS do dono; chave em MATH_ACERVO_KEY_FILE ou MATH_ACERVO_KEY, URL em
 * MATH_ACERVO_URL; a chave nunca é impressa):
 *
 *     --enviar-acervo     depois de gravar a Conferência, manda ao acervo as células Conferidas e
 *                         Confirmadas pendentes (um pedido por capítulo, em blocos de até 200). Com
 *                         --simular, só relata o que iria, sem enviar nem gravar a fila
 *     --reenviar-acervo   não confere nada: reenvia só as pendentes (rede que caiu) e as que ficaram sem
 *                         mapeamento. Sem <publicationId>, varre todas as publicações com fila
 *     --incluir-recusadas junto com os dois acima: tenta de novo também as que o acervo recusou (4xx)
 *     --acervo-paralelo N pedidos ao mesmo tempo (1 ou 2; padrão 1)
 *     --acervo-saude      só consulta GET /healthz do acervo e sai (não manda célula nenhuma)
 *
 * A IA é sempre a do IA Hub: AI_BASE_URL (o Hub, na tailnet; sem ela vale o endereço padrão) e AI_API_KEY
 * (a chave do projeto lbb), nunca impressa nem gravada. Com um `nuvem-*`, se o Hub responder 404
 * `model_not_available`, a rodada passa à Capacidade local de reserva. Os modos que só leem o cache
 * (--so-cache, --exportar-pedidos, --exportar-revisao) não precisam de chave nem de rede.
 *
 * Variáveis: DATABASE_URL, AI_BASE_URL, AI_API_KEY, AI_MODEL, AI_HUB_QUEUE_URL/KEY, MATH_DERIVE_DIR (o
 * repositório do Math Derive, só leitura: instruções de transcrição e publicacoes.json),
 * MATH_DERIVE_CACHE_DIR, MATH_DERIVE_MODEL, MATH_DERIVE_MAX_TOKENS. Rode com o dev server parado, ou
 * numa cópia do banco.
 */

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/** O que o envio ao acervo contou, sem nada que seja segredo. */
function printSendReport(report: SendReport, dryRun: boolean): void {
  console.log("");
  console.log(`Acervo de Células${dryRun ? " (ensaio: nada foi enviado nem gravado)" : ""}`);
  console.log(`${report.publications} publicações · ${report.eligible} células elegíveis (Conferidas ou Confirmadas)`);
  if (dryRun) {
    console.log(`iriam ${report.plannedRequests} pedidos · ${report.unmapped} sem mapeamento · ${report.invalid} inválidas`);
  } else {
    console.log(
      `${report.queued} entraram na fila · ${report.sent} enviadas · ${report.pending} pendentes · ` +
        `${report.refused} recusadas · ${report.unmapped} sem mapeamento · ${report.invalid} inválidas · ${report.requests} pedidos`,
    );
    if (report.aborted) console.log("parou antes do fim: o acervo não respondeu. O resto segue pendente; use --reenviar-acervo.");
  }
  for (const error of report.errors.slice(0, 10)) console.log(`  ! ${error}`);
  if (report.errors.length > 10) console.log(`  … e mais ${report.errors.length - 10} (veja a tabela math_derive_acervo_envios)`);
}

async function runAcervoSend(
  args: readonly string[],
  env: ReturnType<typeof appEnv>,
  publicationId: string | undefined,
  dryRun: boolean,
): Promise<SendReport> {
  if (env.mathAcervoUrl === null) throw new Error("MATH_ACERVO_URL não definido (a origem do acervo, em apps/web/.env.local).");
  if (env.mathDeriveDir === null) throw new Error("MATH_DERIVE_DIR não definido (livros/publicacoes.json mora nele).");
  const publications = await loadPublicationMap(env.mathDeriveDir);
  const chapter = option(args, "--capitulo");
  const parallel = Number(option(args, "--acervo-paralelo") ?? "1");
  if (parallel !== 1 && parallel !== 2) throw new Error("--acervo-paralelo: use 1 ou 2.");
  // Ensaio não precisa da chave: nada sai da máquina.
  const client = new AcervoHttpClient({
    baseUrl: env.mathAcervoUrl,
    apiKey: dryRun ? "ensaio" : await readAcervoKey(env),
  });
  return sendQueued(
    { store: new PrismaAcervoStore(), client, publications, concurrency: parallel, log: (m) => console.log(m) },
    {
      ...(publicationId ? { publicationId } : {}),
      ...(chapter ? { chapter: Number(chapter) } : {}),
      ...(args.includes("--incluir-recusadas") ? { includeRefused: true } : {}),
      dryRun,
    },
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const publicationId = args.find((arg, i) => !arg.startsWith("--") && !(args[i - 1] ?? "").startsWith("--") ) ?? "";
  const resendOnly = args.includes("--reenviar-acervo");
  const healthOnly = args.includes("--acervo-saude");

  const env = appEnv();
  const apply = args.includes("--aplicar");
  const simulate = args.includes("--simular");

  if (healthOnly) {
    if (env.mathAcervoUrl === null) throw new Error("MATH_ACERVO_URL não definido.");
    const health = await new AcervoHttpClient({ baseUrl: env.mathAcervoUrl, apiKey: "saude" }).health();
    console.log(`GET /healthz: ${health.status}${health.ok ? " (de pé)" : " (fora)"}`);
    return;
  }

  const answersDir = option(args, "--importar-respostas");
  if (answersDir !== undefined) {
    const overwrite = args.includes("--sobrescrever");
    const r = await importAgentAnswers(answersDir, { overwrite });
    console.log(`${r.lots} lotes com respostas · ${r.imported} pedidos gravados no cache · ${r.alreadyCached} já estavam no cache`);
    if (overwrite) {
      console.log(`${r.overwritten} respostas trocadas (as antigas, em <cache>/_antes-retranscricao/<chave>.json) · ${r.unchanged} iguais às que o cache já tinha`);
    }
    console.log(`${r.invalid.length} respostas inválidas${r.invalid.length ? ` (em ${answersDir}/invalidas.json)` : ""} · ${r.unanswered.length} pedidos sem resposta`);
    for (const w of r.warnings.slice(0, 10)) console.log(`  ! ${w}`);
    return;
  }

  if (!publicationId && !resendOnly) {
    throw new Error("Uso: conferir-math-derive.ts <publicationId> [--capitulo N] [--aplicar] [--enviar-acervo] …");
  }

  const guard = guardDatabase(env.databaseUrl, apply);
  if (!guard.allowed) throw new Error(`Recusado: ${guard.reason}`);

  // Só reenviar: a fila de saída, sem IA nem motor.
  if (resendOnly) {
    printSendReport(await runAcervoSend(args, env, publicationId || undefined, simulate), simulate);
    return;
  }

  if (env.mathDeriveDir === null) throw new Error("MATH_DERIVE_DIR não definido (a pasta do repositório do Math Derive).");
  if (args.includes("--ia")) throw new Error("--ia saiu: a IA das células é sempre a do IA Hub (ADR 0027).");
  const maxTokensOption = option(args, "--max-tokens");
  const maxTokens = maxTokensOption !== undefined ? Number(maxTokensOption) : env.mathDeriveMaxTokens;
  if (maxTokens !== null && maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    throw new Error(`--max-tokens inválido: ${maxTokensOption} (um inteiro positivo)`);
  }
  const cacheDir = option(args, "--cache") ?? env.mathDeriveCacheDir;
  const exportDir = option(args, "--exportar-revisao");
  const reviewDir = option(args, "--aplicar-revisao");
  const ordersDir = option(args, "--exportar-pedidos");
  const redoFile = option(args, "--retranscrever-itens");
  if (redoFile !== undefined && ordersDir === undefined) throw new Error("--retranscrever-itens vai junto com --exportar-pedidos DIR.");
  if (args.includes("--sobrescrever")) throw new Error("--sobrescrever é do --importar-respostas.");
  const onlyCache = args.includes("--so-cache");
  if ((ordersDir !== undefined || onlyCache) && !cacheDir) throw new Error("--exportar-pedidos e --so-cache precisam do cache em disco (--cache ou MATH_DERIVE_CACHE_DIR).");
  const noNetwork = exportDir !== undefined || ordersDir !== undefined || onlyCache;
  if (exportDir !== undefined && !cacheDir) throw new Error("--exportar-revisao precisa do cache em disco (--cache ou MATH_DERIVE_CACHE_DIR).");
  const instructions = await loadInstructions(env.mathDeriveDir);

  const model = option(args, "--modelo") ?? env.mathDeriveModel ?? env.aiModel;
  if (model === null || model === undefined) throw new Error("Sem modelo: use --modelo, MATH_DERIVE_MODEL ou AI_MODEL.");
  const baseUrl = env.aiBaseUrl ?? IA_HUB_BASE_URL;
  if (!noNetwork && !isIaHubUrl(baseUrl)) {
    throw new Error("A Conferência só chama a IA pelo IA Hub: aponte AI_BASE_URL para o Hub (ADR 0027).");
  }
  const apiKey = noNetwork ? "so-cache" : (env.aiApiKey ?? "");
  if (apiKey === "") throw new Error("Sem AI_API_KEY: ponha a chave do projeto lbb no IA Hub em apps/web/.env.local.");

  const hubTranscriber = (name: string, extra: { queue?: boolean } = {}): HubCellTranscriber =>
    new HubCellTranscriber({
      apiKey,
      model: name,
      instructions,
      baseUrl,
      cacheDir: cacheDir ?? null,
      ...(extra.queue && env.aiTuning.hubQueue !== null
        ? { queue: { ...env.aiTuning.hubQueue, onStatus: (status: string) => console.log(`  [IA Hub] ${status}`) } }
        : {}),
      ...(maxTokens ? { maxTokens } : {}),
      ...(noNetwork ? { cacheOnly: true } : {}),
    });
  // Quem monta os pedidos (e as chaves do cache) da transcrição por agentes.
  const primary = hubTranscriber(model, { queue: true });
  let transcriber: CellTranscriber = primary;
  if (!noNetwork) {
    // O teto do Hub (504 generation_timeout, 900 s): o lote que não termina é dividido ao meio.
    let chosen: CellTranscriber = new SplittingCellTranscriber(primary, (m) => console.log(m));
    // Um `nuvem-*` sem a chave da nuvem no Hub responde 404 `model_not_available`: a local assume.
    if (model.startsWith("nuvem-")) {
      const reserve = hubTranscriber(option(args, "--modelo-reserva") ?? IA_HUB_LOCAL_MODELS.text ?? "llm-qwen3-14b");
      console.log(`IA Hub: ${model}; reserva se a nuvem do Hub responder 404: ${reserve.model}`);
      chosen = new ReserveCellTranscriber(chosen, reserve, (m) => console.log(m));
    }
    // A placa local esquenta: a autopausa térmica (ADR 0016; THERMAL_PAUSE=off a desliga) espera antes de cada chamada.
    transcriber = new ThermalGatedTranscriber(chosen, thermalGuard(), (m) => console.log(m));
  }
  const engineTimeout = option(args, "--timeout-motor");
  if (engineTimeout !== undefined && (!Number.isInteger(Number(engineTimeout)) || Number(engineTimeout) < 1)) {
    throw new Error(`--timeout-motor inválido: ${engineTimeout} (segundos, inteiro a partir de 1)`);
  }
  const engine = nodeWasmEngine(engineTimeout !== undefined ? Number(engineTimeout) * 1000 : DEFAULT_ENGINE_TIMEOUT_MS);

  // A coleção de cada publicação (e, dela, a área do motor) vem do mesmo `publicacoes.json` do envio ao acervo.
  // Sem ele o motor roda sem área, o que muda a política de função (`g(2)` sem declaração), então avisa.
  let publications: PublicationMap | undefined;
  try {
    publications = await loadPublicationMap(env.mathDeriveDir);
  } catch (error) {
    console.warn(`${error instanceof Error ? error.message : error} O motor roda sem área.`);
  }

  const chapter = option(args, "--capitulo");
  const limit = option(args, "--limite");
  const batch = option(args, "--lote");
  const parallel = option(args, "--paralelo");
  if (parallel !== undefined && (!Number.isInteger(Number(parallel)) || Number(parallel) < 1)) {
    throw new Error(`--paralelo inválido: ${parallel} (um inteiro a partir de 1)`);
  }
  const planOptions = {
    publicationId,
    ...(chapter ? { chapter: Number(chapter) } : {}),
    ...(limit ? { limit: Number(limit) } : {}),
    ...(batch ? { batchItems: Number(batch) } : {}),
  };

  if (ordersDir !== undefined) {
    const retranscribe = redoFile === undefined ? undefined : await readRetranscribeItems(redoFile);
    const r = await exportAgentOrders(
      { store: new PrismaConferenceStore(), preparer: primary, instructions, cacheDir: cacheDir as string, ...(publications ? { publications } : {}) },
      { ...planOptions, dir: ordersDir, ...(retranscribe === undefined ? {} : { retranscribe }) },
    );
    if (r.retranscribe !== undefined) {
      console.log(
        `${r.publicationTitle}: retranscrição de ${r.retranscribe.requested} itens pedidos: ${r.pending} pedidos (${r.items} itens) em ${r.lots} lotes, em ${ordersDir}/lote-NN/pedidos.json`,
      );
      if (r.retranscribe.missing.length > 0) console.log(`itens que não são deste livro/capítulo (${r.retranscribe.missing.length}): ${r.retranscribe.missing.slice(0, 20).join(", ")}`);
      if (r.retranscribe.uncached.length > 0) console.log(`itens cujo pedido não está no cache (${r.retranscribe.uncached.length}; ficaram de fora): ${r.retranscribe.uncached.slice(0, 20).join(", ")}`);
      return;
    }
    console.log(`${r.publicationTitle}: ${r.calls} chamadas, ${r.alreadyCached} já no cache, ${r.pending} pedidos (${r.items} itens) em ${r.lots} lotes, em ${ordersDir}/lote-NN/pedidos.json`);
    return;
  }

  if (exportDir !== undefined) {
    const onlyDivergent = option(args, "--so-divergentes");
    let onlyItems: Set<string> | undefined;
    if (onlyDivergent !== undefined) {
      onlyItems = new Set<string>();
      for (const file of onlyDivergent.split(",").filter(Boolean)) {
        const saved = JSON.parse(await readFile(file, "utf8")) as { details?: { itemId: string; verdict: string | null }[] };
        for (const d of saved.details ?? []) if (d.verdict === "falhou" || d.verdict === "gabarito_suspeito") onlyItems.add(d.itemId);
      }
      console.log(`${onlyItems.size} itens com célula falhou ou gabarito suspeito`);
    }
    const exported = await exportReview(
      { store: new PrismaConferenceStore(), transcriber, ...(publications ? { publications } : {}) },
      { ...planOptions, ...(onlyItems ? { onlyItems } : {}), onProgress: (message) => console.log(message) },
    );
    await writeReviewLots(exportDir, exported.lots);
    console.log(`${exported.items} itens em ${exported.lots.length} lotes, em ${exportDir}/lote-NN/pares.json`);
    if (exported.withoutCells.length > 0) console.log(`itens sem células (fora dos lotes): ${exported.withoutCells.join(", ")}`);
    if (exported.problems.length > 0) console.log(`problemas da IA: ${exported.problems.length}`);
    return;
  }

  const review = reviewDir === undefined ? null : await readReviewLots(reviewDir);
  if (review !== null) {
    console.log(
      `revisão: ${review.lots} lotes lidos, ${review.reviewedItems} itens revisados, ${review.reprovedItems} reprovados`,
    );
    for (const problem of review.problems) console.log(`revisão: ${problem}`);
  }

  const cacheOnlyRun = onlyCache ? new CacheOnlyTranscriber(transcriber) : null;
  const started = Date.now();
  const report = await conferPublication(
    { store: new PrismaConferenceStore(), transcriber: cacheOnlyRun ?? transcriber, engine, ...(publications ? { publications } : {}) },
    {
      publicationId,
      save: !simulate,
      ...(chapter ? { chapter: Number(chapter) } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
      ...(batch ? { batchItems: Number(batch) } : {}),
      ...(parallel ? { concurrency: Number(parallel) } : {}),
      ...(review !== null ? { refusals: review.refusals } : {}),
      onProgress: (message) => console.log(message),
    },
  );
  const totalMs = Date.now() - started;

  const graded = (report.byVerdict["ok"] ?? 0) + (report.byVerdict["falhou"] ?? 0) + (report.byVerdict["gabarito_suspeito"] ?? 0);
  console.log("");
  console.log(`${report.publicationTitle}${chapter ? ` — capítulo ${chapter}` : ""}`);
  console.log(`modelo ${report.model} · motor ${report.engineVersion} · banco ${simulate ? "(não gravou)" : "gravado"}`);
  console.log(`${report.items} itens · ${report.cells} células · ${report.calcCells} de cálculo`);
  console.log(`vereditos: ${JSON.stringify(report.byVerdict)}`);
  console.log(`placar: ${report.byVerdict["ok"] ?? 0}/${graded} (ok / com resposta do livro)`);
  let filtered: typeof report | null = null;
  if (review !== null) {
    const kept = report.details.filter((d) => d.refused === null);
    const byVerdict: Record<string, number> = { ...report.byVerdict };
    for (const d of report.details) {
      if (d.refused !== null && d.verdict !== null) byVerdict[d.verdict] = (byVerdict[d.verdict] ?? 0) - 1;
    }
    const gradedKept = (byVerdict["ok"] ?? 0) + (byVerdict["falhou"] ?? 0) + (byVerdict["gabarito_suspeito"] ?? 0);
    filtered = { ...report, byVerdict, calcCells: kept.length, details: kept };
    console.log(
      `revisão: ${report.reviewRefused.length} células recusadas (${report.reviewRefused.filter((k) => report.details.find((d) => d.chave === k)?.verdict === "ok").length} delas com veredito ok)`,
    );
    console.log(`placar sem a revisão: ${report.byVerdict["ok"] ?? 0}/${graded}`);
    console.log(`placar com a revisão: ${byVerdict["ok"] ?? 0}/${gradedKept} (as recusadas saem de Conferida)`);
    if (report.reviewStale.length > 0) {
      console.log(`recusas ignoradas, a transcrição mudou desde o lote: ${report.reviewStale.join(", ")}`);
    }
  }
  console.log(
    `IA: ${report.aiCalls} chamadas (${report.aiCached} do cache), ${(report.aiMs / 1000).toFixed(0)} s · ` +
      `motor ${(report.engineMs / 1000).toFixed(0)} s · total ${(totalMs / 1000).toFixed(0)} s`,
  );
  if (report.aiUsage.length > 0) {
    const usage = sumUsage(report.aiUsage);
    const costs = report.aiUsage.map((u) => costOf(report.model, u));
    const cost = costs.includes(null) ? null : (costs as number[]).reduce((n, c) => n + c, 0);
    const cachedCalls = report.aiUsage.filter((u) => u.cached).length;
    console.log(
      `uso: ${usage.inputTokens} entrada · ${usage.outputTokens} saída · ${usage.cacheReadTokens} cache lido · ` +
        `${usage.cacheWriteTokens} cache escrito (${report.aiUsage.length} chamadas, ${cachedCalls} do cache em disco)`,
    );
    const afterFirst = report.aiUsage.filter((u) => !u.cached).slice(1);
    if (afterFirst.length > 0) {
      const hits = afterFirst.filter((u) => u.cacheReadTokens > 0).length;
      console.log(`cache de prompt: lido em ${hits} de ${afterFirst.length} chamadas depois da primeira`);
    }
    if (cost !== null) {
      const items = Math.max(report.items, 1);
      const wave = Number(option(args, "--estimar-itens") ?? "20000");
      console.log(`custo real pelo usage: US$ ${cost.toFixed(4)} (US$ ${(cost / items).toFixed(5)} por item)`);
      console.log(`estimativa para ${wave} itens: US$ ${((cost / items) * wave).toFixed(0)}`);
    }
    if (report.aiRefusals.length > 0) console.log(`recusados pela IA: ${report.aiRefusals.join(", ")}`);
  }
  if (cacheOnlyRun !== null) console.log(`só cache: ${cacheOnlyRun.misses.length} chamadas sem resposta no cache (puladas, sem rede)`);
  if (report.itemsWithoutCells.length > 0) console.log(`itens sem células: ${report.itemsWithoutCells.join(", ")}`);
  if (report.problems.length > 0) console.log(`problemas da IA: ${report.problems.length} (veja o relatório)`);

  const out = option(args, "--relatorio");
  if (out) {
    await writeFile(out, JSON.stringify({ ...report, totalMs }, null, 1), "utf8");
    console.log(`relatório em ${out}`);
    if (filtered !== null) {
      const filteredOut = out.replace(/\.json$/, "") + ".revisado.json";
      await writeFile(filteredOut, JSON.stringify({ ...filtered, totalMs }, null, 1), "utf8");
      console.log(`relatório sem as células recusadas em ${filteredOut}`);
    }
  }

  if (args.includes("--enviar-acervo")) {
    printSendReport(await runAcervoSend(args, env, publicationId, simulate), simulate);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
