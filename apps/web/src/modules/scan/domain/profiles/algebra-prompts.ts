/**
 * Os prompts de visão da *Álgebra* de Baldor (`book-baldor-algebra-v1`).
 *
 * São dois, e nenhum é o da *Aritmética*: o item de álgebra é quase sempre uma lista de expressões
 * ("x² + 4x; −5x + x²; …") ou um problema com letras, e o texto que a camada do OCR dá dele é
 * ilegível (expoente, índice, fração empilhada e radical viram letras soltas). A teoria, por sua vez, é
 * prosa em espanhol com fórmula no meio, e **só a fórmula** precisa da visão — a lição da Aritmética
 * (12% dos trechos de prosa lidos pela visão saíam com palavras que não estão na página) vale aqui:
 * o perfil manda à visão o recorte apertado na fórmula, e o prompt proíbe tudo o que não é ela.
 */

/** O item de um exercício: o número, o enunciado em espanhol e as expressões, só o que está no recorte. */
export function algebraItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM item de um exercício de álgebra, em espanhol. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX. Escreva entre \`$\` toda expressão: polinômio, monômio, fração, potência, raiz, índice, expoente (inclusive o expoente que é letra ou soma, como \`a^{x+2}\`), valor numérico e igualdade.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso.`,
    "Mantenha o ponto e vírgula, a vírgula e o texto em espanhol do enunciado, com os acentos como estão impressos. Fração é `\\frac{a}{b}`, raiz é `\\sqrt[n]{x}`.",
    "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}

/** A fórmula (ou a conta armada) de um trecho de teoria: o recorte já vem apertado nela. */
export function algebraTeoriaPrompt(): string {
  return [
    "A imagem é o recorte de UMA fórmula, expressão ou linha de conta de um livro de álgebra, em espanhol. Pode haver uma palavra de ligação (como \"Tendremos:\" ou \"R.\") ao lado: transcreva-a como está.",
    "Transcreva SOMENTE o que está no recorte, em LaTeX. Escreva entre `$` toda expressão, fração, potência, índice, raiz e igualdade (como `$a^2 - b^2$`, `$\\frac{3}{4}x$`, `$\\sqrt[3]{8}$`).",
    "Uma conta armada em colunas (soma ou subtração de polinômios, divisão) vira uma linha por linha, na mesma ordem, cada uma entre `$`.",
    "Setas, riscos, retângulos de destaque, figuras e legendas NÃO são texto: não os descreva nem os transcreva.",
    "Não resolva, não simplifique, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}

/** A resposta de um item, nas páginas de respostas do fim do livro: curta, só o que está no recorte. */
export function algebraRespuestaPrompt(number: string | null): string {
  return [
    "A imagem é o recorte da RESPOSTA de UM item, nas páginas de respostas de um livro de álgebra, em espanhol. Nas bordas podem aparecer pedaços de respostas vizinhas: ignore-os.",
    `Transcreva SOMENTE a resposta d${number === null ? "o item" : `o item de número ${number}`}, em LaTeX, sem o número do item. Escreva entre \`$\` toda expressão: polinômio, fração, número misto (\`2\\frac{2}{3}\`), potência, raiz, expoente (inclusive o expoente fracionário, como \`a^{1/2}\`), valor numérico e igualdade.`,
    "Mantenha o ponto e vírgula, a vírgula e o texto em espanhol (unidades, \"o\", \"y\"), com os acentos como estão impressos. Fração é `\\frac{a}{b}`, raiz é `\\sqrt[n]{x}`.",
    "Não simplifique, não resolva, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}
