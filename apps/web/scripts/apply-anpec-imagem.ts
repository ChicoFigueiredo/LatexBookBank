import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { visionRecognizer } from "../src/infrastructure/composition.ts";
import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { BlankRegionError } from "../src/modules/scan/application/pdf-document.ts";
import { recognizeItem, visionDpiOf, visionPromptOf } from "../src/modules/scan/application/math-recognition.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { cleanReading, normalizeLead } from "../src/modules/scan/domain/profiles/alglin-en-kit.ts";
import { printedDashLead, stripUnreadNumber } from "../src/modules/scan/domain/reading-pool.ts";
import { simonAnswersToBlocks } from "../src/modules/scan/domain/profiles/book-simon-blume-respostas-v1.ts";
import { visionPromptFor } from "../src/modules/scan/domain/vision-prompts.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { storageKeyOfAsset } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";
import { ocrFilename, withOcrMetadata } from "../src/modules/ocr/domain/ocr-source.ts";
import { asStorageKey } from "../src/shared/ports/storage-provider.ts";

/**
 * Os 4 livros de Matemática da ANPEC que são SÓ IMAGEM (biblioteca ANPEC Matemática): Simon & Blume, Ávila vol. 1 e 3, Hadley. Mesmo caminho dos
 * escaneados de Álgebra Linear (Strang/Lang, `apply-alglin-escaneados-en.ts`, ADR 0014 + 0017 + 0022): o OCR do app dá a camada, a varredura com o
 * perfil do livro acha a estrutura nela, a visão lê cada exercício inteiro, e a página de respostas é uma varredura própria que grava a Resposta.
 *
 *   ocr         `ocr-publication.ts <id> <lingua>` antes de tudo (uma vez por livro)
 *   rodar       varre (sem visão; com --visao, lê pela IA; com --aprovar, aprova na cópia)  [--etapa x] [--ate <página>] [--nova: não reaproveita a execução anterior]
 *   exportar    junta a leitura da visão da última execução ao cache.json (lotes de páginas: --de/--ate) <livro> <etapa> <cache.json>
 *   religar     leituras já feitas (<hash>.png + <hash>.txt, a pasta do leitor) religadas ao recorte de mesmos bytes: grava o cache <livro>-<etapa>.json e, em
 *               <pasta-faltas>, os recortes que ainda faltam ler.  religar <livro> principal <cache.json> <pasta-faltas> [<pasta-de-leituras>…]
 *   instalar    instala na cópia o PDF reconhecido de <cache-dir>/<livro>-ocr.pdf (o OCR direto, ver anpec/imagem-mat-ocr-direto.sh)
 *   pdf         copia o PDF reconhecido (o OCR) da cópia para <cache-dir>/<livro>-ocr.pdf      <livro> <cache-dir>
 *   aplicar     NO BANCO REAL, SEM IA (supervisor, app parado, com backup): instala o PDF reconhecido do cache, varre sem visão, devolve a leitura do cache e,
 *               só com CONFIRM=yes, aprova.                                                   CONFIRM=yes … aplicar <livro> <cache-dir> [--etapa x]
 *
 * `<cache-dir>` tem um `<livro>-<etapa>.json` por etapa e o `<livro>-ocr.pdf`. Uso (de `apps/web`, `bun --conditions=react-server run`), com as variáveis
 * de /home/chico/lbb-ensaios/anpec/roda-imagem-mat.sh.
 */

interface Stage {
  readonly id: "principal" | "respostas";
  readonly profile: string;
  readonly from: number;
  readonly to: number;
}

interface Book {
  readonly publicationId: string;
  readonly stages: readonly Stage[];
  /** O idioma do livro: define os separadores de número e a língua do OCR. */
  readonly language: "eng" | "por";
  readonly pages: number;
}

