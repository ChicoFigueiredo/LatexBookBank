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
import { cleanReading, labelledAnswersToBlocks, normalizeLead } from "../src/modules/scan/domain/profiles/alglin-en-kit.ts";
import { visionPromptFor } from "../src/modules/scan/domain/vision-prompts.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { storageKeyOfAsset } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";
import { ocrFilename, withOcrMetadata } from "../src/modules/ocr/domain/ocr-source.ts";
import { asStorageKey } from "../src/shared/ports/storage-provider.ts";

/**
 * Os dois livros escaneados em inglês da biblioteca Álgebra Linear: Strang (*Linear Algebra and Its Applications*, só
 * imagem; o OCR do app dá a camada) e Lang (*Linear Algebra*, 3ª ed., escaneado com camada de OCR). Cada livro tem uma ou
 * duas varreduras sobre o mesmo PDF, nesta ordem (a aprovação da segunda escreve na questão que a primeira criou):
 *
 *   principal   o livro (`book-strang-linear-algebra-v1`, `book-lang-linear-algebra-v1`): estrutura, teoria, exercícios;
 *   respostas   as "Solutions to Selected Exercises" do fim do Strang (`book-strang-respostas-v1`): grava a Resposta (ADR 0017).
 *               O Lang não tem respostas.
 *
 * O texto é inglês (ponto decimal, vírgula de milhar): o modo `rodar`/`aplicar` acerta a publicação (`decimalSeparator`).
 *
 * Uso (de `apps/web`, com `bun --conditions=react-server run`), as variáveis como no `estat-morgado-ross.ts`:
 *
 *   # ENSAIO na cópia do banco (o nome precisa ter "copia"), com a IA da nuvem:
 *   … scripts/apply-alglin-escaneados-en.ts rodar <livro> [--etapa x] [--visao] [--aprovar] [--ate <página>]
 *   … scripts/apply-alglin-escaneados-en.ts exportar <livro> <etapa> <cache.json>   # guarda a leitura da visão da última execução
 *   … scripts/apply-alglin-escaneados-en.ts aprovar <livro> [--etapa x]
 *
 *   # NO BANCO REAL, SEM IA (quem roda é o supervisor; app parado, com backup): instala o PDF reconhecido do Strang (o OCR
 *   # do app, guardado no cache), varre sem visão, devolve a leitura do cache onde chave, tipo, texto e recortes batem, e — só
 *   # com CONFIRM=yes — aprova.
 *   CONFIRM=yes … scripts/apply-alglin-escaneados-en.ts aplicar <livro> <cache-dir> [--etapa x]
 *
 * `<cache-dir>` tem um `<livro>-<etapa>.json` por etapa (o que `exportar` grava) e, para o Strang, o `strang-ocr.pdf`.
 */

interface Stage {
  readonly id: "principal" | "respostas";
  readonly profile: string;
  readonly from: number;
  readonly to: number;
}

interface Book {
  readonly publicationId: string;
  readonly stages: readonly Stage[];
  /** O PDF só tem imagem: o OCR do app (ADR 0014) precisa ter sido instalado antes da varredura. */
  readonly needsOcr: boolean;
}

