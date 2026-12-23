/**
 * Os prompts de visão do *University Physics* de Young e Freedman (13ª ed., inglês, PDF digital; `book-young-fisica-v1`).
 *
 * A camada de texto do livro acerta as palavras e entrega a física em pedaços: o vetor é uma letra em negrito-itálico com uma
 * seta numa fonte à parte (`WWDOC08`), o expoente e o índice vêm em fontes de símbolos (`PBB2k`, `Optr2k`, `CoreTI`), "m/s" sai
 * "m>s" e o "×" sai "*". A visão lê o recorte do item inteiro, em inglês, com a matemática entre `$`.
 *
 * Curtos de propósito: a nuvem cobra o prompt a cada recorte. O ponto crítico é a **grandeza com unidade**: o número, depois a
 * unidade em `\mathrm{}` (`$9.8\,\mathrm{m/s^2}$`, `$3.0\times 10^{5}\,\mathrm{N}$`, a thin space before the unit), e o **vetor** com a seta (`\vec{A}`) ou o
 * chapéu (`\hat{\imath}`).
 *
 * Os `[…]` dentro do texto de cada prompt são as pistas que o script de aplicação (`kindOfRequest`) usa para saber de que tipo é
 * a chamada (exercício, exemplo, resposta, teoria).
 */

const NOTATION =
  "Write every mathematical expression between `$` (a long displayed equation between `\\[ … \\]`), including a letter that is a variable (`$v_x$`, `$t_1$`, `$m$`). Vectors have an arrow: `\\vec{A}`, `\\vec{F}`; unit vectors `\\hat{\\imath}`, `\\hat{\\jmath}`, `\\hat{k}`; the dot and cross products `\\vec{A}\\cdot\\vec{B}`, `\\vec{A}\\times\\vec{B}`; magnitudes `|\\vec{A}|` or `A`. Greek letters as printed (`\\theta`, `\\mu_s`, `\\omega`, `\\Delta x`), fractions `\\frac{a}{b}`, derivatives `\\frac{dx}{dt}`, integrals, roots, sums. A quantity with a unit is the number followed by the unit in `\\mathrm{}`: `$9.8\\,\\mathrm{m/s^2}$`, `$20\\,\\mathrm{km/h}$`, `$3.0\\times 10^{5}\\,\\mathrm{N}$`, `$25^\\circ$`, `$\\mathrm{N\\cdot m}$`. Where the printed text shows `>` for a slash or `*` for a multiplication sign, write the real symbol. Copy the unit exactly as printed with the same number of digits: never convert, round or reorder it. A physical constant stays a symbol (`c`, `G`, `\\hbar`, `k_B`, `g`), never its value; a variable such as `m` stays in plain italics, only units go in `\\mathrm{}`.";

const COMMON =
  "Keep the English words, the decimal point, the thousands comma and the part labels `(a)`, `(b)` as printed, each part starting its own line. Figures, graphs, diagrams and their captions are NOT text: do not describe or transcribe them, but keep the printed reference to a figure (`Fig. E2.9`) as plain text. Do not solve, simplify, explain, or invent anything that is not in the image. Answer with the transcription only, without code fences, without comments and without Markdown (no `**bold**`, no `#`).";

/**
 * O exercício, o problema ou a questão de discussão. O número impresso é "2.15" (ou "Q2.1"); atrás dele vêm os pontos de
 * dificuldade (•, ••, •••) e uma sigla (BIO, CALC, CP), que não são do enunciado. O título em negrito, quando há, fica.
 */
export function youngItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered item that starts at the top of the crop" : `the item numbered ${number}`;
  return [
    "The image is a crop of ONE exercise or problem of a university physics textbook, in English. Pieces of neighbouring items may show at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed${number === null ? "" : ` ("${number}")`}. Skip the difficulty dots (•, ••, •••) and the tag (BIO, CALC, CP) that follow the number; keep a bold title if there is one, as plain text.`,
    NOTATION,
    COMMON,
  ].join(" ");
}

/** O parágrafo de teoria: prosa com a fórmula no meio da frase ou em destaque. */
export function youngTeoriaPrompt(): string {
  return [
    "The image is a crop of ONE passage of a university physics textbook, in English: prose with formulas inside the sentence, a displayed equation with its number `(2.3)` at the right, a definition, a table or a short list.",
    "Transcribe ONLY what is in the crop, in the order it is printed, in LaTeX. The prose stays as text, without `$`; a displayed equation goes on its own lines, and copy a number printed beside it into `\\tag{…}`; with no printed number, use no `\\tag`. Do not copy the running head, the page number, margin notes, figure captions or the `CAUTION` side labels of other passages.",
    NOTATION,
    COMMON,
  ].join(" ");
}

/** O exemplo resolvido: o mesmo da teoria, com a marca que o distingue (o script decide a ordem e o orçamento). */
export function youngExemploPrompt(): string {
  return `${youngTeoriaPrompt()} [EXAMPLE] Keep the example label, the statement, the word SOLUTION, the steps IDENTIFY and SET UP, EXECUTE and EVALUATE, and every calculation.`;
}

/**
 * As respostas do fim do livro ("Answers to Odd-Numbered Problems"): uma coluna da página, em corpo pequeno. Cada resposta abre
 * com o número impresso inteiro (`5.17`), e o título `Chapter N` separa os capítulos. O código reparte a leitura por capítulo e
 * número (`youngAnswersToBlocks`); o modelo só transcreve, com o rótulo como está.
 */
export function youngRespostaPrompt(): string {
  return [
    "The image is a narrow column of the ANSWERS to odd-numbered problems at the end of a university physics textbook, in small type, in English. Each answer is labelled `chapter.number` (for example `5.17`, `20.3`) and follows on the same line; an answer may have parts `a) … b) …` and may take several lines (a fraction, a vector). A heading `Chapter N` may appear.",
    "[ANSWERS] Transcribe EVERYTHING in the crop, in LaTeX, one answer after the other in reading order. EACH answer starts on its own line with its FULL label exactly as printed (`5.17`) followed by a space and the answer: `5.17 a) $25.0\\,\\mathrm{N}$ b) $50.0\\,\\mathrm{N}$`. An answer that spans several lines stays under its label. Never put two labelled answers on one line and never invent, shorten or reformat a label. Do not write the heading `Chapter N` and do not copy the running head or the page number. An answer with a unit is the number followed by the unit in `\\mathrm{}`: `$3.12\\,\\mathrm{m/s}$`, `$2.7\\times10^{4}\\,\\mathrm{N}$`; where the printed text shows `>` for a slash or `*` for a multiplication sign, write the real symbol. Copy the unit exactly as printed with the same number of digits: never convert, round or reorder it. A physical constant stays a symbol (`c`, `G`, `\\hbar`, `k_B`, `g`), never its value; a variable such as `m` stays in plain italics, only units go in `\\mathrm{}`.",
    NOTATION,
    COMMON,
  ].join(" ");
}
