/**
 * Captura o *Solucionario do Cálculo de Larson* (perfil `book-larson-solucionario-v1`) e liga as
 * resoluções às questões dos Tomos I e II (ADR 0013), pela chave "capítulo.seção + número do exercício".
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-larson-solucionario.ts \
 *     --sol <pubId> [--tomo1 <pubId> --tomo2 <pubId>] [--paginas 3-49] [--ia] [--sem-visao] [--aplicar] \
 *     [--varredura <runId>[,<runId>…]] [--so varrer|aprovar] [--cache <pasta>] [--saida <json>]
 *
 * Passos:
 *   1. varrer: uma varredura do Solucionario (as páginas de `--paginas`, ou o livro inteiro). A visão lê o
 *      recorte de cada resolução que a camada de texto não leu (quase todas: a `Symbol` do PDF perde o "=" e o
 *      "−"). Cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem. Sem `--ia`, o script só
 *      lê o cache e PARA na primeira leitura que faltar; só `--ia` chama o modelo. `--sem-visao` varre sem ler
 *      nada (mede o que a camada de texto dá).
 *   2. aprovar: o Solucionario resolve DOIS livros, e a publicação guarda um só (`resolvesPublicationId`).
 *      O script aprova duas vezes — ligado ao Tomo I e depois ao Tomo II. O que uma passada não casa (as seções
 *      10 a 15 não existem no Tomo I) fica pendente, e a outra pega. O capítulo 16 do Solucionario não existe
 *      em nenhum dos Tomos: fica de fora, com o motivo, no relatório.
 *
 * Sem `--aplicar` o script recusa um banco que não tenha "copia" no nome: é o ensaio.
 *
 * No banco real (com o app parado e depois de um backup do banco), lendo só o cache, sem IA:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-larson-solucionario.ts \
 *     --sol <pubId> --tomo1 <pubId> --tomo2 <pubId> --aplicar --cache <pasta do cache>
 *
 * Toda chamada à IA local (`--ia`) passa por `/mnt/bak/LatexBookBank/ferramentas-sessao/gpu-turno.sh`.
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
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

const PROFILE = "book-larson-solucionario-v1";

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const SOL = option("sol");
const TOMO1 = option("tomo1");
const TOMO2 = option("tomo2");
const RANGE = option("paginas");
const ALLOW_AI = flag("ia");
const NO_VISION = flag("sem-visao");
const APPLY = flag("aplicar");
const KNOWN_RUN = option("varredura");
const ONLY = option("so");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/larson-solucionario-cache";
const OUT = option("saida");

if (!SOL) throw new Error("uso: --sol <id da publicação do Solucionario> [--tomo1 <id> --tomo2 <id>] …");
const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
mkdirSync(CACHE_DIR, { recursive: true });

// Sob o Bun, cada `$transaction` do Prisma com libSQL deixa um descritor aberto até o coletor de lixo passar
// (o adaptador não fecha a conexão da transação, e o Bun não a finaliza a tempo): 1 por página na extração,
// 2.000 numa varredura do livro. Coletar de tempos em tempos mantém o número perto de 100.
const bunRuntime = (globalThis as unknown as { Bun?: { gc(sync: boolean): void } }).Bun;
if (bunRuntime) setInterval(() => bunRuntime.gc(true), 15_000).unref();

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ─── Temperatura e cache da visão ───────────────────────────────────────────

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

/** Acima de 85 °C (CPU ou placa), espera as duas voltarem a 75 °C (ADR 0016). */
async function waitCool(): Promise<void> {
  if (process.env["THERMAL_PAUSE"] === "off") return; // na nuvem não há placa local a proteger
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
      if (!ALLOW_AI || inner === null) {
        throw new Error(`leitura fora do cache (${key.slice(0, 12)}) e a IA não foi liberada (--ia): nada foi aprovado`);
      }
      if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch (error) {
        // Falha da IA não vira "sem leitura" em silêncio: tenta uma vez mais, e depois deixa o erro subir.
        await sleep(5000);
        if (process.env["AI_NO_THERMAL"] !== "1") await waitCool();
        try {
          result = await inner.recognize(request);
        } catch (second) {
          appendFileSync(path.join(CACHE_DIR, "erros.jsonl"), `${JSON.stringify({ key: key.slice(0, 12), at: new Date().toISOString(), message: String(second instanceof Error ? second.message : second).slice(0, 300) })}\n`);
          throw new MathRecognitionError(second instanceof Error ? second.message : String(second), inner.id, second);
        }
      }
      const ms = Date.now() - started;
      stats.calls++;
      stats.ms += ms;
      writeFileSync(file, JSON.stringify({ key, mode: request.mode, prompt: request.prompt ?? null, bytes: request.image.length, at: new Date().toISOString(), ms, result }));
      appendFileSync(callLog, `${JSON.stringify({ key, ms, at: new Date().toISOString() })}\n`);
      await sleep(Number(process.env["AI_AFTER_CALL_MS"] ?? 2000));
      return result;
    },
  };
}

