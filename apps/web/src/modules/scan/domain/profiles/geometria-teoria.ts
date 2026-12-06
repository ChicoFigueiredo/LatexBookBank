import { fold, hasImpossibleToken, type Vocabulary } from "./aritmetica-teoria";
import { levenshtein, similarity } from "./ocr-kit";

/**
 * O que a *Geometría y Trigonometría* de Baldor tem de teoria, lido do OCR (`book-baldor-geometria-v1`).
 *
 * O livro tem uma regra que a Aritmética não tem: o texto que importa está **no meio de notação**. O segmento
 * é `AB` com um traço em cima, o ângulo é `∠ABC`, o triângulo é `△ABC`, o paralelismo é `||`, e o OCR, que lê
 * a página ampliada 4× de uma imagem de ~900 × 1335 pixels cortada por uma marca d'água diagonal, perde o
 * traço, troca o ângulo por "Z", e deixa buracos onde a marca passa. O que ele lê bem é a prosa que não tem
 * letra maiúscula em fila; o resto vai à visão, inteiro, com a trava (`geometria-vision-guard.ts`).
 *
 * Aqui moram as réguas que dizem se um trecho foi lido ou está quebrado, e a regra dos subtítulos de teorema.
 */

/** Os subtítulos em azul-petróleo do teorema, e os de nota: cada um abre um trecho próprio do corpo da seção. */
export const SUBHEADS = [
  { key: "hipotesis", label: "Hipótesis", words: ["hipotesis"] },
  { key: "tesis", label: "Tesis", words: ["tesis"] },
  { key: "construccion", label: "Construcción auxiliar", words: ["construccion"] },
  { key: "demostracion", label: "Demostración", words: ["demostracion"] },
  { key: "observacion", label: "Observación", words: ["observacion", "observaciones"] },
  { key: "nota", label: "Nota", words: ["nota", "notas"] },
  { key: "corolario", label: "Corolario", words: ["corolario", "corolarios"] },
  { key: "ejemplo", label: "Ejemplo", words: ["ejemplo", "ejemplos"] },
  { key: "problema", label: "Problema", words: ["problema"] },
  { key: "solucion", label: "Solución", words: ["solucion"] },
] as const;

export type SubheadKey = (typeof SUBHEADS)[number]["key"];

const stripEdge = (word: string): string => word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");

/**
 * O subtítulo que abre a linha: "Hipótesis", "Tesis", "Demostración", "Construcción auxiliar. Tracemos…".
 * Vale o primeiro token, com o erro que o OCR comete ("Hipotesis", "Demostracion", "Demostración."), e só
 * quando o resto da linha é curto ou começa em maiúscula/pontuação — "Nota" no meio de uma frase não é subtítulo.
 */
export function subheadOf(text: string): { readonly key: SubheadKey; readonly label: string; readonly rest: string } | null {
  const tokens = text.trim().split(/\s+/);
  const first = fold(stripEdge(tokens[0] ?? "")).toLowerCase();
  if (first.length < 4) return null;
  for (const head of SUBHEADS) {
    const match = head.words.some((word) => first === word || (first.length >= 5 && word.length >= 6 && similarity(first, word) >= 0.8));
    if (!match) continue;
    const rest = tokens.slice(head.key === "construccion" && /^auxil/i.test(fold(tokens[1] ?? "")) ? 2 : 1).join(" ");
    // Uma frase que só começa com a palavra ("Ejemplos de este caso son…", "Nota que…") não é subtítulo: o rótulo vem sozinho
    // ou seguido de ponto ou de dois-pontos, e só "Construcción auxiliar" e "Demostración" abrem direto a frase.
    const label = /^[\p{L}]+[.:]?$/u.test(tokens[0] ?? "") && /[.:]$/.test(tokens[0] ?? "");
    const alone = rest.trim() === "" || /^[.:;—–-]*$/.test(rest.trim());
    const opensSentence = head.key === "construccion" || head.key === "demostracion" || head.key === "hipotesis" || head.key === "tesis";
    if (alone || label || opensSentence) return { key: head.key, label: head.label, rest: rest.replace(/^[.:;\s]+/, "") };
    return null;
  }
  return null;
}

/** Os rótulos de título de teoria: o versal que o livro põe em vermelho ao lado do medalhão. */
const HEADWORDS = ["TEOREMA", "TEOREMAS", "COROLARIO", "COROLARIOS", "LEMA", "POSTULADO", "AXIOMA", "DEFINICION", "PROBLEMA", "PROBLEMAS", "RESUMEN", "NOTA", "OBSERVACION", "HIPOTESIS", "TESIS", "EJEMPLO"];

/** "TEOREMA 31", "TEOREMAS 49", "LEMA": o título de teorema, com o número quando o OCR o leu. */
export function theoremHeading(text: string): { readonly word: string; readonly number: number | null } | null {
  const tokens = text.replace(/^[^\p{L}]+/u, "").split(/\s+/);
  const first = fold(stripEdge(tokens[0] ?? "")).toUpperCase();
  const word = HEADWORDS.find((candidate) => first === candidate || (candidate.length >= 5 && first.length >= 4 && levenshtein(first, candidate) <= 1));
  if (!word || !/^(TEOREMAS?|COROLARIOS?|LEMA|POSTULADO|AXIOMA|PROBLEMAS?)$/.test(word)) return null;
  const digits = (tokens[1] ?? "").replace(/\D/g, "");
  const number = /^\d{1,3}$/.test(digits) ? Number.parseInt(digits, 10) : null;
  return { word, number };
}

