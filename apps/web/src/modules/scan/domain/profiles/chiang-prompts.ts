/**
 * Os prompts de visão do *Matemática para Economistas* (Chiang e Wainwright), livro escaneado em ~96 dpi: a imagem é a única
 * fonte da matemática (a camada de OCR desmonta conjuntos, matrizes, derivadas e somatórios). Curtos de propósito: a chamada
 * cobra o prompt a cada recorte.
 *
 * A notação é a da economia matemática: conjuntos (`\cup`, `\cap`, `\in`, `\subset`, `\emptyset`), funções e derivadas
 * (`dy/dx`, `\partial`), matrizes e determinantes, somatórios, integrais, exponenciais e logaritmos, equações de diferenças e
 * diferenciais (`\dot{y}`, `y_t`), com os símbolos econômicos `Y`, `C`, `I`, `Q_d`, `P^*` ("estrela" é `^*`).
 */

const MATH =
  "Escreva entre `$` toda expressão matemática, inclusive uma letra que é variável, conjunto ou constante (`$P$`, `$Q_d$`, `$S_1$`, `$\\mathbb{R}$`): conjuntos `$\\{x \\mid x > 34\\}$`, `\\cup`, `\\cap`, `\\in`, `\\notin`, `\\subset`, `\\emptyset`, complemento `$\\bar{A}$` ou `$\\tilde{A}$` como impresso; fração `\\frac{a}{b}`, derivada `\\frac{dy}{dx}` e parcial `\\frac{\\partial y}{\\partial x}`, expoente e índice (`x^2`, `Y^*`, `P_t`), raiz, somatório `\\sum`, integral `\\int`, limite `\\lim`, `\\ln`, `e^{rt}`, `\\dot{y}`; matriz com `\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}` e determinante com `\\begin{vmatrix} … \\end{vmatrix}`, exatamente as linhas e colunas impressas; sistema com `\\begin{cases} … \\end{cases}`; letras gregas (`\\alpha`, `\\beta`, `\\lambda`, `\\pi`).";

const COMMON = [
  "Mantenha o português do texto, os acentos, os números e a pontuação como estão impressos (vírgula decimal).",
  "Gráficos, diagramas de Venn, figuras e as legendas `Figura 2.3` NÃO são texto: não os descreva. Se o trecho depende de uma figura, transcreva só o texto.",
  "A folha é escaneada e o verso pode aparecer fraco ou espelhado por transparência: transcreva só o que está impresso em preto nesta face, sem o cabeçalho corrente, sem o número da página e sem o nome do livro escrito na orelha da página.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado. Nunca comente a imagem nem o recorte: responda apenas com a transcrição, sem cercas de código.",
];

/** O problema: o número, o enunciado e as partes `(a)`, `(b)` (impressas em colunas, lidas na ordem alfabética). */
export function chiangItemPrompt(number: string | null): string {
  const which = number === null ? "o problema numerado que começa no alto do recorte" : `o problema de número ${number}`;
  return [
    "A imagem é o recorte de UM problema de um livro de matemática para economistas, em português. Nas bordas podem aparecer pedaços de problemas vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo número como está impresso (\`${number ?? "1"}.\`). As partes \`(a)\`, \`(b)\`, … podem estar impressas em colunas lado a lado: escreva CADA parte numa linha própria, em ordem alfabética (a, b, c, …), com a letra entre parênteses como impressa.`,
    MATH,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria, a definição ou o teorema, com fórmula no meio da frase ou em destaque. */
export function chiangTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de matemática para economistas, em português: prosa com fórmula no meio da frase, uma definição, um teorema, ou uma sequência de contas em destaque.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`. Uma fórmula ou equação em destaque (centralizada, às vezes numerada) vira uma linha própria em `\\[ … \\]`; se houver um número impresso ao lado dela, copie-o em `\\tag{…}`; sem número impresso, não use `\\tag`.",
    MATH,
    ...COMMON,
  ].join(" ");
}

/** O exemplo em caixa: o rótulo `EXEMPLO n`, o enunciado e a solução inteira. */
export function chiangExemploPrompt(): string {
  return `${chiangTeoriaPrompt()} [EXEMPLO] O recorte é um exemplo resolvido: mantenha o rótulo \`Exemplo n\`, o enunciado e toda a conta; as expressões calculadas em várias linhas ficam uma por linha.`;
}

/** As respostas selecionadas do fim: o título `Exercício N.M` de cada lista vira `Exercícios N.M`, e uma resposta por linha. */
export const CHIANG_ANSWERS_HINT =
  "A página corre em uma coluna: cada lista abre com o título `Exercício N.M` (escreva `Exercícios N.M`, com os números reais impressos), seguido das respostas `1. (a) …`, `3. …`. Só as respostas de alguns problemas são impressas, e os números pulam (1, 3, 5): copie-os como impressos. O título da página (`Respostas a exercícios selecionados`) e o número da página não entram. Gráficos não entram. Uma `Sugestão:` é a resposta daquele número, em prosa.";
