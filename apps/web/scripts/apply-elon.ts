/**
 * Captura e aprova os livros de Análise do Elon Lages Lima (Análise Real vols. 1 a 3, Curso de Análise vols. 1 e 2 e as
 * Soluções do vol. 1) com os perfis `book-elon-*`, TODOS na biblioteca "Análise Elon" (id fixo, nunca pelo nome).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> CALIBRE_LIBRARY_ROOT=<biblioteca> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-elon.ts --livro ar1|ar2|ar3|ca1|ca2|sol [--etapa preparar|capturar|aprovar|tudo]
 *     [--respostas] [--paginas A-B] [--ia | --contar] [--aplicar] [--cache <pasta>] [--saida <json>]
 *
 * As etapas, por livro (cada uma é idempotente): `preparar` põe o livro no acervo (importa do Calibre para a biblioteca, ou
 * anexa o PDF à publicação que já existe); `capturar` varre com o perfil (texto da camada; a visão só lê o que a geometria
 * não explicou); `aprovar` aceita o pendente e aprova pela aprovação de sempre. `--respostas` roda o perfil das
 * "Sugestões e Respostas" do fim do volume (liga cada resposta à questão que já está aprovada).
 *
 * A visão só é chamada com `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e
 * do prompt: sem `--ia`, o script só lê o cache e PARA na primeira leitura que faltar. Sem `--aplicar` o script só roda
 * numa cópia do banco (o nome precisa ter "copia").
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

/** A biblioteca "Análise Elon": o id vem do dono, e nenhum script a procura pelo nome. */
const LIBRARY_ID = "6fbe2b12-fbb3-4f2b-959d-81c605ab0c13";
interface Book {
  readonly calibreId: string;
  readonly existing?: string;
  /** O livro já está no acervo, capturado por outro perfil: importa de novo, em outra publicação (o dono apaga a velha). */
  readonly fresh?: boolean;
  readonly label: string;
  readonly profile: string;
  readonly answersProfile?: string;
  /** O livro de resoluções: o id do Calibre do livro que ele resolve (a aprovação escreve na questão desse livro). */
  readonly resolves?: string;
  /** A primeira página do capítulo de respostas (a varredura das respostas para sozinha no fim da lista). */
  readonly answersFrom?: number;
}

const VOLUMES: Readonly<Record<string, Book>> = {
  ar1: { calibreId: "133", label: "Análise Real vol. 1", profile: "book-elon-analise-v1", answersProfile: "book-elon-analise-respostas-v1", answersFrom: 186 },
  ar2: { calibreId: "134", label: "Análise Real vol. 2", profile: "book-elon-analise-v1", answersProfile: "book-elon-analise-respostas-v1", answersFrom: 191 },
  sol: { calibreId: "135", label: "Soluções UFF da Análise Real vol. 1", profile: "book-elon-solucoes-uff-v1", resolves: "133" },
  ca1: { calibreId: "131", fresh: true, label: "Curso de Análise vol. 1", profile: "book-elon-curso-analise-v1" },
  ca2: { calibreId: "132", label: "Curso de Análise vol. 2", profile: "book-elon-curso-analise-2-v1" },
  ar3: { calibreId: "136", label: "Análise Real vol. 3", profile: "book-elon-analise-v1", answersProfile: "book-elon-analise-respostas-v1", answersFrom: 134 },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const VOL = option("livro") ?? "all";
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/home/chico/lbb-ensaios/elon-cache";
const OUT = option("saida");
const ANSWERS = flag("respostas");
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

async function prepare(volume: Book): Promise<string> {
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
  const candidates = (await prisma.publication.findMany({ select: { id: true, metadataJson: true } })).filter((row) => {
    try {
      return (JSON.parse(row.metadataJson ?? "{}") as { externalId?: string }).externalId === entry.externalId;
    } catch {
      return false;
    }
  });
  // O livro que o acervo já tem capturado por outro perfil (o Curso de Análise, 2026-09) ganha uma publicação nova: só vale a
  // que já tem uma varredura deste perfil.
  let existing: { id: string } | undefined;
  for (const candidate of candidates) {
    if (!volume.fresh || (await prisma.scanRun.findFirst({ where: { publicationId: candidate.id, profileId: volume.profile }, select: { id: true } }))) {
      existing = candidate;
      break;
    }
  }
  if (existing) {
    log(`${volume.label}: já importado (${existing.id.slice(0, 8)})`);
    return existing.id;
  }
  const library = await prisma.workspace.findUnique({ where: { id: LIBRARY_ID }, select: { id: true } });
  if (!library) throw new Error(`A biblioteca ${LIBRARY_ID} não existe neste banco.`);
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

function pagesOf(book: Book): readonly [number, number] | null {
  if (PAGES && PAGES.length === 2) return [PAGES[0]!, PAGES[1]!];
  return ANSWERS && book.answersFrom !== undefined ? [book.answersFrom, 9999] : null;
}

async function capture(publicationId: string, book: Book): Promise<string> {
  const label = book.label;
  const profile = ANSWERS ? book.answersProfile : book.profile;
  if (profile === undefined) throw new Error(`${label}: sem perfil de respostas`);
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
      profileId: profile,
      recognizeMath: "auto",
      ...(pagesOf(book) ? { pageFrom: pagesOf(book)![0], pageTo: pagesOf(book)![1] } : {}),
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

/** A publicação de um livro do Calibre que já está no acervo (a do livro que o de resoluções resolve). */
async function publicationOfCalibre(calibreId: string): Promise<string> {
  const root = process.env["CALIBRE_LIBRARY_ROOT"]!;
  const entry = (await new CalibreCatalogProvider(root).read(calibreId, []))?.entry;
  if (!entry) throw new Error(`O livro ${calibreId} não está no catálogo.`);
  const rows = await prisma.publication.findMany({ select: { id: true, metadataJson: true, workspaceId: true } });
  const found = rows.filter((row) => {
    try {
      return (JSON.parse(row.metadataJson ?? "{}") as { externalId?: string }).externalId === entry.externalId && row.workspaceId === LIBRARY_ID;
    } catch {
      return false;
    }
  });
  if (found.length !== 1) throw new Error(`O livro ${calibreId} tem ${found.length} publicações na biblioteca: capture-o antes.`);
  return found[0]!.id;
}

async function approve(runId: string, label: string, book: Book) {
  const store = new PrismaScanStore();
  if (book.resolves !== undefined) {
    const resolved = await publicationOfCalibre(book.resolves);
    const own = (await store.findRun(runId))?.publicationId;
    if (own) await prisma.publication.update({ where: { id: own }, data: { resolvesPublicationId: resolved } });
    log(`${label}: resolve a publicação ${resolved.slice(0, 8)}`);
  }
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
  const runId = await capture(publicationId, volume);
  entry["runId"] = runId;
  entry["captureStats"] = { ...stats };
  if (STAGE === "capturar") continue;
  entry["approval"] = await approve(runId, volume.label, volume);
  entry["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
