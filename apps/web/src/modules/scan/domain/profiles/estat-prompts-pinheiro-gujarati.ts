/**
 * Os prompts de visão dos livros de estatística (`book-pinheiro-estatistica-v1`, `book-gujarati-econometria-v1`).
 *
 * O PDF é digital, mas a camada de texto troca o símbolo da conta ("=" sai "D", β sai "Ø", ∩ sai "I") e cola o índice
 * ao texto ("Yi"). A visão lê o recorte do item: prosa em português com fórmula no meio, tabela de dados e conta em
 * destaque. A notação é de probabilidade e de regressão: `P(A \cap B)`, `\bar{X}`, `\hat{\beta}_2`, `\sum_{i=1}^{n}`,
 * matrizes, `\sigma^2`. O número é decimal brasileiro ("0,25"; "1.000"): a vírgula fica como está impressa.
 */

const COMMON = [
  "Escreva entre `$` toda expressão: probabilidade (`P(A \\cap B)`, `P(A \\mid B)`), evento e complementar (`A^c`), união (`\\cup`), somatório (`\\sum_{i=1}^{n}`), média (`\\bar{X}`), estimador com chapéu (`\\hat{\\beta}_2`), letra grega (`\\beta`, `\\sigma^2`, `\\mu`, `\\chi^2`), fração (`\\frac{a}{b}`), raiz, expoente, índice e matriz.",
  "Mantenha o português, os acentos, a vírgula decimal e o ponto de milhar como estão impressos, e as letras `a)`, `b)` ou `a.`, `b.` como estão.",
  "Gráficos, figuras e legendas de eixo NÃO são texto: não os descreva nem os transcreva.",
  "Uma tabela de dados vira `tabular` com uma linha do LaTeX por linha da tabela.",
  "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
  "Responda apenas com a transcrição, sem cercas de código.",
];

/** O exercício: o rótulo, o enunciado e, nos exercícios resolvidos, a linha "SOLUÇÃO:" sozinha e a resolução. */
export function estatPgItemPrompt(number: string | null): string {
  const which = number === null ? "o exercício que começa no alto do recorte" : `o exercício de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de probabilidade, estatística ou econometria, em português. Nas bordas podem aparecer pedaços de exercícios vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, começando pelo rótulo como está impresso. Se houver a palavra SOLUÇÃO (ou Solução) abrindo a resolução, escreva-a SOZINHA numa linha ("SOLUÇÃO:") e a resolução depois dela. Cada letra começa uma linha.`,
    ...COMMON,
  ].join(" ");
}

/** O parágrafo de teoria ou de exemplo, com fórmula no meio da frase. */
export function estatPgTextoPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de um livro de probabilidade, estatística ou econometria, em português: prosa com fórmula no meio da frase, uma definição, um exemplo resolvido ou uma sequência de contas.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`; a conta em destaque fica numa linha própria.",
    ...COMMON,
  ].join(" ");
}

/** O exemplo resolvido (caixa com legenda lateral no Gujarati, bloco com sinal de fim no Pinheiro): a prosa, a conta e a tabela do exemplo. */
export function estatPgExemploPrompt(): string {
  return [
    "A imagem é o recorte de UM exemplo resolvido de um livro de probabilidade, estatística ou econometria, em português: um enunciado com dados, contas e a conclusão, às vezes com uma tabela de dados, uma figura ou uma legenda na lateral.",
    "Transcreva SOMENTE o que está no recorte, na ordem em que está impresso, em LaTeX. A prosa fica como texto, sem `$`; a conta em destaque fica numa linha própria. O texto da legenda lateral entra uma vez só, antes do corpo do exemplo.",
    ...COMMON,
  ].join(" ");
}
