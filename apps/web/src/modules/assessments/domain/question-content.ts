// Os plugins se registram ao serem importados. Sem esta linha, num processo em que ninguém mais
// os importou, `pluginFor` devolveria `null` para todo tipo e a prova inteira seria recusada.
import "@modules/questions/domain/plugins";
import { isQuestionType } from "@modules/questions/domain/question-type";
import { pluginFor, visibleOptions } from "@modules/questions/domain/question-type-plugin";

import type { AssessmentQuestionContent } from "./assessment-template";
import type { SubquestionContent } from "./subquestion-plan";

/**
 * A questão guardada, do jeito que a avaliação a lê.
 *
 * O tipo chega como `String` porque o conector SQLite não tem `enum`; é aqui que ele vira decisão.
 */
export interface StoredQuestion {
  readonly id: string;
  readonly type: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly answerLatex: string;
  readonly options: readonly {
    readonly id: string;
    readonly statementLatex: string;
    readonly isCorrect: boolean;
  }[];
  /** Só da questão-pai (ADR 0012). */
  readonly instructionsLatex?: string | null;
  readonly shuffleSubquestions?: boolean;
}

/**
 * O conteúdo de uma questão na prova, **perguntado ao plugin do tipo** (#262).
 *
 * A avaliação lia as alternativas sem olhar o tipo e guardava uma correta só
 * (`options.find(isCorrect)`). Com isso a múltipla escolha saía com metade do gabarito, e a
 * questão que virou discursiva saía com a)…e) impressas — embora o render da própria questão, que
 * passa pelo plugin, não as mostrasse.
 *
 * O tipo sem plugin não é adivinhado: `supported: false`, e o sorteio o recusa. Imprimir um
 * `SUM_OF_CORRECT` como se fosse escolha simples daria um gabarito errado, e um gabarito errado só
 * aparece na sala.
 */
export function assessmentContentOf(
  question: StoredQuestion,
  flags: {
    readonly inTrash: boolean;
    /** As subquestões vivas da questão, em ordem de nó, em qualquer profundidade. */
    readonly subquestions?: readonly SubquestionContent[];
  },
): AssessmentQuestionContent {
  const type = isQuestionType(question.type) ? question.type : null;
  const plugin = type === null ? null : pluginFor(type);
  const options = type === null ? [] : visibleOptions(type, question.options);

  return {
    questionId: question.id,
    statementLatex: question.statementLatex,
    solutionLatex: question.solutionLatex,
    answerLatex: question.answerLatex,
    supported: plugin !== null,
    hasOptions: plugin?.options != null,
    options: Object.fromEntries(options.map((option) => [option.id, option.statementLatex])),
    correctOptionIds: options.filter((option) => option.isCorrect).map((option) => option.id),
    points: null,
    inTrash: flags.inTrash,
    // Só quando há: a questão sem filhas segue com a forma de sempre.
    ...(flags.subquestions !== undefined && flags.subquestions.length > 0
      ? {
          subquestions: flags.subquestions,
          shuffleSubquestions: question.shuffleSubquestions === true,
          instructionsLatex: question.instructionsLatex ?? "",
        }
      : {}),
  };
}

/**
 * As alternativas próprias de uma subquestão de múltipla escolha, **perguntadas ao plugin do
 * tipo** como as da questão: o tipo sem alternativas (a discursiva que já teve algumas) não as
 * imprime. Vazio quando a subquestão não tem.
 */
export function subquestionOptionsOf(
  question: Pick<StoredQuestion, "type" | "options">,
): Pick<SubquestionContent, "options" | "correctOptionIds"> | Record<string, never> {
  const options = isQuestionType(question.type) ? visibleOptions(question.type, question.options) : [];
  if (options.length === 0) return {};

  return {
    options: Object.fromEntries(options.map((option) => [option.id, option.statementLatex])),
    correctOptionIds: options.filter((option) => option.isCorrect).map((option) => option.id),
  };
}
