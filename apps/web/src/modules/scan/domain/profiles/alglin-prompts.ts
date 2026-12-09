/**
 * Os prompts de visão dos dois livros de Álgebra Linear escaneados, SEM camada de texto (Boldrini, Costa, Figueiredo e
 * Wetzler, *Álgebra Linear*; Steinbruch e Winterle, *Introdução à Álgebra Linear*): a imagem é a única fonte da
 * matemática, e o recorte traz o texto em português com a conta no meio.
 *
 * O número é decimal brasileiro. Matriz, determinante, sistema e vetor são o que a camada de OCR mais erra; o prompt os
 * pede em `bmatrix`, `vmatrix`, `cases` e `(x, y)`.
 */

const NOTATION =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável, vetor, conjunto ou espaço (`$v$`, `$V$`, `$\\mathbb{R}^3$`): matriz com `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}` (colchetes) ou `pmatrix` (parênteses), conforme o livro; determinante com `\\begin{vmatrix} … \\end{vmatrix}` ou `\\det A`; sistema de equações com `\\begin{cases} … \\end{cases}`; vetor `$(x, y, z)$`; matriz transposta `$A^t$`, inversa `$A^{-1}$`; base `$\\{v_1, v_2\\}$`; produto interno `$\\langle u, v \\rangle$`; norma `$\\|v\\|$`; transformação linear `$T: V \\to W$`; somatório, índice, fração, raiz, integral. Matriz grande em linha (com `\\cdot` entre duas matrizes) vira uma só expressão, na ordem em que está impressa.";

const COMMON = [
  "Mantenha o português do enunciado, os acentos, os números e a pontuação como estão impressos (vírgula decimal).",
  "Gráficos, figuras, retas e planos desenhados, diagramas e legendas (`Figura 1.3`) NÃO são texto: não os descreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "A folha é escaneada e o texto do VERSO aparece fraco, desbotado ou espelhado por transparência: ignore tudo o que for claro, cinza ou invertido; transcreva só o texto impresso em preto desta face. Se as últimas linhas do recorte parecem mais claras que as de cima (uma lista que continua com letras ou números em tom de cinza), elas são do verso: NÃO as inclua.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Nunca comente a imagem nem o recorte (\"a imagem não contém…\"): se algo não está no recorte, simplesmente não o escreva. Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício ou o problema: o número, o enunciado e as letras `a)`, `b)`, só o que está no recorte. */
export function alglinItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de álgebra linear, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso (\`1.\`, \`1)\`). Cada letra (\`a)\`, \`b)\`, \`(a)\`) começa uma linha.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema, o exemplo ou a solução, com a fórmula no meio da frase. */
export function alglinTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de álgebra linear, em português: prosa com fórmula no meio da frase, uma definição, um teorema, uma observação, um exemplo resolvido ou uma sequência de contas com matrizes.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque, com várias linhas, vira uma linha por linha; uma igualdade entre matrizes lado a lado fica numa só linha.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim de cada capítulo do Boldrini, uma página por vez: blocos `1.7.1 Respostas de 1.4`, e dentro deles
 * `2. x = 1`, `6. a) V; b) V`, matrizes, `Leituras Sugeridas e Referências` no fim.
 */
export function alglinRespostaBoldriniPrompt(continued: string | null = null): string {
  return [
    "A imagem é uma página de RESPOSTAS dos exercícios de um livro de álgebra linear, em português. As respostas vêm em blocos, cada um aberto por um título como `1.7.1 Respostas de 1.4` ou `2.8.2 Respostas de 2.6`; dentro dele, o número do exercício (`2.`, `15.`), a resposta, e as partes `a)`, `b)`. Uma resposta pode ser uma matriz ou um sistema. Uma resposta pode continuar da página anterior, sem número.",
    "Transcreva as respostas, em LaTeX, na ordem, mas REFORMATADO assim: cada título `N.M.K Respostas de N.J` vira uma linha `Exercícios N.J` (e um título `N.M.K Respostas` sem `de` vira `Exercícios N.M`) (o `1.7.1 Respostas de 1.4` vira `Exercícios 1.4`, o `2.8.2 Respostas de 2.6` vira `Exercícios 2.6`), e CADA resposta fica numa linha própria que começa com o número e um PONTO: `2. $x = 1$`, `6. a) V; b) V; c) F`. As partes `a)`, `b)` ficam na mesma linha da resposta, e uma matriz ou um sistema fica nela, em LaTeX.",
    "Copie CADA número EXATAMENTE como está impresso, sem renumerar nem inventar. Só escreva `Exercícios N.J` com o número REAL de um título `… Respostas de N.J` que aparece na imagem (nunca as letras N.J).",
    continued === null
      ? "Se o alto da página não tem título de bloco, ela continua o bloco da página anterior: comece direto pelas respostas."
      : `Se o alto da página não tem título de bloco, ela continua o bloco \`${continued}\`: abra a página com a linha \`Exercícios ${continued}\` e siga com as respostas.`,
    "NÃO transcreva o título da seção (`1.7 RESPOSTAS`), o cabeçalho corrente, o número da página, a lista `Leituras Sugeridas e Referências` nem o texto de um novo capítulo: só `Exercícios N.J` e as respostas.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim de cada capítulo do Steinbruch ("N.M.1 Respostas dos Problemas Propostos"): duas colunas lado a
 * lado, `1)` e `2)` na mesma altura.
 */
export function alglinRespostaSteinbruchPrompt(group: string | null): string {
  const known =
    group === null
      ? "O título do bloco é `N.M.1 Respostas dos Problemas Propostos` (com os números reais, como `1.11.1`): o bloco é o dos problemas `N.M`. Abra a página com a linha `Exercícios N.M` do bloco que o título indica."
      : `Esta página responde ao bloco de problemas \`${group}\`: abra a página SEMPRE com a linha \`Exercícios ${group}\`, mesmo que o título do bloco não apareça na imagem (a página continua o bloco).`;
  return [
    "A imagem é uma página de RESPOSTAS dos problemas propostos de um livro de álgebra linear, em português. A numeração é `1)`, `2)`; a página pode ter DUAS COLUNAS lado a lado (o `1)` e o `2)` na mesma altura) ou uma só coluna. Uma resposta pode ser uma matriz, um conjunto, uma base ou um sistema. Uma resposta pode continuar da página anterior, sem número.",
    known,
    "Transcreva as respostas, em LaTeX, em ORDEM NUMÉRICA crescente (e não coluna por coluna). Copie CADA número EXATAMENTE como está impresso: os números pulam (`29`, `31`, `32`, `34`) e NUNCA devem ser renumerados nem inventados; uma faixa impressa como `20 a 28) São ortogonais…` fica numa linha só, `20 a 28. São ortogonais…`, REFORMATADO assim: a página abre com a linha `Exercícios` e o número do bloco (por exemplo `Exercícios 1.11`; nunca as letras N.M), e CADA resposta fica numa linha própria que começa com o número e um PONTO, não parêntese: `1. O conjunto é um espaço vetorial.`, `5. $S$ é subespaço.`. As partes `a)`, `b)` ficam na mesma linha da resposta.",
    "NÃO transcreva o cabeçalho corrente, o número da página, o enunciado dos problemas nem o texto de uma nova seção que comece na mesma página: só `Exercícios N.M` e as respostas.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
