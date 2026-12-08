/**
 * Os prompts de visão do *Um Curso de Cálculo* de Guidorizzi (`book-guidorizzi-v1`).
 *
 * A conta em destaque do livro é imagem (fração, raiz, limite, integral, sistema), e a visão a lê em LaTeX.
 * Três recortes, três prompts:
 * - o item do exercício, com o número, o enunciado em português e as letras `a)`, `b)`;
 * - o parágrafo de teoria ou de exemplo, quando há fórmula no meio da frase;
 * - a conta em destaque, sozinha.
 * O número é decimal brasileiro ("2,5"; "10.000"): a vírgula decimal fica como está impressa.
 */

const COMMON = [
  "Escreva entre `$` toda expressão: função, derivada (`f'(x)`, `\\frac{dy}{dx}`), limite (`\\lim_{x \\to 0}`), integral (`\\int_a^b`), somatório, fração (`\\frac{a}{b}`), raiz (`\\sqrt[n]{x}`), potência, índice e conjunto.",
  "Mantenha o português do enunciado, os acentos, a vírgula decimal e as letras `a)`, `b)` como estão impressos.",
  "Figuras, gráficos e setas NÃO são texto: não os descreva nem os transcreva.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O item de um exercício: o número, o enunciado e as letras, só o que está no recorte. */
export function guidorizziItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de cálculo, em português. Nas bordas podem aparecer pedaços de exercícios vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso. Cada letra (\`a)\`, \`b)\`) começa uma linha.`,
    ...COMMON,
  ].join(" ");
}

/** Um parágrafo de teoria ou de exemplo, com fórmula no meio da frase. */
export function guidorizziTextoPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de cálculo, em português: prosa com fórmula no meio da frase, ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`.",
    ...COMMON,
  ].join(" ");
}

/**
 * A faixa que o perfil entrega à visão (`metadata.segmentPrompt`): uma fórmula (no meio da frase ou em destaque), ou
 * uma linha de texto com fórmula. O recorte já vem apertado nela, e o resto do item o perfil leu da camada de texto.
 */
export function guidorizziFormulaPrompt(): string {
  return [
    "A imagem é o recorte apertado de UMA fórmula, equação ou conta de um livro de cálculo, ou de UMA linha de texto com fórmula, em português. Pode ter o número de um exercício (`3.`) na frente: mantenha-o.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX, com a conta entre `$`. Um sistema ou uma função por partes é `\\begin{cases} … \\end{cases}`; uma conta em várias linhas, uma fórmula por linha. A prosa fica como texto, sem `$`.",
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do volume, uma imagem por vez: "2.1  1. a) …  b) …  2. a) …". O modelo escreve a
 * seção, o número de cada exercício e a letra de cada parte, na ordem; quem separa são o número e a letra.
 */
export function guidorizziRespostaPrompt(): string {
  return [
    "A imagem é um trecho das RESPOSTAS dos exercícios de um livro de cálculo, em português. Cada bloco começa com o número da seção (como `2.1`, ou o título `Exercícios 2.1`), e depois vêm os exercícios numerados (`1.`, `2.`) com as partes `a)`, `b)`. Um exercício pode continuar da página anterior, sem número.",
    "Transcreva TUDO o que está no recorte, em LaTeX, na ordem, mantendo a seção, o número de cada exercício e a letra de cada parte, um exercício por linha. Se o recorte não tem o número da seção, comece pelo número do exercício.",
    ...COMMON,
  ].join(" ");
}
