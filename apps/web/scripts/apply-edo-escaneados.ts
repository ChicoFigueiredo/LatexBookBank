/**
 * Captura e aprova os dois livros escaneados da biblioteca "Equações Diferenciais": Zill e Cullen, *Equações Diferenciais* vol. 1
 * (`book-zill-edo-v1`, com camada de OCR do ABBYY; as respostas dos ímpares do fim têm varredura própria, `book-zill-edo-respostas-v1`,
 * ADR 0017) e Figueiredo e Neves, *Equações Diferenciais Aplicadas* (`book-djairo-edo-v1`, SÓ imagem: o app reconhece o texto, ADR
 * 0014, e a camada serve só à estrutura). Em ambos a matemática vem da visão (nuvem), com cache.
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-edo-escaneados.ts --livro zill|djairo|all \
 *     [--etapa ocr|capturar|aprovar|tudo] [--parte corpo|respostas|ambas] [--sem-visao] [--ia | --contar] [--aplicar]
 *     [--cache <pasta>] [--importados <arquivo>] [--saida <json>] [--tipos questao,resposta,teoria] [--paginas A-B]
 *
 * As publicações já estão importadas na biblioteca "Equações Diferenciais": este script NÃO importa nada. O id de cada uma vem do
 * `importados.txt` do supervisor (linhas `calibreId pubId título avisos`; Zill = 122, Djairo = 144), e é o mesmo na cópia e no real.
 * O corpo vem ANTES das respostas (as respostas gravam na questão já aprovada). O Djairo é só imagem: a etapa `ocr` adota o PDF
 * pesquisável do cache (`djairo-ocr.pdf`, feito com `ocrmypdf`, CPU) como fonte da publicação, ou o reconhece de novo se não houver.
 *
 * `--sem-visao` captura com `recognizeMath: "never"` (o ensaio de contagem). A visão (nuvem, compatível com OpenAI: AI_BASE_URL,
 * AI_MODEL, AI_VISION_MODEL) só é chamada com `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem,
 * do modo e do prompt. Sem `--ia`, o script só lê o cache: a leitura que falta fica vazia e o item sai da aprovação (o relatório
 * conta os itens sem leitura). Chave do limite (402, "limit", FREIO) interrompe a passada inteira.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e depois de um
 * backup, lendo só o cache (sem IA) — quem roda é o supervisor:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-edo-escaneados.ts --livro all --etapa tudo --parte ambas --aplicar \
 *     --cache /mnt/bak/LatexBookBank/ensaios/edo-escaneados-cache
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { startOcr } from "@modules/ocr/application/recognize-publication";
import { ocrFilename, withOcrMetadata } from "@modules/ocr/domain/ocr-source";
import { ocrDeps } from "@modules/ocr/infrastructure/ocr-deps";
import { prisma } from "@infrastructure/database/sqlite/client";
import { VisionMathRecognizer } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { reviewScan } from "@modules/scan/application/review-scan";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { repairLatex } from "@modules/scan/domain/latex-repair";
import { letterDotToParen, withoutStrayNumber } from "@modules/scan/domain/profiles/estat-layout";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── Os dois livros ─────────────────────────────────────────────────────────

interface Livro {
  /** O id do Calibre, que o `importados.txt` liga à publicação. */
  readonly calibreId: string;
  readonly profile: string;
  readonly answersProfile: string | null;
  /** As páginas (do PDF) das respostas dos ímpares. */
  readonly answersPages: readonly [number, number] | null;
  /** O livro é só imagem: o app reconhece o texto antes (ADR 0014). */
  readonly ocr: string | null;
  readonly label: string;
}

