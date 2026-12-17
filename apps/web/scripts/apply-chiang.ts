/**
 * Captura e aprova o livro **Chiang, Matemática para Economistas** (biblioteca ANPEC Matemática) com os perfis `book-chiang-*`.
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-chiang.ts [--respostas]
 *     [--etapa ocr|capturar|aprovar|tudo] [--paginas A-B] [--sem-visao | --ia | --contar] [--nova] [--reinstalar-ocr] [--aplicar] [--cache <pasta>] [--saida <json>]
 *
 * O PDF do Calibre é escaneado em ~96 dpi, com uma camada de OCR do PaperPort sem acentos e sem matemática. Antes da primeira
 * varredura o script INSTALA como fonte o PDF reconhecido em português (`<cache>/chiang-ocr.pdf`, feito por
 * `ocrmypdf --tesseract-pagesegmode 4 -l por`, ADR 0014): o original continua guardado no acervo, e a camada nova serve às
 * palavras e à estrutura. A matemática vem da visão, só nos itens em que a camada tem sinal dela.
 *
 *   ocr       instala o PDF reconhecido (não faz nada se o livro já foi reconhecido; `--reinstalar-ocr` troca pela versão nova, mantendo o original);
 *   capturar  a varredura com o perfil do livro (`--respostas`: as respostas selecionadas do fim, págs. 661-677; a aprovação liga
 *             cada resposta ao problema já aprovado, pela lista "Exercício N.M" e pelo número);
 *   aprovar   aceita o pendente e aprova pela aprovação de sempre.
 *
 * `--sem-visao` captura com `recognizeMath: "never"` (a contagem do que iria à visão, sem IA). A visão só é chamada com `--ia`, e
 * cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e do prompt: sem `--ia` o script só lê o
 * cache e PARA na primeira leitura que faltar. A chave do Hub vem do ambiente (`AI_API_KEY`), nunca do código.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e depois de
 * um backup, lendo só o cache (sem IA):
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> mise exec -- bun --conditions=react-server \
 *     run scripts/apply-chiang.ts --etapa tudo --aplicar --cache /mnt/bak/LatexBookBank/ensaios/chiang-cache
 *   (e de novo com --respostas, depois que o livro está aprovado)
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { VisionMathRecognizer } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { cleanReading, normalizeLead } from "@modules/scan/domain/profiles/alglin-en-kit";
import { reviewScan } from "@modules/scan/application/review-scan";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { ocrDeps } from "@modules/ocr/infrastructure/ocr-deps";
import { ocrFilename, withOcrMetadata } from "@modules/ocr/domain/ocr-source";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── O livro ────────────────────────────────────────────────────────────────

interface Book {
  readonly publicationId: string;
  readonly profile: string;
  readonly pages: readonly [number, number];
  readonly answers: { readonly profile: string; readonly pages: readonly [number, number] };
  readonly label: string;
}

const BOOKS: Readonly<Record<string, Book>> = {
  chiang: {
    publicationId: "33dc8a6d-7e79-4f83-aef1-7fc4bd4ded7a",
    profile: "book-chiang-v1",
    // O texto vai até a bibliografia (pág. 661 do PDF); as respostas selecionadas vão de 663 a 677, e o índice vem depois.
    pages: [1, 660],
    answers: { profile: "book-chiang-respostas-v1", pages: [661, 677] },
    label: "Chiang, Matemática para Economistas",
  },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const BOOK = "chiang";
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
/** `--tolerar-faltas`: sem `--ia`, a leitura que o cache não tem deixa o item sem leitura (como o erro da IA deixa), em vez de parar a varredura. */
const TOLERATE_MISSING = flag("tolerar-faltas");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/chiang-cache";
const OUT = option("saida");
const ANSWERS = flag("respostas");
const NO_VISION = flag("sem-visao");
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
      if (!ALLOW_AI && TOLERATE_MISSING) {
        log(`leitura fora do cache (${key.slice(0, 12)}): o item fica sem leitura (--tolerar-faltas)`);
        throw new MathRecognitionError("leitura fora do cache", "cache");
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
const cached = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));

