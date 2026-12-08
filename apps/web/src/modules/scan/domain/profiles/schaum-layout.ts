import type { Graphic, PageModel, TextSpan } from "../page";
import { bandsOf, dedupe, isBold, mergeSystems, plainOf, renderBand, type Band, type BandLanguage, type Rect, type Rendered } from "./algebra-layout";

/**
 * A leitura de uma página dos dois *Schaum's Outline* (PDF digital, uma coluna, ~585×783 pt):
 *
 * - Lipschutz, *Probability* (3ª ed.): TimesTen, corpo de 10 pt na teoria e de 9 pt no exemplo, na resolução, nos
 *   problemas suplementares e nas respostas; o cabeçalho corrente ("CHAP. 2]" e o número) fica acima da linha 56.
 * - Spiegel, Schiller e Srinivasan, *Probability and Statistics* (3ª ed.): Times, 9,96 pt na teoria e 9,3 pt no exemplo, na
 *   resolução e nos suplementares; o cabeçalho ("CHAPTER 1 Basic Probability") também fica acima da linha 56.
 *
 * Em ambos o enunciado do problema resolvido é o corpo grande, e a resolução, o pequeno: é o tamanho que separa uma da
 * outra. O número do problema ("2.38.") é o único trecho em negrito no começo da linha, na margem esquerda.
 */

/** As palavras curtas do inglês que a conta não pode tomar por produto de variáveis. */
const SHORT_ENGLISH = [
  "is", "if", "in", "it", "of", "on", "or", "to", "an", "as", "at", "be", "by", "do", "go", "he", "me", "my", "no", "so", "up", "us", "we", "and", "are", "all", "any", "can", "for",
  "has", "her", "him", "his", "how", "its", "may", "not", "now", "one", "our", "out", "own", "see", "set", "she", "the", "two", "use", "was", "who", "why", "yes", "you", "also", "both",
  "each", "find", "from", "give", "have", "here", "into", "just", "like", "more", "most", "must", "only", "over", "such", "than", "that", "then", "them", "they", "this", "thus", "very",
  "were", "what", "when", "will", "with", "your", "show", "prove", "hence", "since", "where", "which", "while", "there", "these", "those", "being", "using", "given", "least", "equal",
  "true", "false", "odd", "even", "red", "blue", "box", "ball", "balls", "heads", "tails", "head", "tail", "die", "dice", "coin", "card", "cards", "pair", "sets", "case", "cases", "ways",
  "both", "none", "all", "same", "some", "else", "need", "note", "recall", "check", "answer", "problem", "solution", "event", "events", "mean", "var", "cov", "Cov", "Var", "Pr", "log", "ln", "exp",
];
export const ENGLISH: BandLanguage = { words: [...new Set(SHORT_ENGLISH.map((w) => w.toLowerCase()))], linking: "" };

/** O que está acima disto na página é o cabeçalho corrente (número da página e título do capítulo). */
export const HEADER_BASELINE = 68;

export interface SchaumPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** Os trechos do corpo: sem o cabeçalho corrente e sem o texto de dentro das figuras. */
  readonly spans: readonly TextSpan[];
  /** As barras desenhadas (fração, teto de raiz), em pontos do PDF. */
  readonly bars: readonly Graphic[];
  /** Os desenhos de verdade da página (gráficos, diagramas), sem filetes. */
  readonly drawings: readonly Rect[];
  /** A abertura do capítulo: número, título e o retângulo do que a página mostra de capa. */
  readonly opening: { readonly number: number; readonly title: string; readonly rect: Rect; /** Os outros números que a página imprime em "CHAPTER n" (o Spiegel imprime o 10 como 12 num deles). */ readonly alternatives: readonly number[] } | null;
}

const rectOf = (spans: readonly TextSpan[]): Rect => ({
  x0: Math.min(...spans.map((s) => s.x0)),
  y0: Math.min(...spans.map((s) => s.y0)),
  x1: Math.max(...spans.map((s) => s.x1)),
  y1: Math.max(...spans.map((s) => s.y1)),
});

