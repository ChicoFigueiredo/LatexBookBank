/**
 * O prompt da visão para um item da *Aritmética* de Baldor (`book-baldor-aritmetica-v1`).
 *
 * O prompt de sempre (`mixed`, em `vision-math-recognizer.ts`) pede "o conteúdo desta imagem", e num
 * recorte de item isso é o que dava errado: o modelo transcrevia também o item vizinho que aparecia
 * na borda, copiava o OCR, perdia o número do item e inventava a pergunta. Este pede **só o item do
 * recorte**, com o número dele e o "R." da resposta, e proíbe resolver.
 *
 * Ainda não está ligado: ligar é passar `prompt` no `MathRecognitionRequest` (o reconhecedor usa
 * `request.prompt ?? PROMPTS[request.mode]`) e fazer `recognizeItem` (math-recognition.ts) mandar
 * `aritmeticaItemPrompt(item.number)` quando `item.metadata.captureGuard` existe. As travas da saída
 * (`capture-guard.ts`) valem com ou sem ele.
 */
export function aritmeticaItemPrompt(number: string | null): string {
  const which = number === null ? "o item numerado que começa no alto do recorte" : `o item de número ${number}`;
  return [
    "A imagem é o recorte de UM item de um exercício de aritmética, em espanhol. Nas bordas podem aparecer pedaços de itens vizinhos: ignore-os.",
    `Transcreva SOMENTE ${which}, em LaTeX, preservando o texto em espanhol e escrevendo toda conta, fração, potência, raiz, porcentagem e número misto entre \`$\`.`,
    `Comece pelo número do item${number === null ? "" : ` ("${number}.")`}, como está impresso.`,
    'A resposta impressa em vermelho vem depois de "R.": mantenha o "R." e transcreva a resposta inteira depois dele, com a fração ou o número misto entre `$`.',
    'Se a imagem não tiver "R.", não escreva "R." nem resposta alguma.',
    "Não resolva a conta, não explique, não invente nada que não esteja na imagem e não complete o que estiver cortado.",
    "Responda apenas com a transcrição, sem cercas de código.",
  ].join(" ");
}
