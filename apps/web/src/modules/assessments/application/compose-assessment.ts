import {
  renderAssessment,
  TEMPLATE_AUDIENCES,
  type AssessmentHeader,
  type AssessmentQuestionContent,
  type TemplateAudience,
  type TemplateOptions,
} from "../domain/assessment-template";
import {
  allocatePoints,
  indexExceptions,
  type SubquestionException,
} from "../domain/subquestion-plan";
import { answerKey, buildVariant, type Variant } from "../domain/variant";

/**
 * Da avaliação guardada às três versões impressas.
 *
 * O que este arquivo acrescenta ao domínio é a **ordem**: sortear uma vez e usar a mesma variante
 * nas três chamadas. Sortear por versão daria três provas diferentes com o mesmo nome — a do
 * aluno com a resposta em `c`, a do professor com ela em `a` —, que é o pior defeito possível
 * numa prova, porque só aparece na correção.
 *
 * Ver spec §20 · D9 · issue #143.
 */

export interface AssessmentItemRecord {
  readonly questionId: string;
  readonly points: number | null;
  readonly pinnedLastOptionIds: readonly string[];
  /**
   * O que o item diz das subquestões da questão (ADR 0012), só por exceção: a livre que fica de
   * fora, ou a que tem pontos próprios. Sem linha, a subquestão entra e divide os pontos do item
   * por igual.
   */
  readonly subquestions?: readonly ItemSubquestionRecord[];
}

export type ItemSubquestionRecord = SubquestionException;

export interface AssessmentRecord {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly notes: string | null;
  readonly items: readonly AssessmentItemRecord[];
}

export interface VariantSpec {
  readonly label: string;
  readonly seed: number;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  /** Embaralha as subquestões livres dos pais embaralháveis. Padrão: não. */
  readonly shuffleSubquestions?: boolean;
}

export class EmptyAssessmentError extends Error {
  constructor() {
    super("Esta avaliação não tem nenhuma questão — não há prova a gerar.");
    this.name = "EmptyAssessmentError";
  }
}

export class MissingQuestionError extends Error {
  constructor(readonly questionId: string) {
    super(`A questão \`${questionId}\` está na prova mas não foi encontrada no acervo.`);
    this.name = "MissingQuestionError";
  }
}

/**
 * Há questão de tipo que a avaliação não sabe imprimir nem corrigir (#262).
 *
 * Um tipo sem plugin não diz se tem alternativas nem quantas corretas aceita. Imprimi-lo como
 * escolha simples daria um gabarito errado — o defeito que só aparece na correção.
 */
export class UnsupportedQuestionTypeError extends Error {
  constructor(readonly questionIds: readonly string[]) {
    super(
      `${questionIds.length} questão(ões) da prova são de um tipo que a avaliação ainda não sabe ` +
        "imprimir. Tire-as da prova ou troque o tipo delas.",
    );
    this.name = "UnsupportedQuestionTypeError";
  }
}

/**
 * Há questão da prova cujo nó está na lixeira (#263).
 *
 * Recusa, e não pula: pular daria uma prova com uma questão a menos do que a tela mostra, e
 * imprimir daria uma questão que a pessoa acha ter excluído. Quem decide é ela — tirar da prova ou
 * restaurar da lixeira —, e por isso a recusa leva a lista.
 */
export class QuestionsInTrashError extends Error {
  constructor(readonly questionIds: readonly string[]) {
    super(
      `${questionIds.length} questão(ões) da prova estão na lixeira. Tire-as da prova ou ` +
        "restaure-as antes de sortear a variante.",
    );
    this.name = "QuestionsInTrashError";
  }
}

/**
 * Sorteia a variante a partir do conteúdo real das questões.
 *
 * O conteúdo entra inteiro, e não só a contagem de alternativas: o sorteio precisa dos **ids**,
 * porque é o id que a variante guarda. Contar alternativas e gerar posições daria um mapa que
 * aponta para "a terceira", e a terceira muda quando alguém edita a questão.
 */
