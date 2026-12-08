import { writeFile } from "node:fs/promises";

import { env as appEnv } from "../src/shared/config/env.ts";
import { LocalAiLease } from "../src/modules/local-ai/application/local-ai-lease.ts";
import { parseConsumers } from "../src/modules/local-ai/domain/consumers.ts";
import { ProcessCommandRunner } from "../src/modules/local-ai/infrastructure/process-command-runner.ts";
import { conferPublication, NO_LEASE } from "../src/modules/math-derive/application/confer-publication.ts";
import { guardDatabase } from "../src/modules/math-derive/application/database-guard.ts";
import {
  loadInstructions,
  OllamaCellTranscriber,
} from "../src/modules/math-derive/infrastructure/ollama-cell-transcriber.ts";
import { PrismaConferenceStore } from "../src/modules/math-derive/infrastructure/prisma-conference-store.ts";
import { RodadaLivroEngine } from "../src/modules/math-derive/infrastructure/rodada-livro-engine.ts";

/**
 * A Conferência do Math Derive em lote (ADR 0018): monta as células de cada trecho de teoria e de
 * cada questão de uma publicação (ou de um capítulo) com a IA local, roda no motor do Math Derive,
 * compara com a resposta do livro e grava o resultado como Célula Conferida.
 *
 *     bun --conditions=react-server run scripts/conferir-math-derive.ts <publicationId> [opções]
 *
 *     --capitulo N        só o capítulo N do livro (1 = "I"); sem ele, o livro inteiro
 *     --modelo M          o modelo do Ollama (padrão: MATH_DERIVE_MODEL, depois AI_MODEL)
 *     --cache DIR         onde guardar as respostas da IA (padrão: MATH_DERIVE_CACHE_DIR); refazer
 *                         a conferência com o mesmo cache não chama a IA
 *     --aplicar           grava num banco cujo nome não tem "copia" (o padrão é recusar)
 *     --simular           calcula e relata, sem gravar
 *     --limite N          só os N primeiros itens
 *     --lote N            itens por chamada à IA (padrão 4)
 *     --formato json      pede só JSON válido, em vez do JSON Schema do formato 2.3
 *     --relatorio ARQ     grava o relatório (JSON) neste arquivo
 *     --sem-pausa         não pausa os outros consumidores da IA local
 *
 * Variáveis: DATABASE_URL, AI_BASE_URL (o Ollama), MATH_DERIVE_DIR (o repositório do Math Derive, só
 * leitura), MATH_DERIVE_CACHE_DIR, MATH_DERIVE_MODEL, LOCAL_AI_CONSUMERS. Rode com o dev server
 * parado, ou numa cópia do banco.
 */

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const publicationId = args.find((arg, i) => !arg.startsWith("--") && !(args[i - 1] ?? "").startsWith("--") ) ?? "";
  if (!publicationId) throw new Error("Uso: conferir-math-derive.ts <publicationId> [--capitulo N] [--aplicar] …");

  const env = appEnv();
  const apply = args.includes("--aplicar");
  const simulate = args.includes("--simular");

  const guard = guardDatabase(env.databaseUrl, apply);
  if (!guard.allowed) throw new Error(`Recusado: ${guard.reason}`);

  if (env.mathDeriveDir === null) throw new Error("MATH_DERIVE_DIR não definido (a pasta do repositório do Math Derive).");
  if (env.aiBaseUrl === null) throw new Error("AI_BASE_URL não definido (o endereço do Ollama).");
  const model = option(args, "--modelo") ?? env.mathDeriveModel ?? env.aiModel;
  if (model === null || model === undefined) throw new Error("Sem modelo: use --modelo ou MATH_DERIVE_MODEL.");
  const cacheDir = option(args, "--cache") ?? env.mathDeriveCacheDir;

  const instructions = await loadInstructions(env.mathDeriveDir);
  const transcriber = new OllamaCellTranscriber({
    baseUrl: env.aiBaseUrl,
    model,
    instructions,
    cacheDir: cacheDir ?? null,
    ...(option(args, "--formato") === "json" ? { format: "json" as const } : {}),
  });
  const engine = new RodadaLivroEngine(`${env.mathDeriveDir}/target/release/examples/rodada_livro`);

  const consumers = parseConsumers(env.localAiConsumers);
  for (const problem of consumers.problems) console.warn(problem);
  const lease = args.includes("--sem-pausa")
    ? NO_LEASE
    : new LocalAiLease({ consumers: consumers.consumers, runner: new ProcessCommandRunner(), log: (m) => console.log(m) });

  const chapter = option(args, "--capitulo");
  const limit = option(args, "--limite");
  const batch = option(args, "--lote");
  const started = Date.now();
  const report = await conferPublication(
    { store: new PrismaConferenceStore(), transcriber, engine, lease },
    {
      publicationId,
      save: !simulate,
      ...(chapter ? { chapter: Number(chapter) } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
      ...(batch ? { batchItems: Number(batch) } : {}),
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
  console.log(
    `IA: ${report.aiCalls} chamadas (${report.aiCached} do cache), ${(report.aiMs / 1000).toFixed(0)} s · ` +
      `motor ${(report.engineMs / 1000).toFixed(0)} s · total ${(totalMs / 1000).toFixed(0)} s`,
  );
  if (report.itemsWithoutCells.length > 0) console.log(`itens sem células: ${report.itemsWithoutCells.join(", ")}`);
  if (report.problems.length > 0) console.log(`problemas da IA: ${report.problems.length} (veja o relatório)`);

  const out = option(args, "--relatorio");
  if (out) {
    await writeFile(out, JSON.stringify({ ...report, totalMs }, null, 1), "utf8");
    console.log(`relatório em ${out}`);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
