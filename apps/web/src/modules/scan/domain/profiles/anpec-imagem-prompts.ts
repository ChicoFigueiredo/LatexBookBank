/**
 * Os prompts de visão dos livros de Matemática da ANPEC que são só imagem (Simon & Blume, Ávila vol. 1 e 3, Hadley): o OCR do app
 * (ADR 0014) dá as palavras e a estrutura, e erra a matemática, então a visão lê o recorte inteiro do item, com a matemática entre `$`.
 * Um prompt por (língua, tipo de recorte); o rótulo impresso do exercício (o "2.7" do Simon, o "7-55." do Hadley, o "12" do Ávila) é o que
 * o modelo escreve na frente, e `normalizeLead` (`alglin-en-kit.ts`) o reduz ao número que a aprovação espera.
 */

type Lang = "en" | "pt";

const NOTATION: Record<Lang, string> = {
  en: "Write every mathematical expression between `$` (display formulas between `\\[ … \\]`), including a letter that is a variable, a function or a set (`$x$`, `$f(x)$`, `$\\mathbb{R}^n$`): subscripts and superscripts (`$x_1$`, `$x^2$`), fractions (`\\frac{a}{b}`), roots, sums and integrals with their limits, partial derivatives (`\\frac{\\partial f}{\\partial x}`), Greek letters, inequalities (`\\leq`, `\\geq`), and matrices (`\\begin{pmatrix}`/`\\begin{bmatrix}`, as printed).",
  pt: "Escreva toda expressão matemática entre `$` (fórmulas em destaque entre `\\[ … \\]`), inclusive a letra que é variável, função ou conjunto (`$x$`, `$f(x)$`, `$\\mathbb{R}^n$`): índices e expoentes (`$x_1$`, `$x^2$`), frações (`\\frac{a}{b}`), raízes, somatórios e integrais com seus limites, derivadas parciais (`\\frac{\\partial f}{\\partial x}`), letras gregas, desigualdades (`\\leq`, `\\geq`) e matrizes (`\\begin{pmatrix}`/`\\begin{bmatrix}`, como impressas).",
};

const COMMON: Record<Lang, string[]> = {
  en: [
    "Keep the English words, the numbers (decimal point, thousands comma) and the punctuation exactly as printed. Keep the part labels `a)`, `b)` exactly as printed, one per line.",
    "Figures, graphs, diagrams and their captions are NOT text: do not describe or transcribe them. If the item depends on a figure, transcribe only its own text.",
    "Do not solve, simplify, explain, invent anything that is not in the image, or complete what is cut off.",
    "Answer with the transcription only, without code fences and without comments of your own. Do NOT use Markdown: no `**bold**`, no `*italics*`, no `#` headings; a word printed in bold or italics is plain text.",
  ],
  pt: [
    "Mantenha as palavras em português, os números (vírgula decimal) e a pontuação exatamente como impressos. Mantenha os rótulos das partes `a)`, `b)` como impressos, um por linha.",
    "Figuras, gráficos, diagramas e suas legendas NÃO são texto: não os descreva nem os transcreva. Se o item depende de uma figura, transcreva só o texto dele.",
    "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda só com a transcrição, sem cercas de código e sem comentário seu. NÃO use Markdown: nada de `**negrito**`, `*itálico*` nem títulos `#`; a palavra em negrito ou itálico é texto simples.",
  ],
};

/** O exercício: o número como impresso, o enunciado e as partes; só o que está no recorte. */
export function anpecImagemItemPrompt(lang: Lang, subject: string, number: string | null): string {
  if (lang === "en") {
    const which = number === null ? "the numbered item that starts at the top of the crop" : `the item numbered ${number}`;
    return [
      `The image is a crop of ONE exercise from a textbook of ${subject}, in English. Parts of neighbouring items may appear at the edges: ignore them.`,
      `Transcribe ONLY ${which}, in LaTeX, starting with its number as printed. Each part (\`a)\`, \`b)\`) starts a line.`,
      NOTATION.en,
      ...COMMON.en,
    ].join(" ");
  }
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    `A imagem é o recorte de UM exercício de um livro de ${subject}, em português. Pedaços dos itens vizinhos podem aparecer nas bordas: ignore-os.`,
    `Transcreva SÓ ${which}, em LaTeX, começando pelo número como impresso. Cada parte (\`a)\`, \`b)\`) começa uma linha.`,
    NOTATION.pt,
    ...COMMON.pt,
  ].join(" ");
}

/**
 * A página das respostas ("Selected Answers" do Simon, "Respostas, sugestões e soluções" do Ávila, "Answers" do Hadley): o modelo copia tudo, uma resposta
 * por linha, com o rótulo impresso. Quem reparte pelo exercício é o código (`labelledAnswersByChapter` e o plano de aprovação), não o modelo.
 */
export function anpecImagemRespostaPrompt(lang: Lang, subject: string, labelShape: string): string {
  if (lang === "en") {
    return [
      `The image is a page of ANSWERS to selected exercises at the end of a textbook of ${subject}, in English. Each answer is labelled with the number of the exercise as printed (${labelShape}); several answers share a line or a paragraph, and the page may have a heading such as "Chapter 8 Answers".`,
      "Transcribe EVERYTHING on the page, in LaTeX, in reading order, WRITING EACH ANSWER ON ITS OWN LINE and starting that line with its printed label exactly as printed. Keep chapter headings on their own line. An answer that continues from the previous page starts without a label: write it as is.",
      NOTATION.en,
      ...COMMON.en,
    ].join(" ");
  }
  return [
    `A imagem é uma página de RESPOSTAS de exercícios escolhidos, no fim de um livro de ${subject}, em português. Cada resposta traz o número do exercício como impresso (${labelShape}); a página pode ter títulos de seção.`,
    "Transcreva TUDO o que há na página, em LaTeX, na ordem de leitura, ESCREVENDO CADA RESPOSTA NA SUA PRÓPRIA LINHA e começando a linha pelo rótulo impresso, exatamente como está. Os títulos de seção ficam numa linha própria. A resposta que continua da página anterior começa sem rótulo: escreva-a como está.",
    NOTATION.pt,
    ...COMMON.pt,
  ].join(" ");
}
