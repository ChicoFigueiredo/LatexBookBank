import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { carryRecognition } from "../src/modules/scan/domain/carry-recognition.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import type { ScanItem } from "../src/modules/scan/domain/scan-item.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { storageKeyOfAsset } from "../src/modules/scan/infrastructure/prisma-scan-store.ts";
import { mathPassFromEnv } from "../src/modules/scan/infrastructure/scan-passes.ts";
import { asStorageKey } from "@shared/ports/storage-provider";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";

/**
 * Os livros de Estatística (Larson e Farber; Devore) no acervo, SEM chamar a IA: a leitura da visão vem de um cache em arquivo.
 *
 *     # 1. no ensaio (a cópia do banco, onde a visão já rodou): guarda a leitura de cada execução num JSON
 *     bun --conditions=react-server run scripts/apply-estat-larson-devore.ts export <runId> <cache.json>
 *
 *     # 2. no banco de verdade (app parado, com backup): varre sem visão, devolve a leitura do cache onde chave, tipo, texto
 *     #    e recortes batem (`carryRecognition`), e — só com CONFIRM=yes — aceita e aprova
 *     bun --conditions=react-server run scripts/apply-estat-larson-devore.ts apply <publicationId> <perfil> <de> <ate> <cache.json>
 *     CONFIRM=yes bun --conditions=react-server run scripts/apply-estat-larson-devore.ts apply <publicationId> <perfil> <de> <ate> <cache.json>
 *
 * Por livro, nesta ordem (o `apply` do livro vem antes do das respostas: a aprovação das respostas grava cada uma na questão
 * já aprovada do mesmo livro, ADR 0017):
 *
 *     Larson e Farber  dab93f15-b72b-4a50-a34d-dd106b670fb4  book-larson-estatistica-v1            1   604
 *                                                            book-larson-estatistica-respostas-v1 605 658
 *     Devore           5183fbc8-e249-49aa-ab60-44191e2cefee  book-devore-estatistica-v1           1   679
 *                                                            book-devore-estatistica-respostas-v1 680 699
 *
 * Sem CONFIRM=yes é um ensaio que só varre e conta quanto da leitura voltou; a execução fica como proposta, para revisão.
 * Rodar de novo reaproveita a execução. `DATABASE_URL` e `STORAGE_ROOT` são os do app; nenhuma chamada à IA sai daqui.
 * A leitura do cache só volta onde a chave estável (`QUESTION:2.1:5`, `ANSWER:2.1:5`…) e o texto da camada batem.
 */

const [mode, ...args] = process.argv.slice(2);
const deps = scanDeps();

if (mode === "export") {
  const [runId, file] = args;
  if (!runId || !file) throw new Error("uso: export <runId> <cache.json>");
  const items = (await deps.store.listItems(runId)).filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(items));
  console.log(`${items.length} leituras guardadas em ${file}`);
  process.exit(0);
}

