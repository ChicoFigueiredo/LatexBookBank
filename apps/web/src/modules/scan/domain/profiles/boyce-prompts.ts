/**
 * Os prompts de visão dos livros de Equações Diferenciais (Boyce e DiPrima, em português).
 *
 * Curtos de propósito: a nuvem cobra o prompt a cada recorte. O ponto crítico é a **conta**: derivadas (`y'`, `\frac{dy}{dt}`),
 * índices (`y_0`, `y_1(t)`), transformada de Laplace, sistemas e matrizes. As frases-sentinela ("recorte de UM exercício",
 * "RESPOSTAS dos exercícios", "[EXEMPLO]") são as que `apply-alglin-textos.ts` usa para saber o tipo do item.
 */

const MATH =
  "Escreva entre `$` toda expressão, até a mais simples (`$y_0$`, `$t$`, `$\\frac{dy}{dt}=-y+5$`). Derivadas: `y'`, `y''`, `\\frac{dy}{dt}`, `\\frac{\\partial u}{\\partial t}`; índices `y_1(t)`, potências `e^{-t/2}`, `\\sin`, `\\cos`, `\\ln`, integrais `\\int_0^t`, somas `\\sum_{n=1}^{\\infty}`, `\\mathcal{L}\\{f(t)\\}`, `\\lambda`, `\\phi`, `\\mu`, `\\gamma`, `\\infty`. Matriz: `\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}` com exatamente as linhas e colunas impressas; vetor coluna: `pmatrix` de uma coluna; sistema de equações: `\\begin{aligned} … \\end{aligned}` alinhando os `&=`, uma equação por linha. A equação em destaque vai numa linha própria entre `$$ … $$`, e o número entre parênteses à direita, `(3)`, fica fora dela, no fim da linha.";

const KEEP =
  "Mantenha o português, os acentos, a vírgula decimal e as letras `(a)`, `(b)` (impressas `a.`, `b.`) como estão. Os ícones pequenos de margem (um quadrado com N ou G) e as figuras, gráficos e campos de direções NÃO são texto: não os descreva nem os transcreva. Não resolva, não explique e não invente nada que não esteja na imagem. Responda só com a transcrição, sem cercas de código.";

/** O problema: o número, o enunciado e as partes. */
export function edoItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    `A imagem é o recorte de UM exercício de um livro de equações diferenciais. Bordas podem trazer pedaços de exercícios vizinhos: ignore-os. Transcreva SOMENTE ${which}, em LaTeX, começando pelo número impresso (`+"`N.`"+`). Cada parte (a), (b), (c) começa uma linha, escrita `+"`(a)`"+`, `+"`(b)`"+`; as subpartes (i), (ii) ficam dentro da parte.`,
    MATH,
    KEEP,
  ].join(" ");
}

/** O trecho de teoria: prosa com fórmula e conta em destaque. */
export function edoTextPrompt(): string {
  return ["A imagem é o recorte de UM trecho de um livro de equações diferenciais (teoria, definição, teorema ou comentário). Transcreva SOMENTE o que está no recorte, na ordem impressa, em LaTeX: a prosa como texto, a conta em destaque numa linha própria. Os termos em negrito ou itálico ficam como texto simples.", MATH, KEEP].join(" ");
}

/** O exemplo resolvido: o mesmo da teoria, com a marca que o distingue (a leitura do exemplo se pede à parte, por orçamento). */
export function edoExamplePrompt(): string {
  return `${edoTextPrompt()} [EXEMPLO] Mantenha o rótulo do exemplo (EXEMPLO n e o título), o enunciado, a palavra Solução e a conta inteira.`;
}

/** O bloco de respostas do fim do livro: uma resposta por linha, `N. resposta`, e o título da lista numa linha só. */
export function edoAnswersPrompt(hint: string | null): string {
  const heading = hint === null ? "" : ` ${hint}`;
  return [
    "A imagem é um trecho das RESPOSTAS dos exercícios do fim de um livro de equações diferenciais." + heading,
    "Transcreva TUDO o que está no recorte, na ordem, REFORMATADO assim: o título `Seção N.M` vira uma linha só `Exercícios N.M`; `Capítulo N` e `CAPÍTULOS SOBRE …` NÃO são título de lista (ignore-os), exceto quando as respostas vêm logo depois de `Capítulo N` SEM linha `Seção`: então são da seção N.1 e a linha é `Exercícios N.1`; `Problemas Variados` vira `Exercícios N.RE`, com o N do capítulo. CADA resposta fica numa linha própria que começa com o número e um PONTO: `1. (a) …`. A resposta que traz só algumas partes (`4. c. 130,41 s`) fica `4. (c) …`. As partes `(a)`, `(b)` ficam na mesma linha da resposta; resposta com várias equações continua na mesma linha. Nunca ponha duas respostas numeradas na mesma linha. Se o recorte não começa com título, continue a lista anterior: comece direto pelas respostas, SEM inventar linha `Exercícios`. Gráficos e figuras não entram. Não escreva `Respostas`, `página` nem números de página.",
    MATH,
    KEEP,
  ].join(" ");
}
