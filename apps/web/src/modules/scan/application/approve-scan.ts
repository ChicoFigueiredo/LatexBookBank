import {
  planApproval,
  type ApprovalPlan,
  type ApprovalProfile,
  type ExistingAnchor,
  type ExistingNode,
} from "@modules/scan/domain/approval-plan";
import { isBookAnswer, planAnswerApproval, type AnswerApprovalPlan } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/profiles";
import {
  planResolutionApproval,
  type ResolutionApprovalPlan,
  type ResolvedBook,
} from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";

import { ScanRunNotFoundError, ScanRunStateError } from "./control-scan";
import type { ScanRun, ScanStore } from "./scan-store";

/**
 * Aprovar a proposta (Fase 8 do prompt 03 · D45, D53): o único caminho da proposta para o acervo.
 *
 * O plano é calculado no domínio com a árvore que já existe; a gravação é uma transação só — nós,
 * questões `DRAFT`, âncoras, ligações, corpo das seções e a marca em cada item. Falhou no meio,
 * nada entrou. Aprovar de novo não duplica: o que já entrou está marcado, e o que coincide com o
 * acervo fica *já no acervo*.
 */

export interface ApprovalContext {
  readonly nodes: readonly ExistingNode[];
  readonly anchors: readonly ExistingAnchor[];
  /**
   * O livro que esta publicação **resolve** (ADR 0013), com as questões dele. Presente (mesmo sem
   * questões) quando a publicação tem `resolvesPublicationId`; `null` ou ausente, quando não tem.
   */
  readonly resolved?: ResolvedBook | null;
}

export interface ApprovalSummary {
  readonly createdNodes: number;
  readonly createdQuestions: number;
  readonly reusedNodes: number;
  readonly bodyAppends: number;
  /** Texto que entrou no enunciado de uma questão — a figura do exercício (#246). */
  readonly statementAppends: number;
  /** Respostas do livro que entraram nas questões (D77): a alternativa marcada, ou a Resposta. */
  readonly answers: number;
  /** As subquestões que o divisor separou das questões (ADR 0012); já contadas em `createdQuestions`. */
  readonly subquestions: number;
  /** As questões que entraram em "Com problema" porque o divisor não soube separá-las. */
  readonly flaggedQuestions: number;
  readonly anchors: number;
  readonly alreadyInCollection: number;
  readonly materializedItems: number;
  /** Livro de resoluções (ADR 0013): as questões em que a aprovação escreveu a Resolução. */
  readonly resolutionWrites?: number;
  /** Quantas dessas foram para "Com problema" por o texto não se repartir pelas subquestões. */
  readonly resolutionFlagged?: number;
}

export interface ScanApprovalWriter {
  readContext(publicationId: string, sourceAssetId: string): Promise<ApprovalContext>;
  execute(input: {
    readonly run: ScanRun;
    readonly profile: ApprovalProfile;
    readonly plan: ApprovalPlan;
    readonly items: readonly ScanItem[];
    readonly now: Date;
  }): Promise<ApprovalSummary>;
  /**
   * A aprovação cruzada do livro de resoluções (ADR 0013): escreve na Resolução das questões de
   * outra publicação, numa transação só. Quem não a implementa não aprova livro de resoluções.
   */
  executeResolutions?(input: {
    readonly run: ScanRun;
    readonly profile: ApprovalProfile;
    readonly plan: ResolutionApprovalPlan;
    readonly items: readonly ScanItem[];
    readonly now: Date;
  }): Promise<ApprovalSummary>;
  /**
   * O livro da própria publicação com as questões já aprovadas, para a aprovação das respostas de fim de
   * livro (ADR 0017). Quem não o implementa não aprova esse tipo de execução.
   */
  readBook?(publicationId: string): Promise<ResolvedBook | null>;
  /** Escreve cada resposta na Resposta da questão do mesmo livro, numa transação só (ADR 0017). */
  executeAnswers?(input: {
    readonly run: ScanRun;
    readonly profile: ApprovalProfile;
    readonly plan: AnswerApprovalPlan;
    readonly items: readonly ScanItem[];
    readonly now: Date;
  }): Promise<ApprovalSummary>;
}

export class DestinationNotInPublicationError extends Error {
  constructor() {
    super("O destino escolhido não é um nó deste livro.");
    this.name = "DestinationNotInPublicationError";
  }
}

/**
 * Outra aprovação da mesma proposta gravou antes desta (#247, CAP-11).
 *
 * O plano sai de uma leitura feita fora da transação: duas abas — ou a requisição reenviada porque
 * a primeira parecia travada — calculavam o mesmo plano, e o SQLite, serializando as duas
 * transações, gravava o livro duas vezes. O escritor recusa marcar item que já tem nó, e a
 * transação inteira volta: nada entra em dobro, e a tela manda recarregar.
 */
export class ApprovalConflictError extends Error {
  constructor() {
    super("Outra aprovação desta proposta terminou antes. Recarregue a revisão para ver o que entrou.");
    this.name = "ApprovalConflictError";
  }
}

