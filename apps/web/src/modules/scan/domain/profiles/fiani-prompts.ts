/**
 * Os prompts de visão do *Teoria dos Jogos* (Fiani; `book-fiani-teoria-jogos-v1`). A camada de OCR acerta as palavras e erra a
 * matemática; a visão lê o item inteiro quando a camada tem sinal de matemática. A árvore de jogo e o gráfico NÃO são texto: são
 * figura recortada do PDF, e a visão não os descreve. A matriz de recompensas é `tabular` (o par de recompensas de cada célula em `$…$`).
 */

const NOTATION = [
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável (`$q_1$`, `$p$`), função (`$CT_i(q_i)=10q_i$`), fração (`$\\frac{1}{2}$`), desigualdade, probabilidade e o par de recompensas (`$(-1, 2)$`).",
  "O número é decimal brasileiro (vírgula); o zero é o algarismo 0 (o OCR o confunde com a letra O: leia a imagem).",
  "Uma matriz de recompensas (forma estratégica, linhas e colunas de pares) vira `\\begin{tabular}{...}` com `\\hline`, uma linha da imagem por linha do tabular, o nome de cada jogador e de cada estratégia como está impresso, e cada par de recompensas de uma célula em `$a, b$`.",
];

const COMMON = [
  "Mantenha o português, os acentos, os números e a pontuação como estão impressos.",
  "Árvores de jogo (forma estendida), gráficos, diagramas e legendas \"Figura N.M\" NÃO são texto: não os descreva nem os transcreva (nem os nós, nem os ramos, nem os eixos). Se o item depende de uma figura, transcreva só o texto dele.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício: o número, o enunciado e as letras `a)`, `b)` (o livro as imprime `a.`, `b.`). */
export function fianiItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de teoria dos jogos, em português. Nas bordas podem aparecer pedaços de exercícios vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, sem o número do exercício. Cada parte (\`a.\`, \`b.\`, \`a)\`) começa uma linha própria e é escrita \`a)\`, \`b)\`.`,
    ...NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo, o exemplo e a caixa de teoria, com a conta no meio da frase. */
export function fianiTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de teoria dos jogos, em português: prosa com conta no meio da frase, um exemplo, uma definição, uma caixa de destaque ou uma nota de rodapé.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque fica numa linha própria.",
    ...NOTATION,
    ...COMMON,
  ].join(" ");
}

/** A resposta de UM exercício, no fim do livro: o texto do recorte, sem o número "N.M)". */
export function fianiRespostaPrompt(number: string | null): string {
  const which = number === null ? "a resposta que começa no alto do recorte" : `a resposta do exercício ${number}`;
  return [
    "A imagem é o recorte da RESPOSTA de UM exercício de um livro de teoria dos jogos, em português. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, sem o número "N.M)" do começo. Cada parte (\`a)\`, \`b)\`) começa uma linha própria.`,
    ...NOTATION,
    ...COMMON,
  ].join(" ");
}
