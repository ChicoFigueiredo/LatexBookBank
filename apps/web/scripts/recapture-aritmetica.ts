import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { storage, visionRecognizer } from "../src/infrastructure/composition.ts";
import { applyRecapture, planRecapture, type GroupToApply } from "../src/modules/scan/application/recapture-apply.ts";
import { readGroup, type GroupToRead } from "../src/modules/scan/application/recapture-boxes.ts";
import { thermallyGated } from "../src/modules/scan/application/math-recognition.ts";
import type { PassThermal } from "../src/modules/scan/application/run-scan.ts";
import { groupBoxes } from "../src/modules/scan/domain/recapture/box-chain.ts";
import { isCandidate, holesOf } from "../src/modules/scan/domain/recapture/recapture-plan.ts";
import { CanvasTileImages } from "../src/modules/scan/infrastructure/canvas-tile-images.ts";
import { FileRecaptureCache } from "../src/modules/scan/infrastructure/file-recapture-cache.ts";
import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";
import { loadSheets, readGroups, RecaptureApprovalWriter } from "../src/modules/scan/infrastructure/prisma-recapture.ts";
import { PrismaScanSources, PrismaScanStore } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { asStorageKey } from "../src/shared/ports/index.ts";

/**
 * Recaptura aditiva da *Aritmética* de Baldor: cria só os exercícios que a captura perdeu.
 *
 *     # 1. o plano (sem IA): quais grupos, quantas caixas e pedaços, quantas chamadas
 *     bun --conditions=react-server run scripts/recapture-aritmetica.ts plan
 *     # 2. a leitura pela visão (UMA vez; grava o cache, um JSON por grupo; espera a máquina esfriar)
 *     bun --conditions=react-server run scripts/recapture-aritmetica.ts read [--only 145,114]
 *     # 2b. medir o vermelho de cada pedaço lido (a resposta impressa é vermelha; sem IA, só o PDF; roda uma vez)
 *     bun --conditions=react-server run scripts/recapture-aritmetica.ts annotate
 *     # 3. aplicar o que o cache leu: relatório sem gravar (dry-run) ou gravando (CONFIRM=yes), sem chamar a IA
 *     bun --conditions=react-server run scripts/recapture-aritmetica.ts apply
 *     CONFIRM=yes bun --conditions=react-server run scripts/recapture-aritmetica.ts apply
 *
 * Variáveis: DATABASE_URL (obrigatória), STORAGE_ROOT (onde está o PDF), AI_BASE_URL e AI_VISION_MODEL (só no `read`),
 * RECAPTURE_CACHE (padrão /mnt/bak/LatexBookBank/ensaios/recaptura-aritmetica-cache), RECAPTURE_PUBLICATION,
 * RECAPTURE_BOOK_RUN (a varredura aprovada da Aritmética, que guarda as páginas) e RECAPTURE_SOLUTIONS_RUN (a do Solucionario).
 *
 * `apply` não chama a IA: lê o cache e cria as questões que faltam, numa execução nova do livro, pela aprovação de
 * sempre. Rode-o com o dev server parado e com backup do banco. Rodar de novo não cria nada.
 */

const PUBLICATION = process.env["RECAPTURE_PUBLICATION"] ?? "b9424175-e6a2-45f3-a31c-7f863f7ab0c2";
const BOOK_RUN = process.env["RECAPTURE_BOOK_RUN"] ?? "733c793b-1b74-465c-8daa-00edb10a32af";
const SOLUTIONS_RUN = process.env["RECAPTURE_SOLUTIONS_RUN"] ?? "f3696365-f00a-4d3a-b86f-2149b9e60f6a";
const CACHE_DIR = process.env["RECAPTURE_CACHE"] ?? "/mnt/bak/LatexBookBank/ensaios/recaptura-aritmetica-cache";
const cache = new FileRecaptureCache(CACHE_DIR);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---- a temperatura: espera a máquina esfriar antes de cada chamada, e descansa depois ----

const PAUSE_ABOVE_C = 85;
const RESUME_AT_C = 75;
const REST_MS = 3000;

function cpuTemperature(): number | null {
  try {
    for (let i = 0; i < 12; i++) {
      const dir = `/sys/class/hwmon/hwmon${i}`;
      if (readFileSync(`${dir}/name`, "utf8").trim() === "k10temp") return Number(readFileSync(`${dir}/temp1_input`, "utf8")) / 1000;
    }
  } catch {
    /* sem sensor: não pausa */
  }
  return null;
}

