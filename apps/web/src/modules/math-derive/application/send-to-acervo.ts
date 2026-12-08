import {
  BLOCK_SIZE,
  buildAcervoCell,
  chunk,
  isInvalid,
  MAX_REQUEST_BYTES,
  notebookOf,
  requestBytes,
  type AcervoNotebook,
  type BuiltCell,
  type PublicationMap,
} from "../domain/acervo";
import type { AcervoClient, AcervoStore, QueueEntry, QueueFilter, SentRecord } from "./acervo-ports";

/**
 * O envio das células ao Acervo de Células do Math Derive (o registro central na VPS do dono).
 *
 * Duas portas de entrada, a mesma máquina por baixo:
 *  - o **lote** (`sendQueued`): depois da Conferência, manda as Células Conferidas pendentes, por
 *    notebook (capítulo), em blocos de até 200, sem `apagar_ausentes`;
 *  - a **confirmação** (`confirmarCelulas`): uma pessoa aceitou a questão no LBB, e o app envia na hora
 *    a questão inteira. Se o envio falha, a confirmação vale mesmo assim e a célula fica pendente.
 *
 * A fila é o banco (`math_derive_acervo_envios`): cada célula tem estado, e o que decide se há o que
 * enviar é o hash do pedido contra o do último envio aceito. O pedido é idempotente no acervo, então
 * repetir é seguro. A chave do cliente não passa por aqui: quem a conhece é o `AcervoClient`.
 */

export interface SendDeps {
  readonly store: AcervoStore;
  readonly client: AcervoClient;
  /** `livros/publicacoes.json` do Math Derive: publicação no LBB → coleção e livro no acervo. */
  readonly publications: PublicationMap;
  readonly log?: (message: string) => void;
  /** Pedidos ao mesmo tempo: 1 ou 2 (o padrão é 1). */
  readonly concurrency?: number;
}

export interface SendOptions {
  readonly chapter?: number;
  readonly includeRefused?: boolean;
  /** Relata o que iria e não grava nem envia nada. */
  readonly dryRun?: boolean;
}

export interface SendReport {
  publications: number;
  /** Células de cálculo com nível (Conferida ou Confirmada) vistas no banco. */
  eligible: number;
  /** Quantas ficaram pendentes por serem novas ou terem mudado. */
  queued: number;
  /** Enviadas e aceitas pelo acervo. */
  sent: number;
  /** Seguem pendentes (rede caiu, ou o envio foi interrompido). */
  pending: number;
  /** Recusadas pelo acervo (400, 403, 404, 422): não se repete sozinho. */
  refused: number;
  unmapped: number;
  invalid: number;
  /** Pedidos feitos (um 413 que divide conta cada metade). */
  requests: number;
  /** Parou antes do fim porque a rede não respondeu. */
  aborted: boolean;
  /** Pedidos que o ensaio teria feito, sem enviar nada. */
  plannedRequests: number;
  errors: string[];
}

const emptyReport = (): SendReport => ({
  publications: 0,
  eligible: 0,
  queued: 0,
  sent: 0,
  pending: 0,
  refused: 0,
  unmapped: 0,
  invalid: 0,
  requests: 0,
  aborted: false,
  plannedRequests: 0,
  errors: [],
});

interface Context {
  readonly deps: SendDeps;
  readonly publicationId: string;
  readonly report: SendReport;
  aborted: boolean;
}

/** Roda `tasks` com até `limit` ao mesmo tempo, na ordem; para de iniciar novas quando `stop()`. */
async function pool(tasks: readonly (() => Promise<void>)[], limit: number, stop: () => boolean): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length && !stop()) {
      const task = tasks[next++] as () => Promise<void>;
      await task();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker));
}

