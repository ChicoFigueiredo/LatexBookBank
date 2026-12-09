/**
 * Captura e aprova a Física de Feynman, em português: as *Lições* (vols. I a III, teoria, `book-feynman-licoes-v1`) e o vol. IV, o
 * *Dicas de Física* (exercícios do capítulo 5 em `book-feynman-dicas-v1` e as respostas do fim do livro em
 * `book-feynman-dicas-respostas-v1`).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-fis-feynman.ts --livro feynman1|feynman2|feynman3|feynman4|all \
 *     [--etapa capturar|aprovar|tudo] [--sem-visao] [--ia | --contar] [--aplicar] [--cache <pasta>] [--saida <json>] \
 *     [--paginas A-B] [--teto <US$>]
 *
 * As publicações já estão importadas na biblioteca de Física (ids do acervo real, os mesmos da cópia): este script NÃO importa nada.
 *
 * A visão (nuvem, compatível com OpenAI: AI_BASE_URL, AI_MODEL, AI_VISION_MODEL) só é chamada com `--ia`, e cada leitura fica no
 * cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e do prompt. Sem `--ia`, o script só lê o cache e PARA na primeira
 * leitura que faltar. `--teto` para a passada (FREIO) quando o custo registrado em AI_COST_LOG passa do valor.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e
 * depois de um backup, lendo só o cache (sem IA) — quem roda é o supervisor:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-fis-feynman.ts --livro all --etapa tudo --aplicar \
 *     --cache /mnt/bak/LatexBookBank/ensaios/fis-feynman-cache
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

interface Livro {
  /** A publicação, no real e na cópia (a mesma). */
  readonly publicationId: string;
  readonly profile: string;
  readonly label: string;
  /** As respostas do fim do livro: outro perfil sobre as páginas indicadas, aprovado depois do texto. */
  readonly answers?: { readonly profile: string; readonly pages: readonly [number, number] };
  /** As páginas do texto (o resto do PDF é índice ou resposta). */
  readonly pages?: readonly [number, number];
}

const LIVROS: Readonly<Record<string, Livro>> = {
  feynman1: { publicationId: "7f9fed0b-8626-4d47-8ff2-414a928ec433", profile: "book-feynman-licoes-v1", label: "Feynman, Lições de Física, vol. I" },
  feynman2: { publicationId: "a5074a19-fa3b-4dd9-aedc-124a2bc9a8ff", profile: "book-feynman-licoes-v1", label: "Feynman, Lições de Física, vol. II" },
  feynman3: { publicationId: "30bd5702-2b6e-4c00-9d4a-09d0787b992f", profile: "book-feynman-licoes-v1", label: "Feynman, Lições de Física, vol. III" },
  feynman4: {
    publicationId: "b5129c2e-d036-4bab-a70f-0744df3fe784",
    profile: "book-feynman-dicas-v1",
    label: "Feynman, Dicas de Física (vol. IV)",
    pages: [1, 164],
    answers: { profile: "book-feynman-dicas-respostas-v1", pages: [165, 171] },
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
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/fis-feynman-cache";
/** `--teto`: o custo (US$) registrado em AI_COST_LOG a partir do qual a passada para. */
const CEILING = option("teto") === undefined ? Number.POSITIVE_INFINITY : Number(option("teto"));
const OUT = option("saida");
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

/** O conserto determinístico do que a visão leu (tabular com mais células que colunas, `\\left` sem `\\right`, `&` solto): o cache guarda a leitura crua. */
const repaired = <T extends { readonly latex: string }>(result: T, prompt?: string): T => ({ ...result, latex: feynmanClean(repairLatex(result.latex), prompt) });

/**
 * O que a visão devolve que o LaTeX não compila, sem tocar no cache (a leitura crua fica nele):
 * - a equação em destaque vem às vezes entre `$ $`, entre `\$ \$` (cifrão escapado) ou com `$` em cada célula do `aligned`: vira `\[ … \]` limpo;
 * - o parágrafo que traz `\$` em par (o cifrão escapado no lugar do `$` da conta) volta a ser `$`.
 */
function feynmanClean(latex: string, prompt: string | undefined): string {
  const text = latex.trim();
  if (text === "") return latex;
  // O que o pacote do livro não tem: `\mathscr` vira `\mathcal`; o travessão no índice ("C_–") é o sinal de menos.
  const fonts = (value: string): string => value.replace(/\\mathscr\b/g, "\\mathcal").replace(/([_^])\s*[–−]/g, "$1-");
  const environment = /^\s*\\begin\{(?:aligned|cases|array|align|gathered|matrix|pmatrix|bmatrix|split)\*?\}/.test(text);
  if (prompt?.includes("ONE displayed equation") || environment) {
    const body = text.replace(/\\\$/g, "").replace(/\$/g, "").replace(/^\\\[/, "").replace(/\\\]\s*$/, "").trim();
    return body === "" ? "" : fonts(`\\[ ${body} \\]`);
  }
  const escaped = text.match(/\\\$/g)?.length ?? 0;
  return fonts(escaped >= 2 && escaped % 2 === 0 ? text.replace(/\\\$/g, "$") : latex);
}

/** O custo já registrado pelo provedor nesta fila (uma linha por chamada, com `cost`). */
function spent(): number {
  const file = process.env["AI_COST_LOG"];
  if (!file || !existsSync(file)) return 0;
  let total = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      total += Number((JSON.parse(line) as { cost?: number }).cost ?? 0);
    } catch {
      // linha cortada
    }
  }
  return total;
}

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
      if (stats.calls % 25 === 0 && spent() >= CEILING) throw new Error(`FREIO: o teto de US$ ${CEILING} foi atingido (gasto US$ ${spent().toFixed(4)})`);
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

