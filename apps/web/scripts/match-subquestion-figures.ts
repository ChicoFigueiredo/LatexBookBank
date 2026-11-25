import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { storage } from "../src/infrastructure/composition.ts";
import { OpenAiCompatibleProvider } from "../src/infrastructure/ai/openai-compatible/openai-compatible-provider.ts";
import { env as appEnv } from "../src/shared/config/env.ts";
import { FigureMatchService, matchSubquestionFigures } from "../src/modules/questions/application/match-subquestion-figures.ts";
import { JsonFigureMatchCache } from "../src/modules/questions/infrastructure/json-figure-match-cache.ts";
import { PrismaFigureMatching } from "../src/modules/questions/infrastructure/prisma-figure-matching.ts";
import { VisionFigureMatcher } from "../src/modules/scan/infrastructure/vision-figure-matcher.ts";

/**
 * Descobre, nas questões que a correção das subquestões deixou para revisão (tag
 * `subquestoes-revisar`) por causa das figuras, qual figura é de qual letra (ADR 0012), olhando o
 * PDF com a IA de visão. A IA só emparelha; o texto vem sempre do PDF, e quem divide é o divisor.
 *
 *     bun --conditions=react-server run scripts/match-subquestion-figures.ts --all [--report arq.json]             # ensaio
 *     bun --conditions=react-server run scripts/match-subquestion-figures.ts --publication <id> --apply [...]      # grava
 *
 *   --publication <id>   um livro; repete-se. --all: todos.
 *   --apply              grava. Sem ele é ensaio: nada é escrito no banco (a IA é chamada do mesmo jeito).
 *   --cache <arq>        cache das respostas da IA (padrão: data/figure-match-cache.json).
 *   --save-images <dir>  guarda no disco o que a IA viu (um PNG por página), para conferência.
 *   --report <arq>       o relatório em JSON.
 *
 * Só vale o emparelhamento completo (toda letra com uma figura distinta, toda figura usada) e com
 * confiança de 0,8 ou mais; o resto fica como está. Idempotente: a questão resolvida perde a tag e
 * deixa de ser candidata. Roda com `AI_BASE_URL` + `AI_VISION_MODEL` no `.env.local`.
 * `--conditions=react-server` porque o banco e o storage moram atrás de `server-only`. Rode com o
 * dev server parado, ou numa cópia do banco (`DATABASE_URL`).
 */

function parseArgs(argv: readonly string[]) {
  const publications: string[] = [];
  let all = false;
  let apply = false;
  let report: string | null = null;
  let cache = "data/figure-match-cache.json";
  let images: string | null = null;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--all") all = true;
    else if (arg === "--apply") apply = true;
    else if (arg === "--publication") publications.push(argv[++index] ?? "");
    else if (arg === "--report") report = argv[++index] ?? null;
    else if (arg === "--cache") cache = argv[++index] ?? cache;
    else if (arg === "--save-images") images = argv[++index] ?? null;
    else throw new Error(`Argumento desconhecido: ${arg}`);
  }
  if (!all && publications.length === 0) throw new Error("Diga o livro (--publication <id>) ou --all.");
  return { publications, all, apply, report, cache, images };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  const ids = args.all
    ? (await prisma.publication.findMany({ select: { id: true }, orderBy: { title: "asc" } })).map((row) => row.id)
    : args.publications;

  const { aiBaseUrl, aiApiKey, aiVisionModel } = appEnv();
  if (aiBaseUrl === null || aiVisionModel === null) throw new Error("Pede AI_BASE_URL e AI_VISION_MODEL no .env.local.");
  mkdirSync(path.dirname(path.resolve(args.cache)), { recursive: true });
  const cache = new JsonFigureMatchCache(args.cache);

  let shot = 0;
  const saveTo = args.images;
  if (saveTo !== null) mkdirSync(saveTo, { recursive: true });
  const matcher = new VisionFigureMatcher(
    new OpenAiCompatibleProvider({ baseUrl: aiBaseUrl, apiKey: aiApiKey, timeoutMs: 180_000 }),
    aiVisionModel,
    storage(),
    {
      onSnapshot: (snapshot) => {
        if (saveTo === null) return;
        snapshot.images.forEach((image, index) => {
          writeFileSync(path.join(saveTo, `${snapshot.nodeId}-${snapshot.part}-${index + 1}.png`), image.data);
        });
        shot++;
      },
    },
  );
  console.log(`IA de visão: ${aiVisionModel} · cache ${args.cache} (${cache.size} respostas)`);

  console.log(`${args.apply ? "GRAVANDO" : "Ensaio (nada é gravado)"} em ${process.env["DATABASE_URL"] ?? "(DATABASE_URL do .env.local)"}`);
  const started = Date.now();
  try {
    const report = await matchSubquestionFigures(
      { store: new PrismaFigureMatching(), matcher: new FigureMatchService(matcher, cache), log: (line) => console.log(line) },
      { publicationIds: ids, apply: args.apply },
    );

    const totals = report.publications.reduce(
      (sum, item) => ({
        reviewTagged: sum.reviewTagged + item.reviewTagged,
        figureRelated: sum.figureRelated + item.figureRelated,
        countMismatch: sum.countMismatch + item.countMismatch,
        asked: sum.asked + item.asked,
        cached: sum.cached + item.cached,
        resolved: sum.resolved + item.resolved,
        denied: sum.denied + item.denied,
        unavailable: sum.unavailable + item.unavailable,
        unresolved: sum.unresolved + item.unresolved,
        cleared: sum.cleared + item.cleared,
      }),
      { reviewTagged: 0, figureRelated: 0, countMismatch: 0, asked: 0, cached: 0, resolved: 0, denied: 0, unavailable: 0, unresolved: 0, cleared: 0 },
    );
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`\nTotal: ${JSON.stringify(totals)} · ${report.errors.length} erros · ${seconds} s${saveTo ? ` · ${shot} imagens em ${saveTo}` : ""}`);
    for (const error of report.errors.slice(0, 10)) console.log(`  erro ${error.nodeId}: ${error.error}`);

    if (args.report) {
      mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      writeFileSync(args.report, JSON.stringify({ totals, seconds, ...report }, null, 1));
      console.log(`Relatório: ${args.report}`);
    }
    if (!args.apply) console.log("Nada gravado. --apply para gravar.");
  } finally {
    await matcher.close();
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
