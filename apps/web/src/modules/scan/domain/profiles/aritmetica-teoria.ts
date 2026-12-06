import { stripAccents } from "../text";

/**
 * O que a *Aritmética* de Baldor tem de teoria, lido do OCR: o título dos parágrafos numerados, o
 * vocabulário que diz se um título foi lido ou inventado pelo tesseract, e a régua que separa a linha
 * de texto do lixo de figura (`book-baldor-aritmetica-v1`, versão 3).
 *
 * O livro numera cada parágrafo de teoria num medalhão azul-ardósia na margem ("92", "93"), e o título
 * dele é uma palavra, ou um grupo de palavras, em **vermelho versal**. Há duas formas, e as duas são o
 * mesmo item de teoria:
 *
 *     SUMA DE CONJUNTOS                                    título sozinho, com filete embaixo
 *     Sumar dos o más conjuntos, que no tienen…            o parágrafo vem na linha de baixo
 *
 *     CIFRAS O GUARISMOS son los signos que se emplean…    título "embutido": o termo vermelho abre a frase
 *
 * O tesseract lê o vermelho em 93% das vezes (medido nos 608 títulos que a cor achou), mas o lê com os
 * defeitos de sempre: o "UNIDADES" de p. 14 saiu "NINANES"; o "I. LEY DE UNIFORMIDAD" saiu "L. LEY…";
 * o fio do filete vira "|" na frente. Quem dá o veredito de leitura é o vocabulário do próprio livro —
 * uma palavra de título que não aparece em nenhum parágrafo de prosa dele (ao menos duas vezes) é
 * palavra que o OCR inventou.
 */

/** Maiúscula, sem acento: "NÚMERO" e "NUMERO" valem o mesmo para a régua do vocabulário. */
export const fold = (text: string): string => stripAccents(text).replace(/\s+/g, " ").trim();

/** As palavras de uma linha em minúscula e sem acento, só letras, com ao menos 3 delas. */
export const wordsOf = (text: string): string[] =>
  fold(text)
    .toLowerCase()
    .split(/[^a-zñü]+/)
    .filter((word) => word.length >= 3);

/**
 * O vocabulário do livro: quantas vezes cada palavra aparece, contando a prosa (linha com minúscula) por
 * inteiro e a linha em versal por metade.
 */
export type Vocabulary = ReadonlyMap<string, number>;

export function buildVocabulary(texts: Iterable<string>): Vocabulary {
  const counts = new Map<string, number>();
  for (const text of texts) {
    // O título versal vale meia ocorrência: "NOMENCLATURA" aparece em sete títulos e quase nunca na prosa, e é
    // palavra do livro; "NINANES" aparece uma vez, e o título que se confirma sozinho não confirma nada.
    const weight = /\p{Ll}/u.test(text) ? 1 : 0.5;
    for (const word of wordsOf(text)) counts.set(word, (counts.get(word) ?? 0) + weight);
  }
  return counts;
}

/**
 * A palavra aparece fora do próprio título: o título versal que a tem vale 0,5, e é preciso mais uma ocorrência (outra
 * linha em prosa, ou outro título) para ela se confirmar. A palavra que só existe no título que se confere não se confere.
 */
const KNOWN = 1.5;

/**
 * O que o vocabulário diz do título, em três faixas pela parte das palavras (de 3 letras ou mais) que o livro
 * não confirma:
 * - `credible` — até 1/4: título lido;
 * - `doubtful` — até 1/2: o título é plausível, mas há palavra que só existe nele ("Signos dobles en la
 *   desigualdad"): vale como está, com a revisão avisada;
 * - nenhuma das duas — o OCR inventou ("Ninanes", "Uliiflicaciun"): o título não se aproveita.
 * `unknown` devolve as palavras que o livro não confirma, para a revisão ver o que o OCR leu.
 */
export function titleReading(
  title: string,
  vocabulary: Vocabulary,
): { readonly credible: boolean; readonly doubtful: boolean; readonly unknown: readonly string[] } {
  const words = wordsOf(title).filter((word) => !/^[ivxl]+$/.test(word));
  if (words.length === 0) return { credible: false, doubtful: false, unknown: [] };
  const unknown = words.filter((word) => (vocabulary.get(word) ?? 0) < KNOWN);
  const share = unknown.length / words.length;
  return { credible: share <= 0.25, doubtful: share > 0.25 && share <= 0.5, unknown };
}

const UPPER_WORD = /^[\p{Lu}]+$/u;

/** Uma palavra de título versal: só maiúsculas (e a pontuação do fim), com ao menos uma letra. */
const isCapsWord = (token: string): boolean => {
  const bare = token.replace(/[.,:;]+$/, "");
  return bare.length >= 1 && UPPER_WORD.test(bare);
};

/** O ordinal romano que o livro põe na frente do título, como o OCR o lê: "I.", "II.", "L.", "Ll.", "Iv.", "|". */
const ROMAN_PREFIX = /^[IVXLl1|!]{1,4}[.,]$/i;

