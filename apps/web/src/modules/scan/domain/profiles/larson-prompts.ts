/**
 * Os prompts de visão do *Cálculo* de Larson e Edwards (`book-larson-calculo-v1` e `-respuestas-v1`).
 *
 * A camada de texto do PDF perde os símbolos da conta (igual, menos, parênteses, integral, somatório, limite
 * escrito em duas linhas), e é a visão que os devolve — no recorte de **um** item, de **um** trecho de teoria ou de
 * **uma** resposta. O livro usa ponto decimal e vírgula de milhar ("2.5"; "10,000"): a transcrição os mantém como
 * estão impressos, e quem confere a notação é a Conferência do Math Derive.
 */

const NOT_TEXT =
  "Gráficos, tabelas desenhadas, setas, caixas coloridas e legendas de figura NÃO são texto da questão: não os descreva nem os transcreva, e NUNCA deduza uma equação, um ponto ou um valor lendo um gráfico — só vale o que está escrito em caracteres.";
const STRICT = "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.";
const ONLY = "Responda apenas com a transcrição, sem cercas de código.";
const MATH =
  "Escreva entre `$` toda expressão: função, limite (`\\lim_{x \\to 2}`), derivada, integral (`\\int_a^b f(x)\\,dx`), somatório, fração (`\\frac{a}{b}`), raiz (`\\sqrt[n]{x}`), potência, módulo, intervalo, desigualdade e igualdade. Mantenha o ponto decimal e a vírgula de milhar como estão impressos (\"2.5\", \"10,000\").";

/** O item de um conjunto de exercícios: o número, o enunciado e a conta, só o que está no recorte. */
export function larsonItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM exercício de um livro de cálculo, em espanhol. Nas bordas podem aparecer pedaços de exercícios vizinhos, da instrução do conjunto (\"En los ejercicios 7 a 26, …\") ou de figuras: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, com o texto em espanhol como está impresso, acentos inclusive.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}. Se o item tem partes "(a)", "(b)", …, ponha cada uma em linha própria, começando pela letra entre parênteses.`,
    MATH,
    NOT_TEXT,
    STRICT,
    ONLY,
  ].join(" ");
}

/** A fórmula ou o parágrafo de um trecho de teoria (e o exemplo): o recorte já vem apertado nele. */
export function larsonTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de um parágrafo, de uma fórmula ou de um exemplo de um livro de cálculo, em espanhol. Pode haver palavras de ligação em prosa ao lado da fórmula: transcreva-as como estão.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX, com o texto em espanhol como está impresso, acentos inclusive.",
    MATH,
    "Uma conta armada em linhas (resolução passo a passo) vira uma linha por linha, na mesma ordem.",
    NOT_TEXT,
    STRICT,
    ONLY,
  ].join(" ");
}

/** A resposta de um item, nas páginas de respostas dos ímpares: curta, só o que está no recorte. */
export function larsonRespuestaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da RESPOSTA de UM exercício, nas páginas de respostas dos exercícios ímpares de um livro de cálculo, em espanhol. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE a resposta d${number === null ? "o exercício" : `o exercício de número ${number}`}, em LaTeX, sem o número do exercício. Se a resposta tem partes "(a)", "(b)", …, ponha cada uma em linha própria, começando pela letra entre parênteses.`,
    MATH,
    NOT_TEXT,
    "Uma resposta só com um gráfico não tem texto: devolva vazio.",
    STRICT,
    ONLY,
  ].join(" ");
}
