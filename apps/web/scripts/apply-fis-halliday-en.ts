/**
 * Captura e aprova o *Fundamentals of Physics* (Halliday, Resnick e Walker, 11ª ed. estendida, em inglês, PDF nativo; Calibre 1791):
 * o corpo (questões, problemas, checkpoints, exemplos e teoria; `book-halliday-fundamentos-en-v1`) e, depois, as respostas dos
 * ímpares do fim (varredura própria, ADR 0017: `book-halliday-fundamentos-en-respostas-v1`).
 *
 *   DATABASE_URL=file:<banco> STORAGE_ROOT=<pasta> AI_BASE_URL=… AI_VISION_MODEL=… \
 *   bun --conditions=react-server run scripts/apply-fis-halliday-en.ts \
 *     [--etapa capturar|aprovar|tudo] [--parte corpo|respostas|ambas] [--sem-visao] [--ia | --contar] [--aplicar]
 *     [--cache <pasta>] [--saida <json>] [--tipos questao,resposta,exemplo,teoria] [--paginas A-B] [--publicacao <id>] [--nova]
 *
 * A publicação já está importada (o supervisor a importa; o id vem de `--publicacao` ou da linha do Calibre 1791 em
 * `/home/chico/lbb-ensaios/fisica/importados.txt`): este script NÃO importa nada. O corpo vem ANTES das respostas (as respostas
 * gravam na questão já aprovada).
 *
 * A visão (nuvem, compatível com OpenAI: AI_BASE_URL, AI_MODEL, AI_VISION_MODEL) só é chamada com `--ia`, e cada leitura fica no
 * cache (`--cache`), chaveada pelo conteúdo da imagem, do modo e do prompt. Sem `--ia`, o script só lê o cache: a leitura que falta
 * fica vazia e o item sai da aprovação (o relatório conta os itens sem leitura). Chave do limite (402, "limit", FREIO) interrompe a
 * passada inteira, e o teto de gasto (`AI_BUDGET_USD`, medido por `AI_COST_LOG`) também.
 *
 * Sem `--aplicar` o script só roda numa cópia do banco (o nome precisa ter "copia"). No banco real, com o app parado e depois de
 * um backup, lendo só o cache (sem IA) — quem roda é o supervisor:
 *
 *   cd apps/web && DATABASE_URL=file:<banco real> STORAGE_ROOT=<storage real> \
 *     mise exec -- bun --conditions=react-server run scripts/apply-fis-halliday-en.ts --etapa tudo --parte ambas --aplicar \
 *     --cache /mnt/bak/LatexBookBank/ensaios/fis-halliday-en-cache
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

// ─── O livro ────────────────────────────────────────────────────────────────

const CALIBRE_ID = "1791";
const IMPORTADOS = "/home/chico/lbb-ensaios/fisica/importados.txt";

interface Livro {
  readonly publicationId: string;
  readonly profile: string;
  readonly answersProfile: string;
  /** As páginas (do PDF) do corpo: do capítulo 1 ao fim do capítulo 44 (depois vêm apêndices e índice). */
  readonly bodyPages: readonly [number, number];
  /** As páginas (do PDF) das respostas dos ímpares. */
  readonly answersPages: readonly [number, number];
  readonly label: string;
}

// ─── Argumentos ─────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

