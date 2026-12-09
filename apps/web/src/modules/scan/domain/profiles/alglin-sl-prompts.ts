/**
 * Os prompts de visão dos livros de **Álgebra Linear** da biblioteca (`book-schaum-alglin-v1`, `book-larson-alglin-v1` e
 * `book-larson-alglin-respuestas-v1`).
 *
 * Os dois PDFs são digitais, mas a conta não vem inteira na camada de texto: no *Schaum* (Bookman, em português) boa parte
 * da matemática é desenho vetorial (vetor, matriz, fração, somatório, norma) e a camada só traz a prosa; no *Fundamentos*
 * de Larson (Cengage, em espanhol) a fonte de símbolos perde o igual, o menos e os parênteses. A camada serve de estrutura
 * (número do item, ordem, prosa) e é a visão que lê o **recorte do item**. A notação é de vetores e matrizes: negrito ou
 * seta para o vetor (`\mathbf{u}`), `\begin{bmatrix}` para a matriz entre colchetes e `\begin{vmatrix}` para o determinante.
 */

const MATH_PT = [
  "Escreva entre `$` toda expressão: vetor (`\\mathbf{u}`, `u = (1, 2, 3)`), matriz (`\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}`, ou `pmatrix` quando o livro usa parênteses), determinante (`\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}`), norma (`\\|u\\|`), produto escalar (`\\langle u, v\\rangle` ou `u \\cdot v`), transposta (`A^T`), inversa (`A^{-1}`), fração (`\\frac{a}{b}`), somatório (`\\sum_{i=1}^{n}`), raiz, potência, índice, letra grega e conjunto.",
  "Mantenha o português, os acentos e a vírgula decimal como estão impressos, e as letras `(a)`, `(b)` das partes.",
  "Gráficos, desenhos e figuras NÃO são texto: não os descreva nem os transcreva (a legenda `Figura 1-2` pode ficar).",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O problema (resolvido ou complementar): o número, o enunciado e, no resolvido, a solução. */
export function schaumAlItemPrompt(number: string | null): string {
  const which = number === null ? "o problema que começa no alto do recorte" : `o problema de número ${number}`;
  return [
    "A imagem é o recorte de UM problema de um livro de álgebra linear (Schaum), em português. Nas bordas podem aparecer pedaços de problemas vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número como está impresso ("${number ?? "1.1"}"). Cada parte "(a)", "(b)" começa uma linha.`,
    ...MATH_PT,
  ].join(" ");
}

/** O problema resolvido: enunciado (corpo maior) e solução (corpo menor, recuada), com a palavra SOLUÇÃO sozinha no meio. */
export function schaumAlResolvidoPrompt(number: string | null): string {
  const which = number === null ? "o problema que começa no alto do recorte" : `o problema de número ${number}`;
  return [
    "A imagem é o recorte de UM problema resolvido de um livro de álgebra linear (Schaum), em português: o enunciado, impresso em corpo maior, e depois a solução, em corpo menor e recuada. Nas bordas podem aparecer pedaços de problemas vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número como está impresso ("${number ?? "1.1"}"). Cada parte "(a)", "(b)" do enunciado começa uma linha.`,
    "Entre o enunciado e a solução escreva a palavra SOLUÇÃO: SOZINHA numa linha (uma vez só); se o recorte não traz o começo do enunciado, e só a continuação da solução, não escreva essa palavra. Uma conta armada em várias linhas vira uma fórmula por linha.",
    ...MATH_PT,
  ].join(" ");
}

/** O parágrafo de teoria, o teorema, a definição ou o exemplo resolvido. */
export function schaumAlTextoPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de álgebra linear (Schaum), em português: prosa com fórmula no meio da frase, uma definição, um teorema, um exemplo resolvido ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`; a conta em destaque fica numa linha própria. Um rótulo como `Teorema 1.3` ou `Exemplo 1.4` fica como está impresso.",
    ...MATH_PT,
  ].join(" ");
}

/** A resposta de um problema complementar, no fim do capítulo: o número e a resposta, curta. */
export function schaumAlRespostaPrompt(number: string | null): string {
  const which = number === null ? "a resposta que começa no alto do recorte" : `a resposta do problema ${number}`;
  return [
    "A imagem é o recorte da RESPOSTA de UM problema complementar de um livro de álgebra linear (Schaum), em português, na lista de respostas do fim do capítulo. A resposta é curta: um vetor, uma matriz, uma expressão, um sistema, ou algumas palavras. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, SEM o número do problema. Se a resposta tem partes "(a)", "(b)", cada uma começa uma linha.`,
    ...MATH_PT,
  ].join(" ");
}

const MATH_ES = [
  "Escreva entre `$` toda expressão: variável com índice (`x_1`), sistema de equações (uma equação por linha), matriz (`\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}`, ou `pmatrix` quando o livro usa parênteses), matriz aumentada, determinante (`\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}`), vetor, norma (`\\|u\\|`), produto escalar (`\\langle u, v\\rangle`), transposta (`A^T`), inversa (`A^{-1}`), fração (`\\frac{a}{b}`), somatório, raiz, potência, letra grega, conjunto e a seta das operações elementares (`R_1 \\leftrightarrow R_2`, `-2R_1 + R_2 \\to R_2`).",
  "Mantenha o espanhol, os acentos, o ponto decimal e a vírgula de milhar como estão impressos, e as letras `a)`, `b)` das partes.",
  "Gráficos, figuras, caixas coloridas e legendas de figura NÃO são texto: não os descreva nem os transcreva. A marca d'água de links (`https://t.me/…`, `www.jamarana.com`) NÃO é texto do livro: ignore-a.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício de um conjunto (a coluna do livro traz vários lado a lado): só o do número pedido. */
export function larsonAlItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de álgebra linear (Larson), em espanhol. Nas bordas podem aparecer pedaços de exercícios vizinhos, da instrução do conjunto (\"En los ejercicios 7 a 26, …\") ou de figuras: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número como está impresso ("${number ?? "1"}."). Cada parte "a)", "b)" começa uma linha.`,
    ...MATH_ES,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema ou o exemplo resolvido. */
export function larsonAlTextoPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de álgebra linear (Larson), em espanhol: prosa com fórmula no meio da frase, uma definição, um teorema, um exemplo resolvido (com a palavra SOLUCIÓN) ou uma sequência de contas. Pode haver uma nota de margem (COMENTARIO) ao lado: ignore-a.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`; a conta em destaque fica numa linha própria; uma conta armada em passos vira uma linha por passo.",
    ...MATH_ES,
  ].join(" ");
}

/** A resposta de um exercício ímpar, nas páginas do fim do livro. */
export function larsonAlRespuestaPrompt(number: string | null): string {
  const which = number === null ? "a resposta que começa no alto do recorte" : `a resposta do exercício ${number}`;
  return [
    "A imagem é o recorte da RESPOSTA de UM exercício, nas páginas de respostas dos exercícios ímpares de um livro de álgebra linear (Larson), em espanhol. A resposta é curta: um número, um vetor, uma matriz, um sistema, uma expressão ou algumas palavras. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, SEM o número do exercício. Se a resposta tem partes "a)", "b)", cada uma começa uma linha. Uma resposta só com um desenho (gráfico, diagrama) não tem texto: devolva vazio.`,
    ...MATH_ES,
  ].join(" ");
}
