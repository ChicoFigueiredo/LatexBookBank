import { marksOfDecision, SUBQUESTIONS_REVIEW_TAG, type SubquestionMarks } from "../domain/subquestion-marks";
import { resolveDoubtful, type Arbitration } from "../domain/subquestion-arbitration";
import {
  decideSubquestions,
  type SplitInput,
  type SplitOption,
  type SubquestionDecision,
  type SubquestionPart,
} from "../domain/subquestion-split";

/**
 * Corrige no lugar as questões já aprovadas (ADR 0012): as que têm subitens no enunciado ganham
 * filhas, a lista a)–e) de alternativas vira múltipla escolha, e o que o divisor não resolveu fica
 * marcado para uma pessoa olhar.
 *
 * A **decisão** é a do divisor puro — a mesma da aprovação do scan. Este caso de uso só escolhe o
 * que fazer com ela (dividir, converter, marcar), pede à IA que olhe o PDF nas dúvidas, quando
 * mandam, e entrega o plano ao armazenamento. Sem `apply`, é ensaio: nada é escrito.
 *
 * Idempotente: a questão que já tem filhas nem é candidata, e a que já está marcada para revisão
 * e continua sem solução não é regravada.
 */

/** Uma questão de primeiro nível, ainda sem filhas, como o armazenamento a lê. */
export interface CorrectionCandidate {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly questionId: string;
  readonly originalLabel: string | null;
  readonly input: SplitInput;
  /** Os nomes das tags da questão: é por elas que se sabe que ela já foi marcada. */
  readonly tags: readonly string[];
}

/** O que muda numa questão que se divide ou se converte. */
export interface Restructure {
  /** O tipo novo, ou `null` quando não muda. */
  readonly type: "MULTIPLE_CHOICE" | null;
  readonly statementLatex: string;
  readonly answerLatex: string;
  readonly solutionLatex: string;
  /** As alternativas novas, na ordem da letra; `null` deixa as que a questão tem. */
  readonly options: readonly SplitOption[] | null;
  readonly parts: readonly SubquestionPart[];
}

export type CorrectionPlan =
  | { readonly action: "restructure"; readonly restructure: Restructure; readonly marks: SubquestionMarks | null }
  | { readonly action: "mark"; readonly marks: SubquestionMarks }
  | { readonly action: "keep" };

export interface CorrectionStore {
  publicationTitle(publicationId: string): Promise<string>;
  candidates(publicationId: string): Promise<readonly CorrectionCandidate[]>;
  /** Escreve o plano numa transação só e revalida a questão e as filhas. */
  apply(candidate: CorrectionCandidate, plan: Exclude<CorrectionPlan, { readonly action: "keep" }>): Promise<void>;
}

export interface ArbiterAnswer {
  readonly arbitration: Arbitration | null;
  readonly cached: boolean;
  readonly error?: string;
}

export interface StructureArbiter {
  arbitrate(question: { readonly nodeId: string; readonly questionId: string; readonly statementLatex: string }): Promise<ArbiterAnswer>;
}

export type DecisionLabel = "none" | "split" | "toMultipleChoice" | "problemWithFallback" | "problemWithoutFallback" | "doubtful";

const labelOf = (decision: SubquestionDecision): DecisionLabel =>
  decision.kind === "problem" ? (decision.fallback === null ? "problemWithoutFallback" : "problemWithFallback") : decision.kind;

/** A decisão em forma de escrita, ou `null` quando ela não divide nada. */
export function restructureOf(decision: SubquestionDecision): Restructure | null {
  if (decision.kind === "split") {
    return {
      type: null,
      statementLatex: decision.statementLatex,
      answerLatex: decision.answerLatex,
      solutionLatex: decision.solutionLatex,
      options: null,
      parts: decision.parts,
    };
  }
  if (decision.kind === "toMultipleChoice") {
    return {
      type: "MULTIPLE_CHOICE",
      statementLatex: decision.statementLatex,
      answerLatex: decision.answerLatex,
      solutionLatex: decision.solutionLatex,
      options: decision.options,
      parts: decision.parts,
    };
  }
  if (decision.kind === "problem" && decision.fallback !== null) {
    // O que dava para fazer com segurança: o enunciado se divide, e a resposta fica inteira no pai.
    return { type: null, ...decision.fallback, options: null };
  }
  return null;
}

