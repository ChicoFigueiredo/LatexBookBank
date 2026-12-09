/**
 * Os prompts de visão dos dois livros de Equações Diferenciais escaneados (Zill e Cullen, *Equações Diferenciais* vol. 1, com
 * camada de OCR do ABBYY; Figueiredo e Neves, *Equações Diferenciais Aplicadas*, só imagem): a imagem é a única fonte da matemática,
 * e o recorte traz o texto em português com a conta no meio.
 *
 * O número é decimal brasileiro. A notação de equações diferenciais é o que a camada de OCR mais erra: derivadas (`y'`, `y''`,
 * `\frac{dy}{dx}`, `\frac{d^2y}{dx^2}`, `\partial`), integrais, exponenciais, a transformada de Laplace e os operadores `sen`, `tg`.
 */

const NOTATION =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável, função ou constante (`$y$`, `$x$`, `$c_1$`, `$\\lambda$`): derivada `$y'$`, `$y''$`, `$\\frac{dy}{dx}$`, `$\\frac{d^2 y}{dx^2}$`, `$y^{(n)}$`, parcial `$\\frac{\\partial u}{\\partial t}$`; diferencial `$dx$`, `$dy$`; integral `$\\int_a^b f(x)\\,dx$`; somatório `$\\sum_{n=0}^{\\infty}$`; fração, raiz, expoente (`$e^{-2x}$`); transformada de Laplace `$\\mathcal{L}\\{f(t)\\}$` e a inversa `$\\mathcal{L}^{-1}\\{F(s)\\}$`; função por partes e sistema com `\\begin{cases} … \\end{cases}`; matriz com `\\begin{bmatrix} … \\end{bmatrix}`. Os operadores do livro em português ficam como estão impressos: `\\sen`, `\\tg`, `\\cotg`, `\\cossec`, `\\senh`, `\\cosh`, `\\ln`, `\\arctg`, `\\arcsen` (nunca `\\sin`, `\\tan`). Equação em destaque (a fórmula numerada, com `(1)` à direita) fica como uma linha própria entre `$$ … $$`, e o número da equação, `(1)`, depois dela.";

const COMMON = [
  "Mantenha o português do texto, os acentos, os números e a pontuação como estão impressos (vírgula decimal, ponto de milhar).",
  "Gráficos, figuras, diagramas, campos de direções e legendas (`Figura 1.5`) NÃO são texto: não os descreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Se o texto da folha do verso aparece fraco, desbotado ou espelhado por transparência, ignore-o: transcreva só o texto impresso em preto desta face.",
  "Nunca comente a imagem nem o recorte (\"a imagem não contém…\"): se algo não está no recorte, simplesmente não o escreva. Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício ou o problema: o número, o enunciado e as letras `a)`, `b)`, só o que está no recorte. */
export function edoescItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de equações diferenciais, em português. Nas bordas podem aparecer pedaços de itens vizinhos, e a coluna do lado pode aparecer cortada: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso (\`1.\`, \`1)\`). Cada letra (\`a)\`, \`b)\`, \`(a)\`) começa uma linha. O enunciado vem inteiro: a equação diferencial, a condição inicial (\`$y(0) = 1$\`), a solução dada (\`$y = e^{3x}$\`) e a pergunta.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema, o exemplo ou a solução, com a fórmula no meio da frase. */
export function edoescTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de equações diferenciais, em português: prosa com fórmula no meio da frase, uma definição, um teorema, uma observação, um exemplo resolvido ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque, com várias linhas, vira uma linha por linha. Um título de exemplo (`EXEMPLO 2`) fica como `Exemplo 2`.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas dos exercícios selecionados do fim do Zill, uma coluna de página por vez: `EXERCÍCIOS 2.2, p. 50-52`, e dentro
 * dele `1. y = …`, `3. …`, só os ímpares.
 */
export function edoescRespostaPrompt(continued: string | null = null): string {
  return [
    "A imagem é uma coluna de RESPOSTAS de exercícios selecionados de um livro de equações diferenciais, em português. As respostas vêm em blocos, cada um aberto por um título como `EXERCÍCIOS 2.2, p. 50-52`; dentro dele, o número do exercício (`1.`, `3.`, `15.`) e a resposta, que pode ser uma equação, uma função, um gráfico descrito ou uma frase (`linear, segunda ordem`). Uma resposta pode continuar da coluna anterior, sem número.",
    "Transcreva as respostas, em LaTeX, na ordem, mas REFORMATADO assim: cada título `EXERCÍCIOS N.M, p. K` vira uma linha `Exercícios N.M` (o `EXERCÍCIOS 2.2, p. 50-52` vira `Exercícios 2.2`), e CADA resposta fica numa linha própria que começa com o número e um PONTO: `1. $y = 2x + c$`, `3. linear, de segunda ordem`. Uma resposta com várias linhas (um sistema, uma lista `a)`, `b)`) fica toda na linha do número, separada por espaço. Copie CADA número EXATAMENTE como está impresso, sem renumerar nem inventar.",
    continued === null
      ? "Se o alto do recorte não tem título de bloco, ele continua o bloco da coluna anterior: comece direto pelas respostas."
      : `Se o alto do recorte não tem título de bloco, ele continua o bloco \`${continued}\`: abra com a linha \`Exercícios ${continued}\` e siga com as respostas.`,
    "NÃO transcreva o cabeçalho corrente (`Equações Diferenciais Volume 1`), o número da página, o título `RESPOSTAS DOS EXERCÍCIOS SELECIONADOS` nem gráficos: só `Exercícios N.M` e as respostas. Um título `Capítulo N Exercícios de Revisão, p. K` vira a linha `Exercícios N.RE` (com o N real do capítulo). Os blocos de apêndices (`EXERCÍCIOS Apêndice I`) entram como `Exercícios A.I`.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
