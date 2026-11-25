/**
 * Onde a lista de subquestões entra no enunciado do pai (ADR 0012).
 *
 * Por padrão a lista vem logo depois do enunciado. Mas o livro tem o que vem **depois** da lista —
 * "É (são) verdadeira(s):", "Destas, é (são) falsa(s)", um parágrafo de fechamento —, e esse texto
 * não pode ir para antes dela. O enunciado do pai então traz uma linha exatamente igual a
 * `% [subquestoes]`: um comentário LaTeX (invisível na página, e só ASCII de propósito), com a
 * abertura antes e o fechamento depois. A lista entra no lugar da linha.
 *
 * Este módulo é o **único** que sabe cortar o enunciado nessa linha: a compilação, o preview e a
 * impressão da avaliação pedem o corte aqui, e o divisor pede aqui como escrevê-lo. Sem a linha o
 * corte não existe (`null`) e vale o comportamento de sempre; e, sem filhas, a linha é só
 * comentário e ninguém a corta.
 */

export const SUBQUESTIONS_MARK = "% [subquestoes]";

const isMarkLine = (line: string): boolean => line.trim() === SUBQUESTIONS_MARK;

/** O enunciado do pai, cortado na marca: o que vem antes e o que vem depois da lista. */
export interface StatementCut {
  readonly opening: string;
  readonly closing: string;
  /** Índice, no texto original, em que a linha da marca começa e em que ela termina (sem a quebra). */
  readonly markStart: number;
  readonly markEnd: number;
}

/** O corte do texto na primeira linha da marca; `null` sem marca. */
export function cutAtSubquestionsMark(statement: string): StatementCut | null {
  let offset = 0;
  for (const line of statement.split("\n")) {
    const end = offset + line.length;
    if (isMarkLine(line)) {
      return {
        opening: statement.slice(0, offset),
        closing: statement.slice(Math.min(end + 1, statement.length)),
        markStart: offset,
        markEnd: end,
      };
    }
    offset = end + 1;
  }
  return null;
}

/** O corte em linhas (os blocos da compilação): a linha da marca sai, e `index` é a posição dela. */
export function cutLinesAtSubquestionsMark(
  lines: readonly string[],
): { readonly before: readonly string[]; readonly after: readonly string[]; readonly index: number } | null {
  const index = lines.findIndex(isMarkLine);
  if (index < 0) return null;
  return { before: lines.slice(0, index), after: lines.slice(index + 1), index };
}

/**
 * O enunciado do pai com o fechamento depois da lista: `abertura`, a marca, `fechamento`.
 *
 * Sem fechamento, é só a abertura — a marca só existe quando há o que pôr depois dela.
 */
export function withSubquestionsClosing(opening: string, closing: string): string {
  if (closing.trim() === "") return opening;
  return [opening, SUBQUESTIONS_MARK, closing].filter((piece) => piece.trim() !== "").join("\n\n");
}
