import { startScan } from "../src/modules/scan/application/start-scan.ts";
import { reviewScan } from "../src/modules/scan/application/review-scan.ts";
import { approveScan } from "../src/modules/scan/application/approve-scan.ts";
import { isInProgress } from "../src/modules/scan/domain/scan-run.ts";
import { PrismaScanApproval } from "../src/modules/scan/infrastructure/prisma-scan-approval.ts";
import { scanDeps } from "../src/modules/scan/infrastructure/scan-deps.ts";

/**
 * Ensaio dos perfis de Estatística numa CÓPIA do banco (nunca no real: o script recusa outro banco).
 *
 *     DATABASE_URL=file:/mnt/bak/LatexBookBank/ensaios/copia-estat-larson-devore.db \
 *     STORAGE_ROOT=/mnt/bak/LatexBookBank/ensaios/storage-estat-larson-devore \
 *     bun --conditions=react-server run scripts/ensaio-estatistica.ts varrer <publicationId> <perfil> <de> <ate>
 *     ... contar <runId>
 *     ... aprovar <runId>      (aceita tudo o que a varredura propôs e aprova, na cópia)
 *
 * `varrer` roda SEM visão (`recognizeMath: "never"`) e imprime as contagens por tipo e quanto vai à visão.
 */

if (!/ensaios/.test(process.env["DATABASE_URL"] ?? "")) throw new Error("recuso: DATABASE_URL não é uma cópia de ensaio");

const [mode, ...args] = process.argv.slice(2);
const deps = scanDeps();

async function contar(runId: string): Promise<void> {
  const items = await deps.store.listItems(runId);
  const kinds = new Map<string, number>();
  for (const item of items) kinds.set(item.kind, (kinds.get(item.kind) ?? 0) + 1);
  const textual = items.filter((item) => ["CONTENT", "EXAMPLE", "NOTE", "QUESTION", "ANSWER", "ITEM"].includes(item.kind));
  const vision = textual.filter((item) => item.needsMath);
  const byKind = new Map<string, number>();
  for (const item of vision) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1);
  const figures = items.filter((item) => item.kind === "FIGURE");
  const tables = figures.filter((item) => Array.isArray(item.metadata["tableRows"]) && (item.metadata["tableRows"] as unknown[]).length > 0);
  console.log(
    JSON.stringify(
      {
        runId,
        itens: items.length,
        porTipo: Object.fromEntries(kinds),
        textos: textual.length,
        visao: vision.length,
        visaoPorTipo: Object.fromEntries(byKind),
        figuras: figures.length,
        tabelas: tables.length,
      },
      null,
      1,
    ),
  );
}

if (mode === "varrer") {
  const [publicationId, profileId, from, to] = args;
  if (!publicationId || !profileId || !from || !to) throw new Error("uso: varrer <publicationId> <perfil> <de> <ate>");
  const { run } = await startScan(deps, { publicationId, profileId, pageFrom: Number(from), pageTo: Number(to), recognizeMath: "never" });
  while (isInProgress((await deps.store.findRun(run.id))!.state)) await new Promise((resolve) => setTimeout(resolve, 5000));
  console.log("estado:", (await deps.store.findRun(run.id))!.state);
  await contar(run.id);
  process.exit(0);
}

if (mode === "contar") {
  await contar(args[0]!);
  process.exit(0);
}

if (mode === "aprovar") {
  const runId = args[0]!;
  const items = await deps.store.listItems(runId);
  const pending = items.filter((item) => !item.approvedAt && item.reviewState !== "APPROVED" && item.reviewState !== "REJECTED");
  for (let start = 0; start < pending.length; start += 1000) {
    await reviewScan({ store: deps.store, newId: () => crypto.randomUUID() }, runId, { type: "accept", itemIds: pending.slice(start, start + 1000).map((item) => item.id) });
  }
  const approval = await approveScan({ store: deps.store, writer: new PrismaScanApproval() }, { runId, destinationId: null, includeSuggested: true });
  console.log("aprovação:", JSON.stringify(approval.summary), "de fora:", approval.skipped.length);
  for (const skipped of approval.skipped.slice(0, 15)) console.log(" -", JSON.stringify(skipped));
  process.exit(0);
}

throw new Error("modo: varrer | contar | aprovar");
