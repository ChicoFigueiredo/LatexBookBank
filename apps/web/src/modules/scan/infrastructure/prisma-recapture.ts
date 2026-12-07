import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { ApprovalContext } from "@modules/scan/application/approve-scan";
import type { NormalizedBox } from "@/shared/geometry/normalized-box";

import type { Sheet } from "../domain/recapture/box-chain";
import { RECAPTURE_ENGINE } from "../domain/recapture/group-reading";
import { sheetOf } from "../domain/recapture/box-chain";
import type { ExistingQuestion, GroupInput } from "../domain/recapture/recapture-plan";
import { PrismaScanApproval } from "./prisma-scan-approval";
import { PrismaScanStore } from "./prisma-scan-store";

/**
 * O que a recaptura lê do acervo (só leitura) e o escritor dela.
 *
 * `RecaptureApprovalWriter` é a aprovação de sempre com **uma** diferença: não entrega à aprovação as âncoras que já
 * estão no acervo. A aprovação as usa para dizer "este item já está no acervo" quando a âncora coincide — e a
 * questão que a captura deu como a caixa inteira (a âncora é a caixa toda) coincidiria com tudo o que a recaptura leu,
 * que então nunca seria criado. A recaptura decide pelo número do item, e a idempotência vem daí: o que já existe
 * não é lido como falta.
 */
export class RecaptureApprovalWriter extends PrismaScanApproval {
  override async readContext(publicationId: string, sourceAssetId: string): Promise<ApprovalContext> {
    const context = await super.readContext(publicationId, sourceAssetId);
    return { ...context, anchors: [] };
  }
}

export interface GroupInAcervo {
  readonly input: GroupInput;
  /** As âncoras do nó do grupo: a caixa que a captura tomou. */
  readonly anchors: readonly { readonly pageNumber: number; readonly box: NormalizedBox }[];
}

const COLLAPSED = /caixa inteira/i;

/** O livro de resoluções: o maior item de cada exercício (a régua de quantos itens o exercício tem). */
export async function solutionTops(solutionRunId: string): Promise<Map<string, number>> {
  const rows = await prisma.scanItem.findMany({ where: { runId: solutionRunId, kind: "RESOLUTION" }, select: { number: true, metadataJson: true } });
  const tops = new Map<string, number>();
  for (const row of rows) {
    const meta = JSON.parse(row.metadataJson) as Record<string, unknown>;
    const exercise = String(meta["exercise"] ?? meta["resolutionGroup"] ?? "");
    const n = Number.parseInt(row.number ?? "", 10);
    if (exercise === "" || !Number.isFinite(n)) continue;
    tops.set(exercise, Math.max(tops.get(exercise) ?? 0, n));
  }
  return tops;
}

/** Os grupos do livro com o que já têm — só leitura. */
export async function readGroups(publicationId: string, bookRunId: string, solutionRunId: string | null): Promise<GroupInAcervo[]> {
  const tops = solutionRunId ? await solutionTops(solutionRunId) : new Map<string, number>();
  const groups = await prisma.documentNode.findMany({
    where: { publicationId, kind: "QUESTION_GROUP", deletedAt: null },
    select: { id: true, originalLabel: true, anchors: { where: { role: { in: ["PRIMARY", "CONTINUATION"] } }, orderBy: { sortOrder: "asc" }, select: { sourceAnchor: { select: { pageNumber: true, xNormalized: true, yNormalized: true, widthNormalized: true, heightNormalized: true } } } } },
  });
  const children = await prisma.documentNode.findMany({
    where: { publicationId, kind: "QUESTION", deletedAt: null, parentId: { not: null } },
    select: { id: true, parentId: true, originalLabel: true, createdByScanRunId: true, question: { select: { statementLatex: true, solutionLatex: true, answerLatex: true } } },
  });
  const scanItems = await prisma.scanItem.findMany({ where: { runId: bookRunId, kind: "QUESTION", documentNodeId: { not: null } }, select: { documentNodeId: true, metadataJson: true } });
  const metaOf = new Map(scanItems.map((item) => [item.documentNodeId!, JSON.parse(item.metadataJson) as Record<string, unknown>]));

  const recaptureRuns = new Set((await prisma.scanRun.findMany({ where: { engineVersion: RECAPTURE_ENGINE }, select: { id: true } })).map((run) => run.id));
  const byParent = new Map<string, ExistingQuestion[]>();
  for (const child of children) {
    const label = child.originalLabel ?? "";
    const meta = metaOf.get(child.id) ?? {};
    const review = typeof meta["captureReview"] === "string" ? meta["captureReview"] : "";
    const existing: ExistingQuestion = {
      nodeId: child.id,
      label,
      number: /^\d{1,3}$/.test(label) ? Number.parseInt(label, 10) : null,
      statement: child.question?.statementLatex ?? "",
      instruction: typeof meta["instruction"] === "string" && meta["instruction"].trim() !== "" ? meta["instruction"] : null,
      collapsed: COLLAPSED.test(review),
      hasResolution: (child.question?.solutionLatex ?? "") !== "",
      hasAnswer: (child.question?.answerLatex ?? "") !== "",
      recaptured: child.createdByScanRunId !== null && recaptureRuns.has(child.createdByScanRunId),
    };
    byParent.set(child.parentId!, [...(byParent.get(child.parentId!) ?? []), existing]);
  }
  return groups
    .filter((group) => /^\d{1,4}$/.test(group.originalLabel ?? ""))
    .map((group) => ({
      input: { label: group.originalLabel!, groupNodeId: group.id, existing: byParent.get(group.id) ?? [], solutionTop: tops.get(group.originalLabel!) ?? 0 },
      anchors: group.anchors.map(({ sourceAnchor: a }) => ({ pageNumber: a.pageNumber, box: { x: a.xNormalized, y: a.yNormalized, width: a.widthNormalized, height: a.heightNormalized } })),
    }))
    .sort((a, b) => Number(a.input.label) - Number(b.input.label));
}

/** As caixas coloridas de cada página da varredura do livro (guardadas nela). */
export async function loadSheets(runId: string): Promise<(pageNumber: number) => Sheet | null> {
  const store = new PrismaScanStore();
  const run = await store.findRun(runId);
  if (!run) throw new Error(`execução ${runId} não encontrada`);
  const pages = await store.loadPages(runId, run.pageFrom, run.pageTo);
  const sheets = new Map(pages.map((page) => [page.pageNumber, sheetOf(page)]));
  return (pageNumber) => sheets.get(pageNumber) ?? null;
}
