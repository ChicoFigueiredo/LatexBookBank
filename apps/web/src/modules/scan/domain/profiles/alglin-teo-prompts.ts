/**
 * Os prompts de visão dos livros de Álgebra Linear em inglês (Friedberg, Meyer, Axler): `book-alglin-*-v1`.
 *
 * O PDF é digital e a camada de texto traz a prosa certa. A visão entra onde a geometria dos glifos não explicou a faixa
 * (matriz com delimitador alto, expoente empilhado, fonte de matemática de glifos trocados) e lê o recorte inteiro do item,
 * da definição, do teorema, da demonstração ou do exemplo. Os livros são em inglês, com ponto decimal.
 */

const COMMON = [
  "Do not simplify, solve, explain or invent anything that is not in the image, and do not complete what is cut off.",
  "Figures, graphs and diagrams are NOT text: do not describe them.",
  "Answer only with the transcription, without code fences.",
];

const MATH =
  "Write every mathematical expression between `$ $`: vectors and scalars (`$x \\in V$`), sets (`$\\{ v_1, \\dots, v_n \\}$`), maps (`$T: V \\to W$`), matrices (`$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$`, with `bmatrix` or `vmatrix` for square brackets or determinant bars), sums (`$\\sum_{i=1}^{n}$`), indices, exponents, norms (`$\\|x\\|$`), inner products (`$\\langle x, y \\rangle$`) and every equality. Keep the author's notation exactly.";

/** O exercício de um livro de Álgebra Linear: o número, o enunciado e as partes (a), (b). */
export function alglinItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered exercise that starts at the top of the crop" : `exercise number ${number}`;
  return [
    "The image is the crop of ONE exercise from a Linear Algebra textbook, in English. At the edges there may be pieces of neighbouring exercises: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX. ${MATH}`,
    `Begin with the exercise label${number === null ? "" : ` ("${number}.")`}, as printed, and keep the parts "(a)", "(b)" as they are.`,
    "A display equation alone on its line goes between `\\[` and `\\]`.",
    ...COMMON,
  ].join(" ");
}

/** O trecho de teoria (parágrafo, definição, enunciado, demonstração): o recorte já vem apertado nele. */
export function alglinTeoriaPrompt(): string {
  return [
    'The image is the crop of a passage of a Linear Algebra textbook, in English: a paragraph, a definition, the statement of a theorem, or a proof. The bold or boxed label ("Definition", "Theorem 1.10", "Proof") is part of the text.',
    `Transcribe ONLY what is in the crop, in LaTeX. ${MATH}`,
    "A display equation alone on its line goes between `\\[` and `\\]`. Ignore margin notes, page headers and page numbers.",
    ...COMMON,
  ].join(" ");
}

/** O exemplo (com o "Solution" ou o "Problem"): o recorte vai do rótulo ao fim da solução. */
export function alglinExemploPrompt(): string {
  return [
    'The image is the crop of ONE worked example from a Linear Algebra textbook, in English, with its label ("Example 3", "Example 1.2.1") and its solution.',
    `Transcribe ONLY what is in the crop, in LaTeX, starting with the label. ${MATH}`,
    "A display equation alone on its line goes between `\\[` and `\\]`. Ignore margin notes, page headers and page numbers.",
    ...COMMON,
  ].join(" ");
}

/** A resposta de um exercício ímpar, nas páginas do fim do livro: curta, só o que está no recorte. */
export function alglinRespostaPrompt(number: string | null): string {
  return [
    'The image is the crop of the ANSWER to ONE exercise, from the "Answers to Selected Exercises" of a Linear Algebra textbook, in English. At the edges there may be pieces of neighbouring answers: ignore them.',
    `Transcribe ONLY the answer${number === null ? "" : ` to exercise ${number}`}, in LaTeX, without the leading exercise number. ${MATH}`,
    'Keep the parts "(a)", "(b)" as they are. The answers are short: do not add words that are not there.',
    ...COMMON,
  ].join(" ");
}