/**
 * A leitura da visão, limpa na saída (o cache guarda a leitura crua): o comentário do modelo no lugar da transcrição ("a imagem
 * não contém…") não é leitura, e o número que a visão escreve na frente do problema vira o "n." que a aprovação tira do
 * enunciado. O número do problema vem do próprio prompt ("o problema de número 3").
 */
const recognizer: MathRecognitionProvider = {
  id: cached.id,
  recognize: async (request) => {
    const result = await cached.recognize(request);
    const cleaned = cleanReading(result.latex);
    if (cleaned === null) throw new MathRecognitionError("a leitura era só comentário do modelo", cached.id);
    const number = /problema de número (\d{1,3})\b/.exec(request.prompt ?? "")?.[1];
    const lead = number === undefined ? cleaned : normalizeLead(cleaned, number);
    if (lead === null) throw new MathRecognitionError("a leitura era só o número do problema", cached.id);
    return { ...result, latex: lead };
  },
};

// ─── 1. Instalar o PDF reconhecido em português ─────────────────────────────

/** Instala `<cache>/chiang-ocr.pdf` como fonte do livro (como a ação "Reconhecer texto" faria); o original fica no acervo. */
async function installOcr(book: Book): Promise<void> {
  const ocr = ocrDeps();
  const current = await ocr.store.read(book.publicationId);
  if (!current?.source) throw new Error("o livro não tem PDF fonte");
  if (current.original !== null && !flag("reinstalar-ocr")) return log("o livro já tem o PDF reconhecido");
  const file = option("ocr") ?? path.join(CACHE_DIR, "chiang-ocr.pdf");
  if (!existsSync(file)) throw new Error(`falta o PDF reconhecido: ${file}`);
  const content = new Uint8Array(readFileSync(file));
  const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: ocrFilename(current.source.filename) });
  const swapped = await ocr.store.swapSource({
    publicationId: current.publicationId,
    workspaceId: current.workspaceId,
    expectedSourceAssetId: current.source.assetId,
    originalAssetId: current.original?.assetId ?? current.source.assetId,
    stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
    filename: ocrFilename(current.source.filename),
    metadataJson: withOcrMetadata(null, { originalAssetId: current.original?.assetId ?? current.source.assetId, languages: "por", engine: "ocrmypdf --force-ocr --tesseract-pagesegmode 4 (PDF reconhecido, do cache)", pages: 692, recognizedPages: 692, createdAt: new Date().toISOString() }),
  });
  log(`PDF reconhecido instalado (asset ${swapped.assetId.slice(0, 8)})`);
}

// ─── 2. Capturar ────────────────────────────────────────────────────────────

function pagesOf(book: Book): readonly [number, number] {
  if (PAGES && PAGES.length === 2) return [PAGES[0]!, PAGES[1]!];
  return ANSWERS ? book.answers.pages : book.pages;
}

async function capture(book: Book): Promise<string> {
  const { publicationId, label } = book;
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
      profileId: ANSWERS ? book.answers.profile : book.profile,
      recognizeMath: NO_VISION ? "never" : "auto",
      ...(flag("nova") ? { forceNew: true } : {}),
      pageFrom: pagesOf(book)[0],
      pageTo: pagesOf(book)[1],
    },
  );
  if (reused && run.state === "READY_FOR_REVIEW") {
    log(`${label}: a varredura ${run.id.slice(0, 8)} já está pronta`);
    return run.id;
  }
  const started = Date.now();
  await runScan(
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel, { concurrency: Math.max(1, Number(process.env["AI_CONCURRENCY"] ?? 1) || 1) }) },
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

const book = BOOKS[BOOK];
if (!book) throw new Error("livro inexistente");
const report: Record<string, unknown> = { livro: BOOK, publicationId: book.publicationId, respostas: ANSWERS };
const t0 = Date.now();
if (STAGE === "ocr" || STAGE === "tudo" || STAGE === "capturar") await installOcr(book);
if (STAGE === "ocr") {
  log("pronto");
  process.exit(0);
}
const runId = await capture(book);
report["runId"] = runId;
report["captureStats"] = { ...stats };
if (STAGE !== "capturar") {
  report["approval"] = await approve(runId, book.label);
  report["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
