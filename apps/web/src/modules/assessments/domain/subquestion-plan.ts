import { inferLabelStyle, projectLabel } from "@modules/questions/domain/subquestion-label";

import { shuffle, type Prng } from "./prng";

/**
 * As subquestões numa avaliação (ADR 0012): quem entra, em que ordem, com que rótulo e com
 * quantos pontos.
 *
 * A questão-pai entra inteira, e o item da prova só diz o que **foge do padrão** — a subquestão
 * livre que fica de fora, ou a que tem pontos próprios. A **presa** nunca sai: as alternativas do
 * pai a citam ("só I", "I e II"), e uma prova sem a afirmação I teria uma alternativa que fala
 * de nada.
 *
 * Tudo aqui é função pura da árvore, das exceções e do gerador de números aleatórios. É isso que
 * deixa a mesma seed dar a mesma prova, e a ordem impressa ser gravada com o rótulo que saiu.
 */

/** Uma subquestão com o que a prova precisa dela: o texto, a resposta e as filhas dela. */
export interface SubquestionContent {
  /** O id da `Question` da subquestão. */
  readonly id: string;
  /** O rótulo que o livro imprimiu: dele sai o **estilo** da projeção (`a)`, `I.`, `1.`). */
  readonly originalLabel: string | null;
  /** Presa: entra sempre e fica na posição do livro. */
  readonly boundToParent: boolean;
  /** Como pai: as filhas livres podem trocar de ordem numa variante que pedir. */
  readonly shuffleSubquestions: boolean;
  /** O que a avaliação diz das filhas desta (para quem monta; não vai para o PDF). */
  readonly instructionsLatex: string;
  readonly statementLatex: string;
  readonly solutionLatex: string;
  readonly answerLatex: string;
  /**
   * As alternativas próprias da subquestão de múltipla escolha, por id, na ordem do banco. Ausente
   * ou vazio: ela não tem (só enunciado e resposta).
   */
  readonly options?: Readonly<Record<string, string>>;
  /** As corretas das alternativas dela, por `optionId`. */
  readonly correctOptionIds?: readonly string[];
  /** As filhas, na ordem dos nós. */
  readonly subquestions: readonly SubquestionContent[];
}

/** O que se precisa de um pai — a questão do item ou uma subquestão com filhas. */
export interface SubquestionParent {
  readonly id: string;
  readonly shuffleSubquestions: boolean;
  readonly subquestions: readonly SubquestionContent[];
}

/** O que o item diz de uma subquestão: só por exceção (`AssessmentItemSubquestion`). */
export interface SubquestionException {
  /** O id da `Question` da subquestão. */
  readonly subquestionId: string;
  readonly included: boolean;
  readonly points: number | null;
}

/** Uma subquestão na ordem impressa: o análogo do mapa de alternativas, por pai. */
export interface SubquestionOrderEntry {
  readonly parentQuestionId: string;
  readonly subquestionId: string;
  /** Como saiu impresso: `a)`, `II.`… A projeção da posição, não o rótulo do livro. */
  readonly displayedLabel: string;
  /** A partir de 1, entre as irmãs que entraram. */
  readonly position: number;
}

export type ExceptionIndex = ReadonlyMap<string, SubquestionException>;

export const indexExceptions = (
  exceptions: readonly SubquestionException[] | undefined,
): ExceptionIndex => new Map((exceptions ?? []).map((entry) => [entry.subquestionId, entry]));

/** Entra na prova? A presa sempre; a livre, salvo exceção que a tire. */
export function isIncluded(child: SubquestionContent, exceptions: ExceptionIndex): boolean {
  return child.boundToParent || exceptions.get(child.id)?.included !== false;
}

/** As filhas que entram, na ordem do livro. */
export const includedChildren = (
  parent: { readonly subquestions: readonly SubquestionContent[] },
  exceptions: ExceptionIndex,
): readonly SubquestionContent[] =>
  parent.subquestions.filter((child) => isIncluded(child, exceptions));