export function readSchaumPage(page: PageModel): SchaumPage {
  const all = dedupe(page.lines.flatMap((line) => line.spans));
  const body = all.filter((s) => s.baseline > HEADER_BASELINE);

  // A abertura: "CHAPTER n" em corpo grande (o Spiegel imprime duas vezes, e a sombra tem um dígito a mais) e o título maior ainda.
  let opening: SchaumPage["opening"] = null;
  const label = all
    .filter((s) => s.size >= 18 && /^CHAPTER\s*\d+$/i.test(s.text.trim()))
    .sort((a, b) => a.text.length - b.text.length)[0];
  if (label) {
    const digits = /(\d+)/.exec(label.text)![1]!;
    const title = all
      .filter((s) => s.size >= 28 && s.baseline > label.baseline - 5 && s.baseline < label.baseline + 150 && !/^CHAPTER/i.test(s.text.trim()) && s.text.trim() !== "")
      .sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)
      .map((s) => s.text.trim())
      .join(" ");
    const parts = all.filter((s) => s.size >= 18 && s.baseline < label.baseline + 150);
    const alternatives = all
      .filter((s) => s.size >= 18 && /^CHAPTER\s*\d+$/i.test(s.text.trim()))
      .map((s) => Number.parseInt(/(\d+)/.exec(s.text)![1]!, 10));
    opening = { number: Number.parseInt(digits, 10), title, rect: rectOf(parts), alternatives };
  }
  // O que fica depois do bloco do título é corpo; o título e o número não são.
  const spans = opening ? body.filter((s) => s.size < 18) : body;

  const drawings: Rect[] = page.graphics
    .filter((g) => (g.kind === "drawing" || g.kind === "image") && g.x1 - g.x0 >= 30 && g.y1 - g.y0 >= 20)
    .map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));

  return {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    spans,
    bars: page.pieces ?? [],
    drawings,
    opening,
  };
}

/** As faixas de um conjunto de trechos, com a barra de fração e o sistema de chaves. */
export function schaumBands(spans: readonly TextSpan[], bars: readonly Graphic[]): Band[] {
  return mergeSystems(bandsOf(spans, bars));
}

const count = (text: string, char: string): number => text.split(char).length - 1;

/** As palavras que o livro imprime em redondo, fora de fonte de símbolos, são prosa: entram no vocabulário da faixa. */
function proseWords(band: Band): string[] {
  const prose = new Set<string>();
  for (const span of band.spans) {
    if (span.italic || /Pi|Grk|Symbol|WWPI|Rads|Mtx|PBB|Greek|Math/i.test(span.fontName)) continue;
    for (const word of span.text.match(/\p{L}{2,}/gu) ?? []) prose.add(word.toLowerCase());
  }
  return [...prose];
}

/**
 * Renderiza a faixa. "Law" e "get" em redondo são prosa (e não o produto L·a·w), e a frase que abre um parêntese numa
 * linha e o fecha na seguinte ("(where a and b" / "are real)") ganha o parêntese que falta: o motor lê, e o emprestado
 * sai do resultado.
 */
export function renderSchaum(band: Band, bars: readonly Graphic[], broken: readonly string[] = []): Rendered {
  const words = [...broken, ...proseWords(band)];
  const first = renderBand(band, bars, words, ENGLISH);
  if (!first.failed || first.reason !== "parentese") return first;
  const text = plainOf(band.spans);
  const open = count(text, "(") - count(text, ")");
  if (open === 0) return first;
  const live = band.spans.filter((s) => s.text.trim() !== "");
  const main = live.filter((s) => s.size >= band.size * 0.9);
  const reference = main.at(-1) ?? live.at(-1);
  if (!reference) return first;
  const lastLive = live.at(-1);
  const hyphenated = lastLive !== undefined && /\p{L}-$/u.test(lastLive.text) ? "-" : "";
  const base = hyphenated === "" ? band.spans : band.spans.map((s) => (s === lastLive ? { ...s, text: s.text.slice(0, -1) } : s));
  const make = (text: string, x0: number): TextSpan => ({ ...reference, text, x0, x1: x0 + 3, y0: reference.y0, y1: reference.y1, math: false, italic: false });
  const lend =
    open > 0
      ? [...base, ...Array.from({ length: open }, (_, k) => make(")", band.x1 + 1 + 3 * k))]
      : [...Array.from({ length: -open }, (_, k) => make("(", band.x0 - 4 * (k + 1))), ...base];
  const again = renderBand({ ...band, spans: lend, x0: open > 0 ? band.x0 : band.x0 - 4 * -open, x1: open > 0 ? band.x1 + 3 * open + 1 : band.x1 }, bars, words, ENGLISH);
  if (again.failed || again.latex === null) return first;
  let latex = again.latex;
  for (let k = 0; k < Math.abs(open); k++) {
    const at = open > 0 ? latex.lastIndexOf(")") : latex.indexOf("(");
    if (at < 0) return first;
    latex = latex.slice(0, at) + latex.slice(at + 1);
  }
  return { ...again, plain: first.plain, latex: latex + hyphenated, onlyMath: false, bare: undefined };
}

export { isBold, plainOf };
export type { Band, Rect, Rendered };
