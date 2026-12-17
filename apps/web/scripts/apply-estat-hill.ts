import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "../src/infrastructure/database/sqlite/client.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { cleanReading, normalizeLead } from "../src/modules/scan/domain/profiles/alglin-en-kit.ts";
import { printedLead, stripUnreadNumber } from "../src/modules/scan/domain/reading-pool.ts";
import { BlankRegionError } from "../src/modules/scan/application/pdf-document.ts";
import { visionDpiOf, visionPromptOf } from "../src/modules/scan/application/math-recognition.ts";
import { storageKeyOfAsset } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { asStorageKey } from "../src/shared/ports/storage-provider.ts";
import { hillAnswersToBlocks } from "../src/modules/scan/domain/profiles/book-hill-respostas-v1.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";
import { ocrFilename, withOcrMetadata } from "../src/modules/ocr/domain/ocr-source.ts";

/**
 * Os livros de Estatística/Econometria **só imagem** da biblioteca ANPEC Estatística (ADR 0025): o app reconhece o texto
 * (ADR 0014, `ocrmypdf`) e a camada serve só à estrutura; o exercício e a matemática vêm da visão. Hoje: Hill, Griffiths e Lim
 * (*Principles of Econometrics*, 3ª ed.). Cada livro tem duas varreduras sobre o mesmo PDF, nesta ordem (a aprovação da segunda
 * escreve na questão que a primeira criou):
 *
 *   principal   capítulos, blocos "N.k Exercises" e exercícios (`book-hill-econometrics-v1`; o número vem da tinta da margem);
 *   respostas   o Apêndice D, "Answers to Selected Exercises" (`book-hill-respostas-v1`): grava a Resposta (ADR 0017).
 *
 * O texto é inglês (ponto decimal, vírgula de milhar): o modo `rodar`/`aplicar` acerta a publicação (`decimalSeparator`).
 * A leitura do exercício começa pelo número impresso na margem: `exportar` o confere com a sequência da captura e escreve
 * `<cache>/<livro>-conferencia.json` (confirmados, divergentes, ilegíveis). A divergente é descartada (o item fica sem
 * leitura, na revisão) e a ilegível entra, com a ressalva no relatório.
 *
 * Uso (de `apps/web`, com `bun --conditions=react-server run`; a IA é a do Hub: AI_BASE_URL, AI_VISION_MODEL, AI_API_KEY):
 *
 *   # ENSAIO na cópia do banco (o nome precisa ter "copia"):
 *   … scripts/apply-estat-hill.ts rodar <livro> [--etapa x] [--visao] [--aprovar] [--de <página>] [--ate <página>]
 *   … scripts/apply-estat-hill.ts exportar <livro> <etapa> <cache.json>
 *   … scripts/apply-estat-hill.ts aprovar <livro> [--etapa x]
 *   # leituras já feitas (<hash>.png + <hash>.txt, a pasta do leitor) religadas ao recorte de mesmos bytes; o número que a leitura
 *   # traz é conferido com o do item. Grava o cache `<livro>-<etapa>.json` e, em <pasta-faltas>, os recortes que ainda faltam ler:
 *   … scripts/apply-estat-hill.ts religar <livro> principal <cache.json> <pasta-faltas> <pasta-de-leituras>…
 *
 *   # NO BANCO REAL, SEM IA (quem roda é o supervisor; app parado, com backup): instala o PDF reconhecido (`<cache>/<livro>-ocr.pdf`),
 *   # varre sem visão, devolve a leitura do cache onde chave, tipo, texto e recortes batem, e — só com CONFIRM=yes — aprova.
 *   CONFIRM=yes … scripts/apply-estat-hill.ts aplicar <livro> <cache-dir> [--etapa x]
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
  /** O PDF só tem imagem: o OCR do app (ADR 0014) precisa ter sido instalado antes da varredura. */
  readonly needsOcr: boolean;
  readonly pages: number;
}

