/**
 * Os prompts de visão d'Os Fundamentos da Física (Ramalho, Nicolau e Toledo), em português.
 *
 * Curtos de propósito: a chamada à nuvem cobra o prompt a cada recorte. Os pontos críticos são a **fórmula** (LaTeX, com a
 * vírgula decimal e a unidade em `\mathrm{}`), a **alternativa** do teste (`a)` a `e)` uma por linha) e os itens `a)`, `b)`.
 * O rótulo ("P. 12", "T. 7", "R. 3") é do livro e já está na chave: não entra na transcrição.
 */

const MATH =
  "Escreva entre `$` toda fórmula e toda conta, em LaTeX: frações `\\frac{a}{b}`, potências `10^{3}`, índices `v_0`, raiz `\\sqrt{x}`, letras gregas `\\Delta`, `\\theta`, `\\omega`, `\\rho`, vetores `\\vec{F}`, sinais `\\cdot`, `\\times`, `\\approx`, `\\Rightarrow`. VALOR COM UNIDADE: o número primeiro e a unidade em letra reta logo depois, com espaço fino: `12\\,\\mathrm{m/s}`, `9{,}8\\,\\mathrm{m/s^2}`, `3{,}0 \\times 10^{5}\\,\\mathrm{N}`. O número com vírgula decimal escrita `{,}`, igual ao impresso, com o MESMO número de algarismos: não converta unidade, não arredonde, não complete. Grandeza que é variável (m, v, t, F) fica em itálico normal, só a unidade vai em `\\mathrm{}`; constante física fica como símbolo (`c`, `G`, `g`, `k_B`, `N_A`), sem trocar pelo valor. Sinais de igual, de mais e de menos que estão no recorte NÃO podem faltar: confira cada operador. Contas em linhas separadas ficam em linhas separadas.";

const KEEP =
  "Mantenha o português, os acentos e as letras `a)`, `b)` ou `I.`, `II.` como impressas. Figuras, gráficos, tabelas desenhadas e esquemas NÃO são texto: não os descreva nem os transcreva (uma tabela de dados simples pode ir como `\\begin{array}`). Não resolva, não explique e não invente nada que não esteja na imagem. Responda só com a transcrição, sem cercas de código.";

/** O exercício (P., T., L.): o enunciado e as partes; no teste, as alternativas uma por linha. */
export function ramalhoItemPrompt(number: string | null): string {
  const label = number === null ? "" : ` O rótulo impresso é \`${number.replace(/^([A-Za-z])\./, "$1. ")}\`: NÃO o transcreva.`;
  return [
    `A imagem é o recorte de UM exercício de um livro de Física do ensino médio.${label} Bordas podem trazer pedaços de exercícios vizinhos: ignore-os. Transcreva SOMENTE o enunciado desse exercício, em LaTeX. A fonte da prova (\`(Fuvest-SP)\`) fica no começo do enunciado, como impressa. Cada parte \`a)\`, \`b)\` começa uma linha; num teste, as alternativas \`a)\` a \`e)\` ficam uma por linha, mesmo que estejam impressas em duas colunas.`,
    MATH,
    KEEP,
  ].join(" ");
}

/** O trecho de teoria: prosa com fórmula e conta em destaque. */
export function ramalhoTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de teoria de um livro de Física do ensino médio (parágrafo, definição, fórmula em destaque ou quadro de resumo). Transcreva SOMENTE o que está no recorte, na ordem impressa, em LaTeX: a prosa como texto, a fórmula em destaque numa linha própria. Notas de rodapé iniciadas por `*` ficam no fim.",
    MATH,
    KEEP,
  ].join(" ");
}

/** O exemplo resolvido: enunciado, solução passo a passo e a resposta. */
export function ramalhoExemploPrompt(): string {
  return [
    "[EXEMPLO] A imagem é o recorte de UM exercício resolvido de um livro de Física do ensino médio: o enunciado, a palavra `Solução:` e a resolução passo a passo, com a `Resposta:` no fim. O rótulo impresso (`R. 12`) NÃO entra. Transcreva TUDO o que está no recorte, na ordem impressa, em LaTeX: a prosa como texto e cada conta em destaque numa linha própria. Mantenha as partes `a)`, `b)` do enunciado e as da solução.",
    MATH,
    KEEP,
  ].join(" ");
}

/** O bloco de respostas do fim do livro: uma por linha, `P.12 resposta`, `T.12 c` e o título do capítulo. */
export function ramalhoRespostaPrompt(number: string | null): string {
  const label = number === null ? "" : ` O rótulo é \`${number}\`.`;
  return [
    `A imagem é o recorte de UMA resposta do fim de um livro de Física do ensino médio.${label} Transcreva SOMENTE a resposta, em LaTeX, sem o rótulo: um valor com unidade, uma expressão, uma lista \`a) …; b) …\` ou uma letra de alternativa.`,
    MATH,
    KEEP,
  ].join(" ");
}
