/**
 * Completa os vols. 9 e 10 do *Fundamentos* com os exercícios 1000 em diante (captura aditiva).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-fme-1000.ts --vol 9|10|all [--ia] [--aplicar] [--cache <pasta>] [--saida <json>]
 *
 * O que faz, por volume (só o que falta; rodar de novo não cria nada):
 *   1. questões: uma varredura nova do livro de questões só das páginas do último bloco de exercícios até as
 *      respostas, em que apenas o exercício 1000+ (com figuras, itens e a resposta do mesmo número) segue para a
 *      aprovação; o capítulo, a seção e o bloco por onde ele passa são os que o acervo já tem;
 *   2. a questão 999 perde o que as seguintes engoliram (figuras no enunciado, respostas 1000+ na Resposta);
 *   3. resoluções: uma varredura nova do livro de resoluções só das páginas do 999 em diante; a Resolução do 999
 *      é refeita e as de 1000+ (e as figuras delas) vão para as questões novas.
 *
 * A visão (Ollama) só é chamada com `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da
 * imagem: sem `--ia`, o script só lê o cache e para na primeira leitura que faltar.
 *
 * Sem `--aplicar`, o script recusa um banco que não tenha "copia" no nome: é o ensaio.
 *
 * No banco real (com o app parado, depois de um backup do banco), lendo só o cache, sem IA:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-fme-1000.ts --vol all --aplicar
 *
 * Uma leitura que falte no cache para o script antes de aprovar; só `--ia` chama o modelo.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import { prisma } from "@infrastructure/database/sqlite/client";
import { assetLatexName } from "@modules/assets/domain/asset-latex-name";
import { VisionMathRecognizer } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { JsonArbitrationCache } from "@modules/recognition/infrastructure/json-arbitration-cache";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { createStructurePass } from "@modules/scan/application/structure-arbitration";
import {
  cleanAnswer999,
  figureBlocksOf,
  linkToExisting,
  selectAdditive,
  withoutForeignFigures,
  type AdditiveItem,
} from "@modules/scan/domain/additive-capture";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { RESOLUTION_MARK, hasResolutionMark, withoutResolution } from "@modules/scan/domain/resolution-write";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { askStructure } from "@modules/scan/infrastructure/vision-structure-classifier";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── Configuração dos dois volumes ──────────────────────────────────────────

interface VolumeConfig {
  readonly label: string;
  /** O livro de questões e as páginas da varredura aditiva: do bloco de exercícios do 999 até a última página de respostas. */
  readonly questions: { readonly publicationId: string; readonly pages: readonly [number, number]; readonly first: number; readonly last: number; readonly oldRunId: string };
  /** O livro de resoluções e as páginas: da resolução 999 até o fim do livro. */
  readonly resolutions: { readonly publicationId: string; readonly pages: readonly [number, number]; readonly oldRunId: string };
}

const VOLUMES: Readonly<Record<string, VolumeConfig>> = {
  "9": {
    label: "vol. 9 (Geometria Plana)",
    questions: { publicationId: "2cef79b2-744d-416c-ba3b-1c4cfc767fad", pages: [342, 383], first: 1000, last: 1012, oldRunId: "8051f524-5004-4a1f-9d7b-dda68fdcb4c3" },
    resolutions: { publicationId: "f3800d46-59ec-4d8c-9f7a-a015783aec25", pages: [158, 164], oldRunId: "e5e0bb19-3f89-47d2-9af2-e56e353148db" },
  },
  "10": {
    label: "vol. 10 (Geometria Espacial)",
    questions: { publicationId: "267b1a20-c265-453c-b4ea-1e0786f06aae", pages: [321, 403], first: 1000, last: 1150, oldRunId: "3b075dd6-3aa7-4cb5-8425-7fe3e186d63a" },
    resolutions: { publicationId: "4b54b2cf-5544-447d-b7a4-df731ef5351b", pages: [120, 148], oldRunId: "d1a6fdbd-40f8-4bd1-b608-2ec1ba739d95" },
  },
};

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const VOL = option("vol") ?? "all";
const ALLOW_AI = flag("ia");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/fme-1000-cache";
const OUT = option("saida");
const ONLY = option("so"); // q | limpar | r

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error("Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter \"copia\").");
}
mkdirSync(CACHE_DIR, { recursive: true });

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

