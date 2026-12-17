/**
 * Os prompts de visão do *Principles of Econometrics* (Hill, Griffiths e Lim, 3ª ed.), livro escaneado em inglês: o exercício
 * e as respostas do Apêndice D. A camada de OCR acerta a prosa e perde a matemática (`β` vira "8", o índice e o expoente soltam),
 * e o número do exercício, na margem, em cinza claro, quase nunca está nela.
 */

const NOTATION =
  "Write every mathematical expression between `$` (display equations between `\\[ … \\]`), including a letter that is a variable or a parameter: Greek letters (`$\\beta_1$`, `$\\sigma^2$`, `$\\hat{e}_i$`), subscripts and superscripts (`$x_{i2}$`, `$R^2$`), hats and bars (`$\\hat{y}$`, `$\\bar{x}$`), sums (`\\sum_{i=1}^{N}`), fractions, square roots, `\\ln`, `\\exp`, expectations and variances (`E(y_i)`, `\\operatorname{var}(b_2)`), probabilities, hypotheses (`$H_0: \\beta_2 = 0$`), the symbol `~` for 'distributed as'. Variable names printed in italics or capitals (`$WAGE$`, `$EDUC$`, `$\\ln(PRICE)$`) are math too. A table of numbers is `\\begin{tabular}…\\end{tabular}`; data-file names (`cps_small.dat`) stay plain text. English words, decimal points and thousands commas stay exactly as printed.";

const COMMON = [
  "Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
  "Graphs and figures are NOT text: do not describe them.",
  "Answer with the transcription only, without code fences and without comments of your own. Do NOT use Markdown: no `**bold**`, no `*italics*`, no `#` headings.",
];

/** O exercício: o número na margem, o enunciado e as partes, só o que está no recorte. */
export function hillItemPrompt(number: string | null): string {
  const lead = number === null ? "" : ` It should be exercise ${number}.`;
  return [
    "The image is a crop of ONE exercise from an econometrics textbook, in English." + lead,
    "The exercise number is printed small in the LEFT MARGIN, in light gray (for example `5.8`, `4.11` or `C.3`, sometimes followed by an asterisk `*`). Write it FIRST on its own line exactly as printed (keep the asterisk), then transcribe the statement in LaTeX, with each part `(a)`, `(b)`, … starting a line. If the number is not readable, write `?` in its place.",
    "Section headings such as `5.7.2 COMPUTER EXERCISES` or `PROBLEMS`, the running head, the page number, and parts of the neighbouring exercises at the edges are NOT part of the exercise: leave them out. Tables that belong to the exercise (`Table 5.7 Output for Exercise 5.5`) are part of it.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O exercício do Maddala (*Introduction to Econometrics*): o número está na camada, "5." no começo; sem margem, sem asterisco de resposta. */
export function maddalaItemPrompt(number: string | null): string {
  const which = number === null ? "the numbered exercise that starts at the top of the crop" : `exercise ${number}`;
  return [
    "The image is a crop of ONE exercise from an econometrics textbook, in English. Parts of neighbouring exercises may appear at the edges: ignore them.",
    `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed${number === null ? "" : ` ("${number}")`}; an asterisk after the number (a difficult exercise) is kept. Each part \`(a)\`, \`(b)\`, … starts a line. Data tables that belong to the exercise are part of it; the running head and the page number are not.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do Apêndice D, uma página por vez ("Answers to Selected Exercises"): cada resposta vem com o número impresso
 * (`2.6`, `3.11`, `A.2`) na margem, e as partes `(a)`, `(b)` dentro. Quem reparte por capítulo e número é o código.
 */
export function hillRespostaPrompt(): string {
  return [
    "The image is a page of ANSWERS to selected exercises at the end of an econometrics textbook, in English. Each answer starts with the exercise number printed at the left (`2.6`, `3.11`, `A.2`, `C.4`), followed by parts `(a)`, `(b)`, … A page may begin with the continuation of an answer from the previous page (no number) and may show a heading `Chapter N` or `Appendix A`, which are NOT answers.",
    "Transcribe EVERYTHING on the page in LaTeX, in reading order. EACH answer starts on its own line with its number exactly as printed, then a space and the answer (`2.6 (a) The intercept estimate …`). An answer that spans several lines or parts stays under its number (each part on its own line). If the first lines continue the previous page, write them first WITHOUT a number. Never put two numbered answers on one line and never invent, shorten or reformat a number. Do not copy the running head or the page number, and do not write headings.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