function gpuTemperature(): number | null {
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=temperature.gpu", "--format=csv,noheader"], { encoding: "utf8", timeout: 10_000 });
    const value = Number(out.trim().split("\n")[0]);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

let waitedMs = 0;
const thermal: PassThermal = {
  async wait() {
    const hot = (): boolean => [cpuTemperature(), gpuTemperature()].some((t) => t !== null && t > PAUSE_ABOVE_C);
    if (!hot()) return "clear";
    const started = Date.now();
    console.log(`  [temperatura] CPU ${cpuTemperature()} °C / GPU ${gpuTemperature()} °C: pausa até voltar a ${RESUME_AT_C} °C`);
    for (;;) {
      await sleep(10_000);
      if ([cpuTemperature(), gpuTemperature()].every((t) => t === null || t <= RESUME_AT_C)) break;
    }
    waitedMs += Date.now() - started;
    return "clear";
  },
  rest: () => sleep(REST_MS),
};

// ---- o que cada comando precisa ----

async function openPdf() {
  const source = await new PrismaScanSources().sourceFor(PUBLICATION);
  if (!source) throw new Error("a publicação não tem PDF fonte");
  const { content } = await storage().get(asStorageKey(source.storageKey));
  return new PdfjsDocumentReader().open(content);
}

async function candidates(only: ReadonlySet<string> | null) {
  const sheets = await loadSheets(BOOK_RUN);
  const groups = await readGroups(PUBLICATION, BOOK_RUN, SOLUTIONS_RUN);
  const out: { readonly group: GroupToRead; readonly holes: number[]; readonly existing: number }[] = [];
  for (const entry of groups) {
    if (only && !only.has(entry.input.label)) continue;
    const boxes = groupBoxes(entry.anchors, sheets);
    if (boxes.length === 0) continue;
    if (!only && !isCandidate(entry.input, boxes.some((box) => box.origin === "continuation"))) continue;
    out.push({
      group: { publicationId: PUBLICATION, label: entry.input.label, groupNodeId: entry.input.groupNodeId, boxes },
      holes: holesOf(entry.input),
      existing: entry.input.existing.length,
    });
  }
  return out;
}

const onlyArg = (): ReadonlySet<string> | null => {
  const at = process.argv.indexOf("--only");
  return at < 0 ? null : new Set((process.argv[at + 1] ?? "").split(",").filter(Boolean));
};

async function commandRead(planOnly: boolean): Promise<void> {
  const list = await candidates(onlyArg());
  const vision = planOnly ? null : visionRecognizer();
  if (!planOnly && vision === null) throw new Error("sem modelo de visão: defina AI_BASE_URL e AI_VISION_MODEL");
  const pdf = await openPdf();
  const images = new CanvasTileImages();
  const started = Date.now();
  let calls = 0;
  let cached = 0;
  let tiles = 0;
  let incomplete = 0;
  try {
    for (const [index, entry] of list.entries()) {
      const before = (await cache.load(entry.group.label))?.reads.length ?? 0;
      const outcome = await readGroup(
        {
          pdf,
          // No `plan` nenhum pedaço é lido: só o plano das caixas, sem chamar a IA.
          recognizer: vision ? thermallyGated(vision.recognizer, thermal) : { id: "sem-ia", recognize: () => Promise.reject(new Error("sem IA")) },
          cache,
          images,
          model: vision?.model ?? "gemma3:12b",
          planOnly,
        },
        entry.group,
      );
      tiles += outcome.reading.boxes.reduce((sum, box) => sum + box.tiles.length, 0);
      calls += outcome.calls;
      cached += before;
      if (outcome.failures.length > 0) incomplete++;
      console.log(
        `[${index + 1}/${list.length}] exercício ${entry.group.label}: ${outcome.reading.boxes.length} caixa(s), ${outcome.reading.boxes.reduce((s, b) => s + b.tiles.length, 0)} pedaço(s), ${outcome.calls} chamada(s)` +
          (outcome.failures.length > 0 ? ` — FALHAS: ${outcome.failures.join(" | ")}` : ""),
      );
    }
  } finally {
    await pdf.close();
  }
  console.log(`\n${list.length} grupos, ${tiles} pedaços, ${calls} chamadas à IA (${cached} leituras já estavam no cache), ${incomplete} grupos incompletos.`);
  console.log(`Tempo: ${Math.round((Date.now() - started) / 1000)} s, dos quais ${Math.round(waitedMs / 1000)} s esperando a máquina esfriar.`);
}

/** Mede o vermelho de cada pedaço já lido (sem IA: só o PDF) e grava no cache; o que já foi medido não é refeito. */
async function commandAnnotate(): Promise<void> {
  const pdf = await openPdf();
  const images = new CanvasTileImages();
  let measured = 0;
  let groups = 0;
  try {
    for (const label of await cache.labels()) {
      const reading = await cache.load(label);
      if (!reading || reading.reads.every((read) => read.redPixels !== undefined)) continue;
      const reads = [];
      for (const read of reading.reads) {
        if (read.redPixels !== undefined) {
          reads.push(read);
          continue;
        }
        const png = await pdf.renderRegion(read.pageNumber, read.box, 80);
        reads.push({ ...read, redPixels: await images.redPixels(png) });
        measured++;
      }
      await cache.save({ ...reading, reads });
      groups++;
    }
  } finally {
    await pdf.close();
  }
  console.log(`${measured} pedaços medidos em ${groups} grupos.`);
}

async function commandApply(): Promise<void> {
  const confirmed = process.env["CONFIRM"] === "yes";
  const groups = await readGroups(PUBLICATION, BOOK_RUN, SOLUTIONS_RUN);
  const store = new PrismaScanStore();
  const sourceRun = await store.findRun(BOOK_RUN);
  if (!sourceRun) throw new Error(`execução ${BOOK_RUN} não encontrada`);

  const toApply: GroupToApply[] = [];
  let withoutCache = 0;
  for (const entry of groups) {
    const reading = await cache.load(entry.input.label);
    if (!reading) {
      withoutCache++;
      continue;
    }
    toApply.push({ input: entry.input, reading });
  }
  console.log(`${toApply.length} grupos com leitura no cache (${withoutCache} sem).`);

  const planned = planRecapture(toApply);
  const report = {
    groupsRead: toApply.length,
    perGroup: planned.map(({ label, plan, skipped }) => ({
      label,
      skipped,
      create: plan?.create.map((item) => item.number) ?? [],
      stillMissing: plan?.stillMissing ?? [],
      conflicts: plan?.read.conflicts ?? [],
      invented: plan?.read.invented ?? [],
      absorbed: plan?.absorbed.map((entry) => ({ number: entry.number, by: entry.by.label })) ?? [],
      collapsed:
        plan?.collapsed.map((entry) => ({
          nodeId: entry.existing.nodeId,
          number: entry.existing.number,
          hasResolution: entry.existing.hasResolution,
          hasAnswer: entry.existing.hasAnswer,
          current: entry.existing.statement,
          proposed: entry.proposed?.text ?? null,
        })) ?? [],
    })),
  };
  const total = report.perGroup.reduce((sum, group) => sum + group.create.length, 0);
  console.log(`Questões a criar: ${total} em ${report.perGroup.filter((g) => g.create.length > 0).length} grupos.`);
  writeFileSync(path.join(CACHE_DIR, confirmed ? `relatorio-aplicacao-${new Date().toISOString().replace(/[:.]/g, "-")}.json` : "relatorio-dry-run.json"), JSON.stringify(report, null, 1));

  if (!confirmed) {
    console.log("Nada gravado. CONFIRM=yes para gravar (com o dev server parado e backup do banco).");
    return;
  }
  const result = await applyRecapture(
    { store, writer: new RecaptureApprovalWriter(), newId: () => crypto.randomUUID() },
    { sourceRun, groups: toApply, model: "gemma3:12b", providerId: "openai-compatible-vision" },
  );
  console.log(`Execução ${result.runId ?? "(nenhuma: nada a criar)"}: ${result.created} questões a criar.`);
  console.log("Resumo da aprovação:", JSON.stringify(result.summary));
  if (result.notApproved.length > 0) console.log(`${result.notApproved.length} itens ficaram de fora:`, JSON.stringify(result.notApproved.slice(0, 10)));
}

async function main(): Promise<void> {
  if (!process.env["DATABASE_URL"]) throw new Error("defina DATABASE_URL");
  const command = process.argv[2];
  if (command === "plan") await commandRead(true);
  else if (command === "read") await commandRead(false);
  else if (command === "annotate") await commandAnnotate();
  else if (command === "apply") await commandApply();
  else throw new Error("Uso: recapture-aritmetica.ts plan | read [--only 145,114] | annotate | apply");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