const LIVROS: Readonly<Record<string, Livro>> = {
  zill: { calibreId: "122", profile: "book-zill-edo-v1", answersProfile: "book-zill-edo-respostas-v1", answersPages: [455, 482], ocr: null, label: "Zill e Cullen, Equações Diferenciais" },
  djairo: { calibreId: "144", profile: "book-djairo-edo-v1", answersProfile: null, answersPages: null, ocr: "djairo-ocr.pdf", label: "Figueiredo e Neves, Equações Diferenciais Aplicadas" },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const LIVRO = option("livro") ?? "all";
const NO_VISION = flag("sem-visao");
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/edo-escaneados-cache";
const IMPORTADOS = option("importados") ?? "/home/chico/lbb-ensaios/edo/importados.txt";
const OUT = option("saida");
/**
 * `--tipos questao,resposta,teoria`: quais itens a visão lê NESTA rodada (padrão: todos; "teoria" cobre o exemplo e o trecho de teoria, que usam o mesmo prompt; o que já está no cache entra de qualquer jeito). Os outros ficam
 * sem leitura (aviso "adiada"), sem gastar a placa e sem gravar nada no cache; a rodada seguinte lê o que faltou, e o que já
 * está no cache vem de graça. A tabela com moldura (FIGURE com tabularRows) NUNCA vai à visão aqui: vem do módulo de tabelas.
 */
const KINDS = new Set((option("tipos") ?? "questao,resposta,teoria").split(",").map((kind) => kind.trim()).filter((kind) => kind !== ""));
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

/** O teto de gasto da nuvem (US$): o custo medido pelo registro da fila (`AI_COST_LOG`) para a passada quando o teto chega. */
const BUDGET_USD = Number(process.env["AI_BUDGET_USD"] ?? "1.05");
function spentUsd(): number {
  const file = process.env["AI_COST_LOG"];
  if (!file || !existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").reduce((sum, line) => sum + (line.trim() === "" ? 0 : (JSON.parse(line) as { cost?: number }).cost ?? 0), 0);
}

/** O tipo do item pelo prompt (cada tipo tem o seu): questão, resposta do fim, ou teoria (trecho e exemplo, que dividem o prompt). */
function kindOfRequest(prompt: string | undefined): string {
  if (prompt?.includes("recorte de UM exercício")) return "questao";
  if (prompt?.includes("coluna de RESPOSTAS")) return "resposta";
  return "teoria";
}

/** O conserto determinístico do que a visão leu (tabular com mais células que colunas, `\\left` sem `\\right`, `&` solto): o cache guarda a leitura crua. */
const REFUSAL_CUES = /n[ãa]o (?:cont[ée]m|traz|mostra|apresenta|h[áa]|foi poss[ií]vel|consigo|forneceu|foi fornecida|est[áa] (?:presente|vis[ií]vel))|cont[ée]m apenas|contains only|apenas (?:o|os|a|as|fragmentos)|only (?:contains|shows)|does not (?:contain|show|include)|cannot|can't|could not|unable|[Pp]or favor|[Pp]lease (?:provide|forward|send)|sorry|desculp/i;
const REFUSAL_START = /^\s*\(?(?:A (?:imagem|figura)|O (?:texto|recorte|trecho|exerc[ií]cio|item solicitado)|Sinto muito|N[ãa]o foi fornecida|Como (?:a imagem|você|não)|Por favor|N[ãa]o (?:foi poss[ií]vel|h[áa]|consigo|encontrei)|Você não|The (?:provided |given |current )?(?:image|crop|input|text)|I(?: am|'m)? (?:sorry|cannot|can't|could not)|I cannot|Please (?:provide|forward|send)|Sorry|There is no)/i;
const REFUSAL = { test: (text: string): boolean => REFUSAL_START.test(text) && REFUSAL_CUES.test(text.slice(0, 400)) };

const repaired = <T extends { readonly latex: string }>(result: T, prompt: string | undefined): T => {
  // A recusa do modelo ("A imagem não contém o exercício…", recorte vazio ou fora do lugar) não é leitura: vira vazio, e a aprovação a deixa de fora.
  if (REFUSAL.test(result.latex)) return { ...result, latex: "" };
  const fixed = repairLatex(result.latex);
  if (kindOfRequest(prompt) !== "questao") return { ...result, latex: fixed };
  const number = /(?:exercício de número|exercise number) (\S+?)(?:,|\s|$)/.exec(prompt ?? "")?.[1] ?? null;
  return { ...result, latex: letterDotToParen(withoutStrayNumber(fixed, number)) };
};

/** O reconhecedor com cache: a chave é o conteúdo da imagem, o modo e o prompt. */
function cachedRecognizer(inner: MathRecognitionProvider | null): MathRecognitionProvider {
  return {
    id: inner?.id ?? "cache",
    async recognize(request) {
      const key = createHash("sha256").update(request.image).update(`|${request.mode}|${request.prompt ?? ""}`).digest("hex");
      const file = path.join(CACHE_DIR, `${key}.json`);
      if (existsSync(file)) {
        stats.hits++;
        return repaired(JSON.parse(readFileSync(file, "utf8")).result, request.prompt);
      }
      const kind = kindOfRequest(request.prompt);
      if (!KINDS.has(kind)) throw new MathRecognitionError(`leitura adiada (${kind}) pelo filtro de tipos`, "filtro", undefined);
      stats.misses++;
      if (COUNT_ONLY || !ALLOW_AI || inner === null) {
        // Sem `--ia` só o cache vale: o que não está nele (uma chamada que falhou ou foi recusada na ocasião) fica SEM leitura, e a
        // aprovação deixa esse item de fora (e o conta no relatório), em vez de derrubar a varredura ou aprovar a camada quebrada.
        return { latex: "", confidence: null, alternatives: [], providerId: "cache", model: "sem-cache", durationMs: 0 };
      }
      if (spentUsd() >= BUDGET_USD) throw new Error(`FREIO: o teto de gasto de US$ ${BUDGET_USD} foi atingido (${spentUsd().toFixed(4)})`);
      if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch (first) {
        // Limite da chave (402, "limit", FREIO): para a passada inteira, em vez de queimar o resto da fila item a item.
        if (/\b402\b|FREIO|(?<!rate[ _-])limit/i.test(first instanceof Error ? first.message : String(first))) {
          throw new Error(`FREIO: ${first instanceof Error ? first.message : String(first)}`);
        }
        // Falha da IA não vira "sem leitura" em silêncio: tenta mais uma vez, e depois deixa o erro subir.
        await sleep(5000);
        if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
        try {
          result = await inner.recognize(request);
        } catch (second) {
          if (/\b402\b|FREIO|(?<!rate[ _-])limit/i.test(second instanceof Error ? second.message : String(second))) {
            throw new Error(`FREIO: ${second instanceof Error ? second.message : String(second)}`);
          }
          throw new MathRecognitionError(second instanceof Error ? second.message : String(second), inner.id, second);
        }
      }
      const ms = Date.now() - started;
      stats.calls++;
      stats.ms += ms;
      writeFileSync(file, JSON.stringify({ key, mode: request.mode, prompt: request.prompt ?? null, bytes: request.image.length, at: new Date().toISOString(), ms, result }));
      appendFileSync(callLog, `${JSON.stringify({ key, ms, at: new Date().toISOString() })}\n`);
      await sleep(Number(process.env["AI_AFTER_CALL_MS"] ?? 700));
      return repaired(result, request.prompt);
    },
  };
}

const aiModel = process.env["AI_VISION_MODEL"] ?? "google/gemma-4-31b-it";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const recognizer = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));

// ─── 1. Preparar: a publicação tem de existir e ter o PDF fonte ─────────────

/** O id da publicação do livro: `--pub-<livro>` ou a linha do `importados.txt` (`calibreId pubId título avisos`). */
function publicationOf(key: string, livro: Livro): string {
  const forced = option(`pub-${key}`);
  if (forced) return forced;
  if (!existsSync(IMPORTADOS)) throw new Error(`Sem ${IMPORTADOS}: informe --pub-${key} <id da publicação>.`);
  for (const line of readFileSync(IMPORTADOS, "utf8").split("\n")) {
    const [calibreId, publicationId] = line.trim().split(/\s+/);
    if (calibreId === livro.calibreId && publicationId) return publicationId;
  }
  throw new Error(`O calibre ${livro.calibreId} não está em ${IMPORTADOS}.`);
}

async function prepare(key: string, livro: Livro): Promise<string> {
  const publicationId = publicationOf(key, livro);
  const row = await prisma.publication.findUnique({ where: { id: publicationId }, select: { sourcePdfAssetId: true } });
  if (!row) throw new Error(`A publicação ${publicationId} não existe neste banco.`);
  if (row.sourcePdfAssetId === null) throw new Error(`A publicação ${publicationId} não tem PDF fonte neste banco.`);
  return publicationId;
}

/**
 * O reconhecimento de texto do livro só imagem (ADR 0014): feito uma vez. Com o PDF pesquisável do ensaio no cache, o script o ADOTA
 * como fonte (a camada é a mesma do ensaio, e a leitura da visão casa pela imagem da página); sem ele, roda o `ocrmypdf` (CPU).
 */
async function ensureOcr(publicationId: string, cached: string): Promise<void> {
  const ocr = ocrDeps();
  const current = await ocr.store.read(publicationId);
  if (current === null) throw new Error("publicação inexistente");
  if (current.original !== null) {
    log("ocr: o livro já tem a versão pesquisável");
    return;
  }
  const file = path.join(CACHE_DIR, cached);
  if (existsSync(file) && current.source !== null) {
    const content = new Uint8Array(readFileSync(file));
    const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: ocrFilename(current.source.filename) });
    await ocr.store.swapSource({
      publicationId: current.publicationId,
      workspaceId: current.workspaceId,
      expectedSourceAssetId: current.source.assetId,
      originalAssetId: current.source.assetId,
      stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
      filename: ocrFilename(current.source.filename),
      metadataJson: withOcrMetadata(null, { originalAssetId: current.source.assetId, languages: "por", engine: "ocrmypdf (PDF do ensaio, do cache)", pages: 0, recognizedPages: 0, createdAt: new Date().toISOString() }),
    });
    log(`ocr: PDF pesquisável do cache adotado (${file})`);
    return;
  }
  const { job } = await startOcr(ocr, { publicationId, languages: "por" });
  log("ocr: ocrmypdf começou", job.state);
  for (;;) {
    const now = ocr.jobs.get(publicationId);
    if (!now || (now.state !== "PREPARING" && now.state !== "RECOGNIZING" && now.state !== "SAVING")) {
      if (now?.state !== "DONE") throw new Error(`o OCR terminou em ${now?.state}: ${now?.error ?? ""}`);
      log("ocr: pronto", `${now.pagesDone}/${now.pagesTotal} páginas`);
      return;
    }
    await sleep(10_000);
  }
}