if (mode === "apply") {
  const [publicationId, profileId, from, to, file] = args;
  if (!publicationId || !profileId || !from || !to || !file) throw new Error("uso: apply <publicationId> <perfil> <de> <ate> <cache.json>");
  if (!existsSync(file)) throw new Error(`cache inexistente: ${file}`);
  const cached = JSON.parse(readFileSync(file, "utf8")) as ScanItem[];

  const { run } = await startScan(deps, { publicationId, profileId, pageFrom: Number(from), pageTo: Number(to), recognizeMath: "never" });
  while (isInProgress((await deps.store.findRun(run.id))!.state)) await new Promise((resolve) => setTimeout(resolve, 5000));
  const state = (await deps.store.findRun(run.id))!.state;
  if (state !== "READY_FOR_REVIEW") throw new Error(`a varredura terminou em ${state}`);

  const fresh = await deps.store.listItems(run.id);
  const carry = carryRecognition(cached, fresh);
  if (carry.changed.length > 0) await deps.store.saveItemChanges(run.id, { upserts: carry.changed, deletedIds: [] });
  const after = await deps.store.listItems(run.id);
  const stillNeed = after.filter((item) => item.needsMath && item.mathResult === null).length;
  console.log(`execução ${run.id}: ${fresh.length} itens; leituras devolvidas ${carry.carried}, sem item que as receba ${carry.dropped}; ainda sem leitura ${stillNeed}`);

  // NUVEM=yes (só numa CÓPIA): o que o cache não cobre (o texto da camada mudou com o perfil novo) vai à visão, e só isso: a passada
  // pula o item que já tem leitura. O cache novo, com tudo, sai em `<cache.json>.novo` (nunca sobrescreve o de entrada).
  if (process.env["NUVEM"] === "yes" && stillNeed > 0) {
    if (!/copia/.test(process.env["DATABASE_URL"] ?? "")) throw new Error("recuso: NUVEM=yes só numa cópia (DATABASE_URL sem 'copia')");
    const math = mathPassFromEnv();
    if (!math) throw new Error("sem visão no ambiente (AI_BASE_URL, AI_VISION_MODEL e a chave da nuvem)");
    const current = (await deps.store.findRun(run.id))!;
    const key = await storageKeyOfAsset(current.sourceAssetId);
    if (!key) throw new Error("PDF fonte ausente");
    const pdf = await deps.opener.open((await deps.storage.get(asStorageKey(key))).content);
    const result = await math.run({
      run: current,
      items: await deps.store.listItems(run.id),
      pdf,
      policy: "auto",
      save: (changes) => deps.store.saveItemChanges(run.id, changes),
      cancelled: async () => false,
    });
    const rest = (await deps.store.listItems(run.id)).filter((item) => item.needsMath && item.mathResult === null).length;
    console.log(`visão: ${result.calls} chamadas; ainda sem leitura ${rest}; avisos ${result.warnings.length}`);
    const keep = (await deps.store.listItems(run.id)).filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((k) => k.startsWith("structure")));
    writeFileSync(`${file}.novo`, JSON.stringify(keep));
    console.log(`${keep.length} leituras guardadas em ${file}.novo`);
  }

  if (process.env["CONFIRM"] !== "yes") {
    console.log("ensaio: nada aprovado. Para aprovar, rode de novo com CONFIRM=yes.");
    process.exit(0);
  }
  const pending = after.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store: deps.store, newId: () => crypto.randomUUID() }, run.id, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
  }
  const approval = await approveScan({ store: deps.store, writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: true });
  console.log("aprovação:", JSON.stringify(approval.summary), "de fora:", approval.skipped.length);
  process.exit(0);
}

if (mode === "ler") {
  // A leitura da visão numa CÓPIA do banco (pela nuvem, com AI_BASE_URL/AI_VISION_MODEL no ambiente): varre com `recognizeMath: "auto"`,
  // guarda a leitura no cache e, com APROVAR=yes, aceita e aprova na cópia.
  //   DATABASE_URL=file:<cópia> STORAGE_ROOT=<pasta> bun … run scripts/apply-estat-larson-devore.ts ler <publicationId> <perfil> <de> <ate> <cache.json>
  if (!/copia/.test(process.env["DATABASE_URL"] ?? "")) throw new Error("recuso: DATABASE_URL não é uma cópia");
  const [publicationId, profileId, from, to, file] = args;
  if (!publicationId || !profileId || !from || !to || !file) throw new Error("uso: ler <publicationId> <perfil> <de> <ate> <cache.json>");
  const { run, reused } = await startScan(deps, { publicationId, profileId, pageFrom: Number(from), pageTo: Number(to), recognizeMath: "auto" });
  console.log(`execução ${run.id}${reused ? " (reaproveitada)" : ""}`);
  while (isInProgress((await deps.store.findRun(run.id))!.state)) await new Promise((resolve) => setTimeout(resolve, 10000));
  const state = (await deps.store.findRun(run.id))!.state;
  if (state !== "READY_FOR_REVIEW") throw new Error(`a varredura terminou em ${state}`);
  const items = await deps.store.listItems(run.id);
  const needing = items.filter((item) => item.needsMath);
  console.log(`${items.length} itens; vão à visão ${needing.length}; sem leitura ${needing.filter((item) => item.mathResult === null).length}`);
  const keep = items.filter((item) => item.mathResult !== null || Object.keys(item.metadata).some((key) => key.startsWith("structure")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keep));
  console.log(`${keep.length} leituras guardadas em ${file}`);
  if (process.env["APROVAR"] === "yes") {
    const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
    for (let start = 0; start < pending.length; start += 1000) {
      await reviewScan({ store: deps.store, newId: () => crypto.randomUUID() }, run.id, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
    }
    const approval = await approveScan({ store: deps.store, writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: true });
    console.log("aprovação:", JSON.stringify(approval.summary), "de fora:", approval.skipped.length);
  }
  process.exit(0);
}

throw new Error("modo: export | apply | ler");
