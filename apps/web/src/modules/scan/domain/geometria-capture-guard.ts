import { digitalLatexProblem } from "./digital-capture-guard";
import { fold } from "./profiles/aritmetica-teoria";
import { GEOMETRIA_LEXICON } from "./profiles/geometria-lexicon";
import { SUBHEADS, subheadOf, theoremHeading, type SubheadKey } from "./profiles/geometria-teoria";
import { plainWords } from "./profiles/geometria-vision-guard";

/**
 * A trava da leitura por visão na *Geometría y Trigonometría* de Baldor (`book-baldor-geometria-v1`, versão 2).
 *
 * O livro é um escaneado de baixa resolução com marca d'água, e o OCR dele é lixo onde há fórmula: a referência
 * para julgar a visão não é o texto do OCR, que quase não existe. O que o `gemma3:12b` faz de errado, medido na
 * amostra da versão 1 (30 chamadas):
 *
 * - lê certo o começo do recorte e **continua inventando** (Hipótesis, Tesis, Demostración que não estão na
 *   página; um "R." que o item não tem) — em 3 de 30 recortes, e a trava da versão 1 descartava a leitura
 *   inteira, a parte certa junto;
 * - responde com uma frase sobre a imagem ("R. No hay respuesta impresa.");
 * - devolve LaTeX que o `pdflatex` recusa.
 *
 * Esta trava **corta** o que passa do recorte, em vez de descartar tudo. O corte olha, em ordem, o que mostra
 * onde o texto novo começa: um subtítulo ou título de teorema que o recorte não tem, o orçamento de palavras
 * que a área do recorte comporta, uma frase de meta, uma frase de palavras que nem o OCR nem o livro têm.
 * O resto da leitura fica, e o motivo do corte vai à revisão. Só quando nada sobra (ou o que sobra não compila)
 * a leitura cai, e entra o texto do OCR escapado, que compila.
 *
 * Este arquivo é puro: quem monta o LaTeX do item e aplica o veredito é `approval-latex.ts` (`guardGeometria`).
 */

/** O item é da Geometría: o perfil o marcou (`metadata.geoGuard`). */
export const isGeometriaBook = (metadata: Readonly<Record<string, unknown>>): boolean => metadata["geoGuard"] !== undefined;

/** Quantas palavras cabem numa linha cheia da coluna do livro (fonte condensada): o orçamento do recorte. */
export const WORDS_PER_LINE = 13;

export interface ReadingContext {
  /** Trecho de teoria ou item de exercício. */
  readonly kind: "content" | "question";
  /** O texto do OCR do mesmo recorte (lixo, mas diz o que o recorte tem). */
  readonly ocr: string;
  /** A parte do teorema que o trecho é (`theoremPart`): Hipótesis, Tesis… */
  readonly part: string | null;
  /** Quantas linhas o recorte comporta (`metadata.visionLines`), ou `null`. */
  readonly lines: number | null;
  /** O item da ficha do guia não tem resposta impressa: um "R." é invenção. */
  readonly answerless: boolean;
  /** O número do item (exercício). */
  readonly number: string | null;
}

export interface Trimmed {
  /** A leitura sem o que passou do recorte. */
  readonly text: string;
  /** Uma frase por motivo de corte; vazio quando nada foi cortado (e o que saiu em silêncio, a borda, não conta). */
  readonly problems: readonly string[];
}

// ---------------------------------------------------------------------------------------------
// Unidades: linhas e frases, com o que vinha antes de cada uma
// ---------------------------------------------------------------------------------------------

interface Unit {
  readonly lead: string;
  readonly text: string;
}

/** A matemática trocada por um caractere neutro do mesmo tamanho: o ponto dentro de `$…$` não fecha frase. */
const maskMath = (text: string): string => text.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, (math) => "§".repeat(math.length));

/** A leitura em frases, cada uma com o que a separava da anterior (para refazer o texto sem perder as linhas). */
export function unitsOf(text: string): Unit[] {
  const units: Unit[] = [];
  let pending = "";
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      pending += "\n";
      continue;
    }
    const masked = maskMath(line);
    const bounds = [0];
    for (const match of masked.matchAll(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡])/g)) bounds.push(match.index! + match[0].length);
    bounds.push(line.length);
    for (let i = 0; i < bounds.length - 1; i++) {
      const piece = line.slice(bounds[i]!, bounds[i + 1]!).trim();
      if (piece === "") continue;
      units.push({ lead: units.length === 0 ? "" : i === 0 ? `${pending}\n` : " ", text: piece });
    }
    pending = "";
  }
  return units;
}

const join = (units: readonly Unit[]): string => units.map((unit) => `${unit.lead}${unit.text}`).join("").trim();