export interface MarkedEntry {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly questionId: string;
  readonly originalLabel: string | null;
  readonly decision: DecisionLabel;
  readonly reason: string;
  readonly ai: string | null;
  /** Já tinha a tag de revisão: nada foi regravado. */
  readonly alreadyMarked: boolean;
  /** Restruturada e ainda assim para revisar (resposta que não se reparte; lista sem a certa). */
  readonly restructured: boolean;
}

export interface SplitExample {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly originalLabel: string | null;
  readonly before: { readonly type: string; readonly statement: string; readonly answer: string };
  readonly after: {
    readonly type: string;
    readonly statement: string;
    readonly answer: string;
    readonly parts: readonly { readonly label: string; readonly statement: string; readonly answer: string; readonly bound: boolean }[];
  };
}

export interface PublicationReport {
  readonly publicationId: string;
  readonly title: string;
  /** Questões candidatas: de primeiro nível e sem filhas. */
  readonly candidates: number;
  /** A decisão do divisor, antes da IA. */
  readonly decisions: Readonly<Record<DecisionLabel, number>>;
  readonly ai: {
    readonly asked: number;
    readonly cached: number;
    readonly resolved: number;
    readonly denied: number;
    readonly unavailable: number;
  };
  readonly outcomes: {
    readonly restructured: number;
    readonly createdSubquestions: number;
    readonly convertedToMultipleChoice: number;
    readonly marked: number;
    readonly alreadyMarked: number;
    readonly unchanged: number;
  };
  /** As questões deste livro que ficam INVALID por causa desta correção. */
  readonly invalid: number;
  /** Quantas receberam cada tag. */
  readonly tags: Readonly<Record<string, number>>;
}

export interface CorrectionReport {
  readonly applied: boolean;
  readonly useAi: boolean;
  readonly publications: readonly PublicationReport[];
  readonly marked: readonly MarkedEntry[];
  readonly examples: readonly SplitExample[];
  /** As respostas da IA para as dúvidas: pergunta, resposta, e o que o divisor fez com ela. */
  readonly arbitrations: readonly {
    readonly publicationId: string;
    readonly nodeId: string;
    readonly originalLabel: string | null;
    readonly doubt: string;
    readonly answer: Arbitration | null;
    readonly outcome: "resolved" | "denied" | "unavailable";
    readonly cached: boolean;
    readonly error: string | null;
  }[];
  readonly errors: readonly { readonly nodeId: string; readonly error: string }[];
}

const clip = (text: string, size: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > size ? `${flat.slice(0, size)}…` : flat;
};

const EXAMPLES = 20;

