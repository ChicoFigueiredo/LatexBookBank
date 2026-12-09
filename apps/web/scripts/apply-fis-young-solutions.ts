/**
 * Captura o *Student Solutions Manual* de Young e Freedman (perfil `book-young-solutions-v1`, Calibre 1919) e
 * liga as resoluções às questões de *University Physics with Modern Physics* (Calibre 1918; ADR 0013), pela
 * chave "capítulo.número" impressa nos dois livros (2.15 = capítulo 2, número 15; `RESOLUTION:2:15`).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-fis-young-solutions.ts \
 *     --sol <pubId do manual> [--livro <pubId do livro de Young>] [--paginas 2-120] [--ia] [--sem-visao] [--aplicar] \
 *     [--varredura <runId>[,<runId>…]] [--so varrer|aprovar] [--cache <pasta>] [--saida <json>] [--forcar]
 *
 * Passos:
 *   1. varrer: uma varredura do manual (as páginas de `--paginas`, ou o livro inteiro: 3.788 resoluções nos
 *      capítulos 1 a 44). A camada de texto perde o ponto decimal e os símbolos, então a visão lê o recorte de
 *      TODAS as resoluções (uma chamada por página que a resolução ocupa, com o prompt `young-solutions-resolucao`). Cada
 *      leitura fica no cache (`--cache`), chaveada pelo conteúdo da imagem. Sem `--ia`, o script só lê o cache e
 *      PARA na primeira leitura que faltar; só `--ia` chama o modelo. `--sem-visao` varre sem ler nada.
 *   2. aprovar: liga o manual ao livro (`resolvesPublicationId` = `--livro`) e aprova. Antes, confere as chaves:
 *      quantas resoluções têm questão de mesmo capítulo (grupo) e número no livro (o relatório traz as que não
 *      têm). Com menos de metade casando o script PARA (`--forcar` aprova assim mesmo): é o sinal de que o livro
 *      rotulou as questões de outro jeito.
 *
 * Sem `--aplicar` o script recusa um banco que não tenha "copia" no nome: é o ensaio.
 *
 * No banco real (com o app parado e depois de um backup do banco), lendo só o cache, sem IA:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-fis-young-solutions.ts \
 *     --sol <pubId do manual> --livro <pubId do livro> --aplicar --cache /mnt/bak/LatexBookBank/ensaios/fis-young-solutions-cache
 *
 * As figuras das resoluções vão num segundo script, `apply-fis-young-solutions-figuras.ts`.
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
import { readResolvedBook } from "@modules/scan/infrastructure/prisma-resolution-approval";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

const PROFILE = "book-young-solutions-v1";

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const SOL = option("sol");
const BOOK = option("livro");
const FORCE = flag("forcar");
const RANGE = option("paginas");
const ALLOW_AI = flag("ia");
const NO_VISION = flag("sem-visao");
const APPLY = flag("aplicar");
const KNOWN_RUN = option("varredura");
const ONLY = option("so");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/fis-young-solutions-cache";
const OUT = option("saida");

if (!SOL) throw new Error("uso: --sol <id da publicação do manual> [--livro <id do livro de Young>] …");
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
    { store, storage, opener: new PdfjsDocumentReader(), sourceKey: storageKeyOfAsset, figures, math: createMathPass(recognizer, aiModel, {
        concurrency: Math.min(Math.max(Number(process.env["AI_CONCURRENCY"] ?? 1) || 1, 1), 64),
        saveBatch: Math.max(Number(process.env["AI_SAVE_BATCH"] ?? 1) || 1, 1),
      }) },
    run.id,
  );
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.calls} da IA)`);
  return run.id;
}

// ─── A conferência das chaves e a aprovação ─────────────────────────────────

/** O número de um rótulo: "15", "2.15" e "2.15." dão 15 (o capítulo é o grupo). */
const numberOfLabel = (label: string | null | undefined): string | null => {
  const text = label?.trim() ?? "";
  const digits = /^\d{1,3}\.(\d{1,4})\.?$/.exec(text)?.[1] ?? /\d+/.exec(text)?.[0];
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};
const groupOfLabel = (label: string | null | undefined): string | null => {
  const digits = /\d+/.exec(label ?? "")?.[0];
  return digits === undefined ? null : String(Number.parseInt(digits, 10));
};

