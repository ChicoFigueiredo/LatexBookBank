/**
 * Os prompts de visão das *Lições de Física de Feynman* (`book-feynman-licoes-v1`) e das *Dicas de Física*
 * (`book-feynman-dicas-v1`), em português.
 *
 * O PDF é digital, mas a equação em destaque é uma imagem e o símbolo no meio da frase também: a visão lê a
 * equação sozinha (recorte apertado, sem o número) ou o parágrafo que a geometria do texto não explicou.
 */

const COMMON = [
  "Do not simplify, solve, explain or invent anything that is not in the image, and do not complete what is cut off.",
  "Figures, graphs and diagrams are NOT text: do not describe them.",
  "Answer only with the transcription, without code fences.",
];

const MATH =
  "Write every mathematical expression between `$ $`: variables and indices (`$m_i x_i$`), Greek letters (`$\\omega$`, `$\\theta$`), fractions (`$\\frac{a}{b}$`), roots, integrals (`$\\int_a^b$`), sums (`$\\sum_i$`), vectors (`$\\mathbf{F}$` or `$\\vec{F}$`, as printed), derivatives (`$\\frac{dx}{dt}$`), quantum bras and kets (`$\\langle a | b \\rangle$`) and every equality. Keep the author's notation exactly. A quantity with a unit is written number first, then a thin space and the unit in upright letters: `$12\\,\\mathrm{m/s}$`, `$3{,}0 \\times 10^{5}\\,\\mathrm{N}$`, `$20\\,\\mathrm{cm/s^{2}}$`; keep the decimal comma as `{,}`, write the unit and the digits exactly as printed (never convert units, never round, never add or drop digits). A letter that is a variable (`$m$`, `$v$`, `$g$`) stays in normal italic, and a physical constant stays as its symbol (`$c$`, `$G$`, `$\\hbar$`, `$k_B$`), never replaced by its value.";

/** O parágrafo de teoria (ou o pedaço dele que a geometria não leu): português, com a conta em `$ $`. */
export function feynmanTeoriaPrompt(): string {
  return [
    "The image is the crop of a passage of a Physics textbook (Feynman Lectures on Physics) in Portuguese: one or more lines of a paragraph, possibly with symbols or equations in the middle of the sentence.",
    `Transcribe ONLY what is in the crop, in LaTeX, keeping the Portuguese words exactly as printed (with their accents). ${MATH}`,
    "A display equation alone on its line goes between `\\[` and `\\]`. Ignore page headers, page numbers, margin figures and captions.",
    ...COMMON,
  ].join(" ");
}

/** A equação em destaque: só a conta, sem o número impresso à direita. */
export function feynmanEquacaoPrompt(): string {
  return [
    "The image is the crop of ONE displayed equation (or a few aligned lines) from a Physics textbook. The equation number in parentheses at the right edge, if any, is NOT part of the equation: leave it out.",
    `Transcribe ONLY the equation, in LaTeX, between \`\\[\` and \`\\]\`. ${MATH}`,
    "Several aligned lines go in one `\\begin{aligned} ... \\end{aligned}` with `&` before each `=`. If a trailing comma or period is printed after the equation, keep it.",
    ...COMMON,
  ].join(" ");
}

/** O exercício das *Dicas de Física*: número "N-M", dificuldade em asteriscos, enunciado e partes a), b). */
export function feynmanItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered exercise that starts at the top of the crop" : `exercise number ${number}`;
  return [
    "The image is the crop of ONE exercise from a Physics problem collection, in Portuguese (units: ft, lb, mi, kg, m). At the edges there may be pieces of neighbouring exercises: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, keeping the Portuguese words exactly as printed. ${MATH}`,
    'Leave out the leading difficulty asterisks and the exercise number, and keep the parts "a)", "b)" as they are, one per line. Do not transcribe the figure or its caption ("FIGURA 4.2").',
    ...COMMON,
  ].join(" ");
}

/** A resposta do fim do livro: UMA resposta (fórmula ou número com unidade), curta, sem o número do exercício. */
export function feynmanRespostaPrompt(): string {
  return [
    'The image is the crop of ONE answer, from the "Respostas dos Exercícios" at the end of a Physics problem collection, in Portuguese. The exercise number (like "3 -1") is NOT in the crop and must not be written.',
    `Transcribe ONLY the answer, in LaTeX, keeping the parts "a)", "b)" one per line. ${MATH}`,
    "The answer is short: do not add words that are not there. Keep numbers and units exactly as printed (`kg-wt`, `ft`, `mi hr^{-1}`): the number first, then `\\,` and the unit in `\\mathrm{}` (`$12\\,\\mathrm{m/s}$`, `$5{,}8\\,\\mathrm{kg}$`), with the same digits as the book and no conversion or rounding.",
    ...COMMON,
  ].join(" ");
}