export const BOOKS: Readonly<Record<string, Book>> = {
  strang: {
    publicationId: "b85efcba-8d22-4e98-bc58-db89e9bd135a",
    needsOcr: true,
    stages: [
      { id: "principal", profile: "book-strang-linear-algebra-v1", from: 1, to: 483 },
      { id: "respostas", profile: "book-strang-respostas-v1", from: 485, to: 509 },
    ],
  },
  lang: {
    publicationId: "8d4a1e87-eb4f-4590-b75e-115710903400",
    needsOcr: false,
    stages: [{ id: "principal", profile: "book-lang-linear-algebra-v1", from: 1, to: 308 }],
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
if (!mode || !book) throw new Error("uso: rodar|exportar|aprovar|aplicar <strang|lang> …");
const databaseUrl = process.env["DATABASE_URL"] ?? "";
if (mode !== "aplicar" && !databaseUrl.includes("copia")) throw new Error('Fora do `aplicar`, o script só roda numa cópia do banco (o nome precisa ter "copia").');
if (mode === "aplicar" && process.env["CONFIRM"] === "yes" && databaseUrl.includes("copia")) log("aviso: CONFIRM=yes numa cópia — tudo bem, é ensaio");

const deps = scanDeps();
const only = option("etapa");
const upTo = option("ate") ? Number(option("ate")) : null;
const stages = book.stages.filter((stage) => only === undefined || stage.id === only);

async function waitFor(runId: string): Promise<void> {
  while (isInProgress((await deps.store.findRun(runId))!.state)) await new Promise((resolve) => setTimeout(resolve, 4000));
  const done = await deps.store.findRun(runId);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${runId} terminou em ${done?.state}: ${done?.error ?? ""}`);
}

/** O livro é inglês: ponto decimal e vírgula de milhar (o padrão do banco é o português). */
async function englishNumbers(): Promise<void> {
  await prisma.publication.update({ where: { id: book!.publicationId }, data: { language: "eng", decimalSeparator: ".", thousandsSeparator: "," } });
}

/**
 * Instala no livro o PDF reconhecido pelo OCR do app (`<cache>/strang-ocr.pdf`), como a ação "Reconhecer texto" faria: o
 * original continua no acervo, e o pesquisável passa a ser o PDF fonte. Não faz nada se o livro já foi reconhecido.
 */
async function installOcr(cacheDir: string): Promise<void> {
  const ocr = ocrDeps();
  const current = await ocr.store.read(book!.publicationId);
  if (!current?.source) throw new Error("o livro não tem PDF fonte");
  if (current.original !== null) return log("o livro já tem o PDF reconhecido");
  const file = path.join(cacheDir, `${bookName}-ocr.pdf`);
  if (!existsSync(file)) throw new Error(`falta o PDF reconhecido: ${file}`);
  const content = new Uint8Array(readFileSync(file));
  const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: ocrFilename(current.source.filename) });
  const swapped = await ocr.store.swapSource({
    publicationId: current.publicationId,
    workspaceId: current.workspaceId,
    expectedSourceAssetId: current.source.assetId,
    originalAssetId: current.source.assetId,
    stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
    filename: ocrFilename(current.source.filename),
    metadataJson: withOcrMetadata(null, { originalAssetId: current.source.assetId, languages: "eng", engine: "ocrmypdf (PDF reconhecido guardado no cache)", pages: 516, recognizedPages: 516, createdAt: new Date().toISOString() }),
  });
  log(`PDF reconhecido instalado (asset ${swapped.assetId.slice(0, 8)})`);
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
  await englishNumbers();
  const { run, reused } = await startScan(deps, {
    publicationId: book!.publicationId,
    profileId: stage.profile,
    pageFrom: stage.from,
    pageTo: upTo !== null ? Math.min(stage.to, upTo) : stage.to,
    recognizeMath: vision ? "auto" : "never",
    forceNew: mode === "aplicar",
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
  if (stillNeed > 0) log(`${stage.id}: sem leitura:`, needing.filter((item) => item.mathResult === null).map((item) => item.key).slice(0, 40).join(" "));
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
    log(`${stage.id}: aprovando a execução ${run.id.slice(0, 8)}`);
    await approve(run.id);
  }
} else if (mode === "exportar") {
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: exportar <livro> <etapa> <cache.json>");
  const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile);
  const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  let discarded = 0;
  const items = (await deps.store.listItems(run.id))
    .filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")))
    .flatMap((item) => {
      if (item.mathResult === null) return [item];
      const cleaned = cleanReading(item.mathResult.latex);
      const exerciseNumber = item.kind === "EXERCISE" && /^QUESTION:[^:]+:\d+$/.test(item.key) ? item.key.split(":")[2]! : null;
      const clean =
        cleaned === null
          ? null
          : stage.profile === "book-strang-respostas-v1"
            ? labelledAnswersToBlocks(cleaned)
            : exerciseNumber !== null
              ? normalizeLead(cleaned, exerciseNumber)
              : cleaned;
      if (clean === null) {
        discarded += 1;
        return [];
      }
      return [clean === item.mathResult.latex ? item : { ...item, mathResult: { ...item.mathResult, latex: clean } }];
    });
  if (discarded > 0) log(`${discarded} leituras eram só comentário do modelo ou diziam que o item não está no recorte: descartadas`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(items));
  log(`${items.length} leituras guardadas em ${file}`);
} else if (mode === "criterio") {
  // Mede o critério de visão: lê pela visão uma amostra dos itens que o critério MANDOU à visão e dos que NÃO mandou.
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: criterio <livro> <etapa> <saida.json> [--n 40]");
  const perGroup = Number(option("n") ?? 40);
  const vision = visionRecognizer();
  if (vision === null) throw new Error("sem IA de visão configurada (AI_BASE_URL e AI_VISION_MODEL)");
  const run = (await deps.store.listRuns(book.publicationId)).filter((entry) => entry.profileId === stage.profile).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  const kinds = new Set(["EXERCISE", "CONTENT", "EXAMPLE", "SUBSECTION"]);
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
    const name = (item.metadata["visionPrompt"] as string | undefined) ?? (item.kind === "EXERCISE" ? "alglin-en-item" : "alglin-en-teoria");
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
} else if (mode === "aplicar") {
  const [dir] = rest;
  if (!dir) throw new Error("uso: aplicar <livro> <cache-dir>");
  const confirm = process.env["CONFIRM"] === "yes";
  if (book.needsOcr && confirm) await installOcr(dir);
  for (const stage of stages) {
    const file = path.join(dir, `${bookName}-${stage.id}.json`);
    if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
    if (!confirm && book.needsOcr) log("ensaio: sem CONFIRM=yes o PDF reconhecido do Strang não é instalado, e a varredura é a do PDF só imagem");
    await runStage(stage, false, JSON.parse(readFileSync(file, "utf8")) as ScanItem[], confirm);
    if (!confirm) log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
  }
} else {
  throw new Error("modo: rodar | aprovar | criterio | exportar | aplicar");
}
process.exit(0);
