import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { resplitAnswers } from "../src/modules/questions/application/resplit-answers.ts";
import { PrismaAnswerResplit } from "../src/modules/questions/infrastructure/prisma-answer-resplit.ts";

/**
 * Reparte pelas subquestões a resposta que ficou inteira no pai (ADR 0012) quando o livro a
 * escreveu como julgamento por letra: "São verdadeiras: a, c, d", "a, b: falsas; c: verdadeiras",
 * "V, F, F, V". Só reparte quando TODA letra recebe um valor; o resto fica como está.
 *
 *     bun --conditions=react-server run scripts/resplit-answers.ts --all [--report arq.json]            # ensaio
 *     bun --conditions=react-server run scripts/resplit-answers.ts --publication <id> --apply            # grava
 *
 * Grava a resposta em cada filha, esvazia a do pai, registra a revisão ("Correção das subquestões:
 * resposta repartida…"), revalida e, se nada mais ficou pendente, tira `subquestoes-revisar`
 * (`subquestoes-auto` fica). Idempotente. Rode com o dev server parado, ou numa cópia (`DATABASE_URL`).
 */

function parseArgs(argv: readonly string[]) {
  const publications: string[] = [];
  let all = false;
  let apply = false;
  let report: string | null = null;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--all") all = true;
    else if (arg === "--apply") apply = true;
    else if (arg === "--publication") publications.push(argv[++index] ?? "");
    else if (arg === "--report") report = argv[++index] ?? null;
    else throw new Error(`Argumento desconhecido: ${arg}`);
  }
  if (!all && publications.length === 0) throw new Error("Diga o livro (--publication <id>) ou --all.");
  return { publications, all, apply, report };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const ids = args.all
    ? (await prisma.publication.findMany({ select: { id: true }, orderBy: { title: "asc" } })).map((row) => row.id)
    : args.publications;

  console.log(`${args.apply ? "GRAVANDO" : "Ensaio (nada é gravado)"} em ${process.env["DATABASE_URL"] ?? "(DATABASE_URL do .env.local)"}`);
  const report = await resplitAnswers({ store: new PrismaAnswerResplit(), log: (line) => console.log(line) }, { publicationIds: ids, apply: args.apply });

  const totals = report.publications.reduce(
    (sum, item) => ({
      candidates: sum.candidates + item.candidates,
      resolved: sum.resolved + item.resolved,
      clearedTag: sum.clearedTag + item.clearedTag,
      left: sum.left + item.left,
    }),
    { candidates: 0, resolved: 0, clearedTag: 0, left: 0 },
  );
  console.log(`\nTotal: ${JSON.stringify(totals)} · ${report.errors.length} erros`);
  for (const error of report.errors.slice(0, 10)) console.log(`  erro ${error.nodeId}: ${error.error}`);

  if (args.report) {
    mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    writeFileSync(args.report, JSON.stringify({ totals, ...report }, null, 1));
    console.log(`Relatório: ${args.report}`);
  }
  if (!args.apply) console.log("Nada gravado. --apply para gravar.");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
