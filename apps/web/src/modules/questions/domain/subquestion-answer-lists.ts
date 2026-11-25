/**
 * Reparte a resposta de julgamento do livro pela letra das subquestões (ADR 0012).
 *
 * "São verdadeiras: a, c, d", "a, b, e, f: falsas; c, d, g: verdadeiras", "Verdadeiras: a, c.
 * Falsas: b, d." e "V, F, F, V, V" respondem uma pergunta por letra, mas não pela estrutura
 * "a) …" que o divisor reparte. Este analisador é puro e conservador: só devolve algo quando
 * **toda** letra das filhas recebe **exatamente um** valor, escrito pelo livro. Qualquer
 * ambiguidade (letra de fora, letra repetida, letra sem valor, texto a mais) devolve `null`.
 */

export type Judgement = "V" | "F";

export interface AnswerSplit {
  /** A resposta de cada letra (minúscula, sem o `)`), na ordem das filhas. */
  readonly byLetter: ReadonlyMap<string, Judgement>;
  /** Qual formato foi reconhecido. */
  readonly format: "lists" | "positional";
}

const WORD = String.raw`(verdadeir[ao]s?|fals[ao]s?)`;
const LETTERS = String.raw`([a-z](?:\s*(?:,|;|\be\b)\s*[a-z]|\s+[a-z])*)`;
const NOUN = String.raw`(?:(?:as|os)\s+)?(?:afirma(?:ç|c)(?:õ|o)es|afirmativas|proposi(?:ç|c)(?:õ|o)es|alternativas|senten(?:ç|c)as|itens|frases)?`;

const LISTED_AFTER = new RegExp(String.raw`^(?:s(?:ã|a)o\s+)?${NOUN}\s*${WORD}\s*:\s*${LETTERS}$`, "i");
const LISTED_BEFORE = new RegExp(String.raw`^${LETTERS}\s*:\s*${WORD}$`, "i");
const REST = new RegExp(String.raw`^(?:as|os)\s+demais\s+(?:s(?:ã|a)o\s+)?${WORD}$`, "i");
const POSITIONAL = /^(?:(?:V|F)(?:\s*[,;\-–]?\s*(?:V|F))*)$/;

const judgementOf = (word: string): Judgement => (word.toLowerCase().startsWith("v") ? "V" : "F");

/**
 * As letras de uma lista ("a, c, d", "a, b, c e d"). O `e` é conjunção só quando vem depois de um
 * espaço (sem vírgula) e ainda há letra depois dele; fora disso é a letra `e`.
 */
function parseLetters(text: string): string[] | null {
  const parts = text.toLowerCase().trim().split(/(\s*[,;]\s*|\s+)/);
  const letters: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const token = parts[index] as string;
    if (!/^[a-z]$/.test(token)) return null;
    const separatorBefore = parts[index - 1] ?? "";
    const hasMore = index + 2 < parts.length;
    if (token === "e" && index > 0 && hasMore && /^\s+$/.test(separatorBefore)) continue;
    letters.push(token);
  }
  return letters;
}

/** Os segmentos da resposta: frases separadas por `;`, `.` ou quebra de linha. */
function segmentsOf(answer: string): string[] {
  return answer
    .split(/\s*(?:;|\.(?:\s|$)|\n+)\s*/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");
}

/**
 * `letters`: as letras das filhas, na ordem ("a", "b", …). Devolve `null` quando a resposta não é
 * de julgamento, ou quando alguma letra fica sem valor, com dois ou de fora das filhas.
 */
export function splitJudgementAnswer(answerLatex: string, letters: readonly string[]): AnswerSplit | null {
  const wanted = letters.map((letter) => letter.toLowerCase());
  if (wanted.length < 2 || new Set(wanted).size !== wanted.length) return null;

  const text = answerLatex.normalize("NFC").trim();
  if (text === "" || text.includes("\\")) return null;

  if (POSITIONAL.test(text)) {
    const values = [...text.toUpperCase()].filter((char) => char === "V" || char === "F") as Judgement[];
    if (values.length !== wanted.length) return null;
    return { format: "positional", byLetter: new Map(wanted.map((letter, index) => [letter, values[index] as Judgement])) };
  }

  const assigned = new Map<string, Judgement>();
  let rest: Judgement | null = null;
  let lists = 0;
  for (const segment of segmentsOf(text)) {
    const after = LISTED_AFTER.exec(segment);
    const before = after === null ? LISTED_BEFORE.exec(segment) : null;
    const restMatch = after === null && before === null ? REST.exec(segment) : null;
    if (restMatch !== null) {
      if (rest !== null) return null;
      rest = judgementOf(restMatch[1] as string);
      continue;
    }
    const match = after ?? before;
    if (match === null) return null;
    const value = judgementOf(after !== null ? (after[1] as string) : (before?.[2] as string));
    const listed = parseLetters(after !== null ? (after[2] as string) : (before?.[1] as string));
    if (listed === null || listed.length === 0) return null;
    lists += 1;
    for (const letter of listed) {
      if (!wanted.includes(letter) || assigned.has(letter)) return null;
      assigned.set(letter, value);
    }
  }
  if (lists === 0) return null;

  if (rest !== null) {
    // "As demais" completa a outra lista: só vale se a lista é de um valor e a frase do outro.
    const values = new Set(assigned.values());
    if (values.size !== 1 || values.has(rest)) return null;
    for (const letter of wanted) if (!assigned.has(letter)) assigned.set(letter, rest);
  }
  if (wanted.some((letter) => !assigned.has(letter))) return null;

  return { format: "lists", byLetter: new Map(wanted.map((letter) => [letter, assigned.get(letter) as Judgement])) };
}

/** A letra de um rótulo de filha: `a)` → `a`, `(b)` → `b`; `null` se não é uma letra minúscula só (`I.` é romano). */
export function letterOfLabel(label: string | null): string | null {
  const match = /^\(?([a-z])\)$/.exec((label ?? "").trim());
  return match === null ? null : (match[1] as string);
}
