import { readFile, writeFile } from "node:fs/promises";

import Anthropic from "@anthropic-ai/sdk";

import { env as appEnv } from "../src/shared/config/env.ts";
import { LocalAiLease } from "../src/modules/local-ai/application/local-ai-lease.ts";
import { parseConsumers } from "../src/modules/local-ai/domain/consumers.ts";
import { ProcessCommandRunner } from "../src/modules/local-ai/infrastructure/process-command-runner.ts";
import { exportReview } from "../src/modules/math-derive/application/export-review.ts";
import {
  conferPublication,
  NO_LEASE,
  planTranscription,
} from "../src/modules/math-derive/application/confer-publication.ts";
import type { CellTranscriber } from "../src/modules/math-derive/application/ports.ts";
import { costOf, sumUsage } from "../src/modules/math-derive/domain/ai-cost.ts";
import {
  DEFAULT_OPENROUTER_MODEL,
  OpenRouterCellTranscriber,
} from "../src/modules/math-derive/infrastructure/openrouter-cell-transcriber.ts";
import {
  AnthropicCellTranscriber,
  explainError,
  type Effort,
  type PreparedRequest,
} from "../src/modules/math-derive/infrastructure/anthropic-cell-transcriber.ts";
import { collectBatch, submitBatches } from "../src/modules/math-derive/infrastructure/anthropic-batch.ts";
import { guardDatabase } from "../src/modules/math-derive/application/database-guard.ts";
import {
  loadInstructions,
  OllamaCellTranscriber,
} from "../src/modules/math-derive/infrastructure/ollama-cell-transcriber.ts";
import { ThermalGatedTranscriber } from "../src/modules/math-derive/application/thermal-gated-transcriber.ts";
import { thermalGuard } from "../src/modules/thermal/infrastructure/thermal-deps.ts";
import { PrismaConferenceStore } from "../src/modules/math-derive/infrastructure/prisma-conference-store.ts";
import { sendQueued, type SendReport } from "../src/modules/math-derive/application/send-to-acervo.ts";
import { AcervoHttpClient } from "../src/modules/math-derive/infrastructure/acervo-http-client.ts";
import { loadPublicationMap, readAcervoKey } from "../src/modules/math-derive/infrastructure/acervo-config.ts";
import { PrismaAcervoStore } from "../src/modules/math-derive/infrastructure/prisma-acervo-store.ts";
import { readReviewLots, writeReviewLots } from "../src/modules/math-derive/infrastructure/review-files.ts";
import { RodadaLivroEngine } from "../src/modules/math-derive/infrastructure/rodada-livro-engine.ts";