// ─── 2. Capturar ────────────────────────────────────────────────────────────

function pagesOf(fallback: readonly [number, number] | null): readonly [number, number] | null {
  return PAGES && PAGES.length === 2 ? [PAGES[0]!, PAGES[1]!] : fallback;
}

async function capture(publicationId: string, label: string, profile: string, range: readonly [number, number] | null): Promise<string> {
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
      recognizeMath: NO_VISION ? "never" : "auto",
      // `--nova`: outra varredura, mesmo com a anterior pronta ou aprovada (a rodada de outro tipo de item precisa ler de novo).
      ...(flag("nova") ? { forceNew: true } : {}),
      ...(pagesOf(range) ? { pageFrom: pagesOf(range)![0], pageTo: pagesOf(range)![1] } : {}),
    },
  );
  if (reused && run.state === "READY_FOR_REVIEW") {
    log(`${label}: a varredura ${run.id.slice(0, 8)} já está pronta`);
    return run.id;
  }
  const started = Date.now();
  await runScan(
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel, {
        concurrency: Math.min(Math.max(Number(process.env["AI_CONCURRENCY"] ?? 1) || 1, 1), 64),
        saveBatch: Math.max(Number(process.env["AI_SAVE_BATCH"] ?? 1) || 1, 1),
      }) },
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
  // O que precisa da visão e não foi lido (a rodada adiou o tipo, o recorte veio vazio ou a leitura foi recusada) NÃO entra: a camada de
  // texto desse item é a que perdeu a conta (matriz e sistema desenhados, "=" trocado por "5"), e aprová-la gravaria texto quebrado.
  const unread = items.filter(
    (item) =>
      !item.approvedAt &&
      item.reviewState !== "APPROVED" &&
      item.reviewState !== "REJECTED" &&
      (item.kind === "QUESTION" || item.kind === "EXERCISE" || item.kind === "EXAMPLE" || item.kind === "CONTENT" || item.kind === "ANSWER") &&
      item.needsMath &&
      item.reviewedLatex === null &&
      item.reviewedText === null &&
      (item.mathResult === null || item.mathResult.latex.trim() === ""),
  );
  for (let start = 0; start < unread.length; start += 1000) {
    await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, { type: "reject", itemIds: unread.slice(start, start + 1000).map((item) => item.id) });
  }
  if (unread.length > 0) log(`${label}: ${unread.length} itens sem leitura ficaram de fora (${JSON.stringify(Object.fromEntries([...new Set(unread.map((item) => item.kind))].map((kind) => [kind, unread.filter((item) => item.kind === kind).length])))})`);
  const rejected = new Set(unread.map((item) => item.id));
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED" && !rejected.has(item.id));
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