export async function correctSubquestions(
  deps: { readonly store: CorrectionStore; readonly arbiter?: StructureArbiter; readonly log?: (line: string) => void },
  command: { readonly publicationIds: readonly string[]; readonly apply: boolean },
): Promise<CorrectionReport> {
  const log = deps.log ?? (() => undefined);
  const publications: PublicationReport[] = [];
  const marked: MarkedEntry[] = [];
  const allSplits: SplitExample[] = [];
  const arbitrations: CorrectionReport["arbitrations"][number][] = [];
  const errors: { nodeId: string; error: string }[] = [];

  for (const publicationId of command.publicationIds) {
    const title = await deps.store.publicationTitle(publicationId);
    const candidates = await deps.store.candidates(publicationId);
    const decisions: Record<DecisionLabel, number> = { none: 0, split: 0, toMultipleChoice: 0, problemWithFallback: 0, problemWithoutFallback: 0, doubtful: 0 };
    const ai = { asked: 0, cached: 0, resolved: 0, denied: 0, unavailable: 0 };
    const outcomes = { restructured: 0, createdSubquestions: 0, convertedToMultipleChoice: 0, marked: 0, alreadyMarked: 0, unchanged: 0 };
    const tags: Record<string, number> = {};
    let invalid = 0;

    log(`${title}: ${candidates.length} questões candidatas`);

    for (const candidate of candidates) {
      let decision = decideSubquestions(candidate.input);
      decisions[labelOf(decision)]++;
      let marks = marksOfDecision(decision);
      let aiNote: string | null = null;

      if (decision.kind === "doubtful" && deps.arbiter !== undefined) {
        const doubt = decision.reason;
        const answer = await deps.arbiter.arbitrate({
          nodeId: candidate.nodeId,
          questionId: candidate.questionId,
          statementLatex: candidate.input.statementLatex,
        });
        ai.asked++;
        if (answer.cached) ai.cached++;
        const resolved = resolveDoubtful(candidate.input, decision, answer.arbitration);
        ai[resolved.outcome]++;
        decision = resolved.decision;
        marks = resolved.marks;
        aiNote = resolved.aiNote;
        arbitrations.push({
          publicationId,
          nodeId: candidate.nodeId,
          originalLabel: candidate.originalLabel,
          doubt,
          answer: answer.arbitration,
          outcome: resolved.outcome,
          cached: answer.cached,
          error: answer.error ?? null,
        });
      }

      const restructure = restructureOf(decision);
      const alreadyMarked = candidate.tags.includes(SUBQUESTIONS_REVIEW_TAG);
      let plan: CorrectionPlan;
      if (restructure !== null) plan = { action: "restructure", restructure, marks };
      else if (marks !== null && alreadyMarked) plan = { action: "keep" };
      else if (marks !== null) plan = { action: "mark", marks };
      else plan = { action: "keep" };

      if (plan.action === "keep") {
        if (marks === null) outcomes.unchanged++;
        else {
          outcomes.alreadyMarked++;
          marked.push(markedEntry(candidate, decision, aiNote, true, false));
        }
        continue;
      }

      if (plan.action === "restructure") {
        outcomes.restructured++;
        outcomes.createdSubquestions += plan.restructure.parts.length;
        if (plan.restructure.type !== null) outcomes.convertedToMultipleChoice++;
        if (decision.kind === "split") allSplits.push(exampleOf(candidate, plan.restructure));
      } else {
        outcomes.marked++;
      }
      if (plan.marks !== null && plan.marks.invalid) {
        invalid++;
        marked.push(markedEntry(candidate, decision, aiNote, false, plan.action === "restructure"));
      }
      for (const tag of plan.marks?.tags ?? []) tags[tag] = (tags[tag] ?? 0) + 1;

      if (command.apply) {
        try {
          await deps.store.apply(candidate, plan);
        } catch (error) {
          errors.push({ nodeId: candidate.nodeId, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }

    publications.push({ publicationId, title, candidates: candidates.length, decisions, ai, outcomes, invalid, tags });
    log(`  ${JSON.stringify({ decisions, outcomes })}`);
  }

  // Vinte exemplos de divisão espalhados pelo conjunto inteiro, para conferência humana.
  const step = Math.max(1, Math.floor(allSplits.length / EXAMPLES));
  const examples = allSplits.filter((_, index) => index % step === 0).slice(0, EXAMPLES);

  return { applied: command.apply, useAi: deps.arbiter !== undefined, publications, marked, examples, arbitrations, errors };
}

function markedEntry(
  candidate: CorrectionCandidate,
  decision: SubquestionDecision,
  ai: string | null,
  alreadyMarked: boolean,
  restructured: boolean,
): MarkedEntry {
  return {
    publicationId: candidate.publicationId,
    nodeId: candidate.nodeId,
    questionId: candidate.questionId,
    originalLabel: candidate.originalLabel,
    decision: labelOf(decision),
    reason: decision.kind === "problem" || decision.kind === "doubtful" ? decision.reason : "alternativa correta desconhecida",
    ai,
    alreadyMarked,
    restructured,
  };
}

function exampleOf(candidate: CorrectionCandidate, restructure: Restructure): SplitExample {
  return {
    publicationId: candidate.publicationId,
    nodeId: candidate.nodeId,
    originalLabel: candidate.originalLabel,
    before: {
      type: candidate.input.type,
      statement: clip(candidate.input.statementLatex, 400),
      answer: clip(candidate.input.answerLatex, 200),
    },
    after: {
      type: restructure.type ?? candidate.input.type,
      statement: clip(restructure.statementLatex, 200),
      answer: clip(restructure.answerLatex, 120),
      parts: restructure.parts.map((part) => ({
        label: part.originalLabel,
        statement: clip(part.statementLatex, 80),
        answer: clip(part.answerLatex ?? "", 60),
        bound: part.bound,
      })),
    },
  };
}
