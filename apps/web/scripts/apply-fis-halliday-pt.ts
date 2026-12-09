import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { startOcr } from "../src/modules/ocr/application/recognize-publication.ts";
import { ocrFilename, withOcrMetadata } from "../src/modules/ocr/domain/ocr-source.ts";
import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { converterRespostas } from "../src/modules/scan/domain/profiles/book-halliday-fundamentos-respostas-v1.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { asStorageKey } from "../src/shared/ports/storage-provider.ts";

/**
 * Os quatro volumes de *Fundamentos de Física* (Halliday e Resnick, 9ª ed. brasileira, em português), da biblioteca "Física":
 * vol. 1 Mecânica, vol. 2 Gravitação, Ondas e Termodinâmica (só imagem: o OCR do app, ADR 0014, dá a camada), vol. 3
 * Eletromagnetismo e vol. 4 Óptica e Física Moderna (escaneados com camada de OCR, de qualidade irregular). Texto e estrutura vêm da
 * camada; **toda a matemática vem da visão**. Cada volume tem uma ou duas varreduras sobre o mesmo PDF, nesta ordem (a aprovação da
 * segunda escreve na questão que a primeira criou):
 *
 *   principal   o volume (`book-halliday-fundamentos-v1`): capítulos, seções, exemplos, testes, perguntas e problemas, figuras. As chaves
 *               são estáveis e levam o número do livro: `QUESTION:<capítulo>:<número>` (problemas), `QUESTION:<capítulo>.P:<número>`
 *               (perguntas), `QUESTION:<capítulo>.T:<número>` (testes) — a numeração do capítulo continua de um volume para o outro;
 *   respostas   as "Respostas dos Testes e das Perguntas e Problemas Ímpares" do fim (`book-halliday-fundamentos-respostas-v1`):
 *               grava a Resposta da questão (ADR 0017). Os vol. 2 e 3 deste PDF não trazem a seção de respostas (o vol. 2 termina no capítulo 20).
 *
 * Uso (de `apps/web`, com `mise exec -- bun --conditions=react-server run`; a IA é a da nuvem:
 * `FILA=fis-halliday-pt source …/ferramentas-sessao/nuvem/env.sh`):
 *
 *   # ENSAIO na cópia do banco (o nome precisa ter "copia"):
 *   DATABASE_URL=file:<cópia> STORAGE_ROOT=<storage> … scripts/apply-fis-halliday-pt.ts ocr <volume>   # só o vol2: reconhece o texto (uma vez)
 *   … scripts/apply-fis-halliday-pt.ts rodar <volume> [--etapa x] [--visao] [--aprovar] [--de N --ate M]
 *   … scripts/apply-fis-halliday-pt.ts limpar <volume> [--etapa x]        # tira comentário do modelo sobre a imagem
 *   … scripts/apply-fis-halliday-pt.ts exportar <volume> <etapa> <cache.json>   # guarda a leitura da visão da última execução
 *   … scripts/apply-fis-halliday-pt.ts exportar-ocr <volume> <cache-dir>        # guarda o PDF pesquisável (vol2)
 *   … scripts/apply-fis-halliday-pt.ts aprovar <volume> [--etapa x]
 *
 *   # NO BANCO REAL, SEM IA (quem roda é o supervisor; app parado, com backup): adota o PDF pesquisável do cache (vol2), varre sem
 *   # visão, devolve a leitura do cache onde chave, tipo, texto e recortes batem, e — só com CONFIRM=yes — aprova.
 *   CONFIRM=yes … scripts/apply-fis-halliday-pt.ts aplicar <volume> <cache-dir> [--etapa x]
 *
 * `<volume>` é `vol1`, `vol2`, `vol3` ou `vol4`. `<cache-dir>` tem um `<volume>-<etapa>.json` por etapa (o que `exportar` grava) e,
 * para o vol2, o `vol2-ocr.pdf`. Nenhuma chamada à IA sai do `aplicar`.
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
}

export const BOOKS: Readonly<Record<string, Book>> = {
  vol1: {
    publicationId: "6e763693-bbc3-4bb0-a0b2-d246039dc19c",
    stages: [
      { id: "principal", profile: "book-halliday-fundamentos-v1", from: 1, to: 355 },
      { id: "respostas", profile: "book-halliday-fundamentos-respostas-v1", from: 1, to: 355 },
    ],
  },
  vol2: {
    publicationId: "feadec31-5837-4c28-b0b8-2688735acf57",
    stages: [
      { id: "principal", profile: "book-halliday-fundamentos-v1", from: 1, to: 290 },
    ],
  },
  vol3: {
    publicationId: "9067d9a3-d1b1-4b43-9f06-7293bde94265",
    stages: [{ id: "principal", profile: "book-halliday-fundamentos-v1", from: 1, to: 355 }],
  },
  vol4: {
    publicationId: "659a4014-0d15-4d4b-80de-5009a2a90456",
    stages: [
      { id: "principal", profile: "book-halliday-fundamentos-v1", from: 1, to: 406 },
      { id: "respostas", profile: "book-halliday-fundamentos-respostas-v1", from: 1, to: 406 },
    ],
  },
};

const [mode, bookName, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const at = rest.indexOf(`--${name}`);
  return at >= 0 ? rest[at + 1] : undefined;
};
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const book = bookName ? BOOKS[bookName] : undefined;
if (!mode || !book) throw new Error("uso: ocr|rodar|limpar|exportar|exportar-ocr|aprovar|aplicar <vol1|vol2|vol3|vol4> …");
const databaseUrl = process.env["DATABASE_URL"] ?? "";
if (mode !== "aplicar" && !databaseUrl.includes("copia")) throw new Error('Fora do `aplicar`, o script só roda numa cópia do banco (o nome precisa ter "copia").');
if (mode === "aplicar" && process.env["CONFIRM"] === "yes" && databaseUrl.includes("copia")) log("aviso: CONFIRM=yes numa cópia — tudo bem, é ensaio");

const deps = scanDeps();
const only = option("etapa");
const stages = book.stages.filter((stage) => only === undefined || stage.id === only);

/**
 * O reconhecimento de texto do livro (ADR 0014): feito uma vez. Com o PDF pesquisável do ensaio no cache (`<livro>-ocr.pdf`),
 * o `aplicar` o ADOTA como fonte em vez de reconhecer de novo — a camada é a mesma do ensaio, e a leitura da visão casa pelo
 * texto dela. Sem ele, roda o `ocrmypdf` (CPU, sem IA).
 */
