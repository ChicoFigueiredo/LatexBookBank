import { readFileSync, writeFileSync } from "node:fs";

import { importFromCatalog } from "../src/modules/publications/application/import-from-catalog.ts";
import { CalibreCatalogProvider } from "../src/modules/publications/infrastructure/calibre-catalog-provider.ts";
import {
  discardImportedPublication,
  existingPublicationsOf,
  PrismaCatalogAssetWriter,
  PrismaPublicationOriginWriter,
} from "../src/modules/publications/infrastructure/prisma-catalog-import.ts";
import { PrismaPublicationRepository } from "../src/modules/publications/infrastructure/prisma-publication-repository.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { PrismaScanStore } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";
import { PrismaLibraryRepository } from "../src/modules/workspaces/infrastructure/prisma-library-repository.ts";

/**
 * O *Cálculo* de Larson e Edwards (10ª ed., Tomos I e II) no acervo: o que a visão leu num ensaio vira o que o acervo grava,
 * **sem chamar a IA**.
 *
 *     # 1. no ensaio (numa CÓPIA do banco, depois da passada de visão): guarda as leituras da visão num arquivo
 *     DATABASE_URL=file:<copia.db> bun --conditions=react-server run scripts/larson-calculo.ts export-cache \
 *         --out <cache.json> tomo1-livro=<execucao> tomo1-respostas=<execucao> tomo2-livro=<execucao> tomo2-respostas=<execucao>
 *     # 2. no acervo, dev server parado e com backup do banco: o plano (não grava nada)
 *     bun --conditions=react-server run scripts/larson-calculo.ts apply --cache <cache.json> [--library <id>] [--tomo1 <publicacao>] [--tomo2 <publicacao>]
 *     # 3. gravando (importa os dois Tomos do Calibre se `--tomoN` não foi dado; varre sem IA; devolve as leituras; aprova)
 *     CONFIRM=yes bun --conditions=react-server run scripts/larson-calculo.ts apply --cache <cache.json> --library <id>
 *
 * O cache são os itens de cada execução que a visão leu (chave, tipo, texto, recortes, `mathResult`). A varredura nova do acervo
 * refaz a proposta, e a leitura volta ao item **onde chave, tipo, texto e recortes batem** (`carryRecognition`, a mesma regra da
 * retomada); o que não bate fica sem leitura, e a aprovação o recusa com o motivo. Nenhuma passada de IA roda: a varredura é
 * pedida com `recognizeMath: "never"`. A ordem é a do livro antes das respostas (a resposta grava na questão já aprovada).
 *
 * Variáveis: DATABASE_URL (obrigatória), STORAGE_ROOT, CALIBRE_LIBRARY_ROOT (para importar), FORCE_NEW=yes (varre de novo mesmo que a
 * execução igual exista; no ensaio, para o perfil novo valer). Rodar de novo reabre as execuções que
 * já existem e a aprovação não repete o que já gravou.
 */

interface CachedRun {
  readonly label: string;
  readonly tomo: 1 | 2;
  readonly calibreId: string;
  readonly kind: "livro" | "respostas";
  readonly profileId: string;
  readonly pageFrom: number;
  readonly pageTo: number;
  readonly items: readonly ScanItem[];
}

interface Cache {
  readonly version: 1;
  readonly createdAt: string;
  readonly runs: readonly CachedRun[];
}

const CALIBRE_IDS = { 1: "1382", 2: "1381" } as const;
const LABELS = /^tomo([12])-(livro|respostas)$/;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

async function exportCache(): Promise<void> {
  const out = arg("out");
  const pairs = process.argv.slice(3).filter((word) => LABELS.test(word.split("=")[0] ?? ""));
  if (!out || pairs.length === 0) throw new Error("uso: export-cache --out <cache.json> tomo1-livro=<execucao> …");
  const store = new PrismaScanStore();
  const runs: CachedRun[] = [];
  for (const pair of pairs) {
    const [label, runId] = pair.split("=") as [string, string];
    const [, tomo, kind] = LABELS.exec(label)!;
    const run = await store.findRun(runId);
    if (!run) throw new Error(`execução ${runId} não existe`);
    const items = (await store.listItems(runId)).filter((item) => item.mathResult !== null);
    runs.push({
      label,
      tomo: Number(tomo) as 1 | 2,
      calibreId: CALIBRE_IDS[Number(tomo) as 1 | 2],
      kind: kind as CachedRun["kind"],
      profileId: run.profileId,
      pageFrom: run.pageFrom,
      pageTo: run.pageTo,
      items,
    });
    console.log(label, "execução", runId, "perfil", run.profileId, `p. ${run.pageFrom}–${run.pageTo}`, "leituras:", items.length);
  }
  const cache: Cache = { version: 1, createdAt: new Date().toISOString(), runs };
  writeFileSync(out, JSON.stringify(cache));
  console.log("cache gravado em", out);
}