// ─── Contagem (o ensaio sem visão) ──────────────────────────────────────────

async function contagem(runId: string): Promise<Record<string, unknown>> {
  const items = await new PrismaScanStore().listItems(runId);
  const kinds: Record<string, { total: number; visao: number; semLeitura: number }> = {};
  for (const item of items) {
    const entry = (kinds[item.kind] ??= { total: 0, visao: 0, semLeitura: 0 });
    entry.total++;
    if (item.needsMath) {
      entry.visao++;
      if (item.mathResult === null || item.mathResult.latex.trim() === "") entry.semLeitura++;
    }
  }
  const figures = items.filter((item) => item.kind === "FIGURE");
  const cropped = figures.filter((item) => item.metadata["figureAsset"] !== undefined).length;
  return { kinds, figuras: figures.length, figurasRecortadas: cropped };
}

// ─── Execução ───────────────────────────────────────────────────────────────

const PART = option("parte") ?? "ambas";
const report: Record<string, unknown> = {};
const chaves = LIVRO === "all" ? Object.keys(LIVROS) : [LIVRO];
for (const key of chaves) {
  const livro = LIVROS[key];
  if (!livro) throw new Error(`Livro desconhecido: ${key}`);
  const entry: Record<string, unknown> = {};
  report[key] = entry;
  const t0 = Date.now();
  const publicationId = await prepare(key, livro);
  if (livro.ocr !== null && STAGE !== "aprovar") await ensureOcr(publicationId, livro.ocr);
  if (STAGE === "ocr") continue;
  entry["publicationId"] = publicationId;
  
  // O corpo antes das respostas: as respostas gravam na questão que já está aprovada.
  const parts: { name: string; profile: string; range: readonly [number, number] | null }[] = [];
  if (PART === "corpo" || PART === "ambas") parts.push({ name: "corpo", profile: livro.profile, range: null });
  if ((PART === "respostas" || PART === "ambas") && livro.answersProfile !== null) parts.push({ name: "respostas", profile: livro.answersProfile, range: livro.answersPages });
  for (const part of parts) {
    const label = `${livro.label} (${part.name})`;
    const sub: Record<string, unknown> = {};
    entry[part.name] = sub;
    if (STAGE !== "aprovar") {
      const runId = await capture(publicationId, label, part.profile, part.range);
      sub["runId"] = runId;
      sub["captureStats"] = { ...stats };
      sub["contagem"] = await contagem(runId);
      log(`${label}: contagem`, JSON.stringify(sub["contagem"]));
      if (STAGE === "capturar") continue;
      sub["approval"] = await approve(runId, label);
    } else {
      const run = (await new PrismaScanStore().listRuns(publicationId)).find((candidate) => candidate.profileId === part.profile && candidate.state === "READY_FOR_REVIEW");
      if (!run) throw new Error(`${label}: não há varredura para aprovar`);
      sub["approval"] = await approve(run.id, label);
    }
  }
  entry["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
