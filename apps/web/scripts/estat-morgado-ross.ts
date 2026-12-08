import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { visionRecognizer } from "../src/infrastructure/composition.ts";
import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { recognizeItem, visionDpiOf } from "../src/modules/scan/application/math-recognition.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { visionPromptFor } from "../src/modules/scan/domain/vision-prompts.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { storageKeyOfAsset } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { asStorageKey } from "../src/shared/ports/storage-provider.ts";

/**
 * Os dois livros escaneados da biblioteca Estatística: Morgado (*Análise Combinatória e Probabilidade*) e Ross
 * (*Probabilidade: um curso moderno com aplicações*). Cada livro tem três varreduras sobre o mesmo PDF, nesta ordem
 * (a aprovação das duas últimas escreve na questão que a primeira criou):
 *
 *   principal   o livro (`book-morgado-v1`, `book-ross-v1`): estrutura, teoria, exemplos, exercícios, figuras;
 *   respostas   as respostas do fim (`…-respostas-v1`): grava a Resposta da questão (ADR 0017);
 *   solucoes    as soluções do fim (`…-solucoes-v1`): grava a Resolução da questão (ADR 0013, o livro resolve a si mesmo).
 *
 * Uso (de `apps/web`, com `bun --conditions=react-server run`):
 *
 *   # ENSAIO na cópia do banco (o nome precisa ter "copia"), com a IA local, pelo turno da placa:
 *   DATABASE_URL=file:<cópia> STORAGE_ROOT=<storage> AI_BASE_URL=… AI_MODEL=… AI_VISION_MODEL=… \
 *     /mnt/bak/LatexBookBank/ferramentas-sessao/gpu-turno.sh bun … scripts/estat-morgado-ross.ts rodar <livro> [--etapa x] [--visao] [--aprovar]
 *   … scripts/estat-morgado-ross.ts exportar <livro> <etapa> <cache.json>   # guarda a leitura da visão da última execução
 *   … scripts/estat-morgado-ross.ts criterio <livro> <etapa> <saida.json> [--n 40]   # lê pela visão uma amostra dos itens com e sem sinal de matemática
 *   … scripts/estat-morgado-ross.ts aprovar <livro> [--etapa x]            # aprova a última execução pronta de cada etapa
 *
 *   # NO BANCO REAL, SEM IA (quem roda é o supervisor; app parado, com backup): varre sem visão, devolve a leitura do
 *   # cache onde chave, tipo, texto e recortes batem, e — só com CONFIRM=yes — aprova.
 *   CONFIRM=yes … scripts/estat-morgado-ross.ts aplicar <livro> <cache-dir> [--etapa x]
 *
 * `<cache-dir>` tem um `<livro>-<etapa>.json` por etapa (o que `exportar` grava). Nenhuma chamada à IA sai do `aplicar`.
 */

interface Stage {
  readonly id: "principal" | "respostas" | "solucoes";
  readonly profile: string;
  readonly from: number;
  readonly to: number;
}

interface Book {
  readonly publicationId: string;
  readonly stages: readonly Stage[];
}

export const BOOKS: Readonly<Record<string, Book>> = {
  morgado: {
    publicationId: "0a906676-4a16-49a9-a8ec-f18e538eb711",
    stages: [
      { id: "principal", profile: "book-morgado-v1", from: 1, to: 340 },
      { id: "respostas", profile: "book-morgado-respostas-v1", from: 179, to: 184 },
      { id: "solucoes", profile: "book-morgado-solucoes-v1", from: 185, to: 325 },
    ],
  },
  ross: {
    publicationId: "2e69c074-d5a3-4bc4-8522-963645d31a0a",
    stages: [
      { id: "principal", profile: "book-ross-v1", from: 1, to: 607 },
      { id: "respostas", profile: "book-ross-respostas-v1", from: 537, to: 539 },
      { id: "solucoes", profile: "book-ross-solucoes-v1", from: 540, to: 598 },
    ],
  },
};

const [mode, bookName, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = rest.indexOf(`--${name}`);
  return at >= 0 ? rest[at + 1] : undefined;
};
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const book = bookName ? BOOKS[bookName] : undefined;
if (!mode || !book) throw new Error("uso: rodar|exportar|aplicar <morgado|ross> …");
const databaseUrl = process.env["DATABASE_URL"] ?? "";
if (mode !== "aplicar" && !databaseUrl.includes("copia")) throw new Error('Fora do `aplicar`, o script só roda numa cópia do banco (o nome precisa ter "copia").');
if (mode === "aplicar" && process.env["CONFIRM"] === "yes" && databaseUrl.includes("copia")) log("aviso: CONFIRM=yes numa cópia — tudo bem, é ensaio");

const deps = scanDeps();
const only = option("etapa");
const stages = book.stages.filter((stage) => only === undefined || stage.id === only);