/** O texto sem o negrito de Markdown e de LaTeX, para reconhecer o rótulo de uma linha. */
const bare = (text: string): string => text.replace(/\*\*|\\textbf\{|\}|#+\s*/g, "").trim();

const CAPTION = /^\W*(?:[—–-]\s*)?(?:Figura|Fig\.?|Ejercicio)\s*\d*\W*$/iu;
/** "TEOREMA 2" sozinho na linha: o título da seção seguinte, que o recorte alcançou. */
const heading = (text: string): boolean => {
  const plain = bare(text);
  return plain.length <= 48 && theoremHeading(plain) !== null && !/[.:]\s+\p{L}/u.test(plain);
};

/** O subtítulo que abre a unidade, ou `null`. */
const subheadKey = (text: string): SubheadKey | null => subheadOf(bare(text))?.key ?? null;

const STEMS: Readonly<Partial<Record<SubheadKey, RegExp>>> = {
  hipotesis: /\bhipotesis\b/,
  tesis: /(?<!hipo)\btesis\b/,
  construccion: /\bconstruccion\b/,
  demostracion: /\bdemostracion\b/,
  observacion: /\bobservacion/,
};

/** O OCR do recorte leu o subtítulo (com o erro de sempre, só o radical): então ele é do recorte. */
const ocrHas = (ocr: string, key: SubheadKey): boolean => {
  const stem = STEMS[key];
  return stem === undefined ? false : stem.test(fold(ocr).toLowerCase());
};

/** A frase que o modelo diz sobre a imagem, em vez de transcrevê-la. */
const META =
  /\b(?:a imagem|esta imagem|na imagem|imagem (?:est[aá]|n[aã]o)|transcri(?:[cç][aã]o|ba)|n[aã]o h[aá]|vazia|em branco|the image|this image|no text|i(?:'m| am) sorry|i cannot|i can't|la imagen|no hay texto|no hay respuesta|sin respuesta|respuesta impresa|no se (?:ve|puede))\b/i;

const wordsIn = (text: string): number => plainWords(text).length;

/** As palavras de 4 letras ou mais de uma frase que nem o OCR do recorte nem o léxico do livro têm. */
export function novelWords(text: string, ocr: string): string[] {
  const known = new Set(plainWords(ocr));
  return [...new Set(plainWords(text).filter((word) => !known.has(word) && !GEOMETRIA_LEXICON.has(word)))];
}

/** Quantas palavras o recorte comporta, com folga: a leitura de um OCR quebrado é maior que o OCR. */
function budgetOf(ctx: ReadingContext): number | null {
  const ocrWords = wordsIn(ctx.ocr);
  if (ctx.lines === null && ocrWords < 20) return null;
  const room = Math.max(ocrWords, (ctx.lines ?? 0) * WORDS_PER_LINE);
  return Math.ceil(room * 1.35) + 10;
}

// ---------------------------------------------------------------------------------------------
// O corte
// ---------------------------------------------------------------------------------------------

/**
 * Corta a leitura onde o texto novo começa. `ready` é o LaTeX do modelo já arrumado (`modelLatex`).
 *
 * A borda do recorte não é invenção: a legenda "Figura 26" sai, e o "TEOREMA 2" da seção seguinte também — as duas
 * em silêncio, porque são texto de verdade da página que pertence a outro item. O que é invenção — um subtítulo
 * que o recorte não tem, a conta que estoura a área, a frase que nem o OCR nem o livro conhecem, a frase de
 * meta — corta e diz por quê.
 */
export function trimInvention(ready: string, ctx: ReadingContext): Trimmed {
  const all = unitsOf(ready);
  const budget = budgetOf(ctx);
  const kept: Unit[] = [];
  const problems: string[] = [];
  let used = 0;

  for (const [index, unit] of all.entries()) {
    const plain = bare(unit.text);
    if (CAPTION.test(plain)) continue;
    if (heading(unit.text)) {
      // O título do próprio recorte, no alto, não é texto do trecho; o da seção seguinte, embaixo, fecha o recorte.
      if (kept.length === 0) continue;
      break;
    }
    if (META.test(plain)) {
      problems.push("a visão escreveu uma frase sobre a imagem, não o texto; cortei daí");
      break;
    }
    const key = ctx.kind === "content" ? subheadKey(unit.text) : null;
    if (key !== null && !(kept.length === 0 && key === ctx.part) && !ocrHas(ctx.ocr, key)) {
      const label = SUBHEADS.find((head) => head.key === key)?.label ?? key;
      problems.push(`a visão continuou depois do recorte: apareceu "${label}", que não é deste recorte (o OCR dele não o tem); cortei daí`);
      break;
    }
    const words = wordsIn(unit.text);
    if (budget !== null && kept.length > 0 && used + words > budget) {
      problems.push(`a visão tem mais texto do que o recorte comporta (~${budget} palavras); cortei no que passou`);
      break;
    }
    const novel = novelWords(unit.text, ctx.ocr);
    if (kept.length > 0 && novel.length >= 4 && novel.length >= words * 0.5) {
      problems.push(`a visão passou a escrever palavras que nem o OCR nem o livro têm (${novel.slice(0, 4).join(", ")}); cortei daí`);
      break;
    }
    used += words;
    kept.push(index === 0 || kept.length === 0 ? { lead: "", text: unit.text } : unit);
  }
  // O "R." que ficou sozinho no fim, porque o que vinha depois dele foi cortado, não é resposta.
  return { text: join(kept).replace(/(?:^|\s)R\s?\.\s*:?\s*$/, "").trimEnd(), problems };
}

// ---------------------------------------------------------------------------------------------
// O veredito sobre o que ficou
// ---------------------------------------------------------------------------------------------

export interface ReadingProblem {
  readonly message: string;
  /** Mole: a leitura fica, marcada. Dura: ela cai, e entra o texto do OCR. */
  readonly soft: boolean;
}

const hard = (message: string): ReadingProblem => ({ message, soft: false });

const LEAD_NUMBER = /^\s*\$?\s*(\d{1,3})\s*[.)]/;
const ANSWER_MARK = /(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(])/g;

/** O "R." e o que vem depois dele, cortados da leitura. */
export function withoutAnswer(text: string): string {
  const at = text.search(/(?:^|[\s$}])R\s?\.(?=\s|$|[\d$\\(:])/);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

/** A leitura de um item sem a resposta inventada: o item da ficha não tem resposta impressa. */
export function trimAnswer(text: string, ctx: Pick<ReadingContext, "answerless">): Trimmed {
  if (!ctx.answerless || !(text.match(ANSWER_MARK) ?? []).length) return { text, problems: [] };
  return { text: withoutAnswer(text), problems: ['o item não tem resposta impressa e a visão escreveu um "R.": cortei a resposta'] };
}

/** Por que a leitura (já cortada) não vale, ou `null`. */
export function readingProblem(text: string, ctx: ReadingContext): ReadingProblem | null {
  if (text.trim() === "") return hard("a leitura da visão veio vazia");
  const form = digitalLatexProblem(text);
  if (form !== null) return hard(`a leitura da visão não compila (${form})`);
  if (META.test(text)) return hard("a leitura da visão é uma frase sobre a imagem, não o texto");

  if (ctx.kind === "question") {
    const lead = LEAD_NUMBER.exec(text);
    if (ctx.number !== null) {
      if (lead === null) return hard(`a leitura da visão perdeu o número do item (${ctx.number}.)`);
      if (lead[1] !== ctx.number) return hard(`a leitura da visão começa no item ${lead[1]} e o item é o ${ctx.number}: o recorte pegou outro item`);
    }
    const body = text.replace(LEAD_NUMBER, "");
    if (/\n\s*\$?\s*\d{1,3}\s*[.)]\s+\S/.test(body)) return hard("a leitura da visão traz outro item numerado: o recorte juntou itens");
    const next = ctx.number === null ? Number.NaN : Number.parseInt(ctx.number, 10) + 1;
    if (Number.isFinite(next) && new RegExp(`(?:^|\\s|\\$)${next}\\s*\\.\\s+(?=[A-ZÁÉÍÓÚÑ¿¡$\\\\])`).test(body)) {
      return hard(`a leitura da visão traz também o item ${next}: itens grudados`);
    }
    const marks = (body.match(ANSWER_MARK) ?? []).length;
    if (marks >= 2) return hard(`a leitura da visão tem ${marks} respostas "R.": são vários itens`);
    const content = body.replace(/respuesta\s*:?/gi, "").replace(/R\s?\./g, "").trim();
    if (content === "") return hard("a leitura da visão só trouxe o número do item ou a linha Respuesta: não há texto no recorte");
    if (ctx.answerless && marks > 0) return hard('o item não tem resposta impressa e a leitura da visão traz um "R."');
  }

  const own = plainWords(text);
  const novel = novelWords(text, ctx.ocr);
  if (novel.length >= 6 && novel.length >= own.length * 0.4) {
    return hard(`a leitura da visão é feita de palavras que nem o OCR nem o livro têm (${novel.slice(0, 5).join(", ")}): outro texto ou invenção`);
  }
  const long = plainWords(ctx.ocr).filter((word) => word.length >= 5);
  if (long.length >= 8) {
    const bag = new Set(own);
    const confirmed = long.filter((word) => bag.has(word)).length;
    if (confirmed / long.length < 0.2) return hard(`a leitura da visão confirma só ${confirmed} das ${long.length} palavras longas do OCR: leu outro trecho`);
  }
  if (novel.length >= 5 && novel.length >= own.length * 0.2) return { message: `a leitura da visão tem palavras que nem o OCR nem o livro confirmam (${novel.slice(0, 4).join(", ")}): confira no recorte`, soft: true };
  return null;
}
