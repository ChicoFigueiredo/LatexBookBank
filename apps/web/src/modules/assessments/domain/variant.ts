import { optionLabelAt } from "@modules/questions/domain/question-type";

import { createPrng, shuffle, type Prng } from "./prng";
import {
  indexExceptions,
  planSubquestionOrder,
  type SubquestionContent,
  type SubquestionException,
  type SubquestionOrderEntry,
  type SubquestionParent,
} from "./subquestion-plan";

/**
 * Uma variante de prova: as questões numa ordem, as alternativas noutra, e **o mapa de letras**.
 *
 * O mapa é a peça que impede o gabarito de se perder. A letra é projeção da posição embaralhada
 * (D9/§8.5) — na variante A a resposta certa é `c)`, na B é `a)`, e as duas apontam para a mesma
 * `optionId`. Sem guardar a correspondência, corrigir a prova depois exigiria refazer o
 * embaralhamento e torcer para que nada tenha mudado no meio.
 *
 * Guardar a **seed** não substitui o mapa: ela reproduz a permutação, mas só enquanto a questão
 * tiver exatamente as mesmas alternativas. Uma alternativa acrescentada meses depois mudaria o
 * resultado, e a prova já impressa não muda junto.
 *
 * Ver spec §20 · D9 · issue #127.
 */

export interface VariantQuestionInput {
  readonly questionId: string;
  readonly optionIds: readonly string[];
  /** Alternativas que não se movem — "nenhuma das anteriores" no fim, por exemplo. */
  readonly pinnedLastOptionIds?: readonly string[];
  readonly shuffleOptions?: boolean;
  /**
   * A questão-pai e as subquestões dela (ADR 0012), com o que o item diz delas. Ausente, a
   * questão não tem subquestões na prova.
   */
  readonly subquestions?: {
    readonly parent: SubquestionParent;
    readonly exceptions?: readonly SubquestionException[];
  };
}

/** A ordem das alternativas de uma subquestão de múltipla escolha, como saiu impressa. */
export interface SubquestionOptionOrder {
  readonly optionIds: readonly string[];
  readonly labelByOptionId: Readonly<Record<string, string>>;
}

export interface VariantQuestion {
  readonly questionId: string;
  /** Ordem final das alternativas, por id. */
  readonly optionIds: readonly string[];
  /** `optionId` → letra exibida. É o que permite corrigir a prova depois. */
  readonly labelByOptionId: Readonly<Record<string, string>>;
  /**
   * A ordem impressa das subquestões, de todos os níveis, com o rótulo exibido. Vazio quando a
   * questão não tem subquestões na prova.
   */
  readonly subquestions: readonly SubquestionOrderEntry[];
  /**
   * As alternativas das subquestões que têm as suas, por id da subquestão. Só as que entram na
   * prova. Vazio quando nenhuma subquestão é de múltipla escolha.
   */
  readonly subquestionOptions: Readonly<Record<string, SubquestionOptionOrder>>;
}

export interface Variant {
  readonly label: string;
  readonly seed: number;
  readonly questions: readonly VariantQuestion[];
}

export interface BuildVariantInput {
  readonly label: string;
  readonly seed: number;
  readonly questions: readonly VariantQuestionInput[];
  readonly shuffleQuestions?: boolean;
  /** Embaralha as subquestões **livres** dos pais embaralháveis. Padrão: não. */
  readonly shuffleSubquestions?: boolean;
}

/**
 * Monta a variante.
 *
 * A ordem das operações é parte do contrato: **primeiro as questões, depois as alternativas de
 * cada uma, na ordem final**. Trocar isso muda toda a saída para a mesma seed — e o requisito da
 * fase é que a mesma seed dê a mesma prova, o que inclui não mexer nisto depois.
 */
export function buildVariant(input: BuildVariantInput): Variant {
  const prng = createPrng(input.seed);

  const questions =
    input.shuffleQuestions === true ? shuffle(input.questions, prng) : [...input.questions];

  const built = questions.map((question) => buildQuestion(question, prng));

  // As subquestões saem **depois** de todas as questões e alternativas, e não no meio delas: a
  // ordem das questões e das alternativas de uma seed não depende de a chave estar ligada, e uma
  // variante sorteada antes da subquestão existir continua a mesma.
  const withSubquestions = built.map((question, index) => {
    const plan = (questions[index] as VariantQuestionInput).subquestions;
    if (plan === undefined) return question;

    return {
      ...question,
      subquestions: planSubquestionOrder(
        plan.parent,
        indexExceptions(plan.exceptions),
        input.shuffleSubquestions === true,
        prng,
      ),
    };
  });

  // As alternativas das subquestões, numa terceira passada e na ordem impressa: a seed de quem não
  // tem subquestão de múltipla escolha não gasta nenhum número a mais, e a variante antiga não muda.
  const withSubquestionOptions = withSubquestions.map((question, index) => {
    const source = questions[index] as VariantQuestionInput;
    if (source.subquestions === undefined || question.subquestions.length === 0) return question;

    const contentById = new Map<string, SubquestionContent>();
    const collect = (nodes: readonly SubquestionContent[]): void => {
      for (const node of nodes) {
        contentById.set(node.id, node);
        collect(node.subquestions);
      }
    };
    collect(source.subquestions.parent.subquestions);

    const subquestionOptions: Record<string, SubquestionOptionOrder> = {};
    for (const entry of question.subquestions) {
      const ids = Object.keys(contentById.get(entry.subquestionId)?.options ?? {});
      if (ids.length === 0) continue;
      subquestionOptions[entry.subquestionId] = orderOptions(
        ids,
        [],
        source.shuffleOptions,
        prng,
      );
    }
    return { ...question, subquestionOptions };
  });

  return { label: input.label, seed: input.seed, questions: withSubquestionOptions };
}