export const BOOKS: Readonly<Record<string, Book>> = {
  // As páginas (numeração do PDF) saem da leitura da camada reconhecida; ver o arquivo de progresso.
  simon: {
    publicationId: "003cacf7-5a22-44da-b3b5-1d8f7204bd35",
    language: "eng",
    pages: 898,
    stages: [
      { id: "principal", profile: "book-simon-blume-v1", from: 1, to: 813 },
      { id: "respostas", profile: "book-simon-blume-respostas-v1", from: 877, to: 898 },
    ],
  },
  // Ávila vol. 1 (Calibre 3374): a planta de página (`avila-calculo-layout.json`) vai da p. 16 à p. 312; o resto é tabela e índice.
  avila1: {
    publicationId: "c864ae50-d2ad-4c0c-99bd-4ccfca251997",
    language: "por",
    pages: 326,
    stages: [
      { id: "principal", profile: "book-avila-calculo-v1", from: 16, to: 318 },
      { id: "respostas", profile: "book-avila-calculo-respostas-v1", from: 16, to: 318 },
    ],
  },
  // Ávila vol. 3 (Calibre 3375): a planta `avila-calculo3-layout.json`, mesma estrutura do vol. 1.
  avila3: {
    publicationId: "b82ed238-d055-41c5-8e36-b71d31378da4",
    language: "por",
    pages: 238,
    stages: [
      { id: "principal", profile: "book-avila-calculo3-v1", from: 12, to: 238 },
      { id: "respostas", profile: "book-avila-calculo3-respostas-v1", from: 12, to: 238 },
    ],
  },
  // O Hadley não tem respostas; o índice começa na p. 293.
  hadley: {
    publicationId: "20011de2-90b9-4416-8cc2-58b70940f547",
    language: "eng",
    pages: 298,
    stages: [{ id: "principal", profile: "book-hadley-linear-algebra-v1", from: 1, to: 292 }],
  },
};

const [mode, bookName, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = rest.indexOf(`--${name}`);
  return at >= 0 ? rest[at + 1] : undefined;
};
/** O número do exercício do Ávila na primeira linha da leitura ("12. Mostre que…"): só o número com ponto, e o resto é o enunciado. */
function plainLead(reading: string): { readonly number: string; readonly body: string } | null {
  const lead = /^\s*(\$\s*)?\*?\s*(\d{1,3})\s*[.,]\s*/.exec(reading);
  if (lead === null) return null;
  let body = reading.slice(lead[0].length);
  // Só o "$" que abriu em volta do número é consumido: o que vem depois do número abre a fórmula do enunciado.
  if (lead[1] !== undefined) body = body.startsWith("$") ? body.slice(1) : `$${body}`;
  return { number: String(Number.parseInt(lead[2]!, 10)), body: body.trim() };
}

const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const book = bookName ? BOOKS[bookName] : undefined;
if (!mode || !book) throw new Error("uso: rodar|exportar|aprovar|aplicar <simon|avila1|avila3|hadley> …");
const databaseUrl = process.env["DATABASE_URL"] ?? "";
if (mode !== "aplicar" && !databaseUrl.includes("copia")) throw new Error('Fora do `aplicar`, o script só roda numa cópia do banco (o nome precisa ter "copia").');
if (mode === "aplicar" && process.env["CONFIRM"] === "yes" && databaseUrl.includes("copia")) log("aviso: CONFIRM=yes numa cópia — tudo bem, é ensaio");

const deps = scanDeps();
const only = option("etapa");
const upTo = option("ate") ? Number(option("ate")) : null;
const fromPage = option("de") ? Number(option("de")) : null;
const stages = book.stages.filter((stage) => only === undefined || stage.id === only);

