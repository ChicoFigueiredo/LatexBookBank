/**
 * Os prompts de visão das apostilas de Equações Diferenciais (biblioteca "Equações Diferenciais"), em português.
 *
 * Curtos de propósito: a chamada à nuvem cobra o prompt a cada recorte, e são milhares de recortes. O que o modelo mais erra
 * nestas apostilas é a **derivada** (`y'`, `y''`, `\frac{dy}{dx}`, `\dfrac{d^2y}{dx^2}`), a **fração** de duas linhas, o
 * **sistema** de equações (chave grande à esquerda), a **transformada de Laplace** (`\mathcal{L}`), o **expoente** e o **índice**.
 * O PDF dessas apostilas perde justamente isso na camada de texto (fração em três linhas, "∂f∂f" sem a barra), e é por isso
 * que a leitura da imagem é a fonte.
 */

const MATH =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável ou função (`$y$`, `$x(t)$`). Derivada: `y'`, `y''` ou `\\frac{dy}{dx}`, `\\frac{d^2y}{dx^2}`, `\\frac{\\partial f}{\\partial x}`, exatamente como impressa. Fração `\\frac{a}{b}`, raiz `\\sqrt{x}`, integral `\\int_a^b f(x)\\,dx`, somatório `\\sum_{n=1}^{\\infty}`, limite `\\lim_{x\\to 0}`, exponencial `e^{-2t}`, índice `y_1`. Funções `\\sin`, `\\cos`, `\\tan`, `\\ln`, `\\sinh`, `\\cosh`. Transformada de Laplace `\\mathcal{L}\\{f(t)\\}`, função degrau `u_c(t)`, delta `\\delta(t-a)`. Sistema de equações (chave à esquerda): `\\begin{cases} … \\end{cases}` ou `\\begin{aligned} … \\end{aligned}`, uma linha por equação. Matriz: `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}` com as linhas e colunas impressas. Equação com condição inicial na mesma linha (`y(0)=1`): copie as duas.";

const KEEP =
  "Mantenha o português, os acentos, a vírgula decimal e as letras `a)`, `b)` ou `(a)`, `(b)` como impressas. Figuras, gráficos e campos de direções NÃO são texto: não os descreva nem os transcreva. Não resolva, não explique e não invente nada que não esteja na imagem; não complete o que estiver cortado. Responda só com a transcrição, sem cercas de código.";

/** O exercício (de lista, de \"Faça valer a pena\", de \"Faça você mesmo\"): o rótulo, o enunciado e as partes. */
export function apostilasItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    `A imagem é o recorte de UM exercício de uma apostila de equações diferenciais ou cálculo, em português. Bordas podem trazer pedaços de exercícios vizinhos: ignore-os. Transcreva SOMENTE ${which}, em LaTeX, começando pelo número impresso (\`1.\`). Cada parte (a), (b) ou a), b) começa uma linha; quando as partes estão em duas colunas lado a lado, escreva uma por linha, na ordem a), b), c)… Uma questão de múltipla escolha traz as alternativas a) a e), uma por linha.`,
    MATH,
    KEEP,
  ].join(" ");
}

/** O parágrafo de teoria, a definição, o teorema ou a demonstração, com a fórmula no meio da frase. */
export function apostilasTextoPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de uma apostila de equações diferenciais ou cálculo, em português: prosa com fórmula no meio da frase, uma definição, um teorema, uma observação ou uma demonstração. Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX: a prosa fica como texto, a conta em destaque numa linha própria (uma linha por linha da conta); o rótulo (`Definição 3`, `Teorema 2.`) fica como impresso.",
    MATH,
    KEEP,
  ].join(" ");
}

/** O exemplo resolvido: o mesmo da teoria, com a marca que o distingue (a leitura do exemplo se pede à parte, por orçamento). */
export function apostilasExemploPrompt(): string {
  return `${apostilasTextoPrompt()} [EXEMPLO] Mantenha o rótulo do exemplo, o enunciado, a palavra Solução e a conta inteira, passo a passo.`;
}

/** O bloco de respostas do fim (uma página ou uma coluna): o título da lista numa linha só e uma resposta por linha. */
export function apostilasRespostaPrompt(hint: string): string {
  return [
    `A imagem é um trecho das RESPOSTAS dos exercícios de uma apostila de equações diferenciais ou cálculo, em português. ${hint}`,
    "Transcreva TUDO o que está no recorte, na ordem, REFORMATADO assim: o título de cada lista (`Exercícios 2.10`, `Exercícios 3.11`) vira uma linha só `Exercícios N.M`, com os números reais impressos, e CADA resposta fica numa linha própria que começa com o número do exercício e um PONTO: `1. $y = Ce^{x}$`. As partes `a)`, `b)` (ou `a.`, `b.`) ficam na mesma linha da resposta, na ordem a), b), c)… mesmo que estejam em duas colunas lado a lado. Se o recorte não começa com título de lista, continue a lista anterior: comece direto pelas respostas, SEM inventar linha `Exercícios`. Não escreva `Respostas`, `página`, o cabeçalho corrente nem números de página. Gráficos e figuras não entram.",
    MATH,
    KEEP,
  ].join(" ");
}
