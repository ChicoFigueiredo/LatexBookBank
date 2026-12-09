/**
 * Captura a *Resolução do Halliday e Resnick* (`book-halliday-resolucao-v1`), os quatro volumes do *Fundamentos de Física* em
 * português, e liga cada resolução ao problema do livro-texto (ADR 0013), pela chave "capítulo + número do problema".
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-fis-halliday-resolucao.ts \
 *     [--vol 1,2,3,4] [--etapa capturar|aprovar|tudo] [--ia | --contar] [--sem-visao] [--aplicar] \
 *     [--cache <pasta>] [--saida <json>] [--paginas A-B] [--teto <US$>] [--varredura <runId>]
 *     [--res <pubId> --livro <pubId>]   (um volume só, com os ids dados em vez de importados.txt)
 *
 * Os volumes (Calibre → publicação) vêm de `importados.txt` (linhas `calibreId pubId título avisos`, `--importados <arquivo>`):
 *
 *     vol. 1  Resolução 14 resolve o livro 10 (Mecânica)               382 páginas, capítulos 1–11
 *     vol. 2  Resolução 17 resolve o livro 11 (Gravitação, Ondas…)     270 páginas, capítulos 12–20
 *     vol. 3  Resolução 16 resolve o livro 12 (Eletromagnetismo)       310 páginas, capítulos 21–32
 *     vol. 4  Resolução 15 resolve o livro 13 (Óptica e Física Mod.)   289 páginas, capítulos 33–44
 *
 * Etapas, por volume:
 *   1. capturar: uma varredura da Resolução (o livro inteiro, ou `--paginas`). A visão lê o recorte de cada resolução que a camada
 *      de texto não lê (quase todas: a vírgula decimal, o expoente e a fração saem em trechos soltos). Cada leitura fica no cache
 *      (`--cache`), chaveada pelo conteúdo da imagem. Sem `--ia`, só o cache vale: a leitura que falta fica vazia e o item sai da
 *      aprovação (o relatório conta). `--contar` captura e conta sem chamar a IA. `--sem-visao` nem tenta ler.
 *      A chamada que passa do `--teto` (padrão US$ 1,05, medido pelo `AI_COST_LOG`) ou que volta 402 interrompe tudo (FREIO).
 *   2. aprovar: liga a publicação da Resolução ao livro (`resolvesPublicationId`) e aprova. A aprovação escreve a solução na
 *      Resolução da questão do mesmo capítulo e número, sob a marca `% [livro-de-resolucoes]`, e reparte pelas letras (a), (b)….
 *      O que não casa fica de fora com o motivo, no relatório.
 *
 * Sem `--aplicar` o script recusa um banco que não tenha "copia" no nome: é o ensaio.
 *
 * No banco real (com o app parado e depois de um backup do banco), lendo só o cache, sem IA — quem roda é o supervisor, DEPOIS
 * de os quatro livros-texto (10 a 13) estarem aprovados no real:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-fis-halliday-resolucao.ts \
 *     --vol 1,2,3,4 --etapa tudo --aplicar --cache /mnt/bak/LatexBookBank/ensaios/fis-halliday-resolucao-cache
 *
 * As figuras das resoluções são outro passo, depois deste: `scripts/apply-fis-halliday-resolucao-figuras.ts`.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { aiProvider, storage as storageProvider } from "@infrastructure/composition";
import { prisma } from "@infrastructure/database/sqlite/client";
import { VisionMathRecognizer } from "@modules/recognition/infrastructure/vision-math-recognizer";
import { approveScan } from "@modules/scan/application/approve-scan";
import { createFigurePass } from "@modules/scan/application/figure-pass";
import { createMathPass } from "@modules/scan/application/math-recognition";
import { reviewScan } from "@modules/scan/application/review-scan";
import { runScan } from "@modules/scan/application/run-scan";
import { startScan } from "@modules/scan/application/start-scan";
import { repairLatex } from "@modules/scan/domain/latex-repair";
import { HALLIDAY_VISION_PROMPT, repairDisplayMath } from "@modules/scan/domain/profiles/book-halliday-resolucao-v1";
import { PdfFigureCropper } from "@modules/scan/infrastructure/pdf-figure-cropper";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { PrismaFigureAssets } from "@modules/scan/infrastructure/prisma-figure-assets";
import { PrismaScanApproval } from "@modules/scan/infrastructure/prisma-scan-approval";
import { PrismaScanSources, PrismaScanStore, storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

const PROFILE = "book-halliday-resolucao-v1";

/** Os quatro volumes: o Calibre da Resolução, o do livro-texto que ela resolve, e as páginas do PDF. */
const VOLUMES = [
  { vol: 1, resolucao: 14, livro: 10, titulo: "Mecânica" },
  { vol: 2, resolucao: 17, livro: 11, titulo: "Gravitação, Ondas e Termodinâmica" },
  { vol: 3, resolucao: 16, livro: 12, titulo: "Eletromagnetismo" },
  { vol: 4, resolucao: 15, livro: 13, titulo: "Óptica e Física Moderna" },
] as const;

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const WANTED = (option("vol") ?? "1,2,3,4").split(",").map((vol) => Number(vol.trim()));
const STAGE = option("etapa") ?? "tudo";
if (!["capturar", "aprovar", "tudo"].includes(STAGE)) throw new Error('--etapa: "capturar", "aprovar" ou "tudo"');
const ALLOW_AI = flag("ia");
const COUNT_ONLY = flag("contar");
const NO_VISION = flag("sem-visao");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/fis-halliday-resolucao-cache";
const OUT = option("saida");
const RANGE = option("paginas")?.split("-").map(Number);
const KNOWN_RUN = option("varredura");
const BUDGET_USD = Number(option("teto") ?? process.env["AI_BUDGET_USD"] ?? "1.05");
const IMPORTADOS = option("importados") ?? "/home/chico/lbb-ensaios/fisica/importados.txt";

