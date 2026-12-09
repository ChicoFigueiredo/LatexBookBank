/**
 * Captura e aprova os dois livros da biblioteca Álgebra Linear que têm texto nativo: o *Schaum* de Lipschutz e Lipson
 * (4ª ed., em português, perfil `book-schaum-alglin-v1`) e os *Fundamentos de Álgebra Lineal* de Larson (7ª ed., em
 * espanhol, perfis `book-larson-alglin-v1` e `book-larson-alglin-respuestas-v1`).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-alglin-schaum-larson.ts --livro schaum|larson|all \
 *     [--etapa capturar|aprovar|tudo] [--sem-visao] [--ia | --contar] [--aplicar] [--cache <pasta>] [--saida <json>] [--paginas A-B] [--parte livro|respostas]
 *
 * As publicações já estão importadas na biblioteca Álgebra Linear (d4ba993f…): este script NÃO importa nada, e usa os ids do
 * acervo real — por isso a cópia e o real casam. O *Larson* tem duas varreduras na mesma publicação (o livro e as respostas
 * dos ímpares do fim), nesta ordem; o *Schaum* tem uma só (as respostas de cada capítulo ficam no próprio perfil).
 *
 * `--sem-visao` captura com `recognizeMath: "never"` (o ensaio de contagem: o que iria à visão fica `needsMath`). A visão
 * (nuvem ou IA local, compatível com OpenAI: AI_BASE_URL, AI_MODEL, AI_VISION_MODEL) só é chamada com `--ia`, e cada leitura
 * fica no cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e do prompt. Sem `--ia`, o script só lê o cache e PARA
 * na primeira leitura que faltar. Erro 402, "limit" ou FREIO para a passada inteira.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e
 * depois de um backup, lendo só o cache (sem IA) — quem roda é o supervisor:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-alglin-schaum-larson.ts --livro all --etapa tudo --aplicar \
 *     --cache /mnt/bak/LatexBookBank/ensaios/alglin-schaum-larson-cache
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
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { repairLatex } from "@modules/scan/domain/latex-repair";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── Os dois livros ─────────────────────────────────────────────────────────

interface Parte {
  readonly key: "livro" | "respostas";
  readonly profile: string;
  /** As páginas do PDF desta varredura (`null`: o livro inteiro). */
  readonly pages: readonly [number, number] | null;
}

interface Livro {
  /** A publicação, no real e na cópia (a mesma). */
  readonly publicationId: string;
  readonly label: string;
  readonly partes: readonly Parte[];
}

/** As páginas das respostas dos ímpares no PDF do Larson (ver o perfil). */
const LARSON_ANSWERS_FROM = 408;
const LARSON_ANSWERS_TO = 439;

const LIVROS: Readonly<Record<string, Livro>> = {
  schaum: {
    publicationId: "5317a6e9-0794-46ec-a73b-eba88a6a1c34",
    label: "Lipschutz e Lipson, Álgebra Linear (Schaum)",
    partes: [{ key: "livro", profile: "book-schaum-alglin-v1", pages: null }],
  },
  larson: {
    publicationId: "199b977a-9d74-4404-a225-f8c621fbcbc0",
    label: "Larson, Fundamentos de Álgebra Lineal",
    partes: [
      { key: "livro", profile: "book-larson-alglin-v1", pages: [1, LARSON_ANSWERS_FROM - 1] },
      { key: "respostas", profile: "book-larson-alglin-respuestas-v1", pages: [LARSON_ANSWERS_FROM, LARSON_ANSWERS_TO] },
    ],
  },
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
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/alglin-schaum-larson-cache";
const OUT = option("saida");
const PAGES = option("paginas")?.split("-").map(Number);
const PARTE = option("parte");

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

/** O conserto determinístico do que a visão leu (tabular com mais células que colunas, `\\left` sem `\\right`, `&` solto): o cache guarda a leitura crua. */
/** A visão que recusa ("A imagem fornecida não contém …") não é leitura: vira leitura vazia, e o item fica com o texto da camada. */
const REFUSAL = /imagem fornecida|imagen proporcionada|fragmentos ileg|recorte apresenta apenas|imagem (?:est[áa] )?(?:excessivamente )?(?:borrada|cortada)|n[ãa]o (?:é|e) poss[íi]vel (?:ler|transcrever)/i;
const repaired = <T extends { readonly latex: string }>(result: T, prompt: string | undefined): T => {
  if (REFUSAL.test(result.latex)) return { ...result, latex: "" };
  let latex = repairLatex(result.latex);
  // O número impresso do Schaum ("1.29 Suponha…") sai: a aprovação só tira o número seguido de "." ou ")". O do Larson ("5.") fica: a trava do livro digital exige o número na frente.
  const number = /(?:n[úu]mero|problema) (\d{1,2}\.\d{1,3})\b/.exec(prompt ?? "")?.[1];
  if (number !== undefined) {
    const own = new RegExp(`^\\s*(?:\\\\textbf\\{\\s*)?${number.replace(".", "\\.")}\\s*[.)]?\\s*\\}?\\s+(?=\\S)`);
    latex = latex.replace(own, "");
  }
  return { ...result, latex };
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

const aiModel = process.env["AI_VISION_MODEL"] ?? "gemma3:12b";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const recognizer = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));

