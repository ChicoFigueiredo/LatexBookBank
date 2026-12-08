/**
 * Os prompts de visão dos livros escaneados de Estatística (Morgado e Ross; `estat-kit-morgado-ross.ts`).
 *
 * A camada de OCR acerta as palavras e erra a matemática, e a visão lê o item inteiro: o recorte traz o texto em
 * português com a conta no meio. O prompt pede o texto como está, com toda expressão entre `$` — conjunto,
 * probabilidade, número binomial, fatorial, somatório, integral. O número é decimal brasileiro.
 */

const NOTATION =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável ou conjunto (`$n$`, `$A$`): probabilidade (`$P(A \\cap B)$`, `$P\\{X = 1\\}$`), complementar (`$A^c$`), união e interseção (`$A \\cup B$`), conjunto vazio (`$\\emptyset$`), fatorial (`$n!$`), número binomial (`$\\binom{n}{p}$`), combinação (`$C_{n}^{p}$`, `$C_{n,p}$`), arranjo (`$A_{n,p}$`), fração (`$\\frac{a}{b}$`), potência, índice, raiz, somatório, integral e valor esperado (`$E[X]$`).";

const COMMON = [
  "Mantenha o português do enunciado, os acentos, os números e a pontuação como estão impressos (vírgula decimal, espaço ou ponto de milhar).",
  "Gráficos, figuras, diagramas de Venn, árvores, tabelas de pontos e legendas NÃO são texto: não os descreva. Se o item depende de uma figura, transcreva só o texto dele.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício ou o problema: o número, o enunciado e as letras `a)`, `b)`, só o que está no recorte. */
export function estatMrItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de análise combinatória e probabilidade, em português. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número${number === null ? "" : ` ("${number}.")`} como está impresso. Cada letra (\`a)\`, \`b)\`, \`(a)\`) começa uma linha.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema ou o exemplo, com a fórmula no meio da frase. */
export function estatMrTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de análise combinatória e probabilidade, em português: prosa com fórmula no meio da frase, um teorema, uma definição, um exemplo resolvido ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma conta em destaque, com várias linhas, vira uma linha por linha.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do livro, uma página por vez. O livro numera por seção (Morgado, "Seção 2.1") ou por
 * capítulo (Ross, "Capítulo 3"); o modelo escreve o bloco como `Exercícios N.M`, e cada resposta numa linha
 * `número. resposta`, com as partes `a)`, `b)`. Quem separa o que é de quem são o número e a letra.
 */
export function estatMrRespostaPrompt(): string {
  return [
    "A imagem é uma página de RESPOSTAS dos exercícios de um livro de análise combinatória e probabilidade, em português. As respostas vêm em blocos: cada bloco abre com o número da seção ou do capítulo, e depois as respostas dos exercícios, numeradas (`1)`, `2)` ou `1.`, `2.`), com partes `a)`, `b)`. Uma resposta pode continuar da página anterior, sem número.",
    "Transcreva TUDO o que está na página, em LaTeX, na ordem. Escreva o início de cada bloco como uma linha `Exercícios N.M` (a seção do Morgado, `Seção 2.1`, vira `Exercícios 2.1`), e cada resposta numa linha própria, no formato `número. resposta`, com as partes `a)`, `b)` na mesma linha da resposta. Não escreva `Seção`, `Capítulo` nem `Respostas`: só `Exercícios N.M` e as respostas.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/** A solução (o caminho, não só o resultado) de UM exercício, no fim do livro. */
export function estatMrResolucaoPrompt(number: string | null): string {
  const which = number === null ? "a solução numerada que começa no alto do recorte" : `a solução do exercício ${number}`;
  return [
    "A imagem é o recorte da SOLUÇÃO de UM exercício de um livro de análise combinatória e probabilidade, em português. Nas bordas podem aparecer pedaços de soluções vizinhas: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, sem o número do exercício. As partes \`a)\`, \`b)\` começam uma linha cada; uma conta em destaque fica numa linha própria.`,
    NOTATION,
    ...COMMON,
  ].join(" ");
}

/**
 * As respostas do fim do Ross ("Respostas para Problemas Selecionados"): uma lista por capítulo, `CAPÍTULO 3`, e depois
 * `1. 1/13  2. 1/16; 1/15; 1/14  5. 6/91`, vários itens por linha. O bloco do capítulo N é o dos problemas, `N.1`.
 */
export function estatMrRespostaRossPrompt(): string {
  return [
    "A imagem é uma página das RESPOSTAS dos problemas selecionados de um livro de probabilidade, em português. As respostas vêm em listas, uma por capítulo, cada uma aberta por `CAPÍTULO N`; dentro dela, os números dos problemas (`1.`, `2.`, `5.`) seguidos da resposta, vários por linha. Uma resposta pode ter vários valores separados por ponto e vírgula (`1/16; 1/15; 1/14`). Uma lista pode continuar da página anterior, sem o título do capítulo.",
    "Transcreva TUDO o que está na página, em LaTeX, na ordem. Escreva o início de cada lista como uma linha `Exercícios N.1` (o `CAPÍTULO 3` vira `Exercícios 3.1`), e cada resposta numa linha própria, no formato `número. resposta`. Não escreva `Capítulo` nem `Respostas`: só `Exercícios N.1` e as respostas. Frações vão como `$\\frac{1}{13}$`, e um número como `0,339` fica como está impresso, com a vírgula.",
    NOTATION,
    ...COMMON,
  ].join(" ");
}
