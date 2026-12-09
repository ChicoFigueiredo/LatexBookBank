/**
 * Os prompts de visão dos livros-texto de Álgebra Linear (Anton e Rorres, Poole, Lay), em português e em inglês.
 *
 * Curtos de propósito: a chamada à nuvem cobra o prompt a cada recorte, e são milhares de recortes. O ponto crítico é a
 * **matriz**: `\begin{bmatrix}` com as linhas e as colunas que estão impressas, o sistema alinhado pelos sinais, a matriz
 * aumentada com a barra, o vetor coluna, o determinante.
 */

type Lang = "pt" | "en";

const MATH: Record<Lang, string> = {
  pt: "Escreva entre `$` toda expressão. Matriz: `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}`, com exatamente as linhas e colunas impressas (matriz com barras verticais, determinante: `vmatrix`; matriz aumentada: `\\left[\\begin{array}{cc|c} … \\end{array}\\right]`). Vetor coluna: `bmatrix` de uma coluna; vetor linha: `[a, b, c]` como impresso. Sistema de equações: `\\begin{aligned} … \\end{aligned}` alinhando os `&=`, uma linha por equação, com as variáveis ausentes omitidas. Frações `\\frac{a}{b}`, índices `x_1`, transposta `A^{T}`, inversa `A^{-1}`, `\\mathbb{R}^n`, `\\det`, `\\lambda`.",
  en: "Put every expression between `$`. Matrix: `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}` with exactly the printed rows and columns (vertical bars or a determinant: `vmatrix`; augmented matrix: `\\left[\\begin{array}{cc|c} … \\end{array}\\right]`). Column vector: a one-column `bmatrix`; row vector as printed `[a, b, c]`. System of equations: `\\begin{aligned} … \\end{aligned}` aligning the `&=`, one line per equation, omitting absent variables. Fractions `\\frac{a}{b}`, subscripts `x_1`, transpose `A^{T}`, inverse `A^{-1}`, `\\mathbb{R}^n`, `\\det`, `\\lambda`.",
};

const KEEP: Record<Lang, string> = {
  pt: "Mantenha o português, os acentos, a vírgula decimal e as letras `(a)`, `(b)` ou `a.`, `b.` como impressas. Figuras e gráficos NÃO são texto: não os descreva nem os transcreva. Não resolva, não explique e não invente nada que não esteja na imagem. Responda só com a transcrição, sem cercas de código.",
  en: "Keep the English text, the decimal point and the letters `(a)`, `(b)` or `a.`, `b.` as printed. Figures and graphs are NOT text: do not describe or transcribe them. Do not solve, explain or invent anything that is not in the image. Reply with the transcription only, no code fences.",
};

/** O exercício: o rótulo, o enunciado e as partes. */
export function alglinItemPrompt(lang: Lang, number: string | null): string {
  if (lang === "pt") {
    const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
    return [
      `A imagem é o recorte de UM exercício de um livro de álgebra linear. Bordas podem trazer pedaços de exercícios vizinhos: ignore-os. Transcreva SOMENTE ${which}, em LaTeX, começando pelo número impresso. Cada parte (a), (b) começa uma linha.`,
      MATH.pt,
      KEEP.pt,
    ].join(" ");
  }
  const which = number === null ? "the exercise that starts at the top of the crop" : `exercise number ${number}`;
  return [
    `The image is a crop of ONE exercise from a linear algebra textbook. Edges may show pieces of neighbouring exercises: ignore them. Transcribe ONLY ${which}, in LaTeX, starting with the printed number. Each part (a), (b) or a., b. starts a line.`,
    MATH.en,
    KEEP.en,
  ].join(" ");
}

/** O trecho de teoria ou o exemplo: prosa com fórmula e conta em destaque. */
export function alglinTextPrompt(lang: Lang): string {
  return lang === "pt"
    ? ["A imagem é o recorte de UM trecho de um livro de álgebra linear (teoria, definição, teorema ou exemplo resolvido). Transcreva SOMENTE o que está no recorte, na ordem impressa, em LaTeX: a prosa como texto, a conta em destaque numa linha própria.", MATH.pt, KEEP.pt].join(" ")
    : ["The image is a crop of ONE passage from a linear algebra textbook (theory, definition, theorem or worked example). Transcribe ONLY what is in the crop, in the printed order, in LaTeX: prose as text, displayed math on its own line.", MATH.en, KEEP.en].join(" ");
}

/** O exemplo resolvido: o mesmo da teoria, com a marca que o distingue (a leitura do exemplo se pede à parte, por orçamento). */
export function alglinExamplePrompt(lang: Lang): string {
  return lang === "pt"
    ? `${alglinTextPrompt("pt")} [EXEMPLO] Mantenha o rótulo do exemplo, o enunciado, a palavra Solução e a conta inteira.`
    : `${alglinTextPrompt("en")} [EXEMPLO] Keep the example label, the statement, the word SOLUTION and the whole computation.`;
}

/** O bloco de respostas dos ímpares (uma coluna ou uma página): uma resposta por linha, `N. resposta`, e o título da lista numa linha só. */
export function alglinAnswersPrompt(lang: Lang, hint: string): string {
  return lang === "pt"
    ? [
        `A imagem é um trecho das RESPOSTAS dos exercícios ímpares de um livro de álgebra linear. ${hint}`,
        "Transcreva TUDO o que está no recorte, na ordem, REFORMATADO assim: o título de cada lista vira uma linha só `Exercícios N.M` (a lista de verdadeiro/falso `N.M` vira `Exercícios N.MVF`; os exercícios suplementares do capítulo N viram `Exercícios N.S`; os de tecnologia da seção N.M, `Exercícios N.MT`), e CADA resposta fica numa linha própria que começa com o número e um PONTO: `1. (a) …`. As partes `(a)`, `(b)` ficam na mesma linha da resposta. Nunca ponha duas respostas numeradas na mesma linha. Se o recorte não começa com título de lista, continue a lista anterior: comece direto pelas respostas, SEM inventar linha `Exercícios`. Não escreva `Respostas`, `página` nem números de página.",
        MATH.pt,
        KEEP.pt,
      ].join(" ")
    : [
        `The image is a piece of the ANSWERS to odd-numbered exercises of a linear algebra textbook. ${hint}`,
        "Transcribe EVERYTHING in the crop, in order, REFORMATTED like this: each section heading `Section N.M, p. K` becomes one line `Exercícios N.M` (supplementary exercises of chapter N become `Exercícios N.S`), and EACH answer sits on its own line starting with the number and a PERIOD: `1. (a) …`. The parts `(a)`, `(b)` stay on the same line as the answer. Never put two numbered answers on one line. If the crop does not begin with a heading, continue the previous list: start directly with the answers, WITHOUT inventing an `Exercícios` line. Do not write `Answers`, `page` or page numbers.",
        MATH.en,
        KEEP.en,
      ].join(" ");
}