// ─── 1. Preparar: a publicação tem de existir e ter o PDF fonte ─────────────

async function prepare(livro: Livro): Promise<string> {
  const row = await prisma.publication.findUnique({ where: { id: livro.publicationId }, select: { sourcePdfAssetId: true } });
  if (!row) throw new Error(`A publicação ${livro.publicationId} não existe neste banco.`);
  if (row.sourcePdfAssetId === null) throw new Error(`A publicação ${livro.publicationId} não tem PDF fonte neste banco.`);
  return livro.publicationId;
}

// ─── 2. Capturar ────────────────────────────────────────────────────────────

function pagesOf(parte: Parte): readonly [number, number] | null {
  if (PAGES && PAGES.length === 2) return [PAGES[0]!, PAGES[1]!];
  return parte.pages;
}

async function capture(publicationId: string, label: string, parte: Parte): Promise<string> {
  const profile = parte.profile;
  const pages = pagesOf(parte);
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
      ...(pages ? { pageFrom: pages[0], pageTo: pages[1] } : {}),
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

// ─── Contagem (o ensaio sem visão) ──────────────────────────────────────────

async function contagem(runId: string): Promise<Record<string, unknown>> {
  const items = await new PrismaScanStore().listItems(runId);
  const kinds: Record<string, { total: number; visao: number }> = {};
  for (const item of items) {
    const entry = (kinds[item.kind] ??= { total: 0, visao: 0 });
    entry.total++;
    if (item.needsMath) entry.visao++;
  }
  const questions = items.filter((item) => item.kind === "QUESTION");
  const withSolution = questions.filter((item) => item.metadata["solved"] === 1).length;
  const tables = items.filter((item) => item.kind === "FIGURE" && Array.isArray(item.metadata["tableRows"])).length;
  return { kinds, questoesComResolucao: withSolution, tabelas: tables, figurasSemTabela: (kinds["FIGURE"]?.total ?? 0) - tables };
}

// ─── Execução ───────────────────────────────────────────────────────────────

const report: Record<string, unknown> = {};
const chaves = LIVRO === "all" ? Object.keys(LIVROS) : [LIVRO];
for (const key of chaves) {
  const livro = LIVROS[key];
  if (!livro) throw new Error(`Livro desconhecido: ${key}`);
  const entry: Record<string, unknown> = {};
  report[key] = entry;
  const t0 = Date.now();
  const publicationId = await prepare(livro);
  entry["publicationId"] = publicationId;
  if (STAGE === "preparar") continue;
  for (const parte of livro.partes) {
    if (PARTE !== undefined && PARTE !== parte.key) continue;
    const tag = `${livro.label} (${parte.key})`;
    const runId = await capture(publicationId, tag, parte);
    const done: Record<string, unknown> = { runId, captureStats: { ...stats } };
    entry[parte.key] = done;
    done["contagem"] = await contagem(runId);
    log(`${tag}: contagem`, JSON.stringify(done["contagem"]));
    if (STAGE === "capturar") continue;
    done["approval"] = await approve(runId, tag);
  }
  entry["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
