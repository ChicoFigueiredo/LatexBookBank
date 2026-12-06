/**
 * Os prompts da visão da *Geometría y Trigonometría* de Baldor (`book-baldor-geometria-v1`).
 *
 * A teoria da Aritmética (`aritmetica-teoria-prompt.ts`) fala de "livro de aritmética" e não conhece a notação
 * daqui. O que este livro tem, e o prompt precisa dizer:
 *
 * - o **segmento** vem com um traço em cima (`\overline{AB}`), a **reta** com seta dos dois lados
 *   (`\overleftrightarrow{AB}`), o **ângulo** com `\angle`, o **triângulo** com `\triangle`, o paralelismo com
 *   `\parallel`, a perpendicularidade com `\perp`, a semelhança com `\sim`, a congruência com `\cong`;
 * - o teorema tem **subtítulos** em azul-petróleo (Hipótesis, Tesis, Demostración): são texto;
 * - a demonstração é uma coluna de igualdades com a **razão em outra coluna** ("Lados homólogos de triángulos
 *   iguales"), e o número da igualdade em vermelho "(1)": tudo é texto, na ordem de leitura;
 * - o recorte atravessa a **marca d'água** "opentor.com" (vermelho, na diagonal): ela não é texto;
 * - a **figura** (o quadro azul-claro, "Figura 105") fica de fora.
 */

const COMMON = [
  "Nas bordas podem aparecer pedaços de outros parágrafos: ignore-os.",
  "Uma marca d'água vermelha e diagonal (\"opentor.com\") atravessa a página: NÃO é texto, não a transcreva.",
  "Escreva em LaTeX, entre `$`, toda notação: segmento `$\\overline{AB}$`, reta `$\\overleftrightarrow{AB}$`, ângulo `$\\angle ABC$`, triângulo `$\\triangle ABC$`, `$\\parallel$`, `$\\perp$`, `$\\sim$`, `$\\cong$`, grau `$60^\\circ$`, fração `$\\frac{a}{b}$`, raiz `$\\sqrt{x}$`, potência `$a^2$`, e as funções `$\\operatorname{sen}$`, `$\\cos$`, `$\\operatorname{tg}$`.",
  "Desenhos, figuras, quadros azuis, setas, pontos, segmentos soltos e as legendas \"Figura N\" e \"Ejercicio N\" NÃO são texto: não os descreva nem os transcreva.",
  "Se uma palavra estiver cortada pela marca d'água e você não a enxergar inteira, transcreva só o que enxerga: NUNCA complete nem adivinhe.",
  "Não resolva nada, não explique, não resuma, não invente nada que não esteja na imagem.",
  "Responda apenas com a transcrição, sem cercas de código. Se a imagem não tiver texto legível, responda com uma linha vazia.",
];

/** Um trecho de teoria de geometria: parágrafo, enunciado de teorema, hipótese, tese, demonstração. */
export function geometriaTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de teoria de um livro de geometria e trigonometria, em espanhol: um parágrafo, o enunciado de um teorema, uma Hipótesis, uma Tesis, uma Construcción auxiliar ou uma Demostración.",
    "Transcreva SOMENTE o texto do recorte, preservando o espanhol, a pontuação e a ordem de leitura, com os acentos como estão impressos.",
    "Palavra em negrito vira `\\textbf{...}`. Os subtítulos (Hipótesis, Tesis, Construcción auxiliar, Demostración, Observación) são texto: transcreva-os, cada um no começo da sua linha.",
    "Numa demonstração, cada linha traz a igualdade à esquerda, o número da igualdade entre parênteses e a razão à direita: escreva uma linha por passo, na ordem: `igualdade (n)  razão`.",
    ...COMMON,
  ].join(" ");
}

/** Um item de exercício de geometria, com o "R." da resposta impressa em vermelho. */
export function geometriaItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM item de um exercício de geometria ou trigonometria, em espanhol.",
    `Transcreva SOMENTE ${which}, preservando o texto em espanhol.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso.`,
    'A resposta impressa em vermelho vem depois de "R.": mantenha o "R." e transcreva a resposta inteira depois dele. Se a imagem não tiver "R.", não escreva "R." nem resposta alguma.',
    ...COMMON,
  ].join(" ");
}