const DATABASE_URL = process.env["DATABASE_URL"] ?? "";
if (!APPLY && !DATABASE_URL.includes("copia")) {
  throw new Error('Sem --aplicar o script só roda numa cópia do banco (o nome precisa ter "copia").');
}
mkdirSync(CACHE_DIR, { recursive: true });

// Sob o Bun, cada `$transaction` do Prisma com libSQL deixa um descritor aberto até o coletor de lixo passar.
const bunRuntime = (globalThis as unknown as { Bun?: { gc(sync: boolean): void } }).Bun;
if (bunRuntime) setInterval(() => bunRuntime.gc(true), 15_000).unref();

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Os ids das publicações: `--res`/`--livro` (um volume só) ou `importados.txt` (`calibreId pubId título avisos`). */
function publicationsOf(volume: (typeof VOLUMES)[number]): { resolucao: string; livro: string } {
  const res = option("res");
  const book = option("livro");
  if (res && book) {
    if (WANTED.length !== 1) throw new Error("--res e --livro valem para um volume só (--vol N)");
    return { resolucao: res, livro: book };
  }
  if (!existsSync(IMPORTADOS)) throw new Error(`sem ${IMPORTADOS}: passe --res e --livro, ou --importados <arquivo>`);
  const ids = new Map<number, string>();
  for (const line of readFileSync(IMPORTADOS, "utf8").split("\n")) {
    const [calibre, pub] = line.trim().split(/\s+/);
    if (calibre && pub && /^\d+$/.test(calibre)) ids.set(Number(calibre), pub);
  }
  const resolucao = ids.get(volume.resolucao);
  const livro = ids.get(volume.livro);
  if (!resolucao || !livro) throw new Error(`vol. ${volume.vol}: o importados.txt não tem o Calibre ${volume.resolucao} (Resolução) e/ou o ${volume.livro} (livro)`);
  return { resolucao, livro };
}

// ─── O reconhecedor com cache ───────────────────────────────────────────────

const callLog = path.join(CACHE_DIR, "chamadas.jsonl");
const stats = { hits: 0, calls: 0, misses: 0, ms: 0 };

