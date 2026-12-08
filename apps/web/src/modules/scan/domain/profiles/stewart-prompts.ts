/**
 * Os prompts de visão do *Cálculo* de Stewart (`book-stewart-calculo-v1`).
 *
 * O PDF é digital: a camada de texto traz os glifos certos (a tabela de `stewart-symbols.ts` troca os
 * símbolos da fonte por Unicode), e a visão só entra onde a geometria não explicou a conta — a fração
 * empilhada, o somatório com limites, a integral com limites, a matriz. O recorte vem apertado no item.
 * O livro é em português, com vírgula decimal ("2,5") e ponto de milhar ("10.000").
 */

const COMMON = [
  "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Gráficos, figuras, tabelas de pontos e legendas de eixo NÃO são texto: não os descreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O item de um exercício: o número, o enunciado em português e as expressões, só o que está no recorte. */
export function stewartItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de cálculo, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX. Escreva entre \`$\` toda expressão: função, derivada (\`f'(x)\`, \`\\frac{dy}{dx}\`), limite (\`\\lim_{x \\to 2}\`), integral (\`\\int_a^b\`), somatório (\`\\sum_{n=1}^{\\infty}\`), fração (\`\\frac{a}{b}\`), raiz (\`\\sqrt[n]{x}\`), potência, índice, valor numérico e igualdade.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso, e mantenha as letras das partes "(a)", "(b)" como estão.`,
    "Mantenha o texto em português com os acentos, a vírgula decimal e o ponto de milhar como estão impressos.",
    ...COMMON,
  ].join(" ");
}

/** A fórmula (ou a conta) de um trecho de teoria: o recorte já vem apertado nela. */
export function stewartTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UMA fórmula, expressão ou linha de conta de um livro de cálculo, em português. Pode haver uma palavra de ligação (como \"Então\" ou \"onde\") ao lado: transcreva-a como está.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX. Escreva entre `$` toda expressão, fração, potência, índice, raiz, limite, integral, somatório e igualdade (como `$\\lim_{x \\to a} f(x) = L$`, `$\\int_a^b f(x)\\,dx$`).",
    "Uma conta com várias linhas vira uma linha por linha, na mesma ordem, cada uma entre `$`.",
    "Setas de destaque, retângulos, figuras e legendas NÃO são texto: não os descreva nem os transcreva.",
    ...COMMON.slice(0, 1),
    COMMON[2]!,
  ].join(" ");
}

/** A resposta de um item, nas páginas de respostas do fim do livro: curta, só o que está no recorte. */
export function stewartRespostaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da RESPOSTA de UM exercício, nas páginas de respostas dos exercícios ímpares de um livro de cálculo, em português. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE a resposta d${number === null ? "o item" : `o item de número ${number}`}, em LaTeX, sem o número do item. Escreva entre \`$\` toda expressão: função, intervalo (\`(-\\infty, 2]\`), fração, número misto, potência, raiz, limite, integral, valor numérico e igualdade.`,
    "Mantenha o ponto e vírgula, a vírgula decimal, o ponto de milhar e o texto em português (\"Sim\", \"Não\", \"Veja a Figura 3\"), com os acentos como estão impressos.",
    ...COMMON,
  ].join(" ");
}
