/**
 * Os prompts de visão dos livros de Equações Diferenciais (Nagle, Saff e Snider; Reginaldo J. Santos), em português.
 *
 * Curtos de propósito: a chamada à nuvem cobra o prompt a cada recorte. O ponto crítico é a **notação de EDO**: derivadas
 * (`y'`, `y''`, `\frac{dy}{dx}`, `\frac{d^2y}{dx^2}`), parciais (`\frac{\partial u}{\partial t}`), integrais, exponenciais, a transformada
 * de Laplace, sistemas e matrizes. Cada tipo de item tem uma marca no texto, que o script de aplicação usa para saber de que tipo é a leitura:
 * "recorte de UM exercício", "[EXEMPLO]", "[RESOLUCAO]" e "RESPOSTAS dos exercícios".
 */

const MATH =
  "Escreva entre `$` toda expressão matemática. Derivadas: `y'`, `y''`, `\\frac{dy}{dx}`, `\\frac{d^{2}y}{dx^{2}}`; parciais `\\frac{\\partial u}{\\partial t}`; integral `\\int_{a}^{b} f(t)\\,dt`; exponencial `e^{-2t}`; Laplace `\\mathcal{L}\\{f\\}(s)`; frações `\\frac{a}{b}`, raízes `\\sqrt{x}`, índices `y_1`, `\\lambda`, `\\omega`, `\\theta`, `\\infty`. Sistema de equações ou de EDOs: `\\begin{aligned} … \\end{aligned}` alinhando os `&=`, uma linha por equação. Matriz: `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}`, com as linhas e colunas impressas. Equação em destaque numa linha própria entre `\\[` e `\\]`.";

const KEEP =
  "Mantenha o português, os acentos, a vírgula decimal e as letras `(a)`, `(b)` das partes como impressas. Gráficos, campos de direção e figuras NÃO são texto: não os descreva. Não resolva, não explique e não invente nada que não esteja na imagem. Responda só com a transcrição, sem cercas de código.";

/** O exercício: o rótulo, o enunciado e as partes. */
export function nagregItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    `A imagem é o recorte de UM exercício de um livro de equações diferenciais. Bordas podem trazer pedaços de exercícios vizinhos: ignore-os. Transcreva SOMENTE ${which}, em LaTeX, começando pelo número impresso. Cada parte (a), (b) começa uma linha.`,
    MATH,
    KEEP,
  ].join(" ");
}

/** O trecho de teoria (definição, teorema, parágrafo com equação em destaque). */
export function nagregTextPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de equações diferenciais (teoria, definição, teorema ou demonstração). Transcreva SOMENTE o que está no recorte, na ordem impressa, em LaTeX: a prosa como texto, a equação em destaque numa linha própria. Ignore notas de margem, cabeçalho e número de página.",
    MATH,
    KEEP,
  ].join(" ");
}

/** O exemplo resolvido: o texto do trecho, com a marca que o distingue. */
export function nagregExamplePrompt(): string {
  return `${nagregTextPrompt()} [EXEMPLO] Mantenha o rótulo do exemplo, o enunciado, a palavra Solução e a conta inteira.`;
}

/** A resolução de um exercício do fim do capítulo (Reginaldo): a conta passo a passo, com várias equações em destaque. */
export function nagregResolutionPrompt(group: string | null): string {
  return [
    `A imagem é o recorte da RESOLUÇÃO de UM exercício${group === null ? "" : ` (lista ${group})`} do fim de um capítulo de um livro de equações diferenciais [RESOLUCAO]. O recorte começa pelo rótulo impresso do exercício (por exemplo \`2.3.\`) e pode ter várias equações em destaque, cada uma numa linha própria, e as letras (a), (b) das partes. Pode haver pedaços de resoluções vizinhas nas bordas: ignore-os. Transcreva SOMENTE o que está no recorte, na ordem impressa, em LaTeX, com cada equação em destaque numa linha própria entre \`\\[\` e \`\\]\`. Ignore cabeçalho e número de página.`,
    MATH,
    KEEP,
  ].join(" ");
}

/** O bloco de respostas dos ímpares (Nagle): uma coluna da página; uma resposta por linha, `N. resposta`, e o título da lista numa linha só. */
export function nagregAnswersPrompt(hint: string): string {
  return [
    `A imagem é uma coluna das RESPOSTAS dos exercícios de número ímpar de um livro de equações diferenciais. ${hint}`,
    "Transcreva TUDO o que está no recorte, na ordem, REFORMATADO assim: o título de cada lista `Exercícios da Seção N.M, página K` vira uma linha só `Exercícios N.M`, e CADA resposta fica numa linha própria que começa com o número e um PONTO: `1. (a) …`. As partes `(a)`, `(b)` ficam na mesma linha da resposta. Nunca ponha duas respostas numeradas na mesma linha, mesmo que o livro as imprima lado a lado. Se o recorte não começa com título de lista, continue a lista anterior: comece direto pelas respostas, SEM inventar linha `Exercícios`. `CAPÍTULO N` não é título de lista: ignore-o. Legenda de figura (`Figura B.1 …`) e gráficos não entram. Não escreva `Respostas`, `página` nem números de página.",
    MATH,
    KEEP,
  ].join(" ");
}
