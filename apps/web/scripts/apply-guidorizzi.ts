/**
 * Captura e aprova *Um Curso de Cálculo* (Guidorizzi, 6ª ed., vols. 1 a 4) com o perfil `book-guidorizzi-v1`.
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> CALIBRE_LIBRARY_ROOT=<biblioteca> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-guidorizzi.ts --vol 1|2|3|4|all [--etapa preparar|capturar|aprovar|tudo]
 *     [--respostas] [--paginas A-B] [--ia | --contar] [--aplicar] [--cache <pasta>] [--saida <json>]
 *
 * As etapas, por volume (cada uma é idempotente):
 *   preparar  o livro no acervo, com o PDF do Calibre: o vol. 3 já tem cadastro no acervo (recebe o PDF); os outros
 *             são importados do catálogo para a biblioteca "Cálculo";
 *   capturar  a varredura do livro com o perfil `book-guidorizzi-v1`: estrutura pela camada de texto e leitura da
 *             visão só do que tem imagem de fórmula (ver o perfil);
 *   aprovar   aceita o pendente e aprova pela aprovação de sempre (a raiz da publicação).
 *
 * `--respostas` roda o perfil `book-guidorizzi-respostas-v1` nas páginas das respostas do fim do volume (o `aprovar`
 * dele liga cada resposta ao exercício da publicação, que já tem de estar aprovada).
 *
 * A visão (Ollama) só é chamada com `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem,
 * do modo e do prompt: sem `--ia`, o script só lê o cache e PARA na primeira leitura que faltar. Toda chamada à IA
 * passa pelo turno da placa: `/mnt/bak/LatexBookBank/ferramentas-sessao/gpu-turno.sh bun … --ia`.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e
 * depois de um backup, lendo só o cache (sem IA):
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> CALIBRE_LIBRARY_ROOT=/mnt/e/Livros \
 *     mise exec -- bun --conditions=react-server run scripts/apply-guidorizzi.ts --vol all --etapa tudo --aplicar \
 *     --cache /mnt/bak/LatexBookBank/ensaios/guidorizzi-cache
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { prisma } from "@infrastructure/database/sqlite/client";
import { VisionMathRecognizer } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { reviewScan } from "@modules/scan/application/review-scan";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { attachFromCatalog } from "@modules/publications/application/attach-from-catalog";
import { importFromCatalog } from "@modules/publications/application/import-from-catalog";
import { CalibreCatalogProvider } from "@modules/publications/infrastructure/calibre-catalog-provider";
import {
  discardImportedPublication,
  existingPublicationsOf,
  PrismaCatalogAssetWriter,
  PrismaPublicationOriginWriter,
  PrismaPublicationSourceWriter,
} from "@modules/publications/infrastructure/prisma-catalog-import";
import { PrismaPublicationRepository } from "@modules/publications/infrastructure/prisma-publication-repository";
import { PrismaLibraryRepository } from "@modules/workspaces/infrastructure/prisma-library-repository";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── Os quatro volumes ──────────────────────────────────────────────────────

interface Volume {
  /** O id do livro no Calibre (o `externalId` do catálogo). */
  readonly calibreId: string;
  /** A publicação que já existe no acervo e recebe o PDF; sem ela, o livro é importado. */
  readonly existing?: string;
  readonly label: string;
}

const LIBRARY_NAME = "Cálculo";
/** As páginas das respostas ("Respostas, Sugestões ou Soluções") de cada volume, onde roda `book-guidorizzi-respostas-v1`. */
const ANSWER_PAGES: Readonly<Record<string, readonly [number, number]>> = { "1": [902, 1004], "2": [633, 689], "3": [421, 451], "4": [480, 524] };

const VOLUMES: Readonly<Record<string, Volume>> = {
  "1": { calibreId: "2690", label: "vol. 1" },
  "2": { calibreId: "2691", label: "vol. 2" },
  "3": { calibreId: "2692", existing: "8d80a993-b910-4255-82a5-b76c3883ddbe", label: "vol. 3" },
  "4": { calibreId: "3148", label: "vol. 4" },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const VOL = option("vol") ?? "all";
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/guidorizzi-cache";
const OUT = option("saida");
const ANSWERS = flag("respostas");
const PROFILE = ANSWERS ? "book-guidorizzi-respostas-v1" : "book-guidorizzi-v1";
const PAGES = option("paginas")?.split("-").map(Number);

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
mkdirSync(CACHE_DIR, { recursive: true });

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

// ─── Temperatura e cache da visão (o mesmo do apply-fme-1000) ───────────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function cpuTemp(): number | null {
  try {
    for (const dir of readdirSync("/sys/class/hwmon")) {
      const base = path.join("/sys/class/hwmon", dir);
      if (readFileSync(path.join(base, "name"), "utf8").trim() === "k10temp") {
        return Number(readFileSync(path.join(base, "temp1_input"), "utf8")) / 1000;
      }
    }
  } catch {
    // sem sensor, nunca pausa
  }
  return null;
}