async function waitFor(runId: string): Promise<void> {
  while (isInProgress((await deps.store.findRun(runId))!.state)) await new Promise((resolve) => setTimeout(resolve, 4000));
  const done = await deps.store.findRun(runId);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${runId} terminou em ${done?.state}: ${done?.error ?? ""}`);
}

/** As soluções são do próprio livro: a publicação "resolve" a si mesma, e a aprovação cruzada escreve nela. */
async function selfResolve(): Promise<void> {
  await prisma.publication.update({ where: { id: book!.publicationId }, data: { resolvesPublicationId: book!.publicationId } });
}

const count = (items: readonly ScanItem[]) => {
  const byKind: Record<string, number> = {};
  for (const item of items) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  return byKind;
};

async function approve(runId: string) {
  const items = await deps.store.listItems(runId);
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store: deps.store, newId: () => crypto.randomUUID() }, runId, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
  }
  const approval = await approveScan({ store: deps.store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
  const reasons: Record<string, number> = {};
  for (const skipped of approval.skipped) reasons[skipped.reason.slice(0, 90)] = (reasons[skipped.reason.slice(0, 90)] ?? 0) + 1;
  log("aprovação", JSON.stringify(approval.summary), "de fora:", approval.skipped.length, JSON.stringify(reasons).slice(0, 900), "marcadas:", approval.flagged.length);
  return approval;
}

async function runStage(stage: Stage, vision: boolean, cached: readonly ScanItem[] | null, approveToo: boolean) {
  if (stage.id === "solucoes") await selfResolve();
  const { run, reused } = await startScan(deps, {
    publicationId: book!.publicationId,
    profileId: stage.profile,
    pageFrom: stage.from,
    pageTo: stage.to,
    recognizeMath: vision ? "auto" : "never",
  });
  log(`${stage.id}: execução ${run.id.slice(0, 8)}${reused ? " (reaproveitada)" : ""}`);
  await waitFor(run.id);
  let items = await deps.store.listItems(run.id);
  if (cached) {
    const carry = carryRecognition(cached as ScanItem[], items);
    if (carry.changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: carry.changed, deletedIds: [] });
    items = await deps.store.listItems(run.id);
    log(`${stage.id}: leituras devolvidas ${carry.carried}, sem item que as receba ${carry.dropped}`);
  }
  const needing = items.filter((item) => item.needsMath);
  const stillNeed = needing.filter((item) => item.mathResult === null).length;
  log(`${stage.id}: ${items.length} itens`, JSON.stringify(count(items)), `needsMath ${needing.length}, sem leitura ${stillNeed}`);
  if (approveToo) await approve(run.id);
  return run.id;
}

if (mode === "rodar") {
  for (const stage of stages) await runStage(stage, flag("visao"), null, flag("aprovar"));
} else if (mode === "aprovar") {
  // Aprova, na cópia, a última execução de cada etapa (depois de a visão ter lido e do `exportar`).
  for (const stage of stages) {
    const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile && run.state === "READY_FOR_REVIEW");
    const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!run) throw new Error(`nenhuma execução pronta de ${stage.profile}`);
    if (stage.id === "solucoes") await selfResolve();
    log(`${stage.id}: aprovando a execução ${run.id.slice(0, 8)}`);
    await approve(run.id);
  }
} else if (mode === "criterio") {
  // Mede o critério de visão (ADR 0022): lê pela visão uma amostra dos itens que o critério MANDOU à visão e dos que NÃO mandou,
  // e guarda a leitura ao lado do texto da camada. `criterio <livro> <etapa> <saida.json> [--n 40]`.
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: criterio <livro> <etapa> <saida.json> [--n 40]");
  const perGroup = Number(option("n") ?? 40);
  const vision = visionRecognizer();
  if (vision === null) throw new Error("sem IA de visão configurada (AI_BASE_URL e AI_VISION_MODEL)");
  const run = (await deps.store.listRuns(book.publicationId)).filter((entry) => entry.profileId === stage.profile).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  const kinds = new Set(["EXERCISE", "CONTENT", "EXAMPLE", "SUBSECTION", "RESOLUTION"]);
  const textual = (await deps.store.listItems(run.id)).filter((item) => kinds.has(item.kind) && item.regions.length > 0 && item.text.length > 25);
  let seed = 20261208;
  const shuffle = <T,>(list: readonly T[]): T[] => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const j = seed % (i + 1);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  };
  const chosen = [...shuffle(textual.filter((item) => item.needsMath)).slice(0, perGroup), ...shuffle(textual.filter((item) => !item.needsMath)).slice(0, perGroup)];
  const stored = await deps.storage.get(asStorageKey((await storageKeyOfAsset(run.sourceAssetId))!));
  const pdf = await deps.opener.open(stored.content);
  const out: unknown[] = [];
  for (const item of chosen) {
    const name = (item.metadata["visionPrompt"] as string | undefined) ?? (item.kind === "EXERCISE" ? "estat-mr-item" : item.kind === "RESOLUTION" ? "estat-mr-resolucao" : "estat-mr-teoria");
    const prompt = visionPromptFor(name, item.number);
    const started = Date.now();
    try {
      const result = await recognizeItem(vision.recognizer, pdf, item, () => new Date(), [], undefined, prompt, visionDpiOf(item));
      out.push({ key: item.key, kind: item.kind, flagged: item.needsMath, reasons: item.metadata["visionReasons"] ?? [], layer: item.text, vision: result.latex, ms: Date.now() - started });
    } catch (error) {
      out.push({ key: item.key, kind: item.kind, flagged: item.needsMath, layer: item.text, error: String(error), ms: Date.now() - started });
    }
    log(`criterio ${out.length}/${chosen.length}`, item.key);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 1));
  log(`${out.length} leituras em ${file}`);
} else if (mode === "exportar") {
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: exportar <livro> <etapa> <cache.json>");
  const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile);
  const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  const items = (await deps.store.listItems(run.id)).filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(items));
  log(`${items.length} leituras guardadas em ${file}`);
} else if (mode === "aplicar") {
  const [dir] = rest;
  if (!dir) throw new Error("uso: aplicar <livro> <cache-dir>");
  const confirm = process.env["CONFIRM"] === "yes";
  for (const stage of stages) {
    const file = path.join(dir, `${bookName}-${stage.id}.json`);
    if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
    await runStage(stage, false, JSON.parse(readFileSync(file, "utf8")) as ScanItem[], confirm);
    if (!confirm) log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
  }
} else {
  throw new Error("modo: rodar | aprovar | criterio | exportar | aplicar");
}
process.exit(0);