// ─── Temperatura e cache da visão ───────────────────────────────────────────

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
      if (!ALLOW_AI || inner === null) {
        throw new Error(`leitura fora do cache (${key.slice(0, 12)}) e a IA não foi liberada (--ia): nada foi aprovado`);
      }
      await waitCool();
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch (error) {
        // Falha da IA não vira "sem leitura" em silêncio: tenta uma vez mais, e depois deixa o erro subir como erro da leitura.
        await sleep(5000);
        await waitCool();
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
      await sleep(3000);
      return result;
    },
  };
}

// ─── Peças do scan ──────────────────────────────────────────────────────────

class SelectingStore extends PrismaScanStore {
  selector: ((items: readonly ProposedItem[]) => readonly ProposedItem[]) | null = null;
  override async replaceItems(runId: string, items: readonly ProposedItem[]): Promise<void> {
    await super.replaceItems(runId, this.selector ? this.selector(items) : items);
  }
}

const aiModel = process.env["AI_VISION_MODEL"] ?? "gemma3:12b";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
const recognizer = cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel));
const structureCacheFile = path.join(CACHE_DIR, "estrutura-cache.json");

function passes(store: SelectingStore) {
  const storage = storageProvider();
  const figures = createFigurePass({
    assets: new PrismaFigureAssets(storage),
    cropper: ({ bytes, pdf }) => new PdfFigureCropper({ bytes, render: (page, box, dpi) => pdf.renderRegion(page, box, dpi) }),
  });
  const structure = createStructurePass({
    providerId: "ollama",
    model: aiModel,
    asker: {
      ask: async ({ crops, statementLatex }) => {
        if (!ALLOW_AI || visionProvider === null) throw new Error("estrutura fora do cache e a IA não foi liberada");
        await waitCool();
        const started = Date.now();
        try {
          const answer = await askStructure(visionProvider, aiModel, crops.map((crop) => ({ mimeType: crop.mimeType, data: crop.data })), statementLatex);
          stats.calls++;
          stats.ms += Date.now() - started;
          appendFileSync(callLog, `${JSON.stringify({ estrutura: true, ms: Date.now() - started, at: new Date().toISOString() })}\n`);
          return answer;
        } finally {
          await sleep(3000);
        }
      },
    },
    cache: () => new JsonArbitrationCache(structureCacheFile),
  });
  return {
    store,
    storage,
    opener: new PdfjsDocumentReader(),
    sourceKey: storageKeyOfAsset,
    figures,
    math: createMathPass(recognizer, aiModel),
    structure,
    sources: new PrismaScanSources(),
  };
}