export const BOOKS: Readonly<Record<string, Book>> = {
  hill: {
    publicationId: "932cc241-23bf-4b8b-9775-bbda2fbca9c6",
    needsOcr: true,
    pages: 609,
    stages: [
      { id: "principal", profile: "book-hill-econometrics-v1", from: 1, to: 576 },
      { id: "respostas", profile: "book-hill-respostas-v1", from: 577, to: 603 },
    ],
  },
  // Sem respostas no livro; as tabelas estatísticas (giradas) e os índices, a partir da página 616, ficam fora.
  maddala: {
    publicationId: "0eccc5da-78fc-4870-b40a-2e4f15e01aba",
    needsOcr: true,
    pages: 637,
    stages: [{ id: "principal", profile: "book-maddala-econometrics-v1", from: 1, to: 615 }],
  },
  // As 75 folhas duplas viram 150 páginas simples (`anpec/pindyck-separa.py`, `instalar-pdf-fonte.ts`) antes do OCR; o cache traz `pindyck-simples.pdf` e `pindyck-ocr.pdf`.
  pindyck: {
    publicationId: "b8f1bde1-e889-41d2-b43c-85cd02c0c437",
    needsOcr: true,
    pages: 150,
    stages: [{ id: "principal", profile: "book-pindyck-forecasts-v1", from: 1, to: 150 }],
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
if (!mode || !book) throw new Error("uso: rodar|exportar|aprovar|religar|aplicar <hill|maddala|pindyck> …");
const databaseUrl = process.env["DATABASE_URL"] ?? "";
if (mode !== "aplicar" && !databaseUrl.includes("copia")) throw new Error('Fora do `aplicar`, o script só roda numa cópia do banco (o nome precisa ter "copia").');
if (mode === "aplicar" && process.env["CONFIRM"] === "yes" && databaseUrl.includes("copia")) log("aviso: CONFIRM=yes numa cópia — tudo bem, é ensaio");

const deps = scanDeps();
const only = option("etapa");
const upTo = option("ate") ? Number(option("ate")) : null;
const downFrom = option("de") ? Number(option("de")) : null;
const stages = book.stages.filter((stage) => only === undefined || stage.id === only);

async function waitFor(runId: string): Promise<void> {
  while (isInProgress((await deps.store.findRun(runId))!.state)) await new Promise((resolve) => setTimeout(resolve, 4000));
  const done = await deps.store.findRun(runId);
  if (done?.state !== "READY_FOR_REVIEW") throw new Error(`a varredura ${runId} terminou em ${done?.state}: ${done?.error ?? ""}`);
}

/** O livro é inglês: ponto decimal e vírgula de milhar (o padrão do banco é o português). */
async function englishNumbers(): Promise<void> {
  await prisma.publication.update({ where: { id: book!.publicationId }, data: { language: "eng", decimalSeparator: ".", thousandsSeparator: "," } });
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
    metadataJson: withOcrMetadata(null, { originalAssetId: current.source.assetId, languages: "eng", engine: "ocrmypdf (PDF reconhecido guardado no cache)", pages: book!.pages, recognizedPages: book!.pages, createdAt: new Date().toISOString() }),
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
  await englishNumbers();
  const { run, reused } = await startScan(deps, {
    publicationId: book!.publicationId,
    profileId: stage.profile,
    pageFrom: downFrom !== null ? Math.max(stage.from, downFrom) : stage.from,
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
  const check = { confirmados: [] as string[], divergentes: [] as { key: string; esperado: string; lido: string }[], ilegiveis: [] as string[], semNumero: [] as string[] };
  const items = (await deps.store.listItems(run.id))
    .filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")))
    .flatMap((item) => {
      if (item.mathResult === null) return [item];
      const cleaned = cleanReading(item.mathResult.latex);
      let clean: string | null = cleaned;
      if (cleaned !== null && stage.profile === "book-hill-respostas-v1") clean = hillAnswersToBlocks(cleaned);
      else if (cleaned !== null && item.kind === "EXERCISE" && stage.profile !== "book-hill-econometrics-v1") {
        // Maddala e Pindyck: o número está na camada, no começo do enunciado; a visão o escreve como está impresso.
        clean = normalizeLead(cleaned, (item.number ?? "").split(".").pop() ?? "");
      } else if (cleaned !== null && item.kind === "EXERCISE") {
        // A primeira linha é o número impresso na margem ("5.8", "4.11*", "?"): confere com a sequência e sai do texto.
        const printed = String(item.metadata["printed"] ?? "");
        const lead = /^\s*\$?\s*((?:[A-C]|\d{1,2})\s*\.\s*\d{1,2}|\?)\s*(\*?)\s*\$?\s*(?:\n|$|(?=[A-Z(]))/.exec(cleaned);
        if (lead === null) {
          check.semNumero.push(item.key);
        } else {
          const read = lead[1]!.replace(/\s+/g, "");
          const rest = cleaned.slice(lead[0].length).trim();
          if (read === "?") check.ilegiveis.push(item.key);
          else if (read === printed) check.confirmados.push(item.key);
          else {
            check.divergentes.push({ key: item.key, esperado: printed, lido: read });
            clean = null;
          }
          if (clean !== null) clean = rest === "" ? null : `${item.number}. ${rest}`;
        }
      }
      if (clean === null) {
        discarded += 1;
        return [];
      }
      return [clean === item.mathResult.latex ? item : { ...item, mathResult: { ...item.mathResult, latex: clean } }];
    });
  if (discarded > 0) log(`${discarded} leituras descartadas (comentário do modelo, só o número, ou número divergente da sequência)`);
  if (stage.profile === "book-hill-econometrics-v1") {
    const report = path.join(path.dirname(file), `${bookName}-conferencia.json`);
    mkdirSync(path.dirname(report), { recursive: true });
    writeFileSync(report, JSON.stringify(check, null, 1));
    log(`número do exercício: ${check.confirmados.length} confirmados, ${check.divergentes.length} divergentes, ${check.ilegiveis.length} ilegíveis, ${check.semNumero.length} sem número na leitura (${report})`);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(items));
  log(`${items.length} leituras guardadas em ${file}`);
} else if (mode === "religar") {
  // Leituras já feitas, ligadas pela IMAGEM: cada leitura é de um recorte (<hash>.png + <hash>.txt, a pasta do leitor), e o recorte
  // de agora que tem os mesmos bytes recebe a mesma leitura, seja qual for o número que a captura lhe deu. O número que a leitura
  // traz (o impresso na margem) é conferido com o do item: o que não confere fica sem leitura. O que falta vai para
  // `<pasta-faltas>/<hash>.png|json` para ser lido; as leituras novas (<hash>.txt) entram na rodada seguinte.
  const [stageId, file, faltas, ...dirs] = rest;
  const stage = book.stages.find((entry) => entry.id === stageId);
  if (!stage || !file || !faltas || stage.id !== "principal") throw new Error("uso: religar <livro> principal <cache.json> <pasta-faltas> [<pasta-de-leituras>…]");
  const runs = (await deps.store.listRuns(book.publicationId)).filter((run) => run.profileId === stage.profile && run.state === "READY_FOR_REVIEW");
  const run = runs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!run) throw new Error(`nenhuma execução pronta de ${stage.profile}`);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  // O índice das leituras: sha256 do PNG -> texto.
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
  const all = await deps.store.listItems(run.id);
  const targets = all.filter((item) => item.kind === "EXERCISE" && item.needsMath);
  const out: ScanItem[] = [];
  const missing: string[] = [];
  const divergent: { key: string; esperado: string; lido: string }[] = [];
  const written = new Set<string>();
  for (const item of targets) {
    const printed = String(item.metadata["printed"] ?? item.number ?? "");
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
        writeFileSync(path.join(faltas, `${hash}.json`), JSON.stringify({ key: hash, item: item.key, esperado: printed, regiao: parts.length, prompt, image: `${hash}.png` }, null, 1));
      }
    }
    if (parts.length === 0 || parts.some((part) => part === null)) {
      missing.push(item.key);
      continue;
    }
    // Um recorte de continuação que só tem tabela de dados (ou uma página que não é do exercício) vem como \fbox{?}: sai do enunciado.
    // Um recorte de continuação sem número impresso vem com "?" na primeira linha (a leitura não leu número): o "?" sai.
    const kept = parts
      .map((part, at) => (at === 0 ? part! : stripUnreadNumber(part!)))
      .filter((part, at) => at === 0 || !/^\s*(?:\\fbox\{\?\}\s*)+$/.test(part));
    let joined = kept.join("\n\n");
    if (stage.profile === "book-hill-econometrics-v1") {
      const lead = printedLead(joined);
      if (lead === null) {
        missing.push(item.key);
        continue;
      }
      if (lead.number !== "?" && lead.number !== printed) {
        divergent.push({ key: item.key, esperado: printed, lido: lead.number });
        continue;
      }
      joined = lead.body === "" ? "" : `${item.number}. ${lead.body}`;
    } else {
      // Maddala e Pindyck: o número vem na primeira linha da leitura e tem de ser o do item.
      const lead = printedLead(joined);
      const own = (item.number ?? "").split(".").pop() ?? "";
      const lidoNumber = lead === null ? "(sem número)" : lead.number.split(".").pop()!;
      if (lead === null || lidoNumber !== own) {
        divergent.push({ key: item.key, esperado: printed, lido: lead === null ? "(sem número)" : lead.number });
        continue;
      }
      joined = normalizeLead(joined, own) ?? "";
    }
    // Recorte que só tinha tabela de dados ou nada legível: sem leitura, não enunciado.
    if (/^\s*(?:\d+[.]?\s*)?(?:\\fbox\{\?\}\s*)+$/.test(joined)) {
      missing.push(item.key);
      continue;
    }
    const clean = joined === "" ? null : cleanReading(joined);
    if (clean === null || clean === "") {
      missing.push(item.key);
      continue;
    }
    out.push({ ...item, mathResult: { latex: clean, confidence: null, alternatives: [], providerId: "leitor-claude", model: "claude", durationMs: 0, recognizedAt: new Date().toISOString() } });
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  log(`${targets.length} exercícios na execução ${run.id.slice(0, 8)}: ${out.length} com leitura (por imagem), ${missing.length} sem leitura, ${divergent.length} com número divergente; ${written.size} recortes a ler em ${faltas}`);
  if (divergent.length > 0) log("divergentes:", JSON.stringify(divergent.slice(0, 20)));
  log("sem leitura:", missing.join(" "));
  writeFileSync(path.join(path.dirname(file), `${bookName}-religar.json`), JSON.stringify({ semLeitura: missing, divergentes: divergent }, null, 1));
} else if (mode === "aplicar") {
  const [dir] = rest;
  if (!dir) throw new Error("uso: aplicar <livro> <cache-dir>");
  const confirm = process.env["CONFIRM"] === "yes";
  if (book.needsOcr && confirm) await installOcr(dir);
  for (const stage of stages) {
    const file = path.join(dir, `${bookName}-${stage.id}.json`);
    if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
    if (!confirm && book.needsOcr) log("ensaio: sem CONFIRM=yes o PDF reconhecido não é instalado, e a varredura é a do PDF só imagem");
    await runStage(stage, false, JSON.parse(readFileSync(file, "utf8")) as ScanItem[], confirm);
    if (!confirm) log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
  }
} else {
  throw new Error("modo: rodar | aprovar | exportar | religar | aplicar");
}
process.exit(0);
