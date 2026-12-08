/**
 * Os prompts de visão dos livros de Análise do Elon Lages Lima (`book-elon-analise-v1`).
 *
 * O PDF é digital: a camada de texto traz o texto e a maior parte da conta certos, e a visão só entra onde a
 * geometria não explicou a faixa (somatório e união com limites, parêntese alto, chave, matriz). O recorte vem apertado
 * no item. O livro é em português, com ponto final nas frases e as letras em itálico de matemática.
 */

const COMMON = [
  "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Figuras e gráficos NÃO são texto: não os descreva.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O item de um exercício: o número, o enunciado em português e as expressões, só o que está no recorte. */
export function elonItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de Análise Matemática (Análise na Reta), em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX. Escreva entre \`$\` toda expressão: conjunto (\`\\{x \\in \\mathbb{R};\\ x > 0\\}\`), sequência (\`(x_n)\`), limite (\`\\lim_{n \\to \\infty} x_n\`), união e interseção (\`\\bigcup_{n=1}^{\\infty}\`), somatório (\`\\sum_{n=1}^{\\infty}\`), integral (\`\\int_a^b\`), função (\`f: X \\to \\mathbb{R}\`), valor absoluto, fração e igualdade.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso, e mantenha as partes "(a)", "(b)" como estão.`,
    "Mantenha o texto em português, com os acentos como estão impressos.",
    ...COMMON,
  ].join(" ");
}

/** A fórmula (ou o parágrafo com fórmula) de um trecho de teoria: o recorte já vem apertado nela. */
export function elonTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de um trecho de um livro de Análise Matemática (Análise na Reta), em português: um parágrafo, um enunciado de teorema ou uma linha de conta em destaque. O rótulo em negrito (\"Teorema 3.\", \"Exemplo 2.\", \"Demonstração:\") faz parte do texto.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX. Escreva entre `$` toda expressão, conjunto, sequência, limite, união, interseção, somatório, integral, índice, expoente e igualdade (como `$\\lim_{n \\to \\infty} x_n = a$` e `$A = \\bigcup_{\\lambda \\in L} A_\\lambda$`).",
    "Uma conta em destaque, sozinha numa linha, fica entre `\\[` e `\\]`.",
    ...COMMON,
  ].join(" ");
}

/** A sugestão ou resposta de um item, nas páginas do fim do livro: curta, só o que está no recorte. */
export function elonRespostaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da SUGESTÃO ou RESPOSTA de UM exercício, do capítulo \"Sugestões e Respostas\" de um livro de Análise Matemática, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE o item${number === null ? "" : ` ${number}`}, em LaTeX, sem o rótulo "p.q." do começo. Escreva entre \`$\` toda expressão: conjunto, sequência, limite, união, interseção, somatório, integral, função, índice, expoente, fração e igualdade.`,
    "Mantenha o texto em português, com os acentos como estão impressos.",
    ...COMMON,
  ].join(" ");
}
