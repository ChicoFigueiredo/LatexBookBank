/**
 * Os prompts de visão da biblioteca "Equações Diferenciais" para o *Schaum's Outline of Differential Equations* de Bronson e
 * Costa (`book-bronson-edo-v1`), em inglês.
 *
 * O PDF é digital, mas a conta não vem inteira na camada de texto: a fração é desenho (o numerador e o denominador chegam como
 * dois pedaços soltos), o expoente e o índice perdem o lugar, e `ℝ`, `∞`, `π` e as letras gregas somem ou viram letra latina
 * ("x = p"). A camada dá a estrutura (o número do item, a ordem, a prosa) e a visão lê o **recorte do item inteiro**. A
 * notação é a de equações diferenciais: derivada com linha (`y'`, `y''`) ou em razão (`\frac{dy}{dx}`), integral, série,
 * transformada de Laplace (`\mathcal{L}`), matriz e vetor.
 *
 * Os textos têm frases-âncora que o script de aplicação usa para dizer de que tipo é cada leitura (`kindOfRequest` em
 * `scripts/apply-edo-bronson.ts`): "crop of ONE problem", "ANSWER to ONE supplementary problem".
 */

const MATH_EN = [
  "Write every expression between `$`: derivative (`y'`, `y''`, `y^{(4)}`, `\\frac{dy}{dx}`, `\\frac{d^2y}{dx^2}`, `\\dot{y}`), partial derivative (`\\frac{\\partial u}{\\partial t}`), integral (`\\int_a^b f(x)\\,dx`), sum (`\\sum_{n=0}^{\\infty}`), limit, fraction (`\\frac{a}{b}`), root, power, subscript (`c_1`, `y_n`), Greek letter (`\\pi`, `\\lambda`, `\\theta`, `\\omega`), `\\infty`, the real numbers `\\mathbb{R}`, interval (`(0, \\infty)`), Laplace transform (`\\mathcal{L}\\{f(t)\\}`), absolute value, determinant and matrix (`\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}`), vector (`\\mathbf{x}`) and set.",
  "Where the text layer in the crop shows a symbol missing, read the symbol from the image (for example a blank before `= (0, \\infty)` is `I` or `\\mathbb{R}`, a lone `p` in `y(p)` is `\\pi`).",
  "Keep the English words, the decimal point and the thousands comma exactly as printed, and the letters `(a)`, `(b)` of the parts. An equation number printed at the right margin may stay at the end of the line; never add one that is not printed.",
  "Computer code (Mathematica, spreadsheet formulas) is written in `\\texttt{…}` with the characters as printed.",
  "Graphs, plots, tables drawn as pictures and diagrams are NOT text: do not describe or transcribe them (a caption like `Fig. 2-1` may stay).",
  "Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Answer with the transcription only, without code fences.",
];

/** O problema suplementar (ou do capítulo 39): o número e o enunciado. */
export function edoItemPrompt(number: string | null): string {
  const which = number === null ? "the problem that starts at the top of the crop" : `problem number ${number}`;
  return [
    "The image is a crop of ONE problem from a textbook of differential equations (Schaum's Outline), in English. Parts of neighbouring problems may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed ("${number ?? "1.1"}."). Each part \`(a)\`, \`(b)\` starts a line.`,
    ...MATH_EN,
  ].join(" ");
}

/** O problema resolvido: enunciado (corpo maior) e solução (corpo menor, recuada), com a palavra SOLUTION sozinha no meio. */
export function edoResolvidoPrompt(number: string | null): string {
  const which = number === null ? "the problem that starts at the top of the crop" : `problem number ${number}`;
  return [
    "The image is a crop of ONE solved problem from a textbook of differential equations (Schaum's Outline), in English: the statement, printed in larger type, and then the solution, in smaller type and indented. Parts of neighbouring problems may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed ("${number ?? "1.1"}."). Each part \`(a)\`, \`(b)\` of the statement starts a line.`,
    "Between the statement and the solution write the word SOLUTION ALONE on a line (once only); if the crop does not hold the start of the statement and is only the continuation of a solution, do not write that word. A calculation set over several lines becomes one formula per line.",
    ...MATH_EN,
  ].join(" ");
}

/** O parágrafo de teoria, o exemplo ou o item rotulado. */
export function edoTextoPrompt(): string {
  return [
    "The image is a crop of ONE passage of a textbook of differential equations (Schaum's Outline), in English: prose with formulas inside the sentence, a definition, a theorem, a worked example or a sequence of calculations.",
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX. Prose stays as text, without `$`; a displayed equation goes on its own line. A label such as `Example 1.4.` or `Theorem 8.1.` stays as printed.",
    ...MATH_EN,
  ].join(" ");
}

/** A resposta de um problema suplementar, no fim do livro: o número e a resposta, curta. */
export function edoRespostaPrompt(number: string | null): string {
  const which = number === null ? "the answer that starts at the top of the crop" : `the answer of problem ${number}`;
  return [
    "The image is a crop of the ANSWER to ONE supplementary problem of a textbook of differential equations (Schaum's Outline), in English, from the list of answers at the end of the book. The answer is short: an expression, a function, a number, a system, or a few words. Parts of neighbouring answers may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, WITHOUT the problem number. If the answer has parts \`(a)\`, \`(b)\`, each starts a line.`,
    ...MATH_EN,
  ].join(" ");
}