/**
 * A ordem das filhas que entram.
 *
 * As presas ficam na posição que tinham entre as que entram; as livres se embaralham entre as
 * posições que sobram. Com menos de duas livres não há o que trocar, e **nenhum número é
 * sorteado** — a prova que não embaralha nada consome a mesma sequência de antes.
 */
function orderChildren(
  children: readonly SubquestionContent[],
  shuffleOn: boolean,
  prng: Prng,
): readonly SubquestionContent[] {
  if (!shuffleOn) return children;
  const free = children.filter((child) => !child.boundToParent);
  if (free.length < 2) return children;

  const shuffled = shuffle(free, prng);
  let next = 0;
  return children.map((child) =>
    child.boundToParent ? child : (shuffled[next++] as typeof child),
  );
}

/**
 * A ordem impressa das subquestões de um item, em qualquer profundidade.
 *
 * `shuffleOn` é a chave da variante; o pai (ou a subquestão com filhas) também precisa ter
 * `shuffleSubquestions`. O rótulo é projeção da posição **impressa**, no estilo que os rótulos do
 * livro sugerem — na prova embaralhada sai `a)`, `b)`, `c)` na nova ordem, e o `c)` do livro pode
 * virar o `a)`. A filha que sai da prova não ocupa posição nem gasta letra.
 *
 * A travessia é em profundidade, na ordem impressa: é parte do contrato, porque a mesma seed
 * precisa dar a mesma prova.
 */
