/**
 * Os prompts de visão dos *Schaum's Outline* de probabilidade e estatística (`book-schaum-v1`), em inglês.
 *
 * O PDF é digital: a camada de texto traz as letras, os dígitos e a prosa exatos, e o perfil refaz a conta pela geometria
 * dos glifos. A visão só lê a **faixa** que a geometria não explicou (binômio com parêntese alto, integral com limites,
 * somatório, matriz, linha cujo símbolo a camada não dá), num recorte apertado. O número é inglês: ponto decimal e
 * vírgula de milhar ("0.25", "10,000"), e fica como está impresso.
 */

const COMMON = [
  "Write every expression between `$`: a function, probability `P(A \\cap B)`, a fraction `\\frac{a}{b}`, a binomial coefficient `\\binom{n}{k}`, a sum `\\sum_{i=1}^{n}`, an integral `\\int_a^b`, a root `\\sqrt{x}`, a power, a subscript, a set.",
  "Keep the English words, the decimal point and the thousands comma exactly as printed. Keep the letters `(a)`, `(b)` of the parts.",
  "Figures, graphs and diagrams are NOT text: do not describe or transcribe them.",
  "Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Answer with the transcription only, without code fences.",
];

/** A faixa que o perfil entrega à visão (`metadata.segmentPrompt`): uma conta ou uma linha de texto com conta. */
export function schaumFormulaPrompt(): string {
  return [
    "The image is a tight crop of ONE formula, equation or line of text with a formula from a probability and statistics textbook, in English. It may start with a problem number such as `2.41.`: keep it.",
    "Transcribe ONLY what is in the crop, in LaTeX, with the math between `$`. A system or a piecewise function is `\\begin{cases} … \\end{cases}`; a calculation over several lines, one formula per line. Prose stays as text, without `$`.",
    ...COMMON,
  ].join(" ");
}

/** O item inteiro (um problema, um exemplo ou um parágrafo de teoria) quando a leitura por faixa não serve. */
export function schaumItemPrompt(number: string | null): string {
  const which = number === null ? "the item that starts at the top of the crop" : `problem ${number}`;
  return [
    "The image is a crop of a probability and statistics textbook (Schaum's Outline), in English. Parts of neighbouring items may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed. Each part \`(a)\`, \`(b)\` starts a line.`,
    ...COMMON,
  ].join(" ");
}