function gpuTemp(): number | null {
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=temperature.gpu", "--format=csv,noheader"], { encoding: "utf8", timeout: 10_000 });
    const value = Number.parseFloat(out.trim().split("\n")[0] ?? "");
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Acima de 85 °C (CPU ou placa), espera as duas voltarem a 75 °C. */
async function waitCool(): Promise<void> {
  let cpu = cpuTemp();
  let gpu = gpuTemp();
  if (Math.max(cpu ?? 0, gpu ?? 0) <= 85) return;
  log(`pausa térmica: CPU ${cpu} °C, placa ${gpu} °C`);
  while (Math.max(cpu ?? 0, gpu ?? 0) > 75) {
    await sleep(15_000);
    cpu = cpuTemp();
    gpu = gpuTemp();
  }
  log(`voltou: CPU ${cpu} °C, placa ${gpu} °C`);
}

const callLog = path.join(CACHE_DIR, "chamadas.jsonl");
const stats = { hits: 0, calls: 0, misses: 0, ms: 0 };

/** O reconhecedor com cache: a chave é o conteúdo da imagem, o modo e o prompt. */
function cachedRecognizer(inner: MathRecognitionProvider | null): MathRecognitionProvider {
  return {
    id: inner?.id ?? "cache",
    async recognize(request) {
      const key = createHash("sha256").update(request.image).update(`|${request.mode}|${request.prompt ?? ""}`).digest("hex");
      const file = path.join(CACHE_DIR, `${key}.json`);
      if (existsSync(file)) {
        stats.hits++;
        return JSON.parse(readFileSync(file, "utf8")).result;
      }
      stats.misses++;
      if (COUNT_ONLY) {
        // Ensaio do cache: conta o que não casa com o código de agora, sem IA e sem aprovar leitura inventada.
        return { latex: "", confidence: null, alternatives: [], providerId: "cache", model: "contagem", durationMs: 0 };
      }
      if (!ALLOW_AI || inner === null) {
        throw new Error(`leitura fora do cache (${key.slice(0, 12)}) e a IA não foi liberada (--ia): nada foi aprovado`);
      }
      if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch {
        // Falha da IA não vira "sem leitura" em silêncio: tenta mais uma vez, e depois deixa o erro subir.
        await sleep(5000);
        if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
        try {
          result = await inner.recognize(request);
        } catch (second) {
          throw new MathRecognitionError(second instanceof Error ? second.message : String(second), inner.id, second);
        }
      }
      const ms = Date.now() - started;
      stats.calls++;
      stats.ms += ms;
      writeFileSync(file, JSON.stringify({ key, mode: request.mode, prompt: request.prompt ?? null, bytes: request.image.length, at: new Date().toISOString(), ms, result }));
      appendFileSync(callLog, `${JSON.stringify({ key, ms, at: new Date().toISOString() })}\n`);
      await sleep(Number(process.env["AI_AFTER_CALL_MS"] ?? 700));
      return result;
    },
  };
}

const aiModel = process.env["AI_VISION_MODEL"] ?? "gemma3:12b";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const recognizer = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));

// ─── 1. Preparar: o livro e o PDF ───────────────────────────────────────────

