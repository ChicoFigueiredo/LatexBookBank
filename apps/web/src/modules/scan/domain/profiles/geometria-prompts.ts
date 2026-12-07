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

/** O que a caixa de exercícios tem de diferente do item solto: vários itens, em ordem, e a instrução na frente. */
const BOX_COMMON = [
  "Cada item começa pelo seu número impresso, em cinza e miúdo, na margem esquerda (\"1.\", \"2.\", \"3.\"...): escreva UM item por linha, começando por esse número e um ponto, na ordem em que aparecem, sem pular nem juntar itens.",
  "Se o recorte começar num item que não é o 1 (o bloco continua o anterior), comece pelo número que está impresso.",
  "Se a imagem tiver uma frase de instrução impressa antes do primeiro item, transcreva-a primeiro, numa linha sem número; se NÃO houver instrução impressa, não escreva nenhuma e comece direto pelo item.",
  "Transcreva SOMENTE os itens que aparecem inteiros ou cortados na imagem: NÃO continue a numeração além do último item visível e NÃO invente itens, Hipótesis, Tesis, Demostración nem texto de teoria.",
  "A aba vertical \"Ejercicios\", a marca d'água e as figuras NÃO são texto.",
];

/**
 * A caixa de exercícios inteira (ou um bloco dela): os itens saem da leitura, separados pelos números. A resposta
 * em vermelho vem depois de "R." no próprio item, e só onde a página a imprime.
 */
export function geometriaCajaPrompt(_number?: string | null): string {
  return [
    "A imagem é uma caixa amarela de exercícios de um livro de geometria e trigonometria, em espanhol (ou um pedaço dela): vários itens numerados.",
    ...BOX_COMMON,
    'A resposta de um item vem em vermelho depois de "R." na mesma linha: mantenha o "R." e transcreva a resposta inteira depois dele. Só escreva "R." nos itens em que a imagem o imprime; se um item não tem "R.", não escreva "R." nem resposta alguma.',
    'Se a caixa NÃO tiver itens numerados e for uma tabela de respostas (colunas "EJERCICIOS" e "RESPUESTAS"), transcreva só a instrução e escreva depois dela, sozinho, [TABLA].',
    ...COMMON,
  ].join(" ");
}

/** A ficha do guia "Ejercicios adicionales": itens com a linha "Respuesta: ____" em branco, que NÃO é resposta. */
export function geometriaFichaPrompt(_number?: string | null): string {
  return [
    'A imagem é a parte de uma ficha de estudo, com a lista "Ejercicios adicionales" de um livro de geometria e trigonometria, em espanhol: itens numerados, cada um seguido de uma linha "Respuesta: ____" em branco.',
    ...BOX_COMMON,
    'NÃO escreva "R." nem resposta alguma, e NÃO transcreva as linhas "Respuesta: ____" nem as linhas em branco: a ficha não imprime resposta.',
    ...COMMON,
  ].join(" ");
}