async function publicationOf(tomo: 1 | 2, given: string | undefined, library: string | undefined, confirm: boolean): Promise<string | null> {
  if (given) return given;
  if (!confirm) return null;
  if (!library) throw new Error(`o Tomo ${tomo} não tem publicação: passe --tomo${tomo} <publicação> ou --library <biblioteca> para importar do Calibre`);
  const result = await importFromCatalog(
    {
      catalog: new CalibreCatalogProvider(process.env["CALIBRE_LIBRARY_ROOT"] ?? "/mnt/e/Livros"),
      libraries: new PrismaLibraryRepository(),
      publications: new PrismaPublicationRepository(),
      assets: new PrismaCatalogAssetWriter(),
      origin: new PrismaPublicationOriginWriter(),
      discard: discardImportedPublication,
      existing: existingPublicationsOf,
    },
    { libraryId: library, externalId: CALIBRE_IDS[tomo], formats: ["PDF"], force: false, maxYear: new Date().getFullYear() + 1, now: new Date() },
  );
  return result.publication.id;
}

async function apply(): Promise<void> {
  const file = arg("cache");
  if (!file) throw new Error("uso: apply --cache <cache.json> [--library <id>] [--tomo1 <publicação>] [--tomo2 <publicação>]");
  const confirm = process.env["CONFIRM"] === "yes";
  const cache = JSON.parse(readFileSync(file, "utf8")) as Cache;
  console.log(confirm ? "GRAVANDO" : "plano (CONFIRM=yes grava)", "| banco:", (process.env["DATABASE_URL"] ?? "?").replace(/^file:/, ""));
  const order = [...cache.runs].sort((a, b) => a.tomo - b.tomo || (a.kind === "livro" ? -1 : 1) - (b.kind === "livro" ? -1 : 1));

  const deps = scanDeps();
  const store = new PrismaScanStore();
  const publications = new Map<number, string | null>();
  for (const entry of order) {
    if (!publications.has(entry.tomo)) {
      publications.set(entry.tomo, await publicationOf(entry.tomo, arg(`tomo${entry.tomo}`), arg("library"), confirm));
    }
    const publicationId = publications.get(entry.tomo) ?? null;
    console.log(`\n== ${entry.label}: perfil ${entry.profileId}, p. ${entry.pageFrom}–${entry.pageTo}, ${entry.items.length} leituras no cache; publicação ${publicationId ?? "(seria importada do Calibre " + entry.calibreId + ")"}`);
    if (!confirm || publicationId === null) continue;

    const { run, reused } = await startScan(
      { store: deps.store, sources: deps.sources, runner: deps.runner, sha256: deps.sha256 },
      { publicationId, profileId: entry.profileId, recognizeMath: "never", useAi: false, pageFrom: entry.pageFrom, pageTo: entry.pageTo, forceNew: process.env["FORCE_NEW"] === "yes" },
    );
    console.log(reused ? "execução reaberta" : "execução nova", run.id);
    for (;;) {
      await sleep(5000);
      const now = await store.findRun(run.id);
      if (!now) throw new Error("a execução sumiu");
      if (now.state === "FAILED" || now.state === "CANCELLED") throw new Error(`a varredura terminou em ${now.state}: ${now.error ?? ""}`);
      if (now.state === "READY_FOR_REVIEW" || now.state === "APPROVED") break;
    }

    const fresh = await store.listItems(run.id);
    const carried = carryRecognition(entry.items, fresh, { byRegions: true });
    if (carried.changed.length > 0) await store.saveItemChanges(run.id, { upserts: [...carried.changed], deletedIds: [] });
    console.log(`leituras devolvidas: ${carried.carried} (${carried.byRegion} pelo recorte, porque a chave ou a camada de texto mudou); sem item que as receba (voltariam à visão): ${carried.dropped}`);

    const items = await store.listItems(run.id);
    const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
    for (let start = 0; start < pending.length; start += 1000) {
      await reviewScan({ store, newId: () => crypto.randomUUID() }, run.id, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
    }
    const approval = await approveScan({ store, writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: true });
    const byReason: Record<string, number> = {};
    for (const skipped of approval.skipped) {
      const reason = skipped.reason.replace(/\d+/g, "N").slice(0, 110);
      byReason[reason] = (byReason[reason] ?? 0) + 1;
    }
    console.log("aprovação:", JSON.stringify(approval.summary));
    console.log("de fora:", approval.skipped.length, JSON.stringify(byReason));
  }
  if (!confirm) console.log("\nnada foi gravado: rode de novo com CONFIRM=yes");
  process.exit(0);
}

const command = process.argv[2];
if (command === "export-cache") await exportCache().then(() => process.exit(0));
else if (command === "apply") await apply();
else throw new Error("comando: export-cache | apply");