async function prepare(volume: Volume): Promise<string> {
  const root = process.env["CALIBRE_LIBRARY_ROOT"];
  if (!root) throw new Error("Defina CALIBRE_LIBRARY_ROOT (a pasta do Calibre).");
  const catalog = new CalibreCatalogProvider(root);
  const assets = new PrismaCatalogAssetWriter();
  const publications = new PrismaPublicationRepository();
  const maxYear = new Date().getFullYear() + 1;

  if (volume.existing !== undefined) {
    const row = await prisma.publication.findUnique({ where: { id: volume.existing }, select: { sourcePdfAssetId: true } });
    if (!row) throw new Error(`A publicação ${volume.existing} não existe neste banco.`);
    if (row.sourcePdfAssetId !== null) {
      log(`${volume.label}: já tem PDF fonte`);
      return volume.existing;
    }
    await attachFromCatalog(
      { catalog, publications, assets, source: new PrismaPublicationSourceWriter() },
      { publicationId: volume.existing, externalId: volume.calibreId, replace: false, fillMetadata: false, maxYear },
    );
    log(`${volume.label}: PDF do Calibre anexado à publicação que já existia (${volume.existing.slice(0, 8)})`);
    return volume.existing;
  }

  // O catálogo guarda o identificador do Calibre (um UUID), e o `calibreId` numérico é só o atalho que ele aceita.
  const entry = (await catalog.read(volume.calibreId, []))?.entry;
  if (!entry) throw new Error(`O livro ${volume.calibreId} não está no catálogo.`);
  const existing = (await prisma.publication.findMany({ select: { id: true, metadataJson: true } })).find((row) => {
    try {
      return (JSON.parse(row.metadataJson ?? "{}") as { externalId?: string }).externalId === entry.externalId;
    } catch {
      return false;
    }
  });
  if (existing) {
    log(`${volume.label}: já importado (${existing.id.slice(0, 8)})`);
    return existing.id;
  }
  const library = await prisma.workspace.findFirst({ where: { name: LIBRARY_NAME }, select: { id: true } });
  if (!library) throw new Error(`A biblioteca "${LIBRARY_NAME}" não existe neste banco.`);
  const result = await importFromCatalog(
    {
      catalog,
      libraries: new PrismaLibraryRepository(),
      publications,
      assets,
      origin: new PrismaPublicationOriginWriter(),
      discard: discardImportedPublication,
      existing: existingPublicationsOf,
    },
    { libraryId: library.id, externalId: volume.calibreId, force: true, maxYear, now: new Date() },
  );
  log(`${volume.label}: importado do Calibre (${result.publication.id.slice(0, 8)})`, result.warnings.join("; "));
  return result.publication.id;
}

// ─── 2. Capturar ────────────────────────────────────────────────────────────

function pagesOf(volumeKey: string): readonly [number, number] | null {
  if (PAGES && PAGES.length === 2) return [PAGES[0]!, PAGES[1]!];
  return ANSWERS ? (ANSWER_PAGES[volumeKey] ?? null) : null;
}

async function capture(publicationId: string, label: string, volumeKey: string): Promise<string> {
  const store = new PrismaScanStore();
  const storage = storageProvider();
  const figures = createFigurePass({
    assets: new PrismaFigureAssets(storage),
    cropper: ({ bytes, pdf }) => new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) }),
  });
  const { run, reused } = await startScan(
    {
      store,
      sources: new PrismaScanSources(),
      runner: { ensure: () => undefined, isRunning: () => false },
      sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    },
    {
      publicationId,
      profileId: PROFILE,
      recognizeMath: "auto",
      ...(pagesOf(volumeKey) ? { pageFrom: pagesOf(volumeKey)![0], pageTo: pagesOf(volumeKey)![1] } : {}),
    },
  );
  if (reused && run.state === "READY_FOR_REVIEW") {
    log(`${label}: a varredura ${run.id.slice(0, 8)} já está pronta`);
    return run.id;
  }
  const started = Date.now();
  await runScan(
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel) },
    run.id,
  );
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`${label}: varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.misses} fora do cache, ${stats.calls} da IA, ${Math.round(stats.ms / 60000)} min de placa)`);
  return run.id;
}

// ─── 3. Aprovar ─────────────────────────────────────────────────────────────

async function approve(runId: string, label: string) {
  const store = new PrismaScanStore();
  const items = await store.listItems(runId);
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, {
      type: "accept",
      itemIds: pending.slice(start, start + 1000).map((item) => item.id),
    });
  }
  const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
  const skippedByReason: Record<string, number> = {};
  for (const skipped of approval.skipped) skippedByReason[skipped.reason] = (skippedByReason[skipped.reason] ?? 0) + 1;
  log(`${label}: aprovação`, JSON.stringify(approval.summary), "de fora:", approval.skipped.length, JSON.stringify(skippedByReason).slice(0, 400), "marcadas:", approval.flagged.length);
  return { summary: approval.summary, skipped: approval.skipped, flagged: approval.flagged };
}

// ─── Execução ───────────────────────────────────────────────────────────────

const report: Record<string, unknown> = {};
const volumes = VOL === "all" ? Object.keys(VOLUMES) : [VOL];
for (const key of volumes) {
  const volume = VOLUMES[key];
  if (!volume) throw new Error(`Volume desconhecido: ${key}`);
  const entry: Record<string, unknown> = {};
  report[key] = entry;
  const t0 = Date.now();
  const publicationId = await prepare(volume);
  entry["publicationId"] = publicationId;
  if (STAGE === "preparar") continue;
  const runId = await capture(publicationId, volume.label, key);
  entry["runId"] = runId;
  entry["captureStats"] = { ...stats };
  if (STAGE === "capturar") continue;
  entry["approval"] = await approve(runId, volume.label);
  entry["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