/** Um bloco: divide quando passa do teto (ou quando o acervo responde 413), e anota o fim de cada célula. */
async function sendBlock(ctx: Context, notebook: AcervoNotebook, cells: readonly BuiltCell[]): Promise<void> {
  if (ctx.aborted || cells.length === 0) return;
  const { store, client, log } = ctx.deps;
  const ids = cells.map((c) => c.cellId);
  const request = { notebook, celulas: cells.map((c) => c.cell) };

  const split = async (reason: string): Promise<void> => {
    if (cells.length === 1) {
      const message = `a célula sozinha ${reason}`;
      await store.markError(ctx.publicationId, ids, "RECUSADO", message);
      ctx.report.refused += 1;
      ctx.report.errors.push(`${cells[0]?.cellId}: ${message}`);
      return;
    }
    const half = Math.ceil(cells.length / 2);
    log?.(`${notebook.slug}: ${cells.length} células ${reason}; dividindo em ${half} e ${cells.length - half}`);
    await sendBlock(ctx, notebook, cells.slice(0, half));
    await sendBlock(ctx, notebook, cells.slice(half));
  };

  if (requestBytes(request) > MAX_REQUEST_BYTES) return split("passam de 2 MB");

  ctx.report.requests += 1;
  const outcome = await client.register(request);

  switch (outcome.kind) {
    case "ok": {
      const byId = new Map(outcome.response.celulas.map((r) => [r.cell_id, r]));
      const done: SentRecord[] = [];
      const missing: string[] = [];
      for (const cell of cells) {
        const result = byId.get(cell.cellId);
        if (result === undefined) {
          missing.push(cell.cellId);
          continue;
        }
        done.push({
          cellId: cell.cellId,
          hash: cell.hash,
          notebookId: outcome.response.notebook_id,
          versao: result.versao,
          versaoNova: result.versao_nova,
          execucao: result.execucao,
        });
      }
      await store.markSent(ctx.publicationId, done);
      ctx.report.sent += done.length;
      if (missing.length > 0) {
        await store.markRetry(ctx.publicationId, missing, "a resposta do acervo não trouxe esta célula");
        ctx.report.pending += missing.length;
      }
      log?.(`${notebook.slug}: ${done.length} células enviadas`);
      return;
    }
    case "too-large":
      return split("passam do limite do acervo (413)");
    case "refused": {
      const message = `HTTP ${outcome.status}: ${outcome.message}`;
      await store.markError(ctx.publicationId, ids, "RECUSADO", message);
      ctx.report.refused += cells.length;
      ctx.report.errors.push(`${notebook.slug}: ${message}`);
      log?.(`${notebook.slug}: recusado (${message})`);
      return;
    }
    case "transient": {
      await store.markRetry(ctx.publicationId, ids, outcome.message);
      ctx.report.pending += cells.length;
      ctx.report.errors.push(`${notebook.slug}: ${outcome.message}`);
      // A rede não responde: não adianta gastar a espera dos outros blocos. O resto segue pendente.
      ctx.aborted = true;
      ctx.report.aborted = true;
      log?.(`${notebook.slug}: sem resposta do acervo (${outcome.message}); o resto fica pendente`);
      return;
    }
  }
}

/** A fila de uma publicação: põe o que mudou, e envia o que está pendente. */
async function sendPublication(
  deps: SendDeps,
  filter: QueueFilter,
  options: SendOptions,
  report: SendReport,
): Promise<void> {
  const { store, publications, log } = deps;
  const { publicationId } = filter;
  const sources = await store.eligibleCells(filter);
  report.publications += 1;
  report.eligible += sources.length;

  const built = new Map<string, BuiltCell>();
  const entries: QueueEntry[] = [];
  for (const source of sources) {
    const made = buildAcervoCell(source);
    if (isInvalid(made)) {
      report.invalid += 1;
      report.errors.push(`${made.chave}: ${made.invalid}`);
      entries.push({
        cellId: `invalido:${made.nodeId}:${made.chave}`,
        nodeId: made.nodeId,
        chave: made.chave,
        chapter: 0,
        payloadHash: "invalido",
        invalid: made.invalid,
      });
      continue;
    }
    built.set(made.cellId, made);
    entries.push({ cellId: made.cellId, nodeId: made.nodeId, chave: made.chave, chapter: made.chapter, payloadHash: made.hash });
  }

  const mapping = publications.get(publicationId);
  const info = await store.publicationInfo(publicationId);

  if (options.dryRun) {
    if (mapping === undefined) {
      report.unmapped += built.size;
      log?.(`${info?.title ?? publicationId}: livro sem mapeamento (${built.size} células não iriam)`);
      return;
    }
    const chapters = new Set([...built.values()].map((c) => c.chapter));
    for (const chapter of chapters) {
      const count = [...built.values()].filter((c) => c.chapter === chapter).length;
      report.plannedRequests += Math.ceil(count / BLOCK_SIZE);
    }
    return;
  }

  report.queued += await store.reconcile(publicationId, entries);
  const rows = (await store.queue(filter)).filter((row) => built.has(row.cellId));
  if (rows.length === 0) return;

  if (mapping === undefined) {
    await store.markError(
      publicationId,
      rows.map((r) => r.cellId),
      "SEM_MAPEAMENTO",
      "livro sem mapeamento",
    );
    report.unmapped += rows.length;
    report.errors.push(`${info?.title ?? publicationId}: livro sem mapeamento (${rows.length} células)`);
    log?.(`${info?.title ?? publicationId}: livro sem mapeamento em publicacoes.json; nada enviado`);
    return;
  }

  const ctx: Context = { deps, publicationId, report, aborted: false };
  const byChapter = new Map<number, BuiltCell[]>();
  for (const row of rows) {
    const cell = built.get(row.cellId) as BuiltCell;
    byChapter.set(cell.chapter, [...(byChapter.get(cell.chapter) ?? []), cell]);
  }
  const tasks: (() => Promise<void>)[] = [];
  for (const [chapter, cells] of [...byChapter].sort((a, b) => a[0] - b[0])) {
    const notebook = notebookOf(mapping, chapter, info?.chapterTitles.get(chapter) ?? null);
    const ordered = [...cells].sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0));
    for (const block of chunk(ordered, BLOCK_SIZE)) tasks.push(() => sendBlock(ctx, notebook, block));
  }
  log?.(`${info?.title ?? publicationId}: ${rows.length} células em ${tasks.length} pedidos`);
  await pool(tasks, deps.concurrency ?? 1, () => ctx.aborted);
  // O que não foi tentado porque a rede caiu fica como estava (pendente): conta como pendente.
  if (ctx.aborted) {
    const untried = rows.length - (report.sent + report.refused + report.pending);
    if (untried > 0) report.pending += untried;
  }
}