export function planSubquestionOrder(
  root: SubquestionParent,
  exceptions: ExceptionIndex,
  shuffleOn: boolean,
  prng: Prng,
): readonly SubquestionOrderEntry[] {
  const out: SubquestionOrderEntry[] = [];

  const visit = (parent: SubquestionParent): void => {
    const kept = includedChildren(parent, exceptions);
    if (kept.length === 0) return;

    const style = inferLabelStyle(parent.subquestions.map((child) => child.originalLabel));
    const ordered = orderChildren(kept, shuffleOn && parent.shuffleSubquestions, prng);

    ordered.forEach((child, index) => {
      out.push({
        parentQuestionId: parent.id,
        subquestionId: child.id,
        displayedLabel: projectLabel(index, style),
        position: index + 1,
      });
    });
    for (const child of ordered) visit(child);
  };

  visit(root);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pontos
// ---------------------------------------------------------------------------------------------

export interface PointsAllocation {
  /**
   * Quanto cada subquestão que entra vale (a que sai não tem entrada). `null`: o item não tem
   * pontos e a subquestão não tem os dela.
   */
  readonly byId: Readonly<Record<string, number | null>>;
  /**
   * Quanto o item vale **de fato**: a soma das filhas. É os pontos do item quando as exceções
   * cabem nele; quando não cabem, passa a ser a soma — e a tela diz isso.
   */
  readonly total: number | null;
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * Distribui os pontos do item pelas filhas que entram.
 *
 * - Sem exceção: dividido por igual.
 * - Subquestão com pontos próprios: fica com eles, e o que sobra do item se divide por igual
 *   entre as que não têm.
 * - Os próprios não cabem no item (a soma passa dele, ou todas têm os seus): **o item passa a
 *   valer a soma**. Quem sobrar sem pontos próprios fica com zero — não há de onde tirar para
 *   elas.
 * - Item sem pontos: só valem os pontos próprios, se houver.
 *
 * Vale em cada nível: a subquestão com filhas reparte o que recebeu entre as dela.
 */
export function allocatePoints(
  root: { readonly subquestions: readonly SubquestionContent[] },
  itemPoints: number | null,
  exceptions: ExceptionIndex,
): PointsAllocation {
  const byId: Record<string, number | null> = {};

  const spread = (
    parent: { readonly subquestions: readonly SubquestionContent[] },
    budget: number | null,
  ): number | null => {
    const kept = includedChildren(parent, exceptions);
    if (kept.length === 0) return budget;

    const own = (child: SubquestionContent): number | null =>
      exceptions.get(child.id)?.points ?? null;
    const withOwn = kept.filter((child) => own(child) !== null);
    const ownSum = withOwn.reduce((sum, child) => sum + (own(child) as number), 0);
    const rest = kept.length - withOwn.length;

    let share: number | null = null;
    if (rest > 0 && budget !== null) share = Math.max(budget - ownSum, 0) / rest;

    let total = 0;
    let anyPoints = false;
    for (const child of kept) {
      const given = own(child) ?? share;
      const effective = spread(child, given);
      byId[child.id] = effective;
      if (effective !== null) {
        total += effective;
        anyPoints = true;
      }
    }
    return anyPoints ? round6(total) : budget;
  };

  return { total: spread(root, itemPoints), byId };
}

// ---------------------------------------------------------------------------------------------
// Validação do que o item diz
// ---------------------------------------------------------------------------------------------

/** O pedido tira da prova uma subquestão presa. */
export class BoundSubquestionError extends Error {
  constructor(readonly subquestionIds: readonly string[]) {
    super(
      'A subquestão presa não sai da prova: as alternativas da questão a citam ("só I", ' +
        '"I e II"). Só a subquestão livre pode ficar de fora.',
    );
    this.name = "BoundSubquestionError";
  }
}

/** A subquestão do pedido não é desta questão. */
export class UnknownSubquestionError extends Error {
  constructor(readonly subquestionIds: readonly string[]) {
    super("Há subquestão no pedido que não pertence a esta questão.");
    this.name = "UnknownSubquestionError";
  }
}

/** Pontos negativos ou que não são número. */
export class InvalidSubquestionPointsError extends Error {
  constructor() {
    super("Os pontos precisam ser um número, zero ou mais.");
    this.name = "InvalidSubquestionPointsError";
  }
}

/** Toda subquestão da árvore, em qualquer profundidade, com a presa herdada do caminho. */
function flatten(parent: {
  readonly subquestions: readonly SubquestionContent[];
}): Map<string, SubquestionContent> {
  const all = new Map<string, SubquestionContent>();
  const walk = (node: { readonly subquestions: readonly SubquestionContent[] }): void => {
    for (const child of node.subquestions) {
      all.set(child.id, child);
      walk(child);
    }
  };
  walk(parent);
  return all;
}

/**
 * Recusa o que o item não pode dizer: subquestão de outra questão, pontos inválidos, e tirar a
 * presa. A regra é daqui e não do banco: a tabela de exceções não a derruba nem a deixa de pé.
 */
export function assertValidExceptions(
  root: { readonly subquestions: readonly SubquestionContent[] },
  exceptions: readonly SubquestionException[],
): void {
  const all = flatten(root);

  const unknown = exceptions.filter((entry) => !all.has(entry.subquestionId));
  if (unknown.length > 0) {
    throw new UnknownSubquestionError(unknown.map((entry) => entry.subquestionId));
  }

  for (const entry of exceptions) {
    if (entry.points !== null && (!Number.isFinite(entry.points) || entry.points < 0)) {
      throw new InvalidSubquestionPointsError();
    }
  }

  const removedBound = exceptions.filter(
    (entry) => !entry.included && all.get(entry.subquestionId)?.boundToParent === true,
  );
  if (removedBound.length > 0) {
    throw new BoundSubquestionError(removedBound.map((entry) => entry.subquestionId));
  }
}

/** Só o que foge do padrão se grava: a linha de quem entra sem pontos próprios não diz nada. */
export const onlyExceptions = (
  exceptions: readonly SubquestionException[],
): readonly SubquestionException[] =>
  exceptions.filter((entry) => !entry.included || entry.points !== null);