// ─── A varredura ────────────────────────────────────────────────────────────

const aiModel = process.env["AI_VISION_MODEL"] ?? "gemma3:12b";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const recognizer = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));
const store = new PrismaScanStore();

async function varrer(): Promise<string> {
  const storage = storageProvider();
  const figures = createFigurePass({
    assets: new PrismaFigureAssets(storage),
    cropper: ({ bytes, pdf }) => new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) }),
  });
  const [from, to] = RANGE ? RANGE.split("-").map(Number) : [1, undefined];
  const { run } = await startScan(
    {
      store,
      sources: new PrismaScanSources(),
      runner: { ensure: () => undefined, isRunning: () => false },
      sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    },
    {
      publicationId: SOL!,
      profileId: PROFILE,
      pageFrom: from ?? 1,
      ...(to !== undefined ? { pageTo: to } : {}),
      recognizeMath: NO_VISION ? "never" : "auto",
      forceNew: true,
    },
  );
  const started = Date.now();
  await runScan(
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel) },
    run.id,
  );
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.calls} da IA)`);
  return run.id;
}

// ─── A aprovação, uma vez por Tomo ──────────────────────────────────────────

async function aprovar(runIds: string[]): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {};
  const tomos = [TOMO1, TOMO2].filter((id): id is string => id !== undefined);
  if (tomos.length === 0) throw new Error("aprovar pede --tomo1 e/ou --tomo2 (os livros que o Solucionario resolve)");

  for (const runId of runIds) {
    const open = (await store.listItems(runId)).filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
    // O item que precisa da visão e não tem leitura (a nuvem falhou nele) NÃO entra: o texto da camada é só `\fbox{?}`.
    const unread = open.filter((item) => item.needsMath && item.mathResult === null && item.reviewedLatex === null && item.reviewedText === null);
    for (let start = 0; start < unread.length; start += 1000) {
      await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, { type: "reject", itemIds: unread.slice(start, start + 1000).map((item) => item.id) });
    }
    if (unread.length > 0) {
      log(`execução ${runId.slice(0, 8)}: ${unread.length} itens sem leitura da visão ficam de fora (rejeitados); rode a leitura de novo para eles`);
      report["semLeitura"] = [...((report["semLeitura"] as string[] | undefined) ?? []), ...unread.map((item) => item.key)];
    }
    const skip = new Set(unread.map((item) => item.id));
    const pending = open.filter((item) => !skip.has(item.id));
    for (let start = 0; start < pending.length; start += 1000) {
      await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, {
        type: "accept",
        itemIds: pending.slice(start, start + 1000).map((item) => item.id),
      });
    }
    log(`execução ${runId.slice(0, 8)}: aceitos ${pending.length}`);
  }

  // Cada passada liga o Solucionario a um Tomo e aprova: o que a primeira não casa fica para a segunda.
  const passes: unknown[] = [];
  for (const tomo of tomos) {
    await prisma.publication.update({ where: { id: SOL! }, data: { resolvesPublicationId: tomo } });
    for (const runId of runIds) {
      const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
      const byReason: Record<string, number> = {};
      for (const skipped of approval.skipped) {
        const reason = skipped.reason.replace(/"[^"]*"/g, '"…"').replace(/\d+(\.\w+)?/g, "N");
        byReason[reason] = (byReason[reason] ?? 0) + 1;
      }
      const keys = new Map((await store.listItems(runId)).map((item) => [item.id, item.key]));
      log(`Tomo ${tomo.slice(0, 8)}, execução ${runId.slice(0, 8)}: ${JSON.stringify(approval.summary)}; de fora ${approval.skipped.length}; com problema ${approval.flagged.length}`);
      passes.push({
        tomo,
        execucao: runId,
        resumo: approval.summary,
        deFora: approval.skipped.length,
        motivos: Object.entries(byReason).sort((a, b) => b[1] - a[1]).slice(0, 40),
        deForaItens: approval.skipped.map((entry) => ({ chave: keys.get(entry.itemId) ?? entry.itemId, motivo: entry.reason })),
        comProblema: approval.flagged.map((entry) => entry.reason).slice(0, 200),
      });
    }
  }
  report["passadas"] = passes;
  return report;
}

// ─── Execução ───────────────────────────────────────────────────────────────

const full: Record<string, unknown> = {};
const runIds = KNOWN_RUN ? KNOWN_RUN.split(",") : ONLY === "aprovar" ? [] : [await varrer()];
if (runIds.length === 0) throw new Error("--so aprovar pede --varredura <runId>[,<runId>…]");
full["varredura"] = runIds;
if (ONLY === undefined || ONLY === "aprovar") Object.assign(full, await aprovar(runIds));
full["ia"] = { ...stats, segundosDeIa: Math.round(stats.ms / 1000) };
log("fim", JSON.stringify(full["ia"]));
if (OUT) writeFileSync(OUT, JSON.stringify(full, null, 1));
process.exit(0);
