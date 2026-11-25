import { letterOfLabel, splitJudgementAnswer, type AnswerSplit, type Judgement } from "../domain/subquestion-answer-lists";

/**
 * Reparte a resposta que ficou inteira no pai pelas filhas (ADR 0012), quando o livro a escreveu
 * como julgamento por letra — "São verdadeiras: a, c, d", "V, F, F, V" — e o analisador puro
 * (`subquestion-answer-lists`) consegue dar um valor a **cada** letra. O que ele não reparte fica
 * como está: a pessoa continua vendo a tag e o motivo.
 *
 * Idempotente: depois de repartida, o pai tem a resposta vazia e as filhas têm resposta, e nenhuma
 * das duas condições deixa a questão voltar a ser candidata.
 */

export interface ResplitChild {
  readonly nodeId: string;
  readonly questionId: string;
  readonly originalLabel: string | null;
  readonly answerLatex: string;
}

/** Um pai marcado para revisão, com as filhas na ordem da árvore. */
export interface ResplitCandidate {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly questionId: string;
  readonly originalLabel: string | null;
  readonly answerLatex: string;
  readonly children: readonly ResplitChild[];
}

export interface ResplitWrite {
  /** A resposta de cada filha, por `questionId`. */
  readonly answers: ReadonlyMap<string, Judgement>;
  /** A frase da revisão: o que mudou e por quê. */
  readonly note: string;
}

export interface ResplitStore {
  publicationTitle(publicationId: string): Promise<string>;
  /** Os pais com a tag de revisão e ao menos duas filhas. */
  candidates(publicationId: string): Promise<readonly ResplitCandidate[]>;
  /**
   * Grava numa transação (revisão antes, depois filhas e pai), revalida e tira a tag de revisão
   * se nada mais ficou pendente. Devolve se a tag saiu.
   */
  apply(candidate: ResplitCandidate, write: ResplitWrite): Promise<{ readonly cleared: boolean }>;
}

export interface ResplitExample {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly originalLabel: string | null;
  readonly before: string;
  readonly after: readonly { readonly label: string; readonly answer: string }[];
}

export interface ResplitPublicationReport {
  readonly publicationId: string;
  readonly title: string;
  readonly candidates: number;
  /** Pais que o analisador reparte. */
  readonly resolved: number;
  readonly clearedTag: number;
  /** Pais que continuam como estão, por não ter formato reconhecido. */
  readonly left: number;
  readonly byFormat: Readonly<Record<AnswerSplit["format"], number>>;
  readonly examples: readonly ResplitExample[];
}

export interface ResplitReport {
  readonly apply: boolean;
  readonly publications: readonly ResplitPublicationReport[];
  readonly errors: readonly { readonly nodeId: string; readonly error: string }[];
}

export interface ResplitDeps {
  readonly store: ResplitStore;
  readonly log?: (line: string) => void;
}

const EXAMPLES_PER_BOOK = 5;

/** O que se grava num pai, ou `null` quando ele não é candidato ou o analisador não reparte. */
export function planResplit(candidate: ResplitCandidate): { readonly write: ResplitWrite; readonly split: AnswerSplit } | null {
  if (candidate.answerLatex.trim() === "") return null;
  // Se alguma filha já tem resposta, a pessoa mexeu: o que está lá não se sobrescreve.
  if (candidate.children.some((child) => child.answerLatex.trim() !== "")) return null;

  const letters = candidate.children.map((child) => letterOfLabel(child.originalLabel));
  if (letters.some((letter) => letter === null)) return null;
  const split = splitJudgementAnswer(candidate.answerLatex, letters as string[]);
  if (split === null) return null;

  const answers = new Map<string, Judgement>();
  for (const [index, child] of candidate.children.entries()) {
    answers.set(child.questionId, split.byLetter.get(letters[index] as string) as Judgement);
  }
  const summary = candidate.children.map((child, index) => `${letters[index]}) ${answers.get(child.questionId)}`).join(", ");
  return {
    split,
    write: { answers, note: `resposta repartida pelas ${candidate.children.length} subquestões (${summary})` },
  };
}

export async function resplitAnswers(
  deps: ResplitDeps,
  options: { readonly publicationIds: readonly string[]; readonly apply: boolean },
): Promise<ResplitReport> {
  const log = deps.log ?? (() => undefined);
  const publications: ResplitPublicationReport[] = [];
  const errors: { nodeId: string; error: string }[] = [];

  for (const publicationId of options.publicationIds) {
    const title = await deps.store.publicationTitle(publicationId);
    const candidates = await deps.store.candidates(publicationId);
    const byFormat = { lists: 0, positional: 0 };
    const examples: ResplitExample[] = [];
    let resolved = 0;
    let clearedTag = 0;

    for (const candidate of candidates) {
      const plan = planResplit(candidate);
      if (plan === null) continue;
      resolved += 1;
      byFormat[plan.split.format] += 1;
      if (examples.length < EXAMPLES_PER_BOOK) {
        examples.push({
          publicationId,
          nodeId: candidate.nodeId,
          originalLabel: candidate.originalLabel,
          before: candidate.answerLatex,
          after: candidate.children.map((child) => ({
            label: child.originalLabel ?? "",
            answer: plan.write.answers.get(child.questionId) as string,
          })),
        });
      }
      if (!options.apply) continue;
      try {
        const { cleared } = await deps.store.apply(candidate, plan.write);
        if (cleared) clearedTag += 1;
      } catch (error) {
        errors.push({ nodeId: candidate.nodeId, error: error instanceof Error ? error.message : String(error) });
      }
    }

    const report: ResplitPublicationReport = {
      publicationId,
      title,
      candidates: candidates.length,
      resolved,
      clearedTag,
      left: candidates.length - resolved,
      byFormat,
      examples,
    };
    publications.push(report);
    log(`${title}: ${resolved} de ${candidates.length} pais repartidos (${byFormat.lists} listas, ${byFormat.positional} posicionais) · tag tirada em ${clearedTag}`);
  }

  return { apply: options.apply, publications, errors };
}
