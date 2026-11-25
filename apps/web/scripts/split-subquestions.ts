import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { storage } from "../src/infrastructure/composition.ts";
import { OpenAiCompatibleProvider } from "../src/infrastructure/ai/openai-compatible/openai-compatible-provider.ts";
import { env as appEnv } from "../src/shared/config/env.ts";
import { correctSubquestions } from "../src/modules/questions/application/correct-subquestions.ts";
import { PrismaSubquestionCorrection } from "../src/modules/questions/infrastructure/prisma-subquestion-correction.ts";
import { StructureArbiterService } from "../src/modules/recognition/application/arbitrate-structure.ts";
import { JsonArbitrationCache } from "../src/modules/recognition/infrastructure/json-arbitration-cache.ts";
import { VisionStructureClassifier } from "../src/modules/scan/infrastructure/vision-structure-classifier.ts";

/**
 * Corrige no lugar as questões já aprovadas que têm subitens no enunciado (ADR 0012), sem
 * recapturar: o pai guarda o enunciado comum, cada subitem vira uma questão filha com a sua
 * resposta, a lista a)–e) de alternativas vira múltipla escolha, e o que o divisor não resolve fica
 * marcado (tag `subquestoes-revisar` + "Com problema") com o motivo na história da questão.
 *
 *     bun --conditions=react-server run scripts/split-subquestions.ts --all [--ai] [--report arq.json]            # ensaio
 *     bun --conditions=react-server run scripts/split-subquestions.ts --publication <id> --apply [--ai] [...]    # grava
 *
 *   --publication <id>   um livro; repete-se. --all: todos.
 *   --apply              grava. Sem ele é ensaio: não escreve no banco.
 *   --ai                 a IA de visão olha o PDF nas dúvidas (`AI_BASE_URL` + `AI_VISION_MODEL`).
 *   --ai-cache <arq>     cache das respostas da IA (padrão: data/subquestion-arbiter-cache.json).
 *   --report <arq>       o relatório em JSON.
 *
 * Idempotente: a questão que já tem filhas não é candidata, e a que já está marcada e continua sem
 * solução não é regravada. `--conditions=react-server` porque o banco e o storage moram atrás de
 * `server-only`. Rode com o dev server parado, ou numa cópia do banco (`DATABASE_URL`).
 */

function parseArgs(argv: readonly string[]) {
  const publications: string[] = [];
  let all = false;
  let apply = false;
  let ai = false;
  let report: string | null = null;
  let cache = "data/subquestion-arbiter-cache.json";
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--all") all = true;
    else if (arg === "--apply") apply = true;
    else if (arg === "--ai") ai = true;
    else if (arg === "--publication") publications.push(argv[++index] ?? "");
    else if (arg === "--report") report = argv[++index] ?? null;
    else if (arg === "--ai-cache") cache = argv[++index] ?? cache;
    else throw new Error(`Argumento desconhecido: ${arg}`);
  }
  if (!all && publications.length === 0) throw new Error("Diga o livro (--publication <id>) ou --all.");
  return { publications, all, apply, ai, report, cache };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  const ids = args.all
    ? (await prisma.publication.findMany({ select: { id: true }, orderBy: { title: "asc" } })).map((row) => row.id)
    : args.publications;

  let classifier: VisionStructureClassifier | null = null;
  let cache: JsonArbitrationCache | null = null;
  if (args.ai) {
    const { aiBaseUrl, aiApiKey, aiVisionModel } = appEnv();
    if (aiBaseUrl === null || aiVisionModel === null) throw new Error("--ai pede AI_BASE_URL e AI_VISION_MODEL no .env.local.");
    mkdirSync(path.dirname(path.resolve(args.cache)), { recursive: true });
    cache = new JsonArbitrationCache(args.cache);
    classifier = new VisionStructureClassifier(
      new OpenAiCompatibleProvider({ baseUrl: aiBaseUrl, apiKey: aiApiKey, timeoutMs: 180_000 }),
      aiVisionModel,
      storage(),
    );
    console.log(`IA de visão: ${aiVisionModel} · cache ${args.cache} (${cache.size} respostas)`);
  }

  console.log(`${args.apply ? "GRAVANDO" : "Ensaio (nada é gravado)"} em ${process.env["DATABASE_URL"] ?? "(DATABASE_URL do .env.local)"}`);
  const started = Date.now();
  try {
    const report = await correctSubquestions(
      {
        store: new PrismaSubquestionCorrection("Correção das subquestões"),
        ...(classifier && cache ? { arbiter: new StructureArbiterService(classifier, cache) } : {}),
        log: (line) => console.log(line),
      },
      { publicationIds: ids, apply: args.apply },
    );

    const totals = report.publications.reduce(
      (sum, item) => ({
        candidates: sum.candidates + item.candidates,
        restructured: sum.restructured + item.outcomes.restructured,
        subquestions: sum.subquestions + item.outcomes.createdSubquestions,
        marked: sum.marked + item.outcomes.marked,
        alreadyMarked: sum.alreadyMarked + item.outcomes.alreadyMarked,
        invalid: sum.invalid + item.invalid,
      }),
      { candidates: 0, restructured: 0, subquestions: 0, marked: 0, alreadyMarked: 0, invalid: 0 },
    );
    console.log(`\nTotal: ${JSON.stringify(totals)} · ${report.errors.length} erros · ${Math.round((Date.now() - started) / 1000)} s`);
    for (const error of report.errors.slice(0, 10)) console.log(`  erro ${error.nodeId}: ${error.error}`);

    if (args.report) {
      mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      writeFileSync(args.report, JSON.stringify({ totals, ...report }, null, 1));
      console.log(`Relatório: ${args.report}`);
    }
    if (!args.apply) console.log("Nada gravado. --apply para gravar.");
  } finally {
    await classifier?.close();
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