const NO_VISION = flag("sem-visao");
const STAGE = option("etapa") ?? "tudo";
const ALLOW_AI = flag("ia");
/** `--contar`: só conta as leituras que o cache não tem com o código de agora (use com `--etapa capturar`; não aprove). */
const COUNT_ONLY = flag("contar");
const APPLY = flag("aplicar");
const CACHE_DIR = option("cache") ?? "/mnt/bak/LatexBookBank/ensaios/fis-halliday-en-cache";
const OUT = option("saida");
/**
 * `--tipos questao,resposta,teoria`: quais itens a visão lê NESTA rodada (padrão: questao,resposta; o que já está no cache entra de qualquer jeito; "exemplo" e "teoria" são tipos à parte e só se leem se pedidos). Os outros ficam
 * sem leitura (aviso "adiada"), sem gastar a placa e sem gravar nada no cache; a rodada seguinte lê o que faltou, e o que já
 * está no cache vem de graça. 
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
const budgetStopped = new Set<string>();
const THEORY_RESERVE = Number(process.env["AI_THEORY_RESERVE_USD"] ?? "0.18");

/** O teto de gasto da nuvem (US$): o custo medido pelo registro da fila (`AI_COST_LOG`) para a passada quando o teto chega. */
const BUDGET_USD = Number(process.env["AI_BUDGET_USD"] ?? "1.05");
function spentUsd(): number {
  const file = process.env["AI_COST_LOG"];
  if (!file || !existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").reduce((sum, line) => sum + (line.trim() === "" ? 0 : (JSON.parse(line) as { cost?: number }).cost ?? 0), 0);
}

/** O tipo do item pelo prompt (cada tipo tem o seu, com a frase fixa de `halliday-en-prompts.ts`). */
function kindOfRequest(prompt: string | undefined): string {
  if (prompt?.includes("crop of ONE problem")) return "questao";
  if (prompt?.includes("crop of the ANSWER")) return "resposta";
  if (prompt?.includes("crop of ONE sample problem")) return "exemplo";
  return "teoria";
}

/** O conserto determinístico do que a visão leu (tabular com mais células que colunas, `\\left` sem `\\right`, `&` solto): o cache guarda a leitura crua. */
/** A recusa do modelo ("The provided image does not contain…"): só vale quando ele fala do recorte, porque "the image" é palavra de ótica. */
const REFUSAL_CUES = /\b(?:crop|provided|not (?:visible|included|present)|does not (?:contain|show|include)|only (?:contains|shows)|contains only)\b|\bI (?:am sorry|cannot|can't|could not|am unable)\b|\bplease (?:provide|forward|send)\b/i;
const REFUSAL_START = /^\s*\(?(?:The (?:provided |given |current )?(?:image|crop|input)|I(?: am|'m)? (?:sorry|cannot|can't|could not)|Please (?:provide|forward|send)|Sorry|There is no|Unfortunately)/i;
const REFUSAL = { test: (text: string): boolean => REFUSAL_START.test(text) && REFUSAL_CUES.test(text.slice(0, 400)) };

/** O comentário do modelo sobre o recorte ("Since the image provided is a crop…"): o parágrafo cai, e o resto da leitura fica. */
const COMMENTARY = /\b(?:the image provided|the provided image|image provided is a crop|this crop|the crop (?:only|does|contains|shows|is)|(?:is|are) not (?:visible|included|present) in the (?:image|crop)|I (?:cannot|can't|am unable to) (?:provide|transcribe|see))\b/i;

/** O formato do gabarito combinado com o Math Derive: `12\,\mathrm{m/s}` (a unidade em letra reta, separada por `\,`); sem `\rule` de caixa. */
function physicsClean(latex: string): string {
  const paragraphs = latex.split(/\n\s*\n/).filter((block) => !COMMENTARY.test(block.trim()));
  return paragraphs
    .join("\n\n")
    .replace(/^[ \t]*\\(?:rule\{[^}]*\}\{[^}]*\}|hrule|hline)[ \t]*$/gm, "")
    .replace(/(\d|\})\s*\\[ ;:]\s*(\\(?:mathrm|text|si|unit)\b)/g, "$1\\,$2")
    .replace(/[●•]/g, "\\textbullet{}")
    .replace(/\\mathscr\b/g, "\\mathcal")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const repaired = <T extends { readonly latex: string }>(result: T, prompt: string | undefined): T => {
  // A recusa do modelo ("A imagem não contém o exercício…", recorte vazio ou fora do lugar) não é leitura: vira vazio, e a aprovação a deixa de fora.
  if (REFUSAL.test(result.latex)) return { ...result, latex: "" };
  const fixed = repairLatex(physicsClean(result.latex));
  if (kindOfRequest(prompt) !== "questao") return { ...result, latex: fixed };
  const number = /the item numbered (\S+?)(?:,|\s|$)/.exec(prompt ?? "")?.[1] ?? null;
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
      // O teto de gasto: o resto da passada fica SEM leitura (a aprovação o deixa de fora e o relatório o conta), em vez de derrubar a varredura.
      // A teoria é a última da fila: para antes, e deixa a folga (THEORY_RESERVE) para as questões, as respostas e os exemplos que ainda vêm.
      const cap = kind === "teoria" ? BUDGET_USD - THEORY_RESERVE : BUDGET_USD;
      if (spentUsd() >= cap) {
        if (!budgetStopped.has(kind)) {
          budgetStopped.add(kind);
          log(`FREIO (${kind}): o teto de gasto de US$ ${cap.toFixed(2)} foi atingido (${spentUsd().toFixed(4)}); o que falta fica sem leitura`);
        }
        return { latex: "", confidence: null, alternatives: [], providerId: "cache", model: "teto-de-gasto", durationMs: 0 };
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
  const kinds: Record<string, { total: number; visao: number }> = {};
  for (const item of items) {
    const entry = (kinds[item.kind] ??= { total: 0, visao: 0 });
    entry.total++;
    if (item.needsMath) entry.visao++;
  }
  const figures = items.filter((item) => item.kind === "FIGURE").length;
  const unread = items.filter((item) => item.needsMath && (item.mathResult === null || item.mathResult.latex.trim() === "")).length;
  return { kinds, figuras: figures, semLeitura: unread };
}

// ─── Execução ───────────────────────────────────────────────────────────────

function publicationFromList(): string {
  const given = option("publicacao");
  if (given) return given;
  if (!existsSync(IMPORTADOS)) throw new Error(`Sem --publicacao e sem ${IMPORTADOS}: não sei qual é a publicação.`);
  const line = readFileSync(IMPORTADOS, "utf8")
    .split("\n")
    .find((candidate) => candidate.split(" ")[0] === CALIBRE_ID);
  const id = line?.split(" ")[1];
  if (!id) throw new Error(`O Calibre ${CALIBRE_ID} ainda não está em ${IMPORTADOS}.`);
  return id;
}

const PART = option("parte") ?? "ambas";
const livro: Livro = {
  publicationId: publicationFromList(),
  profile: "book-halliday-fundamentos-en-v1",
  answersProfile: "book-halliday-fundamentos-en-respostas-v1",
  bodyPages: [28, 1395],
  answersPages: [1412, 1424],
  label: "Halliday, Resnick e Walker, Fundamentals of Physics",
};
const report: Record<string, unknown> = {};
const t0 = Date.now();
const publicationId = await prepare(livro);
report["publicationId"] = publicationId;
if (STAGE !== "preparar") {
  // O corpo antes das respostas: as respostas gravam na questão que já está aprovada.
  const parts: { name: string; profile: string; range: readonly [number, number] | null }[] = [];
  if (PART === "corpo" || PART === "ambas") parts.push({ name: "corpo", profile: livro.profile, range: livro.bodyPages });
  if (PART === "respostas" || PART === "ambas") parts.push({ name: "respostas", profile: livro.answersProfile, range: livro.answersPages });
  for (const part of parts) {
    const label = `${livro.label} (${part.name})`;
    const sub: Record<string, unknown> = {};
    report[part.name] = sub;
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
}
report["seconds"] = Math.round((Date.now() - t0) / 1000);
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
log("pronto", JSON.stringify(stats));
process.exit(0);
