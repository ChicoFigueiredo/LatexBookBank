/**
 * A Causa da divergência em lote (ADR 0027): o ajudante propõe, a pessoa marca.
 *
 *   bun --conditions=react-server run scripts/causas-da-divergencia.ts <ação> <publicationId> [opções]
 *
 *     exportar  --saida DIR [--capitulo N]     divergências sem causa, com o recorte da página (só lê)
 *     amostra   --saida DIR [--capitulo N]     5% das Conferidas de cada capítulo, no mesmo formato (só lê)
 *     importar  --de DIR|ARQ.json --por QUEM   grava as propostas do ajudante (não marca causa)
 *     --marcar  (--chaves a#1,b#1 | --todas --capitulo N) --por QUEM [--causa X] [--nota "…"] [--casos DIR]
 *
 *   `importar` e `--marcar` gravam numa cópia do banco (nome com "copia"); no banco real, só com --aplicar
 *   (sem ele, `importar` recusa e `--marcar` só mostra o que faria). A captura reescreve a questão: além
 *   disso, exige CONFIRM=yes e DATABASE_URL passada no ambiente (a do `.env` não vale). No banco real:
 *   backup antes e app parado.
 *
 *   O banco é o de DATABASE_URL; o storage, o de STORAGE_ROOT.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { storage } from "../src/infrastructure/composition.ts";
import { appendQuestionRevision } from "../src/infrastructure/agent/prisma-question-state.ts";
import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { exportCauses } from "../src/modules/math-derive/application/export-causes.ts";
import { markCauses } from "../src/modules/math-derive/application/mark-causes.ts";
import { proposeCauses } from "../src/modules/math-derive/application/propose-causes.ts";
import { guardDatabase } from "../src/modules/math-derive/application/database-guard.ts";
import { causeOf } from "../src/modules/math-derive/domain/cause-proposal.ts";
import { readProposalFiles, writeCauseExport, writeProofCases } from "../src/modules/math-derive/infrastructure/cause-files.ts";
import { PrismaCauseStore } from "../src/modules/math-derive/infrastructure/prisma-cause-store.ts";
import { PrismaPageCrops } from "../src/modules/math-derive/infrastructure/prisma-page-crops.ts";
import { PrismaQuestionRepository } from "../src/modules/questions/infrastructure/prisma-question-repository.ts";
import { PrismaValidationWriter } from "../src/modules/questions/infrastructure/prisma-validation-writer.ts";
import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    marcar: { type: "boolean" },
    saida: { type: "string" },
    capitulo: { type: "string" },
    de: { type: "string" },
    por: { type: "string" },
    chaves: { type: "string" },
    todas: { type: "boolean" },
    causa: { type: "string" },
    nota: { type: "string" },
    casos: { type: "string" },
    aplicar: { type: "boolean" },
  },
});

const [action, publicationId] = values.marcar ? ["marcar", positionals[0]] : positionals;
const usage = "uso: causas-da-divergencia.ts (exportar|amostra|importar|--marcar) <publicationId> … (ver o topo do arquivo)";
if (!action || !publicationId) throw new Error(usage);
const chapter = values.capitulo === undefined ? undefined : Number(values.capitulo);
const scope = chapter === undefined ? {} : { chapter };
const store = new PrismaCauseStore();
const guard = guardDatabase(process.env["DATABASE_URL"] ?? "", values.aplicar === true);

/** A variável veio de quem chamou, e não do `.env` que o Bun carrega sozinho? */
function passedByCaller(name: string): boolean {
  try {
    return readFileSync("/proc/self/environ", "utf8").split("\0").some((line) => line.startsWith(`${name}=`));
  } catch {
    return false;
  }
}

if (action === "exportar" || action === "amostra") {
  if (!values.saida) throw new Error(usage);
  const crops = new PrismaPageCrops(storage(), new PdfjsDocumentReader());
  const exported = await exportCauses(
    { store, crops },
    { publicationId, ...scope, selection: action === "amostra" ? "amostra" : "divergencias", onProgress: console.log },
  );
  await crops.close();
  const lots = await writeCauseExport(path.resolve(values.saida), exported);
  console.log(`"${exported.publicationTitle}": ${exported.cells.length} células em ${lots} lotes, ${exported.images.length} recortes`);
  const byVerdict: Record<string, number> = {};
  for (const cell of exported.cells) byVerdict[String(cell.veredito)] = (byVerdict[String(cell.veredito)] ?? 0) + 1;
  console.log(`vereditos: ${JSON.stringify(byVerdict)}`);
  console.log(`item mudou depois da Conferência (fora): ${exported.stale.length} · sem recorte: ${exported.withoutPage.length}`);
  console.log(`em ${path.resolve(values.saida)}`);
} else if (action === "importar") {
  if (!values.de || !values.por) throw new Error(usage);
  if (!guard.allowed) throw new Error(guard.reason);
  for (const file of await readProposalFiles(path.resolve(values.de))) {
    const result = await proposeCauses({ store }, { publicationId, json: file.json, by: values.por });
    console.log(`${file.name}: ${result.saved} propostas gravadas, ${result.problems.length} problemas`);
    for (const problem of result.problems) console.log(`  ${problem}`);
  }
} else if (action === "marcar") {
  const keys = values.chaves?.split(",").map((k) => k.trim()).filter(Boolean);
  if (!values.por || (!keys && !(values.todas && chapter !== undefined))) throw new Error(usage);
  const cause = values.causa === undefined ? undefined : causeOf(values.causa);
  if (cause === null) throw new Error(`causa desconhecida: ${values.causa}`);
  const confirmed = process.env["CONFIRM"] === "yes" && passedByCaller("DATABASE_URL");
  const report = await markCauses(
    {
      store,
      questions: new PrismaQuestionRepository(),
      validation: new PrismaValidationWriter(),
      recordRevision: async (questionId, summary) => {
        await prisma.$transaction((tx) => appendQuestionRevision(tx, { questionId, origin: "USER", summary }));
      },
    },
    {
      publicationId,
      ...(keys ? { keys } : scope),
      ...(cause ? { cause } : {}),
      ...(values.nota ? { note: values.nota } : {}),
      by: values.por,
      apply: guard.allowed,
      confirmTextChanges: confirmed,
    },
  );
  if (!guard.allowed) console.log(`ENSAIO, nada gravado: ${guard.reason}`);
  for (const o of report.outcomes) console.log(`${o.marked ? "marcada " : "não     "} ${o.chave} ${o.cause ?? "-"}: ${o.message}`);
  console.log(`${report.outcomes.filter((o) => o.marked).length} de ${report.outcomes.length} marcadas`);
  if (report.proofCases.size > 0 && guard.allowed) {
    const files = await writeProofCases(path.resolve(values.casos ?? "casos-de-prova"), report.proofCases);
    console.log(`Casos de Prova (comente em ChicoFigueiredo/math-derive#251):\n  ${files.join("\n  ")}`);
  }
} else {
  throw new Error(usage);
}
await prisma.$disconnect();
process.exit(0);