function buildQuestion(question: VariantQuestionInput, prng: Prng): VariantQuestion {
  const { optionIds, labelByOptionId } = orderOptions(
    question.optionIds,
    question.pinnedLastOptionIds ?? [],
    question.shuffleOptions,
    prng,
  );

  return {
    questionId: question.questionId,
    optionIds,
    labelByOptionId,
    subquestions: [],
    subquestionOptions: {},
  };
}

function orderOptions(
  optionIds: readonly string[],
  pinnedLast: readonly string[],
  shuffleOptions: boolean | undefined,
  prng: Prng,
): SubquestionOptionOrder {
  const pinned = new Set(pinnedLast);

  const movable = optionIds.filter((id) => !pinned.has(id));
  // Presas ficam no fim, na ordem original: "nenhuma das anteriores" antes de uma alternativa
  // comum não é embaralhamento, é erro de prova.
  const fixed = optionIds.filter((id) => pinned.has(id));

  const ordered =
    shuffleOptions === false ? [...movable, ...fixed] : [...shuffle(movable, prng), ...fixed];

  const labelByOptionId: Record<string, string> = {};
  for (const [index, id] of ordered.entries()) {
    // A letra vem da posição **na variante**, e é só projeção — o endereço continua sendo o id.
    labelByOptionId[id] = optionLabelAt(index);
  }

  return { optionIds: ordered, labelByOptionId };
}

/**
 * O gabarito de uma variante: as letras que as respostas certas receberam.
 *
 * Sai do mapa, e não de um novo embaralhamento — é a diferença entre "conferir contra o que foi
 * impresso" e "torcer para dar o mesmo".
 *
 * Uma **lista** por questão, na ordem impressa: a múltipla escolha tem várias corretas, e devolver
 * só a primeira era o gabarito que penalizava quem acertou a segunda (#262).
 */
export function answerKey(
  variant: Variant,
  correctByQuestion: Readonly<Record<string, readonly string[]>>,
): Readonly<Record<string, readonly string[]>> {
  const key: Record<string, readonly string[]> = {};

  for (const question of variant.questions) {
    const correct = correctByQuestion[question.questionId];
    if (correct === undefined || correct.length === 0) continue;

    // Alternativa correta que não está na variante é dado incoerente, não um caso a preencher com
    // um traço: quem monta a prova precisa saber antes de imprimi-la.
    for (const optionId of correct) {
      if (question.labelByOptionId[optionId] === undefined) {
        throw new Error(
          `A questão \`${question.questionId}\` marca como correta uma alternativa que não está na variante.`,
        );
      }
    }

    key[question.questionId] = question.optionIds
      .filter((optionId) => correct.includes(optionId))
      .map((optionId) => question.labelByOptionId[optionId] as string);
  }

  return key;
}

/**
 * Um resumo estável da variante, para comparar duas execuções.
 *
 * Ordenado e sem espaço supérfluo: é o que torna "byte a byte" uma afirmação verificável em vez
 * de uma figura de linguagem.
 */
export function fingerprint(variant: Variant): string {
  return JSON.stringify({
    label: variant.label,
    seed: variant.seed,
    questions: variant.questions.map((question) => ({
      questionId: question.questionId,
      optionIds: question.optionIds,
      labels: Object.keys(question.labelByOptionId)
        .sort()
        .map((id) => `${id}=${question.labelByOptionId[id]}`),
      ...(Object.keys(question.subquestionOptions).length > 0
        ? {
            subquestionOptions: Object.keys(question.subquestionOptions)
              .sort()
              .map((id) => {
                const order = question.subquestionOptions[id] as SubquestionOptionOrder;
                return `${id}:${order.optionIds.map((o) => `${o}=${order.labelByOptionId[o]}`).join(",")}`;
              }),
          }
        : {}),
      // Só quando há: a variante sem subquestões tem a impressão digital de sempre.
      ...(question.subquestions.length > 0
        ? {
            subquestions: question.subquestions.map(
              (entry) => `${entry.parentQuestionId}/${entry.subquestionId}=${entry.displayedLabel}`,
            ),
          }
        : {}),
    })),
  });
}
