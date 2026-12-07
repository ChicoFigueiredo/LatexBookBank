/**
 * O que a visão escreveu para um pedaço da caixa, repartido em itens pelo número.
 *
 * Diferente de `parseBoxReading` (a leitura da Geometría, que exige a sequência 1, 2, 3 de ponta a ponta): o
 * pedaço de uma coluna começa em qualquer número, e a numeração das colunas é "de cima para baixo em cada uma".
 * Aqui o item abre onde a linha começa com um número **maior que o do item anterior do mesmo pedaço**; a linha
 * que não começa assim continua o item de cima (ou é a instrução, se ainda não há item).
 */

export interface TilePiece {
  readonly number: number;
  /** O item como a visão o escreveu, com o número na frente. */
  readonly text: string;
}

export interface TileParse {
  /** A frase de instrução que vem antes do primeiro item (sem o número do círculo da caixa), ou "". */
  readonly instruction: string;
  readonly pieces: readonly TilePiece[];
  /** Linhas que começam com um número fora de ordem: a visão repetiu ou desordenou, e a linha foi descartada. */
  readonly discarded: readonly string[];
}

const LEAD = /^\s*(?:\*\*|\\textbf\{)?\s*\$?\s*(\d{1,3})\s*[.)](?:\s+(?=\S)|(?=[$\\(]))/;
/** O maior número de item que uma caixa do livro tem. */
export const MAX_ITEM_NUMBER = 150;

/** A cerca de código que a visão às vezes põe em volta. */
const unfenced = (text: string): string => text.replace(/^\s*```[a-z]*\s*\n?/i, "").replace(/\n?```\s*$/, "");

/** O número do círculo da caixa ("145 Simplificar:") que a visão põe na frente da instrução. */
export function cleanInstruction(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/^\s*\d{1,3}\s+(?=\p{L})/u, "")
    .trim();
}

/** A fração que a visão escreve como `$623 \atop 979}$` (chave sobrando, não compila) volta a ser `\frac`. */
export const fixAtop = (text: string): string =>
  text.replace(/\$\s*([^$\\{}]+?)\s*\\atop\s*([^$\\{}]+?)\s*\}\s*\$/g, (_all, top: string, bottom: string) => `$\\frac{${top}}{${bottom}}$`);

export function parseTileReading(reading: string): TileParse {
  const rows = fixAtop(unfenced(reading))
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row.trim() !== "");
  const instruction: string[] = [];
  const pieces: { number: number; lines: string[] }[] = [];
  const discarded: string[] = [];
  for (const row of rows) {
    const lead = LEAD.exec(row);
    const n = lead ? Number.parseInt(lead[1]!, 10) : null;
    const seen = n !== null && pieces.some((piece) => piece.number === n);
    // A leitura segue a linha quando a caixa tem colunas lado a lado (10, 22, 11, 23...): o número só não pode repetir.
    if (n !== null && n >= 1 && n <= MAX_ITEM_NUMBER && !seen) {
      pieces.push({ number: n, lines: [row.trim()] });
    } else if (n !== null && seen) {
      discarded.push(row.trim());
    } else if (pieces.length > 0) {
      pieces.at(-1)!.lines.push(row.trim());
    } else instruction.push(row.trim());
  }
  return {
    instruction: cleanInstruction(instruction.join(" ")),
    pieces: pieces.map((piece) => ({ number: piece.number, text: piece.lines.join("\n") })),
    discarded,
  };
}