export function composeVariant(
  assessment: AssessmentRecord,
  spec: VariantSpec,
  content: Readonly<Record<string, AssessmentQuestionContent>>,
): Variant {
  if (assessment.items.length === 0) throw new EmptyAssessmentError();

  const inTrash = assessment.items
    .filter((item) => content[item.questionId]?.inTrash === true)
    .map((item) => item.questionId);
  if (inTrash.length > 0) throw new QuestionsInTrashError(inTrash);

  const unsupported = assessment.items
    .filter((item) => content[item.questionId]?.supported === false)
    .map((item) => item.questionId);
  if (unsupported.length > 0) throw new UnsupportedQuestionTypeError(unsupported);

  return buildVariant({
    label: spec.label,
    seed: spec.seed,
    shuffleQuestions: spec.shuffleQuestions,
    shuffleSubquestions: spec.shuffleSubquestions === true,
    questions: assessment.items.map((item) => {
      const question = content[item.questionId];
      if (question === undefined) throw new MissingQuestionError(item.questionId);

      return {
        questionId: item.questionId,
        optionIds: Object.keys(question.options),
        pinnedLastOptionIds: item.pinnedLastOptionIds,
        shuffleOptions: spec.shuffleOptions,
        ...(question.subquestions !== undefined && question.subquestions.length > 0
          ? {
              subquestions: {
                parent: {
                  id: item.questionId,
                  shuffleSubquestions: question.shuffleSubquestions === true,
                  subquestions: question.subquestions,
                },
                exceptions: item.subquestions ?? [],
              },
            }
          : {}),
      };
    }),
  });
}

export interface ComposedVersions {
  readonly variant: Variant;
  /** `questionId` → letras das corretas, **como foram impressas**. */
  readonly answers: Readonly<Record<string, readonly string[]>>;
  readonly latexByAudience: Readonly<Record<TemplateAudience, string>>;
}

/**
 * O conteúdo com os pontos da prova: o do item (que a questão não guarda) e o de cada subquestão
 * que entra. A subquestão com pontos próprios que não cabem no item faz o item valer a soma.
 */
export function withAssessmentPoints(
  assessment: AssessmentRecord,
  content: Readonly<Record<string, AssessmentQuestionContent>>,
): Record<string, AssessmentQuestionContent> {
  const result: Record<string, AssessmentQuestionContent> = { ...content };

  for (const item of assessment.items) {
    const question = content[item.questionId];
    if (question === undefined) continue;

    if (question.subquestions !== undefined && question.subquestions.length > 0) {
      const allocation = allocatePoints(
        { subquestions: question.subquestions },
        item.points,
        indexExceptions(item.subquestions),
      );
      result[item.questionId] = {
        ...question,
        points: allocation.total ?? question.points,
        subquestionPoints: allocation.byId,
      };
    } else if (item.points !== null) {
      result[item.questionId] = { ...question, points: item.points };
    }
  }
  return result;
}

/**
 * As três versões, da **mesma** variante.
 *
 * O gabarito sai do mapa de letras, não de um novo sorteio — é a diferença entre conferir contra
 * o que foi impresso e torcer para dar o mesmo.
 */
export function composeVersions(
  assessment: AssessmentRecord,
  variant: Variant,
  content: Readonly<Record<string, AssessmentQuestionContent>>,
  options?: TemplateOptions,
): ComposedVersions {
  const withPoints = withAssessmentPoints(assessment, content);
  const header: AssessmentHeader = {
    title: assessment.title,
    subtitle: assessment.subtitle,
    notes: assessment.notes,
    variantLabel: variant.label,
  };

  const correctByQuestion: Record<string, readonly string[]> = {};
  for (const question of variant.questions) {
    const correct = content[question.questionId]?.correctOptionIds;
    if (correct !== undefined) correctByQuestion[question.questionId] = correct;
  }

  const latexByAudience = Object.fromEntries(
    TEMPLATE_AUDIENCES.map((audience) => [
      audience,
      renderAssessment({
        audience,
        header,
        variant,
        content: withPoints,
        ...(options === undefined ? {} : { options }),
      }),
    ]),
  ) as Record<TemplateAudience, string>;

  return { variant, answers: answerKey(variant, correctByQuestion), latexByAudience };
}
