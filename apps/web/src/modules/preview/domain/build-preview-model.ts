import { optionLabelAt } from "@modules/questions/domain/question-type";
import { inferLabelStyle, projectLabel } from "@modules/questions/domain/subquestion-label";
import { cutAtSubquestionsMark } from "@modules/questions/domain/subquestion-position";

import { parseLatexPreview } from "./parse-latex-preview";
import type { PreviewModel, PreviewOption, PreviewSubquestion } from "./preview-model";

/**
 * `QuestionAggregate → PreviewModel`, o primeiro passo do pipeline da spec §11.
 *
 * A entrada é descrita aqui, e não importada do módulo de questões, de propósito: o preview
 * precisa dos campos de texto e de uma lista de alternativas, e amarrá-lo ao agregado
 * inteiro faria qualquer mudança no schema de questões bater numa camada que não tem nada a ver
 * com isso.
 */

export interface PreviewSourceOption {
  readonly statementLatex: string;
  readonly isCorrect: boolean;
}

export interface PreviewSource {
  readonly statementLatex: string;
  readonly solutionLatex: string;
  /**
   * A resposta final (CONTEXT.md, *Resposta*). Opcional porque só a questão a tem: o corpo do nó e
   * a página do scan usam o mesmo preview, sem campo de resposta nenhum.
   */
  readonly answerLatex?: string;
  readonly complementLatex: string;
  /** Já na ordem de `sortKey` — quem ordena é o repositório, não o preview. */
  readonly options: readonly PreviewSourceOption[];
  /** As subquestões, na ordem dos nós (ADR 0012). Ausente: a questão não tem. */
  readonly subquestions?: readonly PreviewSubquestionSource[];
}

/** Uma subquestão como o preview a recebe: a questão dela, e o rótulo que o livro imprimiu. */
export interface PreviewSubquestionSource extends PreviewSource {
  /** Só para descobrir o estilo (`a)`, `I.`, `1.`); o rótulo mostrado é projeção da ordem. */
  readonly originalLabel?: string | null;
}

/**
 * A letra da alternativa vem do módulo de questões.
 *
 * Ela **já existia lá** (`optionLabelAt`), e eu escrevi uma segunda cópia aqui sem perceber — e
 * quase uma terceira dentro do plugin de múltipla escolha. Três implementações da mesma regra é
 * como uma delas passa a divergir e ninguém descobre qual está certa.
 *
 * O lugar dela é o domínio de questões: a regra é de lá (D9, spec §8.5 — a letra é projeção da
 * ordem, nunca identidade), e o preview é só mais um consumidor.
 */
export { optionLabelAt as optionLetter } from "@modules/questions/domain/question-type";

function previewSubquestions(
  children: readonly PreviewSubquestionSource[],
): readonly PreviewSubquestion[] {
  const style = inferLabelStyle(children.map((child) => child.originalLabel));

  return children.map((child, index) => {
    const model = buildPreviewModel(child);
    return { ...model, label: projectLabel(index, style) };
  });
}

export function buildPreviewModel(source: PreviewSource): PreviewModel {
  const options: PreviewOption[] = source.options.map((option, index) => ({
    letter: optionLabelAt(index),
    blocks: parseLatexPreview(option.statementLatex),
    isCorrect: option.isCorrect,
  }));

  const hasChildren = (source.subquestions?.length ?? 0) > 0;
  const cut = hasChildren ? cutAtSubquestionsMark(source.statementLatex) : null;

  return {
    // Com a marca, o enunciado se lê em dois pedaços: a abertura antes da lista e o fechamento
    // depois dela. Cada um é lido do **texto original** (o outro pedaço vira espaço, que não muda
    // o tamanho), e por isso os `range` dos blocos continuam valendo para o editor.
    statement: parseLatexPreview(cut ? source.statementLatex.slice(0, cut.markStart) : source.statementLatex),
    ...(cut
      ? {
          statementClosing: parseLatexPreview(
            source.statementLatex.slice(0, cut.markEnd).replace(/[^\n]/g, " ") +
              source.statementLatex.slice(cut.markEnd),
          ),
        }
      : {}),
    options,
    solution: parseLatexPreview(source.solutionLatex),
    answer: parseLatexPreview(source.answerLatex ?? ""),
    complement: parseLatexPreview(source.complementLatex),
    ...(hasChildren ? { subquestions: previewSubquestions(source.subquestions ?? []) } : {}),
  };
}
