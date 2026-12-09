/**
 * Captura e aprova as seis apostilas em português da biblioteca "Equações Diferenciais" (grupo `apostilas`), cada uma com o corpo
 * (questões, exemplos, teoria) e, onde o livro traz gabarito, as respostas do fim (varredura própria, ADR 0017):
 *
 *   calibre  apostila                                     perfil do corpo         respostas
 *   1045     Cálculo Diferencial e Integral III (Bueno)   book-edo-kroton-v1      não há
 *   1046     Cálculo Diferencial e Integral IV (Bueno)    book-edo-kroton-v1      não há
 *   81       Equações Diferenciais Ordinárias (Patrícia)  book-edo-patricia-v1    book-edo-patricia-respostas-v1
 *   82       Equações Diferenciais Ordinárias (Medeiros)  book-edo-medeiros-v1    não há (livro só de teoria)
 *   83       Equações Diferenciais (Yartey e Ribeiro)     book-edo-yartey-v1      não há ("Resp:" solto no enunciado)
 *   1042     Equações Diferenciais: Introdução (Motta)    book-edo-motta-v1       book-edo-motta-respostas-v1
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-edo-apostilas.ts --livro 1045|1046|81|82|83|1042|all \
 *     [--etapa capturar|aprovar|tudo] [--parte corpo|respostas|ambas] [--sem-visao] [--ia | --contar] [--aplicar]
 *     [--cache <pasta>] [--saida <json>] [--tipos questao,resposta,exemplo,teoria] [--paginas A-B] [--importados <arquivo>]
 *
 * As publicações já foram importadas na biblioteca (o supervisor as lista em `importados.txt`: `calibreId pubId título avisos`):
 * este script NÃO importa nada e acha o id da publicação por esse arquivo (`--importados`), no real e na cópia. O corpo vem ANTES
 * das respostas (as respostas gravam na questão já aprovada).
 *
 * `--sem-visao` captura com `recognizeMath: "never"` (o ensaio de contagem). A visão (nuvem, compatível com OpenAI: AI_BASE_URL,
 * AI_MODEL, AI_VISION_MODEL) só é chamada com `--ia`, e cada leitura fica no cache (`--cache`), chaveada pelo conteúdo da
 * imagem, do modo e do prompt. Sem `--ia`, o script só lê o cache: a leitura que falta fica vazia e o item sai da aprovação (o
 * relatório conta os itens sem leitura). Chave do limite (402, "limit", FREIO) interrompe a passada inteira.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e depois de
 * um backup, lendo só o cache (sem IA) — quem roda é o supervisor:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-edo-apostilas.ts --livro all --etapa tudo --parte ambas \
 *     --tipos questao,resposta,exemplo,teoria --aplicar --cache /mnt/bak/LatexBookBank/ensaios/edo-apostilas-cache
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
import { letterDotToParen, withoutStrayNumber } from "@modules/scan/domain/profiles/estat-layout";
import { MathRecognitionError, type MathRecognitionProvider } from "@shared/ports/math-recognition";

// ─── As seis apostilas ──────────────────────────────────────────────────────

interface Livro {
  /** O id do livro no Calibre: é por ele que o `importados.txt` acha a publicação. */
  readonly calibreId: string;
  readonly profile: string;
  /** O perfil das respostas do fim e as páginas (do PDF) delas; ausentes quando o livro não traz gabarito. */
  readonly answers?: { readonly profile: string; readonly pages: readonly [number, number] };
  readonly label: string;
}

