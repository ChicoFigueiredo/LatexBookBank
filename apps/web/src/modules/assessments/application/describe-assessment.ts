import { inferLabelStyle, projectLabel } from "@modules/questions/domain/subquestion-label";

import type { AssessmentQuestionContent } from "../domain/assessment-template";
import {
  allocatePoints,
  indexExceptions,
  isIncluded,
  type ExceptionIndex,
  type SubquestionContent,
} from "../domain/subquestion-plan";
import type { AssessmentItemRecord } from "./compose-assessment";

/**
 * O item da prova como a tela de montagem o lê: as subquestões com a caixa de inclusão e os
 * pontos, e o que o item passa a valer.
 *
 * A conta é do domínio (`allocatePoints`); aqui só se monta a linha. A tela não recalcula nada: o
 * que ela mostra é o que a impressão usa.
 */

const EXCERPT = 120;

export interface SubquestionRow {
  readonly id: string;
  /** 0 para filha do pai; 1 para neta. */
  readonly depth: number;
  /** O rótulo do livro, projetado da ordem (`a)`, `II.`). Na prova ele pode mudar, se embaralhar. */
  readonly label: string;
  readonly excerpt: string;
  /** Alguma ancestral saiu da prova: esta sai junto, e a tela não a oferece. */
  readonly underExcluded: boolean;
  /** Presa: não se desmarca. */
  readonly bound: boolean;
  /** Entra na prova (a presa sempre; a livre, salvo exceção). */
  readonly included: boolean;
  /** Os pontos próprios, quando a pessoa deu; `null` é "a parte igual". */
  readonly ownPoints: number | null;
  /** O que vale de fato na prova; `null` sem pontos, ou fora da prova. */
  readonly points: number | null;
}

export interface ItemDescription {
  /** O que a pessoa pôs no item. */
  readonly points: number | null;
  /** O que o item vale de fato — a soma das subquestões que entram. Igual a `points` quando cabem. */
  readonly totalPoints: number | null;
  /** O item passa a valer outra coisa que não a que foi posta: as exceções não cabem nele. */
  readonly pointsOverridden: boolean;
  /** Para quem monta; não vai para o PDF. */
  readonly instructionsLatex: string;
  readonly shuffleSubquestions: boolean;
  readonly subquestions: readonly SubquestionRow[];
}

const nearly = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

export function describeItem(
  item: AssessmentItemRecord,
  content: AssessmentQuestionContent | undefined,
): ItemDescription {
  const tree = content?.subquestions ?? [];
  const exceptions = indexExceptions(item.subquestions);
  const allocation = allocatePoints({ subquestions: tree }, item.points, exceptions);

  const rows: SubquestionRow[] = [];
  const walk = (
    children: readonly SubquestionContent[],
    depth: number,
    underExcluded: boolean,
  ): void => {
    const style = inferLabelStyle(children.map((child) => child.originalLabel));
    children.forEach((child, index) => {
      const included = isIncluded(child, exceptions);
      rows.push(
        row(
          child,
          depth,
          projectLabel(index, style),
          included,
          underExcluded,
          exceptions,
          allocation.byId,
        ),
      );
      // As exceções das netas continuam na lista mesmo com a filha fora: religar a filha as traz de volta.
      walk(child.subquestions, depth + 1, underExcluded || !included);
    });
  };
  walk(tree, 0, false);

  const total = tree.length === 0 ? item.points : allocation.total;
  return {
    points: item.points,
    totalPoints: total,
    pointsOverridden:
      tree.length > 0 && total !== null && !(item.points !== null && nearly(total, item.points)),
    instructionsLatex: content?.instructionsLatex ?? "",
    shuffleSubquestions: content?.shuffleSubquestions === true,
    subquestions: rows,
  };
}

function row(
  child: SubquestionContent,
  depth: number,
  label: string,
  included: boolean,
  underExcluded: boolean,
  exceptions: ExceptionIndex,
  byId: Readonly<Record<string, number | null>>,
): SubquestionRow {
  return {
    id: child.id,
    depth,
    label,
    excerpt: child.statementLatex.slice(0, EXCERPT),
    bound: child.boundToParent,
    underExcluded,
    included,
    ownPoints: exceptions.get(child.id)?.points ?? null,
    points: included && !underExcluded ? (byId[child.id] ?? null) : null,
  };
}