const ROMAN_VALUES = new Set(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"]);

/**
 * O número romano de um prefixo de título: o I que o tesseract lê "L", "l", "1", "|" e "!" volta a
 * ser I. Devolve `null` quando o que sobra não é um romano de 1 a 10 — e o prefixo fica como veio.
 */
export function romanPrefix(token: string): string | null {
  const bare = token.replace(/[.,]+$/, "");
  const value = bare.toUpperCase().replace(/[L1|!]/g, "I");
  return ROMAN_VALUES.has(value) ? value : null;
}

/**
 * O começo versal de uma linha: o título, e o que vem depois dele.
 *
 * "CIFRAS O GUARISMOS son los signos…" → título "CIFRAS O GUARISMOS", resto "son los signos…". O lixo que
 * o OCR deixa na frente ("168/ DIVISIÓN EXACTA", "| TEOREMA", "€ : 5 | MULTIPLICACIÓN…") sai, e o romano
 * da frente fica. O título acaba na primeira palavra com minúscula — e uma linha inteira em versal é um
 * título que não tem resto.
 */
export function capsRun(text: string): { readonly title: string; readonly rest: string; readonly whole: boolean; readonly start: number } | null {
  const tokens = text.split(/\s+/).filter((token) => token !== "");
  let at = 0;
  // O lixo da frente: o que não tem letra, ou é uma letra só que não abre palavra de título.
  while (at < tokens.length) {
    const token = tokens[at]!;
    if (isCapsWord(token) && token.replace(/[^\p{L}]/gu, "").length >= 2) break;
    if (ROMAN_PREFIX.test(token) && romanPrefix(token) !== null) break;
    // O traço do filete que o OCR leu como letra ("| í - PROPORCIÓN…") é lixo de uma letra só; a palavra de verdade não.
    if (/\p{Ll}/u.test(token) && (token.length > 1 || /^[aoyeu]$/i.test(token))) return null;
    at++;
  }
  const picked: string[] = [];
  const first = at;
  for (; at < tokens.length; at++) {
    const token = tokens[at]!;
    const letters = token.replace(/[^\p{L}]/gu, "");
    const roman = picked.length === 0 && ROMAN_PREFIX.test(token) && romanPrefix(token) !== null;
    const punctuation = picked.length > 0 && /^[.,:;]+$/.test(token);
    const number = picked.length > 0 && /^\d{1,3}$/.test(token);
    const word = letters.length >= 1 && isCapsWord(token) && (letters.length >= 2 || picked.length > 0);
    if (!(roman || punctuation || number || word)) break;
    picked.push(token);
  }
  const letters = picked.join("").replace(/[^\p{L}]/gu, "");
  if (letters.length < 3) return null;
  const rest = tokens.slice(at).join(" ").trim();
  // O que sobra só de sinais soltos ("|", ",") é a moldura do título, não texto.
  const whole = rest === "" || !/[\p{L}\p{N}]{2,}/u.test(rest);
  // Onde o título começa no texto da linha: o que vem antes é o número do medalhão que o OCR leu ("190 ||").
  const start = first === 0 ? 0 : text.indexOf(tokens[first]!);
  return { title: picked.join(" "), rest: whole ? "" : rest, whole, start: Math.max(0, start) };
}

/**
 * O título como se escreve: "NÚMERO DÍGITO" → "Número dígito", "I. LEY DE UNIFORMIDAD" → "I. Ley de
 * uniformidad". O ordinal romano que o OCR errou ("L.", "Ll.", "Iv.") volta ao que o livro imprime; a
 * vírgula colada ("sistema,decimal") ganha o espaço; o lixo do fim ("Nomenclatura ,", "Teorema '") sai;
 * e a sigla ("M. C. D.") não vira "M. c. d.".
 */
export function cleanTitle(raw: string): string {
  const tokens = raw.replace(/([\p{L}]),(?=\p{L})/gu, "$1, ").split(/\s+/).filter((token) => token !== "");
  const head = tokens[0] ?? "";
  const roman = ROMAN_PREFIX.test(head) ? romanPrefix(head) : null;
  const body = (roman === null ? tokens : tokens.slice(1)).join(" ");
  const opened = body.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "");
  // O ponto final da sigla ("M. C. D.") é dela; o ponto que sobra depois de qualquer outra coisa é lixo do filete.
  const endsInAcronym = /(?:\b\p{L}\.\s*){2,}$/u.test(opened);
  const lower = opened.replace(endsInAcronym ? /[\s,;:'"|*!·¡¿-]+$/u : /[\s,;:'"|*!·.¡¿-]+$/u, "");
  // A sigla: letras soltas com ponto, em sequência ("m. c. d.").
  const acronyms = lower.replace(/(?:\b\p{L}\.\s*){2,}/gu, (found) => found.toUpperCase().replace(/\s+$/, "") + (/\s$/.test(found) ? " " : ""));
  // O "o" que o OCR lê "0" entre duas palavras ("capacidad 0 peso").
  const fixed = acronyms.replace(/(?<=\p{L}) 0 (?=\p{L})/gu, " o ");
  const sentence = fixed.charAt(0).toUpperCase() + fixed.slice(1);
  return roman === null ? sentence : `${roman}. ${sentence}`.trim();
}

// ---------------------------------------------------------------------------------------------
// A linha de teoria: texto, ou lixo de figura
// ---------------------------------------------------------------------------------------------

/**
 * O que uma linha de teoria é, pela forma:
 * - `prose` — linha de parágrafo, na coluna do texto;
 * - `aside` — o que está fora da coluna (recuado, centrado): a fórmula em destaque, o rótulo de uma
 *   figura, a conta armada. O texto da camada vale, mas só a visão sabe o que ele é;
 * - `junk` — lixo de figura: o que a camada leu das setas e dos pontos ("HE 4 4 e———[————]"), sem
 *   palavra nem conta. Sai do texto, e o parágrafo que o tinha vai à visão.
 */
export type TheoryLineKind = "prose" | "aside" | "junk";

const EXPRESSION = /^[\s\p{L}\p{N}().,+\-−×÷=<>:;/%^√'’"“”]+$/u;

export function theoryLineKind(
  text: string,
  geometry: { readonly x0: number; readonly x1: number; readonly left: number; readonly right: number; readonly width: number },
): TheoryLineKind {
  const trimmed = text.trim();
  const letters = (trimmed.match(/\p{L}/gu) ?? []).length;
  const digits = (trimmed.match(/\p{N}/gu) ?? []).length;
  const compact = trimmed.replace(/\s/g, "").length;
  if (compact === 0) return "junk";
  // A legenda da figura ("Figura 20 !") é do desenho, e não do texto.
  if (/^\W*fig(?:ura)?\.?\s*\d+\W*$/i.test(trimmed)) return "junk";
  const words = trimmed.split(/\s+/).filter((token) => /\p{L}{2,}/u.test(token));
  const hasOperator = /[=+×÷<>]|\s[-−]\s|\d\s*[-−]\s*\d/.test(trimmed);
  // Sem palavra de verdade nem conta: setas, traços, pontos e letras soltas.
  if (words.length === 0 && !(digits >= 1 && hasOperator && EXPRESSION.test(trimmed))) return "junk";
  if (letters + digits < compact * 0.45) return "junk";
  const indented = geometry.x0 - geometry.left;
  const short = geometry.right - geometry.x1;
  // Recuado além do recuo de parágrafo (3,3% da largura) e curto: está centrado, no meio de uma figura ou de uma conta.
  if (indented > geometry.width * 0.075 && short > geometry.width * 0.06) return "aside";
  return "prose";
}

// ---------------------------------------------------------------------------------------------
// A letra que o espanhol não tem: o rastro de uma fração ou de um radical lido como palavra
// ---------------------------------------------------------------------------------------------

const VOWEL = /[aeiouáéíóúüy]/i;

/**
 * A linha tem, **no meio de palavras de verdade**, um "token" que não é palavra de espanhol, e é o que o
 * tesseract faz com uma fração ou um radical empilhado: "Ya Ñl luego" (o radical de índice n), "tendremos ntr luego".
 * Três formas, todas sobre a **forma** da palavra, e nenhuma lista de palavras:
 * - duas letras sem vogal, a primeira maiúscula ("Ñl", "Rf"); a sigla com ponto ("Sr.") não conta;
 * - letra minúscula seguida de maiúscula dentro da palavra ("aB", "dA");
 * - três letras ou mais sem vogal, fora de sigla em versal ("ntr", "bcd").
 * Só vale entre duas palavras de duas letras ou mais, com vogal: "de Mg a Gm", "quedará Dm y dm" são unidade e variável
 * no meio de uma conta, e esses parágrafos já vão à visão por outros sinais. A palavra de uma letra e a de duas com
 * vogal são o espanhol e as variáveis.
 */
export function hasImpossibleToken(text: string): boolean {
  const tokens = text.split(/\s+/);
  const bare = (token: string): string => token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  const isWord = (token: string | undefined): boolean => {
    if (token === undefined) return false;
    const word = bare(token);
    return word.length >= 2 && !/[^\p{L}]/u.test(word) && VOWEL.test(word) && !/\p{Ll}\p{Lu}/u.test(word);
  };
  for (let at = 1; at < tokens.length - 1; at++) {
    const token = tokens[at]!;
    if (/\.$/.test(token) || !isWord(tokens[at - 1]) || !isWord(tokens[at + 1])) continue;
    const word = bare(token);
    if (word === "" || /[^\p{L}]/u.test(word)) continue;
    if (/^\p{Lu}\p{Ll}$/u.test(word) && !VOWEL.test(word)) return true;
    if (/\p{Ll}\p{Lu}/u.test(word)) return true;
    if (word.length >= 3 && !VOWEL.test(word) && word !== word.toUpperCase()) return true;
  }
  return false;
}