const LIVROS: Readonly<Record<string, Livro>> = {
  "1045": { calibreId: "1045", profile: "book-edo-kroton-v1", label: "Bueno et al., Cálculo Diferencial e Integral III" },
  "1046": { calibreId: "1046", profile: "book-edo-kroton-v1", label: "Bueno et al., Cálculo Diferencial e Integral IV" },
  "81": { calibreId: "81", profile: "book-edo-patricia-v1", answers: { profile: "book-edo-patricia-respostas-v1", pages: [259, 276] }, label: "Patrícia Nunes da Silva, Equações Diferenciais Ordinárias" },
  "82": { calibreId: "82", profile: "book-edo-medeiros-v1", label: "Medeiros e Oliveira, Equações Diferenciais Ordinárias" },
  "83": { calibreId: "83", profile: "book-edo-yartey-v1", label: "Yartey e Ribeiro, Equações Diferenciais" },
  "1042": { calibreId: "1042", profile: "book-edo-motta-v1", answers: { profile: "book-edo-motta-respostas-v1", pages: [168, 177] }, label: "Alexandre Motta, Equações Diferenciais: Introdução" },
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
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/edo-apostilas-cache";
const OUT = option("saida");
const IMPORTADOS = option("importados") ?? "/home/chico/lbb-ensaios/edo/importados.txt";
/**
 * `--tipos questao,resposta,exemplo,teoria`: quais itens a visão lê NESTA rodada (padrão: questao,resposta; o que já está no cache entra de qualquer jeito, e "exemplo" e "teoria" só se leem com --ia). Os outros ficam
 * sem leitura (aviso "adiada"), sem gastar a placa e sem gravar nada no cache; a rodada seguinte lê o que faltou, e o que já
 * está no cache vem de graça. A tabela com moldura (FIGURE com tabularRows) NUNCA vai à visão aqui: vem do módulo de tabelas.
 */
const KINDS = new Set((option("tipos") ?? "questao,resposta").split(",").map((kind) => kind.trim()).filter((kind) => kind !== ""));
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
const BUDGET_USD = Number(process.env["AI_BUDGET_USD"] ?? "1.50");
function spentUsd(): number {
  const file = process.env["AI_COST_LOG"];
  if (!file || !existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").reduce((sum, line) => sum + (line.trim() === "" ? 0 : (JSON.parse(line) as { cost?: number }).cost ?? 0), 0);
}

/** O tipo do item pelo prompt (cada tipo tem o seu): questão, resposta do fim, ou teoria (trecho e exemplo, que dividem o prompt). */
function kindOfRequest(prompt: string | undefined): string {
  if (prompt?.includes("recorte de UM exercício") || prompt?.includes("crop of ONE exercise")) return "questao";
  if (prompt?.includes("RESPOSTAS dos exercícios") || prompt?.includes("ANSWERS to odd-numbered")) return "resposta";
  if (prompt?.includes("[EXEMPLO]")) return "exemplo";
  return "teoria";
}

/** O conserto determinístico do que a visão leu (tabular com mais células que colunas, `\\left` sem `\\right`, `&` solto): o cache guarda a leitura crua. */
const REFUSAL_CUES = /n[ãa]o (?:cont[ée]m|traz|mostra|apresenta|h[áa]|foi poss[ií]vel|consigo|forneceu|foi fornecida|est[áa] (?:presente|vis[ií]vel))|cont[ée]m apenas|contains only|apenas (?:o|os|a|as|fragmentos)|only (?:contains|shows)|does not (?:contain|show|include)|cannot|can't|could not|unable|[Pp]or favor|[Pp]lease (?:provide|forward|send)|sorry|desculp/i;
const REFUSAL_START = /^\s*\(?(?:A (?:imagem|figura)|O (?:texto|recorte|trecho|exerc[ií]cio)|Sinto muito|N[ãa]o foi fornecida|Como (?:a imagem|você|não)|Por favor|N[ãa]o (?:foi poss[ií]vel|h[áa]|consigo|encontrei)|Você não|The (?:provided |given |current )?(?:image|crop|input|text)|I(?: am|'m)? (?:sorry|cannot|can't|could not)|I cannot|Please (?:provide|forward|send)|Sorry|There is no)/i;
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

/** O id da publicação vem do `importados.txt` (`calibreId pubId título avisos`); o PDF fonte tem de estar no banco. */
function publicationOf(calibreId: string): string {
  if (!existsSync(IMPORTADOS)) throw new Error(`Não achei ${IMPORTADOS}: a importação das apostilas ainda não foi feita (ou passe --importados).`);
  for (const line of readFileSync(IMPORTADOS, "utf8").split("\n")) {
    const [id, pubId] = line.trim().split(/\s+/);
    if (id === calibreId && pubId) return pubId;
  }
  throw new Error(`O livro ${calibreId} não está em ${IMPORTADOS}.`);
}

async function prepare(livro: Livro): Promise<string> {
  const publicationId = publicationOf(livro.calibreId);
  const row = await prisma.publication.findUnique({ where: { id: publicationId }, select: { sourcePdfAssetId: true } });
  if (!row) throw new Error(`A publicação ${publicationId} (calibre ${livro.calibreId}) não existe neste banco.`);
  if (row.sourcePdfAssetId === null) throw new Error(`A publicação ${publicationId} não tem PDF fonte neste banco.`);
  return publicationId;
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
      (item.kind === "QUESTION" || item.kind === "EXAMPLE" || item.kind === "CONTENT" || item.kind === "ANSWER") &&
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
  const kinds: Record<string, { total: number; visao: number }> = {};
  for (const item of items) {
    const entry = (kinds[item.kind] ??= { total: 0, visao: 0 });
    entry.total++;
    if (item.needsMath) entry.visao++;
  }
  const questions = items.filter((item) => item.kind === "QUESTION");
  const withSolution = questions.filter((item) => /^\s*(?:solu[çc][ãa]o|resolu[çc][ãa]o|solution)\s*:?\s*$/im.test(item.text)).length;
  const tables = items.filter((item) => item.kind === "FIGURE" && Array.isArray(item.metadata["tableRows"])).length;
  return { kinds, questoesComResolucao: withSolution, tabelas: tables, figurasSemTabela: (kinds["FIGURE"]?.total ?? 0) - tables };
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
  const publicationId = await prepare(livro);
  entry["publicationId"] = publicationId;
  if (STAGE === "preparar") continue;
  // O corpo antes das respostas: as respostas gravam na questão que já está aprovada.
  const parts: { name: string; profile: string; range: readonly [number, number] | null }[] = [];
  if (PART === "corpo" || PART === "ambas") parts.push({ name: "corpo", profile: livro.profile, range: null });
  if ((PART === "respostas" || PART === "ambas") && livro.answers) parts.push({ name: "respostas", profile: livro.answers.profile, range: livro.answers.pages });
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
