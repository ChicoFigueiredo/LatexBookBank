/**
 * O prompt da visão para um pedaço da caixa de exercícios da *Aritmética* de Baldor (recaptura aditiva).
 *
 * O prompt de item (`aritmetica-item-prompt.ts`) lê um item recortado pelo OCR; a recaptura lê o que o OCR
 * perdeu, e por isso lê a **caixa**: uma faixa ou uma coluna dela, com vários itens, que saem separados pelos
 * números. O pedaço chega com a imagem quadrada (o modelo achata a imagem num quadrado: um recorte comprido
 * perdia o denominador das frações), e é por isso que ele pode vir de uma coluna só.
 *
 * Medido em `gemma3:12b` na p. 251 (exercício 114): a caixa inteira de 30 itens saía com a numeração
 * deslocada a partir do 20; o mesmo pedaço em três colunas de 6 itens saía certo, com as frações inteiras.
 * Mudar o texto abaixo muda o que a visão lê: suba a versão, para o cache da recaptura não valer mais.
 */
export const ARITMETICA_CAJA_PROMPT_VERSION = 1;

export function aritmeticaCajaPrompt(_number?: string | null): string {
  return [
    "A imagem é um pedaço de uma caixa amarela de exercícios de um livro de aritmética, em espanhol: vários itens numerados, às vezes lado a lado em colunas.",
    'Cada item começa pelo seu número impresso, em cinza e miúdo ("1.", "2.", "3."...). Escreva UM item por linha, começando por esse número e um ponto, sem pular nem juntar itens. Se houver colunas, leia uma coluna inteira, de cima para baixo, antes da seguinte.',
    "Se o recorte começar num item que não é o 1 (o bloco continua o anterior), comece pelo número que está impresso.",
    "Se a imagem tiver uma frase de instrução impressa antes do primeiro item, transcreva-a primeiro, numa linha sem número; se NÃO houver instrução impressa, não escreva nenhuma e comece direto pelo item.",
    "Escreva em LaTeX, entre `$`, toda conta, fração (`$\\frac{a}{b}$`), número misto, potência, raiz e porcentagem.",
    'A resposta impressa em vermelho vem depois de "R." na mesma linha: mantenha o "R." e transcreva a resposta inteira depois dele. Só escreva "R." nos itens em que a imagem o imprime.',
    "Transcreva SOMENTE os itens que aparecem na imagem: NÃO continue a numeração além do último item visível e NÃO invente itens.",
    'O que é desenho, tabela de valores sem numeração ou a aba vertical "Ejercicio" NÃO é item: não o transcreva.',
    "Não resolva nada, não explique, não resuma. Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}