/** O gasto da nuvem (US$) medido pelo registro da fila (`AI_COST_LOG`). */
function spentUsd(): number {
  const file = process.env["AI_COST_LOG"];
  if (!file || !existsSync(file)) return 0;
  return readFileSync(file, "utf8")
    .split("\n")
    .reduce((sum, line) => sum + (line.trim() === "" ? 0 : ((JSON.parse(line) as { cost?: number }).cost ?? 0)), 0);
}

const LIMIT = /\b402\b|FREIO|(?<!rate[ _-])limit/i;
const REFUSAL_START =
  /^\s*\(?(?:A (?:imagem|figura)|O (?:texto|recorte|trecho)|Sinto muito|Como (?:a imagem|você|não)|Por favor|N[ãa]o (?:foi poss[ií]vel|h[áa]|consigo|encontrei)|The (?:provided |given |current )?(?:image|crop|input|text)|I(?: am|'m)? (?:sorry|cannot|can't|could not)|Please (?:provide|forward|send)|Sorry|There is no)/i;
const REFUSAL_CUES = /n[ãa]o (?:cont[ée]m|traz|mostra|apresenta|h[áa]|foi poss[ií]vel|consigo)|cont[ée]m apenas|contains only|does not (?:contain|show|include)|cannot|could not|unable|[Pp]or favor|[Pp]lease (?:provide|send)|sorry|desculp/i;

/** O que o cache guarda é a leitura crua: a recusa do modelo vira vazio, e o resto passa pelo conserto determinístico. */
const repaired = <T extends { readonly latex: string }>(result: T): T =>
  REFUSAL_START.test(result.latex) && REFUSAL_CUES.test(result.latex.slice(0, 400)) ? { ...result, latex: "" } : { ...result, latex: repairLatex(repairDisplayMath(result.latex)) };

function cachedRecognizer(inner: MathRecognitionProvider | null): MathRecognitionProvider {
  return {
    id: inner?.id ?? "cache",
    async recognize(request) {
      const key = createHash("sha256").update(request.image).update(`|${request.mode}|${request.prompt ?? ""}`).digest("hex");
      const file = path.join(CACHE_DIR, `${key}.json`);
      if (existsSync(file)) {
        stats.hits++;
        return repaired(JSON.parse(readFileSync(file, "utf8")).result);
      }
      stats.misses++;
      if (COUNT_ONLY || !ALLOW_AI || inner === null) {
        // Sem `--ia` só o cache vale: o que falta fica SEM leitura, e a aprovação deixa o item de fora (e o conta).
        return { latex: "", confidence: null, alternatives: [], providerId: "cache", model: "sem-cache", durationMs: 0 };
      }
      if (spentUsd() >= BUDGET_USD) throw new Error(`FREIO: o teto de gasto de US$ ${BUDGET_USD} foi atingido (${spentUsd().toFixed(4)})`);
      const started = Date.now();
      let result;
      try {
        result = await inner.recognize(request);
      } catch (first) {
        if (LIMIT.test(first instanceof Error ? first.message : String(first))) throw new Error(`FREIO: ${first instanceof Error ? first.message : String(first)}`);
        // Falha da IA não vira "sem leitura" em silêncio: tenta mais uma vez, e depois deixa o erro subir.
        await sleep(5000);
        try {
          result = await inner.recognize(request);
        } catch (second) {
          if (LIMIT.test(second instanceof Error ? second.message : String(second))) throw new Error(`FREIO: ${second instanceof Error ? second.message : String(second)}`);
          appendFileSync(path.join(CACHE_DIR, "erros.jsonl"), `${JSON.stringify({ key: key.slice(0, 12), at: new Date().toISOString(), message: String(second instanceof Error ? second.message : second).slice(0, 300) })}\n`);
          throw new MathRecognitionError(second instanceof Error ? second.message : String(second), inner.id, second);
        }
      }
      const ms = Date.now() - started;
      stats.calls++;
      stats.ms += ms;
      writeFileSync(file, JSON.stringify({ key, mode: request.mode, prompt: request.prompt ?? null, bytes: request.image.length, at: new Date().toISOString(), ms, result }));
      appendFileSync(callLog, `${JSON.stringify({ key, ms, at: new Date().toISOString() })}\n`);
      await sleep(Number(process.env["AI_AFTER_CALL_MS"] ?? 0));
      return repaired(result);
    },
  };
}

const aiModel = process.env["AI_VISION_MODEL"] ?? "google/gemma-4-31b-it";
const visionProvider = ALLOW_AI ? aiProvider({ timeoutMs: 900_000 }) : null;
/**
 * O pedido de leitura é o do perfil (gabarito com unidade, `12\\,\\mathrm{m/s}`): entra na chave do cache, e o que o cache tem de
 * outro pedido não vale. Só vale onde o passe não pede um prompt próprio.
 */
const withProfilePrompt = (inner: MathRecognitionProvider): MathRecognitionProvider => ({
  id: inner.id,
  recognize: (request) => inner.recognize(request.prompt === undefined ? { ...request, prompt: HALLIDAY_VISION_PROMPT } : request),
});
const recognizer = withProfilePrompt(cachedRecognizer(visionProvider === null ? null : new VisionMathRecognizer(visionProvider, aiModel)));
const store = new PrismaScanStore();

// ─── 1. Capturar ────────────────────────────────────────────────────────────

async function capturar(publicationId: string, label: string): Promise<string> {
  const row = await prisma.publication.findUnique({ where: { id: publicationId }, select: { sourcePdfAssetId: true } });
  if (!row) throw new Error(`${label}: a publicação ${publicationId} não existe neste banco`);
  if (row.sourcePdfAssetId === null) throw new Error(`${label}: a publicação ${publicationId} não tem PDF fonte neste banco`);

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
      recognizeMath: NO_VISION ? "never" : "auto",
      ...(RANGE && RANGE.length === 2 ? { pageFrom: RANGE[0]!, pageTo: RANGE[1]! } : {}),
    },
  );
  if (reused && run.state === "READY_FOR_REVIEW") {
    log(`${label}: a varredura ${run.id.slice(0, 8)} já está pronta`);
    return run.id;
  }
  const started = Date.now();
  await runScan(
    {
      store,
      storage,
      opener: new PdfjsDocumentReader(),
      sourceKey: storageKeyOfAsset,
      figures,
      math: createMathPass(recognizer, aiModel, {
        concurrency: Math.min(Math.max(Number(process.env["AI_CONCURRENCY"] ?? 1) || 1, 1), 64),
        saveBatch: Math.max(Number(process.env["AI_SAVE_BATCH"] ?? 1) || 1, 1),
      }),
    },
    run.id,
  );
  const done = await store.findRun(run.id);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${run.id} terminou em ${done?.state}: ${done?.error ?? ""}`);
  log(`${label}: varredura ${run.id.slice(0, 8)} pronta em ${Math.round((Date.now() - started) / 1000)} s (leituras: ${stats.hits} do cache, ${stats.misses} fora do cache, ${stats.calls} da IA)`);
  return run.id;
}

/** O retrato da varredura: quantas resoluções, por capítulo, e quantas dependem da visão. */
async function contagem(runId: string): Promise<Record<string, unknown>> {
  const items = (await store.listItems(runId)).filter((item) => item.kind === "RESOLUTION");
  const porCapitulo: Record<string, number> = {};
  for (const item of items) {
    const chapter = String(item.metadata["chapter"] ?? "?");
    porCapitulo[chapter] = (porCapitulo[chapter] ?? 0) + 1;
  }
  const lidas = items.filter((item) => item.needsMath && item.mathResult !== null && item.mathResult.latex.trim() !== "").length;
  return {
    resolucoes: items.length,
    precisamDaVisao: items.filter((item) => item.needsMath).length,
    visaoLida: lidas,
    visaoSemLeitura: items.filter((item) => item.needsMath && (item.mathResult === null || item.mathResult.latex.trim() === "")).length,
    porCapitulo,
  };
}

// ─── 2. Aprovar ─────────────────────────────────────────────────────────────

async function aprovar(runId: string, resolucaoId: string, livroId: string, label: string): Promise<Record<string, unknown>> {
  const items = await store.listItems(runId);
  const open = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  // O item que precisa da visão e não tem leitura NÃO entra: o texto da camada é a conta que ela perdeu.
  const unread = open.filter(
    (item) =>
      item.needsMath &&
      item.reviewedLatex === null &&
      item.reviewedText === null &&
      (item.mathResult === null || item.mathResult.latex.trim() === ""),
  );
  for (let start = 0; start < unread.length; start += 1000) {
    await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, { type: "reject", itemIds: unread.slice(start, start + 1000).map((item) => item.id) });
  }
  if (unread.length > 0) log(`${label}: ${unread.length} resoluções sem leitura da visão ficam de fora (rejeitadas); rode a leitura de novo para elas`);
  const skip = new Set(unread.map((item) => item.id));
  const pending = open.filter((item) => !skip.has(item.id));
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store, newId: () => crypto.randomUUID() }, runId, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
  }

  // A Resolução resolve este livro: a aprovação procura o problema "N" do capítulo "C" nele.
  await prisma.publication.update({ where: { id: resolucaoId }, data: { resolvesPublicationId: livroId } });
  const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
  const byReason: Record<string, number> = {};
  for (const skipped of approval.skipped) {
    const reason = skipped.reason.replace(/"[^"]*"/g, '"…"').replace(/\d+(\.\w+)?/g, "N");
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  const keys = new Map((await store.listItems(runId)).map((item) => [item.id, item.key]));
  log(`${label}: ${JSON.stringify(approval.summary)}; de fora ${approval.skipped.length}; com problema ${approval.flagged.length}`);
  return {
    aceitas: pending.length,
    semLeitura: unread.map((item) => item.key),
    resumo: approval.summary,
    deFora: approval.skipped.length,
    motivos: Object.entries(byReason).sort((a, b) => b[1] - a[1]).slice(0, 40),
    deForaItens: approval.skipped.map((entry) => ({ chave: keys.get(entry.itemId) ?? entry.itemId, motivo: entry.reason })),
    comProblema: approval.flagged.map((entry) => entry.reason).slice(0, 200),
  };
}

// ─── Execução ───────────────────────────────────────────────────────────────

const report: Record<string, unknown> = {};
for (const volume of VOLUMES.filter((candidate) => WANTED.includes(candidate.vol))) {
  const label = `vol. ${volume.vol} (${volume.titulo})`;
  const { resolucao, livro } = publicationsOf(volume);
  const entry: Record<string, unknown> = { resolucao, livro };
  report[`vol${volume.vol}`] = entry;
  const t0 = Date.now();

  let runId: string;
  if (KNOWN_RUN) runId = KNOWN_RUN;
  else if (STAGE === "aprovar") {
    const run = (await store.listRuns(resolucao)).find((candidate) => candidate.profileId === PROFILE && candidate.state === "READY_FOR_REVIEW");
    if (!run) throw new Error(`${label}: não há varredura pronta para aprovar`);
    runId = run.id;
  } else {
    runId = await capturar(resolucao, label);
    entry["captura"] = { ...stats };
  }
  entry["varredura"] = runId;
  entry["contagem"] = await contagem(runId);
  log(`${label}: contagem`, JSON.stringify({ ...(entry["contagem"] as object), porCapitulo: undefined }));
  if (STAGE !== "capturar") entry["aprovacao"] = await aprovar(runId, resolucao, livro, label);
  entry["segundos"] = Math.round((Date.now() - t0) / 1000);
}
report["ia"] = { ...stats, segundosDeIa: Math.round(stats.ms / 1000), gastoUsd: Number(spentUsd().toFixed(4)) };
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("fim", JSON.stringify(report["ia"]));
process.exit(0);
