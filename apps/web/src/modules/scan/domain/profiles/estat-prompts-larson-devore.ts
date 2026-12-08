/**
 * Os prompts de visão dos livros de Estatística (Larson e Farber; Devore), em português com vírgula decimal ("2,5")
 * e ponto de milhar ("10.000"). O PDF é digital: a visão só lê o item que a camada de texto não deu inteiro (critério em
 * `estat-render.ts`), e o recorte vem apertado nele.
 */

const COMMON = [
  "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Gráficos, figuras, tabelas de dados e legendas de eixo NÃO são texto: não os descreva nem os transcreva. Se o item depende de uma figura ou tabela, transcreva só o texto dele.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

const MATH =
  "Escreva entre `$` toda expressão: variável (`$x$`, `$n$`), média amostral (`$\\bar{x}$`), proporção amostral (`$\\hat{p}$`), letra grega (`$\\mu$`, `$\\sigma$`, `$\\alpha$`, `$\\chi^2$`), índice (`$x_i$`), potência, raiz (`\\sqrt{n}`), fração (`\\frac{a}{b}`), somatório (`\\sum_{i=1}^{n}`), combinação (`\\binom{n}{k}`), probabilidade (`$P(A \\mid B)$`), desigualdade e valor numérico com a unidade.";

/** O item de um exercício: o número, o enunciado em português e as expressões, só o que está no recorte. */
export function estatItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de estatística, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX. ${MATH}`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso, e escreva as partes como "(a)", "(b)", cada uma em uma linha.`,
    "Mantenha o texto em português com os acentos, a vírgula decimal e o ponto de milhar como estão impressos.",
    ...COMMON,
  ].join(" ");
}

/** O parágrafo ou o exemplo de teoria que tem fórmula no meio. */
export function estatTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de teoria ou de exemplo de um livro de estatística, em português: parágrafo, definição, fórmula ou conta.",
    `Transcreva SOMENTE o que está no recorte, em LaTeX, na ordem em que está impresso. ${MATH}`,
    'Uma conta com várias linhas vira uma linha por linha, cada uma entre `$`. Rótulos como "Exemplo 3", "Solução" e "Interpretação" ficam como estão.',
    'Quadros de destaque, setas e margens ("Tente você mesmo", "Dica de estudo") só entram se o texto estiver dentro do recorte.',
    ...COMMON,
  ].join(" ");
}

/** A resposta de um item, nas páginas de respostas do fim do livro: curta, só o que está no recorte. */
export function estatRespostaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da RESPOSTA de UM exercício, nas páginas de respostas dos exercícios ímpares de um livro de estatística, em português. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE a resposta d${number === null ? "o item" : `o item de número ${number}`}, em LaTeX, sem o número do item. ${MATH}`,
    'As partes viram "(a)", "(b)" na mesma linha ou em linhas separadas, como estão. Mantenha a vírgula decimal, o ponto de milhar e o texto em português ("Sim", "Não", "Veja a Figura 3").',
    ...COMMON,
  ].join(" ");
}