export async function approveScan(
  deps: { readonly store: ScanStore; readonly writer: ScanApprovalWriter; readonly now?: () => Date },
  command: { readonly runId: string; readonly destinationId: string | null; readonly includeSuggested: boolean },
): Promise<{
  readonly summary: ApprovalSummary;
  readonly skipped: ApprovalPlan["skipped"];
  readonly flagged: ApprovalPlan["flagged"];
}> {
  const run = await deps.store.findRun(command.runId);
  if (!run) throw new ScanRunNotFoundError(command.runId);
  if (run.state !== "READY_FOR_REVIEW" && run.state !== "APPROVED") {
    throw new ScanRunStateError("Só uma proposta pronta pode ser aprovada.");
  }
  /*
    Aprovar não precisa do perfil vivo (ADR 0008).

    O que o plano lê do perfil são três dados, e a execução guarda os três desde o dia da
    varredura. Uma proposta revisada linha a linha não pode virar trabalho perdido porque alguém
    renomeou um arquivo no código depois. Só execução antiga, anterior ao retrato, ainda depende
    do registro — e aí o erro diz exatamente isso.
  */
  const live = captureProfile(run.profileId);
  const profile: ApprovalProfile | null = live
    ? { id: live.id, version: live.version, defaultQuestionType: live.settings.defaultQuestionType }
    : run.profileSnapshot
      ? { id: run.profileId, version: run.profileVersion, defaultQuestionType: run.profileSnapshot.defaultQuestionType }
      : null;
  if (!profile) {
    throw new ScanRunStateError(
      `O perfil ${run.profileId} não está mais registrado, e esta execução é anterior ao retrato do perfil.`,
    );
  }

  const [items, context] = await Promise.all([
    deps.store.listItems(run.id),
    deps.writer.readContext(run.publicationId, run.sourceAssetId),
  ]);

  if (command.destinationId && !context.nodes.some((node) => node.id === command.destinationId)) {
    throw new DestinationNotInPublicationError();
  }

  /*
    As respostas de fim de livro (ADR 0017) também não criam nó: cada uma vai à Resposta da questão
    "Ejercicio N, item k" do próprio livro, já aprovada. Como no livro de resoluções, o que não casa
    é recusado com o motivo, e nunca vira nó.
  */
  if (items.some(isBookAnswer)) {
    if (!deps.writer.readBook || !deps.writer.executeAnswers) throw new ScanRunStateError("Este escritor não aprova respostas de fim de livro.");
    const answerPlan = planAnswerApproval({
      items,
      includeSuggested: command.includeSuggested,
      book: await deps.writer.readBook(run.publicationId),
    });
    const empty = { createdNodes: 0, createdQuestions: 0, reusedNodes: 0, bodyAppends: 0, statementAppends: 0, answers: 0, subquestions: 0, flaggedQuestions: 0, anchors: 0, alreadyInCollection: 0, materializedItems: 0 };
    if (answerPlan.steps.length === 0 && answerPlan.skipped.length === 0) return { summary: empty, skipped: [], flagged: [] };
    const summary = await deps.writer.executeAnswers({ run, profile, plan: answerPlan, items, now: deps.now?.() ?? new Date() });
    return { summary, skipped: answerPlan.skipped, flagged: [] };
  }

  /*
    O livro de resoluções não cria nó: a aprovação dele escreve no livro que ele resolve. É o que
    decide o tipo dos itens: a execução cujo perfil entrega resoluções vai por aqui mesmo quando a
    publicação ainda não diz qual livro resolve, e então cada resolução é recusada com o motivo,
    em vez de virar nó do livro de resoluções.
  */
  if (items.some((item) => item.kind === "RESOLUTION")) {
    const resolutionPlan = planResolutionApproval({
      items,
      includeSuggested: command.includeSuggested,
      resolved: context.resolved ?? null,
    });
    const empty = { createdNodes: 0, createdQuestions: 0, reusedNodes: 0, bodyAppends: 0, statementAppends: 0, answers: 0, subquestions: 0, flaggedQuestions: 0, anchors: 0, alreadyInCollection: 0, materializedItems: 0, resolutionWrites: 0, resolutionFlagged: 0 };
    if (resolutionPlan.steps.length === 0 && resolutionPlan.skipped.length === 0) {
      return { summary: empty, skipped: [], flagged: [] };
    }
    if (!deps.writer.executeResolutions) throw new ScanRunStateError("Este escritor não aprova livro de resoluções.");
    const summary = await deps.writer.executeResolutions({ run, profile, plan: resolutionPlan, items, now: deps.now?.() ?? new Date() });
    return { summary, skipped: resolutionPlan.skipped, flagged: resolutionPlan.flagged };
  }

  const plan = planApproval({
    items,
    profile,
    destinationId: command.destinationId,
    includeSuggested: command.includeSuggested,
    existingNodes: context.nodes,
    existingAnchors: context.anchors,
  });

  const summary =
    plan.steps.length === 0
      ? { createdNodes: 0, createdQuestions: 0, reusedNodes: 0, bodyAppends: 0, statementAppends: 0, answers: 0, subquestions: 0, flaggedQuestions: 0, anchors: 0, alreadyInCollection: 0, materializedItems: 0 }
      : await deps.writer.execute({ run, profile, plan, items, now: deps.now?.() ?? new Date() });

  return { summary, skipped: plan.skipped, flagged: plan.flagged };
}