/**
 * A Conferência do Math Derive em lote (ADR 0018): monta as células de cada trecho de teoria e de
 * cada questão de uma publicação (ou de um capítulo) com a IA local, roda no motor do Math Derive,
 * compara com a resposta do livro e grava o resultado como Célula Conferida.
 *
 *     bun --conditions=react-server run scripts/conferir-math-derive.ts <publicationId> [opções]
 *
 *     --capitulo N        só o capítulo N do livro (1 = "I"); sem ele, o livro inteiro
 *     --ia openrouter|anthropic|ollama|openai  qual IA monta as células (padrão: MATH_DERIVE_AI, depois openrouter)
 *     --modelo M          o modelo (openrouter: padrão z-ai/glm-5.3-flash; anthropic:
 *                         claude-haiku-5-5; ollama e openai: MATH_DERIVE_MODEL, depois AI_MODEL)
 *     --max-tokens N      o teto de tokens de saída por chamada (openrouter e openai; padrão:
 *                         MATH_DERIVE_MAX_TOKENS, depois 32000). Com o llama-server o teto mais o
 *                         prompt cabem no contexto dele (-c)
 *     --esforco low|medium   a profundidade do pensamento do Haiku (padrão: MATH_DERIVE_EFFORT, depois medium).
 *                         No openrouter, só vale se vier na linha de comando: vira `reasoning.effort` do pedido
 *     --enviar-lote       manda os pedidos que o cache não tem pela Message Batches API (50% mais barata)
 *                         e imprime os ids dos lotes; não confere nada
 *     --coletar-lote ID[,ID]  espera o lote terminar e grava as respostas no cache; depois, rode sem
 *                         flag de lote e a Conferência lê tudo do cache
 *     --estimar-itens N   para a estimativa de custo (padrão 20000, a onda 1)
 *     --cache DIR         onde guardar as respostas da IA (padrão: MATH_DERIVE_CACHE_DIR); refazer
 *                         a conferência com o mesmo cache não chama a IA
 *     --aplicar           grava num banco cujo nome não tem "copia" (o padrão é recusar)
 *     --simular           calcula e relata, sem gravar
 *     --limite N          só os N primeiros itens
 *     --timeout-motor S   segundos que o motor tem por capítulo antes de ser encerrado (padrão 600; capítulo com
 *                         muitas definições pode passar disso)
 *     --lote N            itens por chamada à IA (padrão 4)
 *     --paralelo N        chamadas à IA ao mesmo tempo (padrão 1; só para a nuvem, a placa local atende uma de cada vez)
 *     --formato json      pede só JSON válido, em vez do JSON Schema do formato 2.3
 *     --relatorio ARQ     grava o relatório (JSON) neste arquivo
 *     --sem-pausa         (só ollama) não pausa os outros consumidores da IA local
 *     --exportar-revisao DIR   monta, SEM chamar a IA (só o cache em disco), os pares item + células em
 *                         DIR/lote-NN/pares.json (20 itens por lote) para o revisor da transcrição;
 *                         não roda o motor nem grava nada
 *     --so-divergentes ARQ[,ARQ]  com --exportar-revisao: só os itens que têm célula "falhou" ou "gabarito suspeito"
 *                         nos relatórios (--relatorio) da Conferência; as chamadas seguem as mesmas, para o cache valer
 *     --aplicar-revisao DIR    lê DIR/lote-NN/revisao.json e marca como Recusadas pela revisão as células
 *                         reprovadas (saem de Conferida; o motivo vai nas notas da célula); o relatório
 *                         ganha o placar com e sem a revisão, e `ARQ.revisado.json` sai sem as recusadas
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
 * Com o OpenRouter a chave vem de OPENROUTER_API_KEY (apps/web/.env.local), nunca é impressa; o pedido
 * exige provedor que aceite o JSON Schema e que não guarde nem treine com o texto dos livros.
 *
 * `--ia openai` fala com um servidor OpenAI-compatível (o llama-server local, `lbb-llama`): a base
 * vem de AI_BASE_URL (com o /v1; ex.: http://127.0.0.1:28091/v1) e o modelo de AI_MODEL ou --modelo.
 * Ele usa a placa: rode dentro do gpu-turno.sh, com o servidor já no ar; a pausa do dag é do gpu-turno,
 * e não deste script.
 *
 * Com a Anthropic ou o OpenRouter a Conferência NÃO usa a placa: não passa pelo gpu-turno.sh nem pausa o dag. A
 * credencial vem de ANTHROPIC_API_KEY ou do perfil do `ant auth login`; nunca é impressa nem gravada.
 * O texto dos livros sai da máquina (o dono aceitou em 07/12/2026).
 *
 * Variáveis: DATABASE_URL, AI_BASE_URL (o Ollama), MATH_DERIVE_AI, MATH_DERIVE_EFFORT, MATH_DERIVE_DIR (o repositório do Math Derive, só
 * leitura), MATH_DERIVE_CACHE_DIR, MATH_DERIVE_MODEL, LOCAL_AI_CONSUMERS. Rode com o dev server
 * parado, ou numa cópia do banco.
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
  const ai = option(args, "--ia") ?? env.mathDeriveAi ?? "openrouter";
  if (ai !== "openrouter" && ai !== "anthropic" && ai !== "ollama" && ai !== "openai") {
    throw new Error(`--ia / MATH_DERIVE_AI inválido: ${ai} (openrouter, anthropic, ollama ou openai)`);
  }
  const maxTokensOption = option(args, "--max-tokens");
  const maxTokens = maxTokensOption !== undefined ? Number(maxTokensOption) : env.mathDeriveMaxTokens;
  if (maxTokens !== null && maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    throw new Error(`--max-tokens inválido: ${maxTokensOption} (um inteiro positivo)`);
  }
  const cacheDir = option(args, "--cache") ?? env.mathDeriveCacheDir;
  const exportDir = option(args, "--exportar-revisao");
  const reviewDir = option(args, "--aplicar-revisao");
  if (exportDir !== undefined && ai === "ollama") throw new Error("--exportar-revisao lê o cache do openrouter ou da anthropic.");
  if (exportDir !== undefined && !cacheDir) throw new Error("--exportar-revisao precisa do cache em disco (--cache ou MATH_DERIVE_CACHE_DIR).");
  const instructions = await loadInstructions(env.mathDeriveDir);

  let transcriber: CellTranscriber;
  let anthropicTranscriber: AnthropicCellTranscriber | null = null;
  let client: Anthropic | null = null;
  if (ai === "openrouter") {
    const apiKey = exportDir !== undefined ? "so-cache" : process.env["OPENROUTER_API_KEY"];
    if (apiKey === undefined || apiKey.trim() === "") {
      throw new Error("Sem OPENROUTER_API_KEY: ponha a chave em apps/web/.env.local (OPENROUTER_API_KEY=...).");
    }
    const configured = option(args, "--modelo") ?? env.mathDeriveModel;
    const effortFlag = option(args, "--esforco");
    if (effortFlag !== undefined && effortFlag !== "low" && effortFlag !== "medium" && effortFlag !== "high") {
      throw new Error(`--esforco inválido: ${effortFlag} (low, medium ou high)`);
    }
    const openrouterEffort = effortFlag as "low" | "medium" | "high" | undefined;
    transcriber = new OpenRouterCellTranscriber({
      apiKey: apiKey.trim(),
      model: configured?.includes("/") ? configured : DEFAULT_OPENROUTER_MODEL,
      instructions,
      cacheDir: cacheDir ?? null,
      ...(maxTokens ? { maxTokens } : {}),
      ...(openrouterEffort ? { reasoningEffort: openrouterEffort } : {}),
      ...(exportDir !== undefined ? { cacheOnly: true } : {}),
    });
  } else if (ai === "openai") {
    if (env.aiBaseUrl === null) throw new Error("AI_BASE_URL não definido (a base do servidor OpenAI-compatível, com o /v1).");
    const model = option(args, "--modelo") ?? env.mathDeriveModel ?? env.aiModel;
    if (model === null || model === undefined) throw new Error("Sem modelo: use --modelo, MATH_DERIVE_MODEL ou AI_MODEL.");
    // A placa local esquenta: a autopausa térmica (ADR 0016; THERMAL_PAUSE=off a desliga) espera antes de cada chamada.
    const local = new OpenRouterCellTranscriber({
      // O llama-server local não pede chave; um servidor que peça a recebe em AI_API_KEY.
      apiKey: env.aiApiKey ?? "local",
      model,
      instructions,
      cacheDir: cacheDir ?? null,
      baseUrl: env.aiBaseUrl,
      openaiCompatible: true,
      ...(maxTokens ? { maxTokens } : {}),
      ...(exportDir !== undefined ? { cacheOnly: true } : {}),
    });
    transcriber = exportDir !== undefined ? local : new ThermalGatedTranscriber(local, thermalGuard(), (m) => console.log(m));
  } else if (ai === "anthropic") {
    const effort = option(args, "--esforco") ?? env.mathDeriveEffort ?? "medium";
    if (effort !== "low" && effort !== "medium") throw new Error(`--esforco inválido: ${effort} (low ou medium)`);
    const configured = option(args, "--modelo") ?? env.mathDeriveModel;
    const model = configured?.startsWith("claude-") ? configured : "claude-haiku-5-5";
    client = exportDir !== undefined ? new Anthropic({ apiKey: "so-cache" }) : new Anthropic();
    // Falha cedo e com mensagem clara se não há credencial (a contagem de tokens não custa nada).
    if (exportDir === undefined) {
      try {
        await client.messages.countTokens({ model, messages: [{ role: "user", content: "ok" }] });
      } catch (error) {
        throw explainError(error);
      }
    }
    anthropicTranscriber = new AnthropicCellTranscriber({
      client,
      model,
      effort: effort as Effort,
      instructions,
      cacheDir: cacheDir ?? null,
      ...(exportDir !== undefined ? { cacheOnly: true } : {}),
    });
    transcriber = anthropicTranscriber;
  } else {
    if (env.aiBaseUrl === null) throw new Error("AI_BASE_URL não definido (o endereço do Ollama).");
    const model = option(args, "--modelo") ?? env.mathDeriveModel ?? env.aiModel;
    if (model === null || model === undefined) throw new Error("Sem modelo: use --modelo ou MATH_DERIVE_MODEL.");
    transcriber = new OllamaCellTranscriber({
      baseUrl: env.aiBaseUrl,
      model,
      instructions,
      cacheDir: cacheDir ?? null,
      ...(option(args, "--formato") === "json" ? { format: "json" as const } : {}),
    });
  }
  const engineTimeout = option(args, "--timeout-motor");
  if (engineTimeout !== undefined && (!Number.isInteger(Number(engineTimeout)) || Number(engineTimeout) < 1)) {
    throw new Error(`--timeout-motor inválido: ${engineTimeout} (segundos, inteiro a partir de 1)`);
  }
  const engine = new RodadaLivroEngine(
    `${env.mathDeriveDir}/target/release/examples/rodada_livro`,
    engineTimeout !== undefined ? Number(engineTimeout) * 1000 : undefined,
  );

  // A pausa dos outros consumidores da IA local só vale com o Ollama: a Anthropic não usa a placa.
  let lease = NO_LEASE;
  if (ai === "ollama" && !args.includes("--sem-pausa")) {
    const consumers = parseConsumers(env.localAiConsumers);
    for (const problem of consumers.problems) console.warn(problem);
    lease = new LocalAiLease({ consumers: consumers.consumers, runner: new ProcessCommandRunner(), log: (m) => console.log(m) });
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
      { store: new PrismaConferenceStore(), transcriber },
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

  const collect = option(args, "--coletar-lote");
  if (args.includes("--enviar-lote") || collect !== undefined) {
    if (anthropicTranscriber === null || client === null) throw new Error("Os lotes são da API da Anthropic (--ia anthropic).");
    const plan = await planTranscription(new PrismaConferenceStore(), planOptions);
    const requests: PreparedRequest[] = plan.batches.map((group) =>
      (anthropicTranscriber as AnthropicCellTranscriber).prepare(group.map((b) => b.item), plan.publication.convention),
    );
    const pathOf = (key: string): string | null => (anthropicTranscriber as AnthropicCellTranscriber).cachePathOf(key);
    if (collect === undefined) {
      const sent = await submitBatches(client, requests, pathOf, (m) => console.log(m));
      console.log(`${sent.submitted} pedidos enviados, ${sent.alreadyCached} já estavam no cache`);
      console.log(`lotes: ${sent.batchIds.join(",") || "(nenhum)"}`);
      console.log("Quando terminarem: --coletar-lote <ids>, e depois rode sem flag de lote.");
    } else {
      const byKey = new Map(requests.map((r) => [r.key, r]));
      for (const id of collect.split(",")) {
        const result = await collectBatch(client, id, byKey, anthropicTranscriber.model, pathOf, { log: (m) => console.log(m) });
        console.log(`lote ${id}: ${result.status}, ${result.saved} respostas no cache, ${result.refused} recusadas, ${result.failed} com falha`);
      }
    }
    return;
  }

  const started = Date.now();
  const report = await conferPublication(
    { store: new PrismaConferenceStore(), transcriber, engine, lease },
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
  if (ai === "openrouter" || ai === "anthropic") {
    const usage = sumUsage(report.aiUsage);
    const total = (batch: boolean | null): number | null => {
      let sum = 0;
      for (const u of report.aiUsage) {
        const c = costOf(report.model, batch === null ? u : { ...u, batch });
        if (c === null) return null;
        sum += c;
      }
      return sum;
    };
    const cost = total(null);
    const costDirect = total(false);
    const costBatch = total(true);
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
    if (cost !== null && costDirect !== null && (ai !== "anthropic" || costBatch !== null)) {
      const items = Math.max(report.items, 1);
      const wave = Number(option(args, "--estimar-itens") ?? "20000");
      console.log(`custo real pelo usage: US$ ${cost.toFixed(4)} (US$ ${(cost / items).toFixed(5)} por item)`);
      console.log(
        `estimativa para ${wave} itens: US$ ${((costDirect / items) * wave).toFixed(0)} em chamadas diretas` +
          (ai === "anthropic" && costBatch !== null ? `, US$ ${((costBatch / items) * wave).toFixed(0)} em lote` : ""),
      );
    }
    if (report.aiRefusals.length > 0) console.log(`recusados pela IA: ${report.aiRefusals.join(", ")}`);
  }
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