// ---------------------------------------------------------------------------------------------
// O que o OCR estraga nesta página
// ---------------------------------------------------------------------------------------------

/**
 * Por que o trecho de teoria ou de exercício vai à visão, além dos sinais de conta que a Aritmética já usa
 * (fração empilhada, expoente, traço solto…). Cada razão vem escrita, e a revisão a mostra:
 *
 * - **notação de geometria**: segmento, ângulo, triângulo ou arco (`AB`, `∠ABC`, `△ABC`, `A'B'`) — o OCR perde
 *   o traço de cima, a seta e o símbolo, e lê "Z" por "∠". É o sinal mais comum, e o certo: a notação é o
 *   conteúdo;
 * - **símbolo próprio**: `⊥`, `||`, `≅`, `∥`, `°`, `′`, `″`, `√`, `π`, `∼`;
 * - **trigonometria**: `sen`, `cos`, `tg`, `ctg`, `sec`, `csc`, `log` — o OCR lê "sen" por "sin", perde o ângulo
 *   em ordem de grandeza e o expoente;
 * - **igualdade com letra maiúscula** ("AB = BC"): a conta que vale é a que tem o traço.
 */
export function geometrySignals(text: string): readonly string[] {
  const reasons: string[] = [];
  const flat = text.replace(/\s+/g, " ");
  if (/\b[A-Z]'{0,2}[A-Z]'{0,2}(?:[A-Z]'{0,2})?\b/.test(flat) || /[∠△▵⌒]/u.test(flat) || /(?:^|\s)[ZLA4]\s?[A-Z]'?[A-Z]'?[A-Z]?'?\b/.test(flat)) {
    reasons.push("notação de geometria (segmento, ângulo, triângulo): o OCR perde o traço e o símbolo de cima");
  }
  if (/[⊥∥≅∼≈°′″√π∞≤≥≠±]|\|\||\s[lL1]\s[A-Z]|\b[Ll]\s?[A-Z]{2}\b/u.test(flat)) reasons.push("símbolo de geometria (⊥, ∥, ≅, °, √, π) que o OCR não garante");
  if (/\b(?:sen|sin|cos|tg|tan|ctg|cot|sec|csc|cosec|log|ln|arc)\b\s*[\p{L}\d(]/iu.test(flat)) reasons.push("função trigonométrica ou logaritmo: o OCR perde o ângulo e o expoente");
  if (/[A-Z]'?[A-Z]?'?\s*[=<>]\s*[A-Z\d]/.test(flat)) reasons.push("igualdade de segmentos ou ângulos: o traço de cima não vem no OCR");
  return reasons;
}

/**
 * O trecho está **quebrado**: o OCR leu pedaços e não frases. Medido nas pp. 99–101, a marca d'água deixa
 * linhas de 2 a 12 caracteres ("Lados homólogoghd€", "os de", "Maralelogramos"), palavras que não existem e
 * buracos de 60 pt sem linha nenhuma. Quatro réguas, todas sobre a forma:
 *
 * - **linhas curtas**: ao menos 3 linhas, e 40% ou mais delas com menos de 18 caracteres (o parágrafo comum do
 *   livro tem a linha quase na largura da coluna; a fórmula em destaque também é curta, e por isso a régua
 *   só vale para a prosa);
 * - **cobertura**: o recorte tem espaço para N linhas e o OCR leu menos de 55% delas;
 * - **palavras de fora do livro**: 20% ou mais das palavras de 4 letras ou mais não estão no vocabulário do livro
 *   (que vem da prosa de todas as páginas, contando só o que aparece ao menos duas vezes);
 * - **palavra impossível** no meio de palavras de verdade (`hasImpossibleToken`).
 */
export function brokenSignals(
  lines: readonly { readonly text: string }[],
  options: { readonly vocabulary: Vocabulary; readonly expectedLines: number | null; readonly prose: boolean },
): readonly string[] {
  const reasons: string[] = [];
  const texts = lines.map((line) => line.text.trim()).filter((text) => text !== "");
  if (options.prose && texts.length >= 3) {
    const short = texts.slice(0, -1).filter((text) => text.length < 18).length;
    if (short / Math.max(1, texts.length - 1) >= 0.4) reasons.push("linhas curtas e picadas: a marca d'água cortou o texto em pedaços");
  }
  if (options.expectedLines !== null && options.expectedLines >= 4 && texts.length < options.expectedLines * 0.55) {
    reasons.push(`o OCR leu ${texts.length} de ~${Math.round(options.expectedLines)} linhas do recorte: faltam trechos`);
  }
  const words = fold(texts.join(" "))
    .toLowerCase()
    .split(/[^a-zñü]+/)
    .filter((word) => word.length >= 4);
  if (words.length >= 4) {
    const unknown = words.filter((word) => (options.vocabulary.get(word) ?? 0) < 1.5);
    if (unknown.length / words.length >= 0.2) reasons.push(`${unknown.length} de ${words.length} palavras não existem no livro (${unknown.slice(0, 4).join(", ")}…): o OCR leu lixo`);
  }
  if (options.prose && texts.some((text) => hasImpossibleToken(text))) reasons.push("palavra que o espanhol não tem no meio da frase: fração, radical ou fórmula lida como letra");
  return reasons;
}
