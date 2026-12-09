/**
 * Os prompts de visão dos livros escaneados de Álgebra Linear em inglês (Strang e Lang; `alglin-en-kit.ts`).
 *
 * A camada de OCR acerta as palavras e erra a matemática, e a fórmula em destaque muitas vezes nem está nela: a visão lê
 * o recorte inteiro do item, em inglês, com a matemática entre `$`. O número é inglês (ponto decimal, vírgula de milhar).
 * Matriz, vetor e conjunto são os objetos do livro: `\begin{pmatrix}` para a matriz entre parênteses, `\begin{bmatrix}`
 * para a entre colchetes, e o que está impresso é o que se escreve.
 */

const NOTATION =
  "Write every mathematical expression between `$` (display formulas between `\\[ … \\]`), including a letter that is a variable, a vector, a matrix or a set (`$V$`, `$A$`, `$K^n$`): subscripts and superscripts (`$v_1, \\ldots, v_n$`, `$x^2$`), sums, fractions (`\\frac{a}{b}`), square roots, integrals, determinants (`\\det A`, `|A|`), the transpose (`A^{T}` or `{}^t A` as printed), the dot product (`A \\cdot B`), norms (`\\|v\\|`), the inner product (`\\langle v, w \\rangle`), set membership and inclusion (`\\in`, `\\subset`, `\\cap`, `\\cup`), the number sets (`\\mathbb{R}`, `\\mathbb{C}`, `\\mathbb{Q}` as printed). A matrix is `\\begin{pmatrix} … \\end{pmatrix}` when printed with parentheses and `\\begin{bmatrix} … \\end{bmatrix}` with brackets, rows separated by `\\\\`. A system of equations is `\\begin{aligned} … \\end{aligned}` with the `&` before the `=`.";

const COMMON = [
  "Keep the English words, the numbers (decimal point, thousands comma) and the punctuation exactly as printed. Keep the part labels `(a)`, `(b)` exactly as printed, one per line.",
  "Figures, graphs, diagrams and their captions are NOT text: do not describe or transcribe them. If the item depends on a figure, transcribe only its own text.",
  "Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Answer with the transcription only, without code fences and without comments of your own. Do NOT use Markdown: no `**bold**`, no `*italics*`, no `#` headings; a word printed in bold or italics is plain text (or `\\textbf{…}` / `\\emph{…}`).",
];

/** O exercício: o número, o enunciado e as partes, só o que está no recorte. */
export function alglinEnItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered item that starts at the top of the crop" : `the item numbered ${number}`;
  return [
    "The image is a crop of ONE exercise from a linear algebra textbook, in English. Parts of neighbouring items may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed${number === null ? "" : ` ("${number}")`}. Each part (\`(a)\`, \`(b)\`) starts a line.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O trecho de teoria, o teorema, a definição ou o exemplo, com a fórmula no meio e em destaque. */
export function alglinEnTeoriaPrompt(): string {
  return [
    "The image is a crop of ONE passage from a linear algebra textbook, in English: prose with formulas in the middle of the sentence, a definition, a theorem and its proof, a worked example or a sequence of calculations.",
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX. The prose stays as text, without `$`. A displayed formula or calculation goes on its own lines. Do not copy the running head or the page number.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do livro ("Solutions to Selected Exercises"), uma página por vez. As respostas vêm numeradas
 * `capítulo.seção.número` (`1.2.4`), em duas colunas; o modelo escreve o bloco de cada seção como `Exercises N.M` e cada
 * resposta numa linha `número. resposta`. Quem separa o que é de quem são o número e a seção (`answer-approval-plan`).
 */
export function alglinEnRespostaPrompt(): string {
  return [
    "The image is a page of ANSWERS to selected exercises at the end of a linear algebra textbook, in English. Each answer is labelled `chapter.section.number` (for example `3.3.12`, bold in the margin) and several answers sit side by side in two columns or across the page. Some answers are matrices or several lines of calculation. An answer may continue from the previous page without a label. A heading such as `CHAPTER 2` may appear.",
    "Transcribe EVERYTHING on the page, in LaTeX, one answer after the other in reading order (the answers of a section are listed in increasing number; follow the labels, and if the page has two columns read the left one first). EACH answer starts on its own line with its FULL label exactly as printed (`3.3.12`, `1.2.4`) followed by a space and the answer: `3.3.12 (a) $(-1, 1, 0, 0)$ …`. An answer that spans several lines stays under its label. If the first answers on the page continue the previous page without a label, write them first WITHOUT a label. Never put two labelled answers on the same line and never invent, shorten or reformat a label. Do not write headings such as `Exercises` or `Chapter`, and do not copy the running head or the page number.",
NOTATION,
    ...COMMON,
  ].join(" ");
}