async function waitFor(runId: string): Promise<void> {
  while (isInProgress((await deps.store.findRun(runId))!.state)) await new Promise((resolve) => setTimeout(resolve, 4000));
  const done = await deps.store.findRun(runId);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${runId} terminou em ${done?.state}: ${done?.error ?? ""}`);
}

/** O inglês usa ponto decimal e vírgula de milhar; o português do banco já é vírgula e ponto. */
async function bookNumbers(): Promise<void> {
  const english = book!.language === "eng";
  await prisma.publication.update({ where: { id: book!.publicationId }, data: { language: book!.language, decimalSeparator: english ? "." : ",", thousandsSeparator: english ? "," : "." } });
}

/**
 * Instala no livro o PDF reconhecido pelo OCR do app (`<cache>/<livro>-ocr.pdf`), como a ação "Reconhecer texto" faria: o
 * original continua no acervo, e o pesquisável passa a ser o PDF fonte. Não faz nada se o livro já foi reconhecido.
 */
async function installOcr(cacheDir: string): Promise<void> {
  const ocr = ocrDeps();
  const current = await ocr.store.read(book!.publicationId);
  if (!current?.source) throw new Error("o livro não tem PDF fonte");
  if (current.original !== null) return log("o livro já tem o PDF reconhecido");
  const file = path.join(cacheDir, `${bookName}-ocr.pdf`);
  if (!existsSync(file)) throw new Error(`falta o PDF reconhecido: ${file}`);
  const content = new Uint8Array(readFileSync(file));
  const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: ocrFilename(current.source.filename) });
  const swapped = await ocr.store.swapSource({
    publicationId: current.publicationId,
    workspaceId: current.workspaceId,
    expectedSourceAssetId: current.source.assetId,
    originalAssetId: current.source.assetId,
    stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
    filename: ocrFilename(current.source.filename),
    metadataJson: withOcrMetadata(null, { originalAssetId: current.source.assetId, languages: book!.language, engine: "ocrmypdf (PDF reconhecido guardado no cache)", pages: book!.pages, recognizedPages: book!.pages, createdAt: new Date().toISOString() }),
  });
  log(`PDF reconhecido instalado (asset ${swapped.assetId.slice(0, 8)})`);
}

const count = (items: readonly ScanItem[]) => {
  const byKind: Record<string, number> = {};
  for (const item of items) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  return byKind;
};

async function approve(runId: string) {
  const items = await deps.store.listItems(runId);
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store: deps.store, newId: () => crypto.randomUUID() }, runId, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
  }
  const approval = await approveScan({ store: deps.store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
  const reasons: Record<string, number> = {};
  for (const skipped of approval.skipped) reasons[skipped.reason.slice(0, 90)] = (reasons[skipped.reason.slice(0, 90)] ?? 0) + 1;
  log("aprovação", JSON.stringify(approval.summary), "de fora:", approval.skipped.length, JSON.stringify(reasons).slice(0, 900), "marcadas:", approval.flagged.length);
  return approval;
}

async function runStage(stage: Stage, vision: boolean, cached: readonly ScanItem[] | null, approveToo: boolean) {
  await bookNumbers();
  const { run, reused } = await startScan(deps, {
    publicationId: book!.publicationId,
    profileId: stage.profile,
    pageFrom: fromPage !== null ? Math.max(stage.from, fromPage) : stage.from,
    pageTo: upTo !== null ? Math.min(stage.to, upTo) : stage.to,
    recognizeMath: vision ? "auto" : "never",
    forceNew: mode === "aplicar" || flag("nova"),
  });
  log(`${stage.id}: execução ${run.id.slice(0, 8)}${reused ? " (reaproveitada)" : ""}`);
  await waitFor(run.id);
  let items = await deps.store.listItems(run.id);
  if (cached) {
    const carry = carryRecognition(cached as ScanItem[], items);
    if (carry.changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: carry.changed, deletedIds: [] });
    items = await deps.store.listItems(run.id);
    log(`${stage.id}: leituras devolvidas ${carry.carried}, sem item que as receba ${carry.dropped}`);
  }
  const needing = items.filter((item) => item.needsMath);
  const stillNeed = needing.filter((item) => item.mathResult === null).length;
  log(`${stage.id}: ${items.length} itens`, JSON.stringify(count(items)), `needsMath ${needing.length}, sem leitura ${stillNeed}`);
  if (stillNeed > 0) log(`${stage.id}: sem leitura:`, needing.filter((item) => item.mathResult === null).map((item) => item.key).slice(0, 40).join(" "));
  if (approveToo) await approve(run.id);
  return run.id;
}

if (mode === "rodar") {
  for (const stage of stages) await runStage(stage, flag("visao"), null, flag("aprovar"));
} else if (mode === "aprovar") {
  // Aprova, na cópia, a última execução de cada etapa (depois de a visão ter lido e do `exportar`).
  for (const stage of stages) {
    const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile && run.state === "READY_FOR_REVIEW");
    const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!run) throw new Error(`nenhuma execução pronta de ${stage.profile}`);
    log(`${stage.id}: aprovando a execução ${run.id.slice(0, 8)}`);
    await approve(run.id);
  }
} else if (mode === "exportar") {
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: exportar <livro> <etapa> <cache.json>");
  const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile);
  const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  let discarded = 0;
  const items = (await deps.store.listItems(run.id))
    .filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")))
    .flatMap((item) => {
      if (item.mathResult === null) return [item];
      const cleaned = cleanReading(item.mathResult.latex);
      const exerciseNumber = item.kind === "EXERCISE" && /^QUESTION:[^:]+:\d+$/.test(item.key) ? item.key.split(":")[2]! : null;
      const clean =
        cleaned === null
          ? null
          : stage.id === "respostas"
            ? simonAnswersToBlocks(cleaned)
            : exerciseNumber !== null
              ? normalizeLead(cleaned, exerciseNumber)
              : cleaned;
      if (clean === null) {
        discarded += 1;
        return [];
      }
      return [clean === item.mathResult.latex ? item : { ...item, mathResult: { ...item.mathResult, latex: clean } }];
    });
  if (discarded > 0) log(`${discarded} leituras eram só comentário do modelo ou diziam que o item não está no recorte: descartadas`);
  mkdirSync(path.dirname(file), { recursive: true });
  // O livro é lido em lotes de páginas (cada lote é uma execução): o cache junta os lotes, e a leitura nova de uma chave substitui a antiga.
  const merged = new Map<string, ScanItem>();
  if (existsSync(file)) for (const old of JSON.parse(readFileSync(file, "utf8")) as ScanItem[]) merged.set(old.key, old);
  for (const item of items) merged.set(item.key, item);
  writeFileSync(file, JSON.stringify([...merged.values()]));
  log(`${items.length} leituras desta execução; ${merged.size} no cache ${file}`);
} else if (mode === "religar") {
  // Leituras feitas por quem lê os recortes (a assinatura Claude, sem a IA do Hub): cada leitura é de um recorte (<hash>.png + <hash>.txt), e o recorte de agora
  // com os mesmos bytes recebe a mesma leitura. A primeira linha da leitura é o número impresso ("7-55."), conferido com o do item: o que não confere fica sem
  // leitura. O que falta vai para <pasta-faltas>/<hash>.png|json. Só o EXERCISE vai à visão (o ITEM "(a)" e a figura ficam no texto do problema).
  const [stageId, file, faltas, ...dirs] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file || !faltas) throw new Error("uso: religar <livro> principal|respostas <cache.json> <pasta-faltas> [<pasta-de-leituras>…]");
  // Ávila: o número impresso é "N." (sem hífen), a instrução do intervalo vem por último nas regiões (`instructionRegions`) e entra na frente do enunciado, e
  // a leitura de um bloco de respostas leva "Exercícios <seção>" na frente para a aprovação repartir por número.
  const plain = bookName!.startsWith("avila");
  const answersStage = stage.id === "respostas";
  const run = (await deps.store.listRuns(book.publicationId)).filter((entry) => entry.profileId === stage.profile && entry.state === "READY_FOR_REVIEW").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução pronta de ${stage.profile}`);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const pool = new Map<string, string>();
  for (const dir of [...dirs, faltas]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".txt"))) {
      const png = path.join(dir, name.replace(/\.txt$/, ".png"));
      if (!existsSync(png)) continue;
      const text = readFileSync(path.join(dir, name), "utf8").trim();
      if (text !== "") pool.set(sha(readFileSync(png)), text);
    }
  }
  log(`${pool.size} leituras com recorte no índice`);
  const key = await storageKeyOfAsset(run.sourceAssetId);
  if (!key) throw new Error("o PDF fonte da execução não está no acervo");
  const pdf = await deps.opener.open((await deps.storage.get(asStorageKey(key))).content);
  mkdirSync(faltas, { recursive: true });
  const targets = (await deps.store.listItems(run.id)).filter((item) => item.kind === (answersStage ? "ANSWER" : "EXERCISE") && item.needsMath);
  const out: ScanItem[] = [];
  const missing: string[] = [];
  const divergent: { key: string; esperado: string; lido: string }[] = [];
  const written = new Set<string>();
  for (const item of targets) {
    const printed = String(item.metadata["printed"] ?? "");
    const prompt = visionPromptOf(item) ?? "";
    const dpi = visionDpiOf(item);
    const parts: (string | null)[] = [];
    for (const region of item.regions) {
      let image: Uint8Array;
      try {
        image = await pdf.renderRegion(region.pageNumber, region.box, dpi);
      } catch (error) {
        if (error instanceof BlankRegionError) continue;
        throw error;
      }
      const hash = sha(image);
      const text = pool.get(hash) ?? null;
      parts.push(text);
      if (text === null && !written.has(hash)) {
        written.add(hash);
        writeFileSync(path.join(faltas, `${hash}.png`), image);
        // O papel do recorte (Ávila): o exercício, a continuação dele na página seguinte, a instrução do intervalo ou a faixa de um bloco de respostas.
        const at = parts.length - 1;
        const papel = answersStage ? `faixa ${at + 1} de ${item.regions.length}` : at >= item.regions.length - Number(item.metadata["instructionRegions"] ?? 0) ? "instrucao" : at > 0 ? "continuacao" : "exercicio";
        writeFileSync(path.join(faltas, `${hash}.json`), JSON.stringify({ key: hash, item: item.key, esperado: printed, regiao: parts.length, papel, pagina: region.pageNumber, prompt, image: `${hash}.png`, camada: item.text }, null, 1));
      }
    }
    if (parts.length === 0 || parts.some((part) => part === null)) {
      missing.push(item.key);
      continue;
    }
    if (answersStage) {
      // Cada faixa do bloco é lida inteira, uma resposta por linha com o número impresso; o bloco é a junção das faixas, e a seção vai na frente.
      const block = cleanReading(`Exercícios ${String(item.metadata["answerGroup"] ?? item.number ?? "")}\n${parts.map((part) => part!.trim()).filter((part) => !/^\\fbox\{\?\}$/.test(part)).join("\n")}`);
      if (block === null) missing.push(item.key);
      else out.push({ ...item, mathResult: { latex: block, confidence: null, alternatives: [], providerId: "leitor-claude", model: "claude", durationMs: 0, recognizedAt: new Date().toISOString() } });
      continue;
    }
    const instructionCount = plain ? Number(item.metadata["instructionRegions"] ?? 0) : 0;
    const bodyParts = parts.slice(0, parts.length - instructionCount) as string[];
    const instruction = parts.slice(parts.length - instructionCount).map((part) => part!.trim()).filter((part) => part !== "").join(" ");
    // O recorte de continuação (a página seguinte) vem com "?" no lugar do número, e o que ele traz só de "figura" sai.
    const joined = bodyParts.map((part, at) => (at === 0 ? part : stripUnreadNumber(part))).filter((part, at) => at === 0 || !/^\s*\\fbox\{\?\}\s*$/.test(part)).join("\n\n");
    const lead = plain ? plainLead(joined) : printedDashLead(joined);
    if (lead === null || lead.number !== printed) {
      divergent.push({ key: item.key, esperado: printed, lido: lead === null ? "(sem número)" : lead.number });
      continue;
    }
    const clean = lead.body === "" ? null : cleanReading(`${item.number}. ${instruction === "" ? "" : `${instruction}\n`}${lead.body}`);
    if (clean === null || clean === "") {
      missing.push(item.key);
      continue;
    }
    out.push({ ...item, mathResult: { latex: clean, confidence: null, alternatives: [], providerId: "leitor-claude", model: "claude", durationMs: 0, recognizedAt: new Date().toISOString() } });
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  log(`${targets.length} exercícios na execução ${run.id.slice(0, 8)}: ${out.length} com leitura (por imagem), ${missing.length} sem leitura, ${divergent.length} com número divergente; ${written.size} recortes a ler em ${faltas}`);
  if (divergent.length > 0) log("divergentes:", JSON.stringify(divergent.slice(0, 30)));
  log("sem leitura:", missing.join(" "));
  writeFileSync(path.join(path.dirname(file), `${bookName}-religar.json`), JSON.stringify({ semLeitura: missing, divergentes: divergent }, null, 1));
} else if (mode === "criterio") {
  // Mede o critério de visão: lê pela visão uma amostra dos itens que o critério MANDOU à visão e dos que NÃO mandou.
  const [stageId, file] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file) throw new Error("uso: criterio <livro> <etapa> <saida.json> [--n 40]");
  const perGroup = Number(option("n") ?? 40);
  const vision = visionRecognizer();
  if (vision === null) throw new Error("sem IA de visão configurada (AI_BASE_URL e AI_VISION_MODEL)");
  const run = (await deps.store.listRuns(book.publicationId)).filter((entry) => entry.profileId === stage.profile).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução de ${stage.profile}`);
  const kinds = new Set(["EXERCISE", "CONTENT", "EXAMPLE", "SUBSECTION"]);
  const textual = (await deps.store.listItems(run.id)).filter((item) => kinds.has(item.kind) && item.regions.length > 0 && item.text.length > 25);
  let seed = 20261208;
  const shuffle = <T,>(list: readonly T[]): T[] => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const j = seed % (i + 1);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  };
  const chosen = [...shuffle(textual.filter((item) => item.needsMath)).slice(0, perGroup), ...shuffle(textual.filter((item) => !item.needsMath)).slice(0, perGroup)];
  const stored = await deps.storage.get(asStorageKey((await storageKeyOfAsset(run.sourceAssetId))!));
  const pdf = await deps.opener.open(stored.content);
  const out: unknown[] = [];
  for (const item of chosen) {
    const name = (item.metadata["visionPrompt"] as string | undefined) ?? (item.kind === "EXERCISE" ? "simon-item" : "simon-item");
    const prompt = visionPromptFor(name, item.number);
    const started = Date.now();
    try {
      const result = await recognizeItem(vision.recognizer, pdf, item, () => new Date(), [], undefined, prompt, visionDpiOf(item));
      out.push({ key: item.key, kind: item.kind, flagged: item.needsMath, reasons: item.metadata["visionReasons"] ?? [], layer: item.text, vision: result.latex, ms: Date.now() - started });
    } catch (error) {
      out.push({ key: item.key, kind: item.kind, flagged: item.needsMath, layer: item.text, error: String(error), ms: Date.now() - started });
    }
    log(`criterio ${out.length}/${chosen.length}`, item.key);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 1));
  log(`${out.length} leituras em ${file}`);
} else if (mode === "instalar") {
  // Instala, na cópia, o PDF reconhecido de <cache-dir>/<livro>-ocr.pdf (o OCR direto do ocrmypdf), como a ação "Reconhecer texto" faria.
  const [dir] = rest;
  if (!dir) throw new Error("uso: instalar <livro> <cache-dir>");
  await installOcr(dir);
} else if (mode === "pdf") {
  // Guarda o PDF reconhecido (a fonte atual da cópia, depois do OCR) no cache, para o `aplicar` do banco real.
  const [dir] = rest;
  if (!dir) throw new Error("uso: pdf <livro> <cache-dir>");
  const current = await ocrDeps().store.read(book.publicationId);
  if (!current?.source || current.original === null) throw new Error("o livro ainda não tem o PDF reconhecido (rode o OCR antes)");
  const stored = await deps.storage.get(asStorageKey((await storageKeyOfAsset(current.source.assetId))!));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${bookName}-ocr.pdf`), stored.content);
  log(`PDF reconhecido guardado em ${dir}/${bookName}-ocr.pdf (${stored.content.byteLength} bytes)`);
} else if (mode === "aplicar") {
  const [dir] = rest;
  if (!dir) throw new Error("uso: aplicar <livro> <cache-dir>");
  const confirm = process.env["CONFIRM"] === "yes";
  if (confirm) await installOcr(dir);
  for (const stage of stages) {
    const file = path.join(dir, `${bookName}-${stage.id}.json`);
    if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
    if (!confirm) log("ensaio: sem CONFIRM=yes o PDF reconhecido não é instalado, e a varredura é a do PDF só imagem");
    await runStage(stage, false, JSON.parse(readFileSync(file, "utf8")) as ScanItem[], confirm);
    if (!confirm) log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
  }
} else {
  throw new Error("modo: rodar | aprovar | criterio | exportar | religar | instalar | pdf | aplicar");
}
process.exit(0);
