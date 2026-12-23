/**
 * Os prompts de visão dos livros de Física em inglês (Halliday, Resnick e Walker, *Fundamentals of Physics*;
 * `book-halliday-fundamentos-en-v1` e `…-respostas-v1`).
 *
 * O PDF é digital, mas a camada de texto achata o que é de física: o expoente (`10^6`), o índice (`v_{avg}`), a fração
 * empilhada e o vetor com seta viram letras soltas na mesma linha. A visão lê o recorte do item, em inglês, com a conta
 * entre `$` e a **unidade em `\mathrm{}`**, que é o que o gabarito do Math Derive espera (formato combinado em 2026-12-09:
 * `12\,\mathrm{m/s}`, o número primeiro e a unidade em letra reta logo depois, separada por `\,`; notação científica
 * `3.0 \times 10^{5}\,\mathrm{N}`, com o ponto decimal do livro; a unidade e os algarismos como no livro, sem converter nem
 * arredondar; constantes como `c`, `G`, `\hbar`, `k_B`, `g` ficam como símbolo).
 *
 * Cada pedido leva uma frase fixa ("crop of ONE problem", "crop of ONE passage", "crop of ONE sample problem", "crop of
 * the ANSWER") de que o script de aplicação tira o tipo do item (`apply-fis-halliday-en.ts`).
 */

const NOTATION =
  "Write every mathematical expression between `$ $` (a displayed equation alone on its line between `\\[ … \\]`), including a letter that is a variable (`$x$`, `$v_0$`, `$a_{\\mathrm{avg}}$`). Write each quantity with its unit as `$6.37 \\times 10^{6}\\,\\mathrm{m}$` or `$9.8\\,\\mathrm{m/s^2}$`: the number first, then a thin space `\\,`, then the unit upright inside `\\mathrm{}`; a unit alone is `$\\mathrm{km}$`; a plain number followed by a word (`30 min`) may stay as text. Copy the unit exactly as the book writes it, with the same digits: never convert units and never round. A quantity that is a variable (the mass `m` in `\\frac{1}{2} m v^2`) is in normal italics, and ONLY units are upright. Physical constants printed as symbols (`c`, `G`, `\\hbar`, `k_B`, `N_A`, `g`) stay as symbols, never replaced by their value. Vectors are `\\vec{a}` (the arrow printed over the letter) and the unit vectors are `\\hat{\\imath}`, `\\hat{\\jmath}`, `\\hat{k}`. Greek letters (`\\Delta`, `\\mu`, `\\theta`, `\\omega`), fractions (`\\frac{a}{b}`), square roots, integrals, derivatives (`\\frac{dx}{dt}`), subscripts and superscripts as printed. Degrees are `^\\circ`.";

const COMMON = [
  "Keep the English words, the numbers (decimal point) and the punctuation exactly as printed. Keep the part labels `(a)`, `(b)` exactly as printed.",
  "Ignore the printed boxes, borders and horizontal rules: never write `\\rule`, `\\hline` or a line of dashes for them. Figures, graphs, diagrams and their captions or labels are NOT text: do not describe or transcribe them. If the item depends on a figure, transcribe only its own text.",
  "Never write comments of your own about the image or the crop (such as that something is not visible). Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Answer with the transcription only, without code fences and without comments of your own. Do NOT use Markdown: no `**bold**`, no `*italics*`, no `#` headings; a word printed in bold or italics is plain text (or `\\textbf{…}` / `\\emph{…}`).",
];

/** O problema, a questão ou o checkpoint: o número, o enunciado e as partes, só o que está no recorte. */
export function hallidayEnItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered item that starts at the top of the crop" : `the item numbered ${number}`;
  return [
    "The image is a crop of ONE problem from a university physics textbook (Halliday, Resnick and Walker), in English. Parts of neighbouring problems may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed${number === null ? "" : ` ("${number}.")`}, written as a number followed by a period. If the number is not in the crop, the crop is the continuation of that same item: transcribe all of its text as it is, without adding a number and without any comment. Do NOT copy the difficulty dots (•, ••, •••) and do NOT copy the icons or labels printed after the number (SSM, ILW, WWW, GO, the tutoring icon).`,
    "If the item has parts, each part (`(a)`, `(b)`) goes on a new line. A table that belongs to the item is a `tabular`.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, com a fórmula no meio da frase e em destaque (numerada à direita). */
export function hallidayEnTeoriaPrompt(): string {
  return [
    "The image is a crop of ONE passage from a university physics textbook (Halliday, Resnick and Walker), in English: prose with formulas in the middle of the sentence and displayed equations numbered on the right, such as `(2-7)`.",
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX. The prose stays as text. A displayed equation goes on its own lines between `\\[ … \\]`; copy a number printed beside it into `\\tag{…}`; with no printed number, use no `\\tag`. A heading in the crop is part of the text. Do not copy the running head or the page number.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O exemplo ("Sample Problem 2.01 …"): o enunciado, as ideias-chave e o cálculo, com "(Answer)". */
export function hallidayEnExemploPrompt(): string {
  return [
    'The image is a crop of ONE sample problem from a university physics textbook (Halliday, Resnick and Walker), in English: the statement, the "KEY IDEA" paragraphs, the "Calculation" steps with displayed equations, and "(Answer)" marks. Part of it may sit in two columns: read the left column first.',
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX, starting with the label \"Sample Problem N.NN\" and its title when they are in the crop. The prose stays as text; a displayed equation goes on its own lines between `\\[ … \\]`; the mark `(Answer)` stays at the end of its line. Do not copy the running head, the page number or the WileyPLUS line.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * A resposta de um problema, de uma questão ou de um checkpoint, nas páginas do fim do livro: as respostas correm numa linha só,
 * cada uma abre com o número em negrito (`13.`), e o recorte traz pedaços das vizinhas nas pontas.
 */
export function hallidayEnRespostaPrompt(number: string | null): string {
  return [
    "The image is a crop of the ANSWER to ONE problem, from the answers to odd-numbered problems at the end of a university physics textbook (Halliday, Resnick and Walker), in English. The answers run together in a paragraph: each one starts with its number in bold followed by a period (`13.`), and the answer ends where the next number starts. The crop also holds pieces of neighbouring answers, with their own numbers, at its edges: ignore them.",
    `Transcribe ONLY the answer ${number === null ? "that starts at the top of the crop" : `numbered ${number}`}, in LaTeX, WITHOUT its number. Keep the parts \`(a)\`, \`(b)\` and the semicolons exactly as printed. Quantities keep their unit: \`(a) $13\\,\\mathrm{m}$; (b) $4.00 \\times 10^{4}\\,\\mathrm{km}$\`; words such as \`up\`, \`west\` or \`yes\` stay as text.`,
    NOTATION,
    "Do not add words that are not there, and do not copy the next number.",
    ...COMMON,
  ].join(" ");
}
