/**
 * O prompt da visão para um trecho de **teoria** da *Aritmética* de Baldor (`book-baldor-aritmetica-v1`,
 * versão 3): um parágrafo, uma definição, um exemplo resolvido ou uma fórmula em destaque.
 *
 * O prompt de item (`aritmetica-item-prompt.ts`) não serve aqui, e por três razões que ele mesmo
 * dá: pede o número do item no começo, o "R." no fim, e que a conta se escreva entre `$` sem
 * mais — e a teoria não tem nenhuma das duas coisas. O que a teoria tem, e o exercício não:
 *
 * - o **termo definido em vermelho versal** que abre a frase ("CIFRAS O GUARISMOS son los signos…"),
 *   que o tesseract costuma perder e a visão lê bem. É o que mais vale reler;
 * - **negrito** nas definições e nos enunciados de teorema, que se guarda em `\textbf{}`;
 * - **figuras** no meio do texto (pontos, segmentos, diagramas), que ficam fora: a figura não é texto,
 *   e o modelo, se deixado, as descreve ou inventa uma legenda;
 * - o texto em espanhol com a pontuação e a numeração de itens do próprio livro ("1)", "a)").
 */
export function aritmeticaTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UM trecho de teoria de um livro de aritmética, em espanhol: um parágrafo, uma definição, um exemplo resolvido ou uma fórmula em destaque. Nas bordas podem aparecer pedaços de outros parágrafos: ignore-os.",
    "Transcreva SOMENTE o texto do recorte, em LaTeX, preservando o espanhol, a pontuação e a ordem das frases, com os acentos como estão impressos.",
    "Escreva entre `$` toda conta, fração, potência, raiz, porcentagem, número misto e variável matemática (como `$a + b$`, `$\\frac{3}{4}$`, `$n^2$`). Fórmula sozinha numa linha, em destaque, vai entre `$`.",
    "Palavra em negrito vira `\\textbf{...}`. Uma palavra ou grupo de palavras em vermelho versal no começo da frase (o termo que o parágrafo define) é texto: transcreva-o.",
    'Mantenha a numeração de itens do livro como está ("1)", "2)", "a)").',
    "Desenhos, figuras, setas, pontos, segmentos e legendas de figura NÃO são texto: não os descreva nem os transcreva.",
    "Não resolva nada, não explique, não resuma, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}