async function prepare(livro: Livro): Promise<string> {
  const row = await prisma.publication.findUnique({ where: { id: livro.publicationId }, select: { sourcePdfAssetId: true } });
  if (!row) throw new Error(`A publicação ${livro.publicationId} não existe neste banco.`);
  if (row.sourcePdfAssetId === null) throw new Error(`A publicação ${livro.publicationId} não tem PDF fonte neste banco.`);
  return livro.publicationId;
}

// ─── 2. Capturar ────────────────────────────────────────────────────────────

/** O intervalo de páginas da passada: o `--paginas` manda; sem ele, o do livro (o texto, sem as respostas) ou o PDF inteiro. */
function pagesOf(fallback?: readonly [number, number]): readonly [number, number] | null {
  return PAGES && PAGES.length === 2 ? [PAGES[0]!, PAGES[1]!] : (fallback ?? null);
}

async function capture(publicationId: string, label: string, profile: string, range?: readonly [number, number]): Promise<string> {
  const pages = range !== undefined && PAGES === undefined ? range : pagesOf();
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
  const withSolution = questions.filter((item) => /^\s*(?:solu[çc][ãa]o|resolu[çc][ãa]o)\s*:?\s*$/im.test(item.text)).length;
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
  const runId = await capture(publicationId, livro.label, livro.profile, livro.pages);
  entry["runId"] = runId;
  entry["captureStats"] = { ...stats };
  entry["contagem"] = await contagem(runId);
  log(`${livro.label}: contagem`, JSON.stringify(entry["contagem"]));
  if (STAGE === "capturar") continue;
  entry["approval"] = await approve(runId, livro.label);
  if (livro.answers && PAGES === undefined) {
    const answersRun = await capture(publicationId, `${livro.label} (respostas)`, livro.answers.profile, livro.answers.pages);
    entry["answersRunId"] = answersRun;
    entry["answersContagem"] = await contagem(answersRun);
    entry["answersApproval"] = await approve(answersRun, `${livro.label} (respostas)`);
  }
  entry["seconds"] = Math.round((Date.now() - t0) / 1000);
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
