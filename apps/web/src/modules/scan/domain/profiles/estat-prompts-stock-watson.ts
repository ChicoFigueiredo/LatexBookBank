/**
 * Os prompts de visão do *Introduction to Econometrics* (Stock e Watson, `book-stock-watson-v1`).
 *
 * O PDF é digital, mas as fontes `PearsonMATHPRO` estragam a conta na camada de texto (o parêntese é "1" e "2", o "≤" é "…", o chapéu
 * some, o somatório e a fração perdem o limite e o numerador). A visão lê o recorte do item, em inglês, com o ponto decimal do livro. A
 * notação é de probabilidade e de regressão: `E(Y \mid X)`, `\bar{Y}`, `\hat{\beta}_1`, `\sum_{i=1}^{n}`, `\sigma_Y^2`, `\chi^2_m`, matrizes.
 */

const NOTATION =
  "Write every mathematical expression between `$ $` (a displayed equation alone on its line between `\\[ … \\]`, copy a number printed beside it into `\\tag{…}`; with no printed number, use no `\\tag`), including a letter that is a variable (`$Y$`, `$X_i$`). Use `\\Pr(A \\mid B)`, `E(Y \\mid X)`, `\\operatorname{var}`, `\\operatorname{cov}`, `\\operatorname{corr}`, the sample mean `\\bar{Y}`, estimators with a hat `\\hat{\\beta}_1`, `\\widehat{\\mathrm{TestScore}}`, tilde `\\tilde{Y}`, Greek letters (`\\mu_Y`, `\\sigma^2`, `\\beta_0`, `\\chi^2_m`, `\\Phi`), summations `\\sum_{i=1}^{n}`, fractions `\\frac{a}{b}`, square roots, convergence arrows `\\xrightarrow{p}` and `\\xrightarrow{d}`, `\\leq`, `\\geq`, `\\neq`, `\\approx`, `\\cdots`, subscripts, superscripts and matrices as printed. A variable name set in words (`TestScore`, `STR`, `ClassSize`) is `\\mathit{TestScore}` or `\\mathrm{STR}` as printed.";

const COMMON = [
  "Keep the English words, the numbers (decimal point; thousands separated by commas) and the punctuation exactly as printed. Write the lettered parts of an item as `a)`, `b)`, `c)` each on a new line, even when the book prints `a.`, `b.`.",
  "Ignore the printed panels, borders and horizontal rules: never write `\\rule`, `\\hline` or a line of dashes for them. Figures, graphs and their axis labels are NOT text: do not describe or transcribe them. A table of data or regression results is a `tabular` with one LaTeX row per table row.",
  "Never write comments of your own about the image or the crop. Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Answer with the transcription only, without code fences. Do NOT use Markdown: no `**bold**`, no `*italics*`, no `#` headings; a word printed in bold or italics is plain text (or `\\textbf{…}` / `\\emph{…}`).",
];

/** O exercício: o número como está impresso (2.1, E2.1), o enunciado e as partes. */
export function estatSwItemPrompt(number: string | null): string {
  const which = number === null ? "the exercise that starts at the top of the crop" : `the exercise numbered ${number}`;
  return [
    "The image is a crop of ONE exercise from an econometrics textbook (Stock and Watson), in English. Parts of neighbouring exercises may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed (for example "2.1" or "E2.1"). If the number is not in the crop, the crop is the continuation of that same exercise: transcribe all of its text as it is, without adding a number.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo, a caixa Key Concept ou a caixa de interesse geral, com a conta no meio da frase e em destaque. */
export function estatSwTextPrompt(): string {
  return [
    "The image is a crop of ONE passage from an econometrics textbook (Stock and Watson), in English: prose with formulas in the middle of the sentence and displayed equations numbered on the right, a Key Concept box, a boxed discussion, or a table of results.",
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX. The prose stays as text. A heading in the crop is part of the text. Do not copy the running head or the page number.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