async function ensureOcr(cacheDir: string | null): Promise<void> {
  if (bookName !== "vol2") return log("ocr: este volume já tem camada de texto (só o vol2 é só imagem)");
  const ocr = ocrDeps();
  const current = await ocr.store.read(book!.publicationId);
  if (current === null) throw new Error("publicação inexistente");
  if (current.original !== null) {
    log("ocr: o livro já tem a versão pesquisável");
    return;
  }
  const cached = cacheDir === null ? null : path.join(cacheDir, `${bookName}-ocr.pdf`);
  if (cached !== null && existsSync(cached) && current.source !== null) {
    const content = new Uint8Array(readFileSync(cached));
    const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: ocrFilename(current.source.filename) });
    await ocr.store.swapSource({
      publicationId: current.publicationId,
      workspaceId: current.workspaceId,
      expectedSourceAssetId: current.source.assetId,
      originalAssetId: current.source.assetId,
      stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
      filename: ocrFilename(current.source.filename),
      metadataJson: withOcrMetadata(null, { originalAssetId: current.source.assetId, languages: "por", engine: "ocrmypdf (PDF do ensaio, do cache)", pages: 0, recognizedPages: 0, createdAt: new Date().toISOString() }),
    });
    log(`ocr: PDF pesquisável do cache adotado (${cached})`);
    return;
  }
  const { job } = await startOcr(ocr, { publicationId: book!.publicationId, languages: "por" });
  log("ocr: ocrmypdf começou", job.state);
  for (;;) {
    const now = ocr.jobs.get(book!.publicationId);
    if (!now || (now.state !== "PREPARING" && now.state !== "RECOGNIZING" && now.state !== "SAVING")) {
      if (now?.state !== "DONE") throw new Error(`o OCR terminou em ${now?.state}: ${now?.error ?? ""}`);
      log("ocr: pronto", `${now.pagesDone}/${now.pagesTotal} páginas`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10000));
  }
}