async function newRun(store: SelectingStore, publicationId: string, profileId: string, pages: readonly [number, number]) {
  const deps = passes(store);
  const { run } = await startScan(
    {
      store,
      sources: deps.sources,
      runner: { ensure: () => undefined, isRunning: () => false },
      sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    },
    { publicationId, profileId, pageFrom: pages[0], pageTo: pages[1], recognizeMath: "auto", forceNew: true },
  );
  const started = Date.now();
  await runScan({ store, storage: deps.storage, opener: deps.opener, sourceKey: deps.sourceKey, figures: deps.figures, math: deps.math, structure: deps.structure }, run.id);
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.calls} da IA)`);
  return done;
}

// ─── O que o acervo já tem ──────────────────────────────────────────────────

async function topQuestions(publicationId: string) {
  const nodes = await prisma.documentNode.findMany({
    where: { publicationId, deletedAt: null, kind: "QUESTION", questionId: { not: null } },
    select: {
      id: true,
      parentId: true,
      originalLabel: true,
      questionId: true,
      question: { select: { statementLatex: true, answerLatex: true, solutionLatex: true } },
    },
  });
  const ids = new Set(nodes.map((node) => node.id));
  return nodes.filter((node) => node.parentId === null || !ids.has(node.parentId));
}

const itemOf = (item: ProposedItem): AdditiveItem => item;

/** A interseção sobre a união de duas caixas normalizadas. */
function iou(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.width * a.height + b.width * b.height - inter);
}

/**
 * Desliga de um título (capítulo, seção, bloco) as figuras que, na captura antiga, ficaram coladas a ele por falta
 * de um exercício. Só mexe em âncora de ilustração de nó que não é questão, no mesmo lugar da figura da varredura.
 */
async function releaseIllustrations(publicationId: string, sourceAssetId: string, figures: readonly ProposedItem[]): Promise<number> {
  let released = 0;
  for (const figure of figures) {
    for (const region of figure.regions) {
      const links = await prisma.documentNodeAnchor.findMany({
        where: {
          role: "ILLUSTRATION",
          documentNode: { publicationId, deletedAt: null, kind: { not: "QUESTION" } },
          sourceAnchor: { sourceAssetId, pageNumber: region.pageNumber, cropAssetId: { not: null } },
        },
        select: {
          documentNodeId: true,
          sourceAnchorId: true,
          sourceAnchor: { select: { xNormalized: true, yNormalized: true, widthNormalized: true, heightNormalized: true } },
        },
      });
      for (const link of links) {
        const box = { x: link.sourceAnchor.xNormalized, y: link.sourceAnchor.yNormalized, width: link.sourceAnchor.widthNormalized, height: link.sourceAnchor.heightNormalized };
        if (iou(box, region.box) < 0.8) continue;
        await prisma.documentNodeAnchor.delete({ where: { documentNodeId_sourceAnchorId: { documentNodeId: link.documentNodeId, sourceAnchorId: link.sourceAnchorId } } });
        released++;
      }
    }
  }
  return released;
}

// ─── 1. Questões ────────────────────────────────────────────────────────────

async function addQuestions(config: VolumeConfig, report: Record<string, unknown>) {
  const { publicationId, pages, first, last } = config.questions;
  const existing = new Set((await topQuestions(publicationId)).map((node) => String(node.originalLabel)));
  const expected = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const missing = expected.filter((n) => !existing.has(String(n)));
  report["questoesFaltando"] = missing.length;
  if (missing.length === 0) {
    log("questões: nada falta");
    return null;
  }

  const store = new SelectingStore();
  const writer = new PrismaScanApproval();
  const source = await new PrismaScanSources().sourceFor(publicationId);
  if (!source) throw new Error("o livro não tem PDF fonte");
  const context = await writer.readContext(publicationId, source.assetId);
  let link: ReturnType<typeof linkToExisting> | null = null;
  let ancestorKeys = new Set<string>();

  store.selector = (items) => {
    const selection = selectAdditive(items.map(itemOf), { rootKind: "EXERCISE", answerKind: "ANSWER", from: first, existing });
    ancestorKeys = new Set(selection.ancestors);
    const structure = items.filter((item) => ancestorKeys.has(item.key)).map(itemOf);
    link = linkToExisting(structure, context.nodes, context.anchors);
    return items.map((item) => ({ ...item, reviewState: selection.keep.has(item.key) ? ("APPROVED" as const) : ("REJECTED" as const) }));
  };

  const run = await newRun(store, publicationId, "book-fme-v1", pages);
  const items = await store.listItems(run.id);

  // O título por onde o exercício passa é um nó que o acervo já tem: liga o item a ele, e a aprovação o usa como pai.
  const linked = link as ReturnType<typeof linkToExisting> | null;
  const upserts = items
    .filter((item) => ancestorKeys.has(item.key))
    .map((item) => {
      const nodeId = linked?.linked.get(item.key);
      return nodeId === undefined
        ? { ...item, reviewState: "APPROVED" as const }
        : { ...item, reviewState: "APPROVED" as const, documentNodeId: nodeId, approvedAt: new Date().toISOString() };
    });
  await store.saveItemChanges(run.id, { upserts, deletedIds: [] });

  const kept = items.filter((item) => item.reviewState === "APPROVED");

  // Figuras que a captura antiga já deixou no acervo, coladas ao título (não havia exercício para recebê-las):
  // a aprovação as trataria como "já no acervo". Solta o vínculo com o título; a aprovação recorta de novo e
  // liga a figura à questão certa.
  report["figurasSoltasDoTitulo"] = await releaseIllustrations(publicationId, source.assetId, kept.filter((item) => item.kind === "FIGURE"));
  const exercises = kept.filter((item) => item.kind === "EXERCISE");
  report["questoes"] = {
    varredura: run.id,
    exerciciosNaProposta: exercises.length,
    respostasNaProposta: kept.filter((item) => item.kind === "ANSWER").length,
    figurasNaProposta: kept.filter((item) => item.kind === "FIGURE").length,
    titulosLigados: linked?.linked.size ?? 0,
    titulosSemNo: linked?.missing ?? [],
  };
  log("questões:", JSON.stringify(report["questoes"]));
  const wantedNumbers = new Set(missing.map(String));
  const found = new Set(exercises.map((item) => item.number));
  const lacking = [...wantedNumbers].filter((n) => !found.has(n));
  if (lacking.length > 0) log(`ATENÇÃO: exercícios que a proposta não trouxe: ${lacking.join(", ")}`);
  if ((linked?.missing.length ?? 0) > 0) log(`ATENÇÃO: títulos sem nó no acervo (seriam criados): ${linked?.missing.join(", ")}`);

  // Antes de aprovar: as figuras que o 999 engoliu têm âncora no mesmo lugar das figuras novas, e a aprovação as
  // trataria como "já no acervo" em vez de levá-las às questões certas.
  await clean999(config, report, run.id);
  const approval = await approveScan({ store, writer }, { runId: run.id, destinationId: null, includeSuggested: true });
  report["aprovacaoQuestoes"] = { resumo: approval.summary, pulados: approval.skipped.map((s) => s.reason), marcadas: approval.flagged.length };
  log("aprovação das questões:", JSON.stringify(approval.summary), `pulados ${approval.skipped.length}`, `com problema ${approval.flagged.length}`);
  return run.id;
}

// ─── 2. A questão 999 sem o que as seguintes engoliram ──────────────────────

async function clean999(config: VolumeConfig, report: Record<string, unknown>, knownRunId?: string) {
  const { publicationId, pages } = config.questions;
  const node = (await topQuestions(publicationId)).find((candidate) => candidate.originalLabel === "999");
  if (!node?.question || !node.questionId) throw new Error("não há a questão 999");
  const { statementLatex, answerLatex } = node.question;

  const answerDirty = cleanAnswer999(answerLatex) !== answerLatex;
  // As figuras do enunciado que não são do 999: o lugar delas no PDF decide, e a varredura nova leu onde o 999 termina.
  const runRow =
    knownRunId !== undefined
      ? { id: knownRunId }
      : await prisma.scanRun.findFirst({
          where: { publicationId, profileId: "book-fme-v1", pageFrom: pages[0], pageTo: pages[1] },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        });
  const geometry = runRow ? await prisma.scanItem.findMany({ where: { runId: runRow.id, kind: { in: ["EXERCISE", "ANSWER"] }, number: "999" }, select: { kind: true, regionsJson: true } }) : [];
  const regionsOf = (kind: string) =>
    geometry.flatMap((row) => (row.kind === kind ? (JSON.parse(row.regionsJson) as { pageNumber: number; box: { y: number; height: number } }[]) : []));

  const assets = await prisma.asset.findMany({ where: { questionId: node.questionId }, select: { id: true, sha256: true, mimeType: true, originalFilename: true } });
  const nameOf = new Map(assets.map((asset) => [assetLatexName({ sha256: asset.sha256, mimeType: asset.mimeType, originalFilename: asset.originalFilename }), asset.id]));
  const anchorOf = async (assetId: string) =>
    prisma.sourceAnchor.findFirst({ where: { cropAssetId: assetId }, select: { pageNumber: true, yNormalized: true, heightNormalized: true } });
  const belongsTo = async (name: string, regions: { pageNumber: number; box: { y: number; height: number } }[]) => {
    const assetId = nameOf.get(name);
    const anchor = assetId ? await anchorOf(assetId) : null;
    if (!anchor || regions.length === 0) return false;
    const middle = anchor.yNormalized + anchor.heightNormalized / 2;
    return regions.some((region) => region.pageNumber === anchor.pageNumber && middle >= region.box.y && middle <= region.box.y + region.box.height);
  };

  const foreignInStatement: string[] = [];
  if (regionsOf("EXERCISE").length > 0) {
    for (const block of figureBlocksOf(statementLatex)) if (!(await belongsTo(block.name, regionsOf("EXERCISE")))) foreignInStatement.push(block.name);
  }
  const newStatement = withoutForeignFigures(statementLatex, new Set(foreignInStatement));

  let newAnswer = answerLatex;
  const droppedFromAnswer: string[] = [];
  if (answerDirty) {
    const keptFigures: string[] = [];
    for (const block of figureBlocksOf(answerLatex)) {
      if (await belongsTo(block.name, regionsOf("ANSWER"))) keptFigures.push(block.block);
      else droppedFromAnswer.push(block.name);
    }
    newAnswer = [cleanAnswer999(answerLatex), ...keptFigures].filter((piece) => piece.trim() !== "").join("\n\n");
  }
  report["limpeza999"] = { respostaSuja: answerDirty, figurasForasDoEnunciado: foreignInStatement.length, figurasForasDaResposta: droppedFromAnswer.length };
  if (foreignInStatement.length === 0 && !answerDirty) {
    log("999: já está limpa");
    return;
  }
  log(`999: ${foreignInStatement.length} figuras de outros exercícios no enunciado, resposta ${answerDirty ? "com as seguintes" : "limpa"}`);

  const detach = [...foreignInStatement, ...droppedFromAnswer].flatMap((name) => (nameOf.get(name) ? [nameOf.get(name)!] : []));
  if (runRow) {
    const own = await prisma.scanItem.findMany({ where: { runId: runRow.id, kind: "ANSWER", number: "999" }, select: { key: true } });
    const ownFigures = own.length === 0 ? 0 : await prisma.scanItem.count({ where: { runId: runRow.id, kind: "FIGURE", parentKey: own[0]!.key } });
    report["figurasProprias999Resposta"] = ownFigures;
  }
  await prisma.$transaction(async (tx) => {
    // A revisão guarda o 999 como estava: o Histórico o restaura.
    await appendQuestionRevision(tx, {
      questionId: node.questionId!,
      origin: "SYSTEM",
      summary: "Captura aditiva 1000+: o enunciado e a Resposta do 999 tinham engolido as figuras e as respostas dos exercícios seguintes",
    });
    await tx.question.update({ where: { id: node.questionId! }, data: { statementLatex: newStatement, answerLatex: newAnswer } });
    if (detach.length > 0) {
      await tx.asset.updateMany({ where: { id: { in: detach }, questionId: node.questionId! }, data: { questionId: null } });
      // A âncora da figura (ILLUSTRATION) deste nó vai com ela: é por ela que a aprovação reconhece "já no acervo".
      await tx.sourceAnchor.deleteMany({ where: { cropAssetId: { in: detach }, nodeAnchors: { some: { documentNodeId: node.id } } } });
    }
  });
}

// ─── 3. Resoluções ──────────────────────────────────────────────────────────

async function addResolutions(config: VolumeConfig, report: Record<string, unknown>) {
  const { publicationId, pages, oldRunId } = config.resolutions;
  const questions = await topQuestions(config.questions.publicationId);
  const withMark = new Set(questions.filter((node) => hasResolutionMark(node.question?.solutionLatex ?? "")).map((node) => String(node.originalLabel)));
  const q999 = questions.find((node) => node.originalLabel === "999");
  if (!q999?.question || !q999.questionId) throw new Error("não há a questão 999");

  // O 999 está sujo enquanto a Resolução dele vem da varredura antiga, que o fazia engolir as seguintes.
  const dirtyAnchors = q999.id
    ? await prisma.documentNodeAnchor.findMany({
        where: { documentNodeId: q999.id, role: "SOLUTION", sourceAnchor: { metadataJson: { contains: oldRunId } } },
        select: { sourceAnchorId: true },
      })
    : [];
  const dirty999 = hasResolutionMark(q999.question.solutionLatex) && dirtyAnchors.length > 0;
  const existing = new Set(withMark);
  if (dirty999) existing.delete("999");
  else existing.add("999");
  // Só entra a resolução de uma questão que existe (as 1000+ já foram criadas pelo passo 1).
  const have = new Set(questions.map((node) => String(node.originalLabel)));

  const store = new SelectingStore();
  store.selector = (items) => {
    const selection = selectAdditive(items.map(itemOf), { rootKind: "RESOLUTION", answerKind: null, from: 999, existing });
    return items.map((item) => ({
      ...item,
      reviewState: selection.keep.has(item.key) && (item.kind !== "RESOLUTION" || have.has(String(item.number))) ? ("APPROVED" as const) : ("REJECTED" as const),
    }));
  };

  // Antes de gastar a visão: dá para saber se há o que fazer?
  const run = await newRun(store, publicationId, "book-fme-resolucoes-v1", pages);
  const items = await store.listItems(run.id);
  const resolutions = items.filter((item) => item.kind === "RESOLUTION" && item.reviewState === "APPROVED");
  report["resolucoes"] = {
    varredura: run.id,
    resolucoesNaProposta: resolutions.length,
    figurasNaProposta: items.filter((item) => item.kind === "FIGURE" && item.reviewState === "APPROVED").length,
    suja999: dirty999,
  };
  log("resoluções:", JSON.stringify(report["resolucoes"]));
  if (resolutions.length === 0) {
    // Nada a escrever: a varredura não vira lixo na lista do livro.
    await prisma.scanRun.delete({ where: { id: run.id } });
    return;
  }

  // A Resolução do 999 é refeita: sai o trecho antigo (e as âncoras dele), e a aprovação escreve o novo.
  const oldSolution = q999.question.solutionLatex;
  if (dirty999) {
    const assets = await prisma.asset.findMany({ where: { questionId: q999.questionId }, select: { id: true, sha256: true, mimeType: true, originalFilename: true } });
    const nameOf = new Map(assets.map((asset) => [assetLatexName({ sha256: asset.sha256, mimeType: asset.mimeType, originalFilename: asset.originalFilename }), asset.id]));
    const oldFigures = figureBlocksOf(oldSolution).flatMap((block) => (nameOf.get(block.name) ? [nameOf.get(block.name)!] : []));
    await prisma.$transaction(async (tx) => {
      await appendQuestionRevision(tx, {
        questionId: q999.questionId!,
        origin: "SYSTEM",
        summary: "Captura aditiva 1000+: a Resolução do 999 tinha engolido as resoluções seguintes e vai ser refeita pela varredura corrigida",
      });
      await tx.question.update({ where: { id: q999.questionId! }, data: { solutionLatex: withoutResolution(oldSolution) } });
      // A âncora SOLUTION da varredura antiga só existe para esta escrita: sai ela, e o vínculo cai junto.
      await tx.sourceAnchor.deleteMany({ where: { id: { in: dirtyAnchors.map((anchor) => anchor.sourceAnchorId) } } });
      if (oldFigures.length > 0) await tx.asset.updateMany({ where: { id: { in: oldFigures }, questionId: q999.questionId! }, data: { questionId: null } });
    });
  }

  const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: true });
  report["aprovacaoResolucoes"] = {
    resumo: approval.summary,
    pulados: approval.skipped.map((entry) => entry.reason),
    marcadas: approval.flagged.map((entry) => entry.reason),
  };
  log("aprovação das resoluções:", JSON.stringify(approval.summary), `pulados ${approval.skipped.length}`, `com problema ${approval.flagged.length}`);
  for (const entry of approval.flagged) log("  com problema:", entry.reason);
  for (const entry of approval.skipped) log("  pulado:", entry.reason);

  if (dirty999) {
    const after = (await prisma.question.findUnique({ where: { id: q999.questionId }, select: { solutionLatex: true } }))?.solutionLatex ?? "";
    if (!after.includes(RESOLUTION_MARK) || after.trim() === RESOLUTION_MARK) {
      // A nova não entrou: devolve a antiga, que é melhor que nenhuma.
      await prisma.question.update({ where: { id: q999.questionId }, data: { solutionLatex: oldSolution } });
      throw new Error(`a nova Resolução do 999 não entrou (depois: ${JSON.stringify(after.slice(0, 200))}): a antiga foi devolvida`);
    }
  }
}

// ─── Execução ───────────────────────────────────────────────────────────────

const volumes = VOL === "all" ? Object.keys(VOLUMES) : [VOL];
const full: Record<string, unknown> = {};
for (const id of volumes) {
  const config = VOLUMES[id];
  if (!config) throw new Error(`volume desconhecido: ${id}`);
  log(`== ${config.label}`);
  const report: Record<string, unknown> = {};
  const started = Date.now();
  if (ONLY === undefined || ONLY === "q") await addQuestions(config, report);
  if (ONLY === undefined || ONLY === "limpar") await clean999(config, report);
  if (ONLY === undefined || ONLY === "r") await addResolutions(config, report);
  report["segundos"] = Math.round((Date.now() - started) / 1000);
  full[id] = report;
}
full["ia"] = { ...stats, segundosDeIa: Math.round(stats.ms / 1000) };
log("fim", JSON.stringify(full["ia"]));
if (OUT) writeFileSync(OUT, JSON.stringify(full, null, 1));
process.exit(0);