/**
 * Quantas resoluções da varredura têm questão de mesmo capítulo e número no livro (só leitura), como a aprovação
 * as procura (`resolution-approval-plan.ts`). O relatório diz as chaves sem questão e as questões sem resolução.
 */
async function conferirChaves(runIds: readonly string[]): Promise<Record<string, unknown>> {
  const book = await readResolvedBook(BOOK!);
  if (book === null) throw new Error(`o livro ${BOOK} não existe neste banco`);
  const questions = new Set<string>();
  let semGrupo = 0;
  for (const question of book.questions) {
    const group = groupOfLabel(question.group);
    const number = numberOfLabel(question.label);
    if (group === null || number === null) {
      semGrupo++;
      continue;
    }
    questions.add(`${group}:${number}`);
  }
  const items = (await Promise.all(runIds.map((runId) => store.listItems(runId)))).flat().filter((item) => item.kind === "RESOLUTION" && item.reviewState !== "REJECTED");
  const keyOf = (item: (typeof items)[number]) => `${groupOfLabel(String(item.metadata["resolutionGroup"] ?? ""))}:${numberOfLabel(item.number ?? item.originalLabel)}`;
  const resolutions = new Set(items.map(keyOf));
  const noQuestion = items.filter((item) => !questions.has(keyOf(item))).map((item) => item.key);
  const noResolution = [...questions].filter((key) => !resolutions.has(key));
  const matched = items.length - noQuestion.length;
  const summary = {
    resolucoes: items.length,
    questoesDoLivro: questions.size,
    questoesSemGrupoOuNumero: semGrupo,
    casam: matched,
    resolucoesSemQuestao: noQuestion.length,
    questoesSemResolucao: noResolution.length,
    exemplosSemQuestao: noQuestion.slice(0, 40),
    exemplosSemResolucao: noResolution.slice(0, 40),
  };
  log(`chaves: ${matched} de ${items.length} resoluções casam com as ${questions.size} questões do livro (${semGrupo} questões sem grupo ou número)`);
  if (items.length > 0 && matched < items.length / 2 && !FORCE) {
    throw new Error(
      `só ${matched} de ${items.length} resoluções casam com uma questão do livro (grupo = capítulo, número dentro do capítulo): confira como o livro rotulou as questões; --forcar aprova assim mesmo`,
    );
  }
  return summary;
}

async function aprovar(runIds: string[]): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {};
  if (BOOK === undefined) throw new Error("aprovar pede --livro <id do livro de Young e Freedman> (o livro que o manual resolve)");
  report["chaves"] = await conferirChaves(runIds);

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

  // Liga o manual ao livro e aprova: a resolução cuja questão não existe fica de fora, com o motivo.
  const passes: unknown[] = [];
  await prisma.publication.update({ where: { id: SOL! }, data: { resolvesPublicationId: BOOK } });
  for (const runId of runIds) {
    const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
    const byReason: Record<string, number> = {};
    for (const skipped of approval.skipped) {
      const reason = skipped.reason.replace(/"[^"]*"/g, '"…"').replace(/\d+(\.\w+)?/g, "N");
      byReason[reason] = (byReason[reason] ?? 0) + 1;
    }
    const keys = new Map((await store.listItems(runId)).map((item) => [item.id, item.key]));
    log(`livro ${BOOK.slice(0, 8)}, execução ${runId.slice(0, 8)}: ${JSON.stringify(approval.summary)}; de fora ${approval.skipped.length}; com problema ${approval.flagged.length}`);
    passes.push({
      livro: BOOK,
      execucao: runId,
      resumo: approval.summary,
      deFora: approval.skipped.length,
      motivos: Object.entries(byReason).sort((a, b) => b[1] - a[1]).slice(0, 40),
      deForaItens: approval.skipped.map((entry) => ({ chave: keys.get(entry.itemId) ?? entry.itemId, motivo: entry.reason })),
      comProblema: approval.flagged.map((entry) => entry.reason).slice(0, 200),
    });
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