/**
 * O lote: as publicações pedidas (ou todas as que têm fila), só o que está pendente.
 * `publicationId` ausente varre todas as que têm fila.
 */
export async function sendQueued(
  deps: SendDeps,
  options: SendOptions & { readonly publicationId?: string },
): Promise<SendReport> {
  const report = emptyReport();
  const publicationIds =
    options.publicationId !== undefined
      ? [options.publicationId]
      : await deps.store.publicationsWithQueue(options.includeRefused === true);
  for (const publicationId of publicationIds) {
    await sendPublication(
      deps,
      {
        publicationId,
        ...(options.chapter !== undefined ? { chapter: options.chapter } : {}),
        ...(options.includeRefused ? { includeRefused: true } : {}),
      },
      options,
      report,
    );
    if (report.aborted) break;
  }
  return report;
}

export interface ConfirmResult {
  /** Células marcadas como Confirmadas no LBB. */
  readonly confirmed: number;
  /** Células da questão que o acervo aceitou agora. */
  readonly sent: number;
  /** Seguem na fila (rede, ou livro sem mapeamento, ou recusa do acervo): o motivo vem em `errors`. */
  readonly notSent: number;
  readonly errors: readonly string[];
}

export interface ConfirmInput {
  /** O nó do item (a questão, ou a alínea). */
  readonly nodeId: string;
  /** Quem aceitou: o identificador do usuário (o e-mail). */
  readonly by: string;
  readonly positions?: readonly number[];
  readonly at?: Date;
}

/**
 * A pessoa aceitou a questão: marca o nível Confirmada (`confirmedBy` e `confirmedAt`) e envia na hora
 * a questão inteira, num pedido só. A confirmação no LBB vale mesmo que o envio falhe: a célula fica
 * pendente na fila e segue no próximo `--reenviar-acervo`. Nunca lança por causa do acervo.
 */
export async function confirmarCelulas(deps: SendDeps, input: ConfirmInput): Promise<ConfirmResult> {
  const by = input.by.trim();
  if (by === "") throw new Error("confirmarCelulas: quem confirmou não pode ser vazio");
  const marked = await deps.store.confirmCells({
    nodeId: input.nodeId,
    by,
    at: input.at ?? new Date(),
    ...(input.positions ? { positions: input.positions } : {}),
  });
  if (marked === null || marked.confirmed === 0) return { confirmed: 0, sent: 0, notSent: 0, errors: [] };

  const report = emptyReport();
  try {
    await sendPublication(deps, { publicationId: marked.publicationId, nodeId: input.nodeId }, {}, report);
  } catch (error) {
    // Falha inesperada no envio (o banco da fila, por exemplo): a confirmação já foi gravada.
    const message = error instanceof Error ? error.message : String(error);
    report.errors.push(`envio ao acervo: ${message}`);
    report.pending = Math.max(report.pending, marked.confirmed - report.sent);
  }
  return {
    confirmed: marked.confirmed,
    sent: report.sent,
    notSent: report.pending + report.refused + report.unmapped + report.invalid,
    errors: report.errors,
  };
}