async function waitFor(runId: string): Promise<void> {
  while (isInProgress((await deps.store.findRun(runId))!.state)) await new Promise((resolve) => setTimeout(resolve, 4000));
  const done = await deps.store.findRun(runId);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${runId} terminou em ${done?.state}: ${done?.error ?? ""}`);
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
  for (const skipped of approval.skipped) reasons[skipped.reason.slice(0, 140)] = (reasons[skipped.reason.slice(0, 140)] ?? 0) + 1;
  log("aprovação", JSON.stringify(approval.summary), "de fora:", approval.skipped.length, JSON.stringify(reasons).slice(0, 6000), "marcadas:", approval.flagged.length);
  return approval;
}

async function runStage(stage: Stage, vision: boolean, cachedIn: readonly ScanItem[] | null, approveToo: boolean) {
  let cached = cachedIn;
  // --nova: uma execução nova (o perfil mudou), que herda as leituras da visão da execução com mais leituras, pelo par chave+texto.
  // A visão só roda depois, no que ficou sem leitura: a nova começa sem visão, recebe as leituras e retoma com ela.
  const fresh = flag("nova");
  if (fresh && cached === null) {
    let best: readonly ScanItem[] = [];
    for (const entry of (await deps.store.listRuns(book!.publicationId)).filter((e) => e.profileId === stage.profile)) {
      const read = (await deps.store.listItems(entry.id)).filter((item) => item.mathResult !== null);
      if (read.length > best.length) best = read;
    }
    cached = best;
  }
  const { run, reused } = await startScan(deps, {
    forceNew: fresh,
    publicationId: book!.publicationId,
    profileId: stage.profile,
    pageFrom: Number(option("de") ?? stage.from),
    pageTo: Number(option("ate") ?? stage.to),
    recognizeMath: vision && !fresh ? "auto" : "never",
  });
  log(`${stage.id}: execução ${run.id.slice(0, 8)}${reused ? " (reaproveitada)" : ""}`);
  await waitFor(run.id);
  let items = await deps.store.listItems(run.id);
  if (cached) {
    const carry = carryRecognition(cached as ScanItem[], items);
    if (carry.changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: carry.changed, deletedIds: [] });
    items = await deps.store.listItems(run.id);
    // A leitura que ficou vazia (o recorte não tinha o item) não vira questão sem enunciado: o item é rejeitado.
    const empty = items.filter((item) => item.mathResult !== null && (item.mathResult.latex ?? "").trim() === "" && item.needsMath && ["EXERCISE", "EXAMPLE", "CONTENT"].includes(item.kind) && item.reviewState !== "REJECTED");
    if (empty.length > 0) await deps.store.saveItemChanges(run.id, { upserts: empty.map((item) => ({ ...item, reviewState: "REJECTED" as const })), deletedIds: [] });
    log(`${stage.id}: ${empty.length} itens de leitura vazia rejeitados`);
    items = await deps.store.listItems(run.id);
    log(`${stage.id}: leituras devolvidas ${carry.carried}, sem item que as receba ${carry.dropped}`);
  }
  if (fresh && vision && items.some((item) => item.needsMath && item.mathResult === null && item.reviewState !== "REJECTED")) {
    log(`${stage.id}: a visão lê só o que ficou sem leitura`);
    await prisma.scanRun.update({ where: { id: run.id }, data: { settingsJson: JSON.stringify({ ...run.settings, recognizeMath: "auto" }), state: "QUEUED", cancelRequested: false, error: null, finishedAt: null } });
    deps.runner.ensure(run.id);
    await waitFor(run.id);
    items = await deps.store.listItems(run.id);
  }
  const needing = items.filter((item) => item.needsMath);
  const stillNeed = needing.filter((item) => item.mathResult === null).length;
  log(`${stage.id}: ${items.length} itens`, JSON.stringify(count(items)), `needsMath ${needing.length}, sem leitura ${stillNeed}`);
  if (approveToo) await approve(run.id);
  return run.id;
}

/**
 * As respostas lidas em recortes de coluna trazem `Capítulo N` e `Lista T|P|PR`; troca-as pelo código da lista (`Exercícios 5.T`,
 * `5.P`, `5`), na ordem de leitura. Não faz nada nas outras etapas; repetir não muda nada.
 */
async function convertAnswers(stage: Stage): Promise<void> {
  if (stage.id !== "respostas") return;
  const run = (await deps.store.listRuns(book!.publicationId)).filter((entry) => entry.profileId === stage.profile).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) return;
  let chapter: string | null = null;
  const changed: ScanItem[] = [];
  for (const item of [...(await deps.store.listItems(run.id))].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (item.mathResult?.latex === undefined || item.mathResult === null) continue;
    const converted = converterRespostas(item.mathResult.latex, chapter);
    chapter = converted.chapter;
    if (converted.text !== item.mathResult.latex) changed.push({ ...item, mathResult: { ...item.mathResult, latex: converted.text } });
  }
  if (changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: changed, deletedIds: [] });
  log(`${stage.id}: ${changed.length} recortes com o código da lista (Exercícios N.T, N.P, N)`);
}

if (mode === "ocr") {
  await ensureOcr(rest[0] ?? null);
} else if (mode === "exportar-ocr") {
  // Guarda o PDF pesquisável do livro no cache, para o `aplicar` no real o adotar.
  const [dir] = rest;
  if (!dir) throw new Error("uso: exportar-ocr <livro> <cache-dir>");
  const current = await ocrDeps().store.read(book.publicationId);
  if (!current?.source || current.original === null) throw new Error("o livro ainda não tem a versão pesquisável");
  const stored = await ocrDeps().storage.get(asStorageKey(current.source.storageKey));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${bookName}-ocr.pdf`), stored.content);
  log(`PDF pesquisável guardado em ${dir}/${bookName}-ocr.pdf`);
} else if (mode === "rodar") {
  for (const stage of stages) await runStage(stage, flag("visao"), null, flag("aprovar"));
} else if (mode === "converter") {
  for (const stage of stages) await convertAnswers(stage);
} else if (mode === "limpar") {
  // Tira da leitura da visão o comentário sobre a imagem ("A imagem fornecida não contém…"), que não é texto do livro.
  const META = /^\s*(A imagem|O recorte|Esta imagem|Na imagem|Não há (nenhum )?(texto|item)|Nenhum item)\b.*$|imagem fornecida|recorte fornecido|não contém (o )?(número|item|enunciado)|transcrevo o conteúdo/i;
  for (const stage of stages) {
    const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile);
    const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!run) continue;
    const changed: ScanItem[] = [];
    for (const item of await deps.store.listItems(run.id)) {
      const result = item.mathResult;
      if (result !== null && (result.latex ?? "").trim() === "" && item.needsMath && ["EXERCISE", "EXAMPLE", "CONTENT"].includes(item.kind) && item.reviewState !== "REJECTED") {
        changed.push({ ...item, reviewState: "REJECTED" as const });
        continue;
      }
      if (!result?.latex) continue;
      const kept = result.latex.split("\n").filter((line) => !META.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
      if (kept !== result.latex) changed.push({ ...item, mathResult: { ...result, latex: kept }, ...(kept === "" ? { reviewState: "REJECTED" as const } : {}) });
    }
    if (changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: changed, deletedIds: [] });
    log(`${stage.id}: ${changed.length} leituras limpas de comentário sobre a imagem`);
  }
} else if (mode === "aprovar") {
  // Aprova, na cópia, a última execução de cada etapa (depois de a visão ter lido e do `exportar`).
  for (const stage of stages) {
    const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile && run.state === "READY_FOR_REVIEW");
    const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!run) throw new Error(`nenhuma execução pronta de ${stage.profile}`);
    await convertAnswers(stage);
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
  await convertAnswers(stage);
  const items = (await deps.store.listItems(run.id)).filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(items));
  log(`${items.length} leituras guardadas em ${file}`);
} else if (mode === "aplicar") {
  const [dir] = rest;
  if (!dir) throw new Error("uso: aplicar <livro> <cache-dir>");
  const confirm = process.env["CONFIRM"] === "yes";
  await ensureOcr(dir);
  for (const stage of stages) {
    const file = path.join(dir, `${bookName}-${stage.id}.json`);
    if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
    await runStage(stage, false, JSON.parse(readFileSync(file, "utf8")) as ScanItem[], confirm);
    if (!confirm) log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
  }
} else {
  throw new Error("modo: ocr | rodar | converter | limpar | aprovar | exportar | exportar-ocr | aplicar");
}
process.exit(0);
