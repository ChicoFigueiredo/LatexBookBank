import { approveScan, type ApprovalSummary, type ScanApprovalWriter } from "./approve-scan";
import type { ScanRun, ScanStore } from "./scan-store";
import { isComplete, type GroupReading } from "../domain/recapture/group-reading";
import { planGroup, recaptureItems, type GroupInput, type GroupPlan } from "../domain/recapture/recapture-plan";
import type { ScanItem } from "../domain/scan-item";

/**
 * Aplicar a recaptura: do que a visão leu (cache) ao acervo, só criando o que falta.
 *
 * O caminho é o da aprovação de sempre. A recaptura monta uma **execução nova** do mesmo livro, com os itens que o
 * acervo não tem (e os marcadores dos que ele já tem, para a ordem), e `approveScan` a leva ao acervo: mesmas
 * travas, mesmo "R." separado, mesma tag `captura-revisar`, e a importação é apagável pela execução. Nada que já
 * existe é alterado — o plano só cria nós, e o escritor deixa de lado a coincidência de âncoras (ver `readContext`
 * do escritor da recaptura): a recaptura decide pelo número, e a caixa que a captura deu como um item só coincide com
 * tudo o que ela leu.
 */

export interface GroupToApply {
  readonly input: GroupInput;
  readonly reading: GroupReading;
}

export interface RecaptureApplyReport {
  readonly runId: string | null;
  readonly groups: readonly { readonly label: string; readonly plan: GroupPlan; readonly skipped: string | null }[];
  readonly created: number;
  readonly summary: ApprovalSummary | null;
  readonly notApproved: readonly { readonly itemId: string; readonly reason: string }[];
}

export interface RecaptureApplyDeps {
  readonly store: ScanStore;
  readonly writer: ScanApprovalWriter;
  readonly newId: () => string;
  readonly now?: () => Date;
}

export const RECAPTURE_ENGINE = "recaptura-aritmetica@1";

/** Os planos, sem gravar nada: é o que o ensaio e o "dry-run" mostram. */
export function planRecapture(groups: readonly GroupToApply[]): { readonly label: string; readonly plan: GroupPlan | null; readonly skipped: string | null }[] {
  return groups.map(({ input, reading }) => {
    if (!isComplete(reading)) return { label: input.label, plan: null, skipped: "a leitura do cache está incompleta (há pedaço sem resposta)" };
    return { label: input.label, plan: planGroup(input, reading), skipped: null };
  });
}

export async function applyRecapture(
  deps: RecaptureApplyDeps,
  command: { readonly sourceRun: ScanRun; readonly groups: readonly GroupToApply[]; readonly model: string; readonly providerId: string },
): Promise<RecaptureApplyReport> {
  const now = (deps.now ?? (() => new Date()))();
  const planned = planRecapture(command.groups);
  const items: ScanItem[] = [];
  const report: { label: string; plan: GroupPlan; skipped: string | null }[] = [];
  for (const [index, entry] of planned.entries()) {
    const group = command.groups[index]!;
    if (!entry.plan) continue;
    report.push({ label: entry.label, plan: entry.plan, skipped: null });
    items.push(...recaptureItems(group.input, entry.plan, group.reading, { newId: deps.newId, model: command.model, providerId: command.providerId, now: now.toISOString() }, items.length));
  }
  const skippedGroups = planned.flatMap((entry) => (entry.plan ? [] : [{ label: entry.label, plan: emptyPlan(entry.label), skipped: entry.skipped }]));
  const created = items.filter((item) => item.documentNodeId === null).length;
  if (created === 0) {
    return { runId: null, groups: [...report, ...skippedGroups], created: 0, summary: null, notApproved: [] };
  }

  const source = command.sourceRun;
  const run = await deps.store.createRun({
    workspaceId: source.workspaceId,
    publicationId: source.publicationId,
    sourceAssetId: source.sourceAssetId,
    profileId: source.profileId,
    profileVersion: source.profileVersion,
    profileSnapshot: source.profileSnapshot,
    engineVersion: RECAPTURE_ENGINE,
    settings: source.settings,
    runKey: `recaptura-aritmetica:${now.toISOString()}`,
    inheritedFromRunId: null,
    pageFrom: source.pageFrom,
    pageTo: source.pageTo,
  });
  for (let start = 0; start < items.length; start += 400) {
    await deps.store.saveItemChanges(run.id, { upserts: items.slice(start, start + 400), deletedIds: [] });
  }
  await deps.store.updateRun(run.id, {
    state: "READY_FOR_REVIEW",
    mathProviderId: command.providerId,
    mathModel: command.model,
    startedAt: now,
    finishedAt: now,
  });
  const approval = await approveScan({ store: deps.store, writer: deps.writer, ...(deps.now ? { now: deps.now } : {}) }, { runId: run.id, destinationId: null, includeSuggested: false });
  return { runId: run.id, groups: [...report, ...skippedGroups], created, summary: approval.summary, notApproved: approval.skipped };
}

function emptyPlan(label: string): GroupPlan {
  return { label, groupNodeId: "", read: { instruction: "", items: [], conflicts: [], discarded: [] }, create: [], stillMissing: [], collapsed: [], absorbed: [] };
}
