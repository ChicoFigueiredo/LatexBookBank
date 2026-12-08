import { escapeLatexText, UNICODE_MATH } from "@modules/latex/domain/latex-escape";

import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import { restoreLigatures } from "./guidorizzi-ligatures";

/**
 * A leitura de página do *Um Curso de Cálculo* de Guidorizzi (`book-guidorizzi-v1`).
 *
 * Os quatro PDFs são exportações de e-book (vols. 1 a 3 refeitos pelo calibre, vol. 4 pelo Acrobat), e têm
 * em comum o que importa aqui:
 *
 * - o **texto é de verdade**, em Times New Roman, e o corpo muda de tamanho entre os volumes (14,2 pt nos
 *   vols. 1 a 3; 9,2 pt, e até 7,2 em trechos, no vol. 4): toda medida vai em múltiplos do corpo da página;
 * - a **conta em destaque é imagem** (fração, raiz, limite, integral, sistema), e a camada de texto fica com
 *   a prosa, as letras e o que cabe numa linha, com o expoente e o índice em corpo menor, acima ou abaixo
 *   da linha de base. Os apóstrofos de derivada (`g″`) somem da camada, e o lugar fica como um espaço largo;
 * - a ordem dos trechos na camada não é a da página (o vol. 4 traz o fim do item de cima depois do "1." de
 *   baixo): tudo é reordenado pela posição.
 */

export interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const TIMES = /Times/i;
const ARIAL = /Arial/i;
const MYRIAD = /Myriad/i;

/** A fonte do primeiro trecho da linha. */
const firstFont = (line: TextLine): string => line.spans.find((span) => span.text.trim() !== "")?.fontName ?? "";

export const isArialLine = (line: TextLine): boolean => ARIAL.test(firstFont(line));
export const isMyriadLine = (line: TextLine): boolean => MYRIAD.test(firstFont(line));

/** Corpo do texto da página: a mediana das linhas em Times com texto de verdade. */
export function bodyScale(page: PageModel, fallback = 14.2): number {
  const sizes = page.lines
    .filter((line) => TIMES.test(firstFont(line)) && line.text.replace(/\s/g, "").length >= 12)
    .map((line) => Math.max(...line.spans.map((span) => span.size)))
    .sort((a, b) => a - b);
  return sizes.length === 0 ? fallback : sizes[Math.floor(sizes.length / 2)]!;
}

/** O que a página tem, na ordem de leitura. */
export interface GPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** A margem esquerda do texto de corpo. */
  readonly left: number;
  readonly lines: readonly TextLine[];
  readonly images: readonly Rect[];
  /** Onde a linha mais larga acaba: a margem direita do corpo. */
  readonly right: number;
}

const byPosition = (a: Rect, b: Rect): number => a.y0 - b.y0 || a.x0 - b.x0;

/**
 * Os ícones do e-book que não são do livro: o botão de "play" ao lado de uma conta (vídeo da aula; quadrado de 12, 21
 * ou 28 pt, ou 12 pt no vol. 3) e o ícone de imagem quebrada do quadro cinza que a página trouxe no lugar do applet
 * (quadrado de 54 pt). A visão lia o recorte e devolvia "não há texto na imagem" (ou inventava uma conta), e o
 * `\fbox{?}` ficava no enunciado. Medido nos 4 volumes: cada tamanho é quadrado, com menos de 1 pt de diferença.
 */
const ICON_SIDES_PT = [10, 12, 21, 28, 54];
export function isEbookIcon(box: Rect, pageWidth: number): boolean {
  const unit = pageWidth / 595;
  const width = (box.x1 - box.x0) / unit;
  const height = (box.y1 - box.y0) / unit;
  return Math.abs(width - height) <= 1 && ICON_SIDES_PT.some((side) => Math.abs(width - side) <= 1.3);
}

/**
 * Lê a página: as linhas reordenadas pela posição (e o título "7.9" + "Notações…", que a camada dá em duas
 * linhas, junto), as imagens, o corpo e a margem.
 */
export function readGuidorizziPage(page: PageModel, fallbackScale = 14.2): GPage {
  const scale = bodyScale(page, fallbackScale);
  const lines = mergeHeadings([...page.lines].sort(byPosition), scale);
  const bodyLines = lines.filter((line) => TIMES.test(firstFont(line)) && line.text.length >= 12);
  const left = bodyLines.length === 0 ? Math.min(...lines.map((l) => l.x0), 56) : Math.min(...bodyLines.map((line) => line.x0));
  const images = page.graphics.filter((graphic: Graphic) => graphic.kind === "image" && !isEbookIcon(graphic, page.width)).map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 })).sort(byPosition);
  const right = Math.max(...bodyLines.map((line) => line.x1), left + 1);
  return { pageNumber: page.pageNumber, width: page.width, height: page.height, scale, left, lines, images, right };
}

/** O número do título ("7.9") e o título que o segue na mesma altura, em duas linhas: uma só. */
function mergeHeadings(lines: TextLine[], scale: number): TextLine[] {
  const used = new Set<TextLine>();
  const merged: TextLine[] = [];
  for (const line of lines) {
    if (used.has(line)) continue;
    if (isArialLine(line) && SECTION_NUMBER.test(line.text.trim())) {
      const title = lines.find(
        (other) => other !== line && !used.has(other) && isArialLine(other) && Math.abs(other.y0 - line.y0) < 0.6 * scale && other.x0 > line.x1 - 2 && !SECTION_NUMBER.test(other.text.trim()),
      );
      if (title) {
        used.add(title);
        merged.push({ ...line, text: `${line.text.trim()} ${title.text.trim()}`, spans: [...line.spans, ...title.spans], x1: title.x1, y0: Math.min(line.y0, title.y0), y1: Math.max(line.y1, title.y1) });
        continue;
      }
    }
    merged.push(line);
  }
  return merged.sort(byPosition);
}

// ---------------------------------------------------------------------------------------------
// Títulos e marcadores
// ---------------------------------------------------------------------------------------------

export const SECTION_NUMBER = /^(?:\d{1,2}|[A-F])\.\d{1,2}$/;
const SECTION_LINE = /^((?:\d{1,2}|[A-F])\.\d{1,2})\s+(\S.{1,100})$/;
const EXERCISES_LINE = /^Exerc[íi]cios\s+(\d{1,2}\.\d{1,2})$/;
const EXAMPLE_LINE = /^Exemplo\s+(\d{1,3})$/;
const MARKER = /^(\d{1,3})\.(?:\s+(\S.*))?$/;

export interface SectionHeading {
  readonly number: string;
  readonly title: string;
}

/** "3.2 Definição de Função Contínua": o número e o título, em Arial (o corpo é Times). */
export function sectionHeading(line: TextLine): SectionHeading | null {
  if (!isArialLine(line)) return null;
  const match = SECTION_LINE.exec(line.text.normalize("NFC").trim());
  return match ? { number: match[1]!, title: match[2]!.replace(/\s+/g, " ") } : null;
}

/** "Exercícios 3.2": a lista de exercícios da seção. */
export const exercisesHeading = (line: TextLine): string | null => EXERCISES_LINE.exec(line.text.normalize("NFC").trim())?.[1] ?? null;

/** "Exemplo 9". */
export const exampleHeading = (line: TextLine): string | null => EXAMPLE_LINE.exec(line.text.normalize("NFC").trim())?.[1] ?? null;

/** O número do exercício: "1." em Arial, na margem esquerda; o enunciado pode vir na mesma linha ou não. */
export function itemMarker(line: TextLine, page: GPage): { readonly number: string; readonly rest: string } | null {
  if (!isArialLine(line) || line.x0 > page.left + 2) return null;
  const match = MARKER.exec(line.text.trim());
  return match ? { number: match[1]!, rest: match[2] ?? "" } : null;
}

// ---------------------------------------------------------------------------------------------
// O texto da linha
// ---------------------------------------------------------------------------------------------

type Mode = "main" | "sup" | "sub";

interface Glyph {
  readonly char: string;
  readonly myriad?: boolean;
  readonly italic: boolean;
  readonly mode: Mode;
}

/** Os caracteres que a camada deixa ilegíveis: o espaço do apóstrofo perdido não está aqui, é `lostPrime`. */
const UNREADABLE = /[-�]/;

export interface RenderedLine {
  /** O texto como a camada o dá (NFC). */
  readonly plain: string;
  /** O LaTeX com a matemática entre `$`, o expoente e o índice no lugar. */
  readonly latex: string;
  /** Por que a leitura da camada pode não bastar nesta linha (vazio quando ela basta). */
  readonly suspect: readonly string[];
}

const GREEK = /[Ͱ-Ͽ]/;
const MATH_WORD = /^[\d.,+\-–−=<>≤≥≠±×·÷∞∈∉⊂⊃⊆⊇∪∩∀∃⇒⇔→←↔∂∑∏∫√′″‴°%|()[\]{}:;/*^_ϕφψθλμσωΔΩ·]+$/u;
/** Os nomes de função que a camada dá em Times romano. */
const FUNCTIONS = /^(?:sen|cos|tg|cotg|sec|cosec|arcsen|arccos|arctg|ln|log|lim|exp|senh|cosh|tgh|máx|mín|sup|inf|mdc|det|dim|Im|Re)$/;
const LABEL = /^(?:[a-z]|[ivx]{1,4})\)$|^\(?[a-z]\)$/;

function glyphsOf(line: TextLine): Glyph[] {
  const body = Math.max(...line.spans.map((span) => span.size));
  const main = [...line.spans].filter((span) => span.size >= body * 0.9 && span.text.trim() !== "").map((span) => span.baseline).sort((a, b) => a - b);
  const base = main.length === 0 ? line.spans[0]!.baseline : main[Math.floor(main.length / 2)]!;
  const glyphs: Glyph[] = [];
  const ordered = [...line.spans].sort((a, b) => a.x0 - b.x0);
  let previous: TextSpan | null = null;
  for (const span of ordered) {
    // O espaço que a camada não escreve entre dois trechos (a justificação o tira): o vão mede.
    if (previous && span.text.trim() !== "" && span.x0 - previous.x1 > span.size * 0.12 && !/\s$/.test(glyphs.at(-1)?.char ?? "")) {
      glyphs.push({ char: " ", italic: false, mode: "main" });
    }
    previous = span;
    const small = span.size < body * 0.86;
    const rise = (base - span.baseline) / body;
    const mode: Mode = small && rise > 0.12 ? "sup" : small && rise < -0.06 ? "sub" : "main";
    for (const char of span.text.normalize("NFC").replaceAll("∊", "∈")) glyphs.push({ char, italic: span.italic, mode, ...(MYRIAD.test(span.fontName) ? { myriad: true } : {}) });
  }
  return glyphs;
}

/** A palavra: os glifos entre dois espaços, com o expoente e o índice que a seguem (mesmo depois de um espaço). */
interface Word {
  readonly glyphs: Glyph[];
}

function wordsOf(glyphs: readonly Glyph[]): Word[] {
  const words: Word[] = [];
  let current: Glyph[] = [];
  const flush = () => {
    if (current.length > 0) words.push({ glyphs: current });
    current = [];
  };
  for (const glyph of glyphs) {
    if (/\s/.test(glyph.char)) {
      // Um espaço entre a base e o expoente não separa palavra: o expoente é da base.
      if (glyph.mode !== "main") continue;
      flush();
    } else if (glyph.mode !== "main" && current.length === 0 && words.length > 0) {
      // O expoente depois de um espaço volta para a palavra anterior.
      current = words.pop()!.glyphs;
      current.push(glyph);
    } else current.push(glyph);
  }
  flush();
  return words;
}

/** O primo da derivada: o `pdflatex` não conhece `′` nem `″`; em modo de conta, o apóstrofo faz o mesmo. */
const PRIMES: Readonly<Record<string, string>> = { "′": "'", "″": "''" };

/**
 * Os símbolos que a camada traz e o `UNICODE_MATH` não tem: a velocidade e a aceleração (ẋ, ẍ, ŷ), o ∆ do incremento
 * (U+2206), o ∇, o ϕ, a seta ↦ e os números circulados que marcam as equações (①, ②…). Palavra com um deles é conta.
 */
const CIRCLED: Readonly<Record<string, string>> = Object.fromEntries(
  [..."①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"].map((char, index) => [char, `\\text{\\textcircled{\\scriptsize ${index + 1}}}`]),
);
const SPECIAL: Readonly<Record<string, string>> = {
  ...PRIMES,
  ...CIRCLED,
  "ẋ": "\\dot{x}",
  "ẍ": "\\ddot{x}",
  "ẏ": "\\dot{y}",
  "ÿ": "\\ddot{y}",
  "ŷ": "\\hat{y}",
  "ẑ": "\\hat{z}",
  "ż": "\\dot{z}",
  "∆": "\\Delta",
  "∇": "\\nabla",
  "ϕ": "\\phi",
  "↦": "\\mapsto",
};
const toMath = (char: string): string => (char === "–" || char === "−" ? "-" : (SPECIAL[char] ?? UNICODE_MATH[char] ?? char));

/** A palavra em LaTeX de matemática: expoente e índice entre chaves, símbolo pelo comando. */
function mathOf(word: Word): string {
  let out = "";
  let at: Mode = "main";
  const glyphs = word.glyphs;
  for (const [index, glyph] of glyphs.entries()) {
    if (glyph.mode !== at) {
      if (at !== "main") out += "}";
      if (glyph.mode !== "main") out += glyph.mode === "sup" ? "^{" : "_{";
      at = glyph.mode;
    }
    const piece = toMath(glyph.char);
    out += piece;
    // O comando seguido de letra ou dígito pede um espaço: "\\leq y" e não "\\leqy".
    if (piece.startsWith("\\") && /^[A-Za-z]/.test(piece.slice(1)) && /[A-Za-z0-9]/.test(glyphs[index + 1]?.char ?? "")) out += " ";
  }
  if (at !== "main") out += "}";
  return out.replace(/(\d),(\d)/g, "$1{,}$2").trim();
}

const wordText = (word: Word): string => {
  const text = word.glyphs.map((glyph) => glyph.char).join("");
  return word.glyphs.some((glyph) => glyph.myriad) ? restoreLigatures(text) : text;
};

/** A palavra tem letra, e todas as letras dela estão em itálico. */
const italicWord = (word: Word): boolean => {
  const letters = word.glyphs.filter((glyph) => /\p{L}/u.test(glyph.char));
  return letters.length > 0 && letters.every((glyph) => glyph.italic);
};

/**
 * O itálico da prosa (o enunciado do exemplo, a definição, o termo que se define) não é variável: a palavra
 * em itálico com 4 letras ou mais, ou numa sequência de 3 palavras em itálico, é texto.
 */
function emphasisOf(words: readonly Word[]): boolean[] {
  const flags = words.map((word) => italicWord(word) && !word.glyphs.some((glyph) => glyph.mode !== "main"));
  const prose = flags.map(() => false);
  let start = 0;
  while (start < words.length) {
    if (!flags[start]) {
      start++;
      continue;
    }
    let end = start;
    while (end + 1 < words.length && flags[end + 1]) end++;
    const run = words.slice(start, end + 1);
    const long = run.some((word) => word.glyphs.filter((glyph) => /\p{L}/u.test(glyph.char)).length >= 4);
    if (run.length >= 3 || long) for (let i = start; i <= end; i++) prose[i] = true;
    start = end + 1;
  }
  return prose;
}

/** A palavra é matemática: tem expoente ou índice, letra de variável em itálico, ou só símbolo, dígito e pontuação de conta. */
function isMathWord(word: Word, emphasis: boolean): boolean {
  const text = wordText(word);
  if (LABEL.test(text)) return false;
  if (word.glyphs.some((glyph) => glyph.mode !== "main" || SPECIAL[glyph.char] !== undefined)) return true;
  if (emphasis) return false;
  if (word.glyphs.some((glyph) => glyph.italic && /\p{L}/u.test(glyph.char))) return true;
  const bare = text.replace(/[.,;:!?]+$/, "");
  return bare !== "" && (MATH_WORD.test(bare) || GREEK.test(bare) || FUNCTIONS.test(bare));
}

/**
 * A linha como o app a guarda: o texto da camada, o LaTeX (a conta entre `$`, com o expoente e o índice no
 * lugar) e os motivos para a visão conferir. A pontuação do fim de uma palavra de conta fica fora do `$`.
 */
export function renderLine(line: TextLine): RenderedLine {
  const glyphs = glyphsOf(line);
  const words = wordsOf(glyphs);
  const hasMyriad = line.spans.some((span) => MYRIAD.test(span.fontName));
  const plainRaw = line.text.normalize("NFC").replaceAll("∊", "∈").replace(/\s+/g, " ").trim();
  const plain = hasMyriad ? restoreLigatures(plainRaw) : plainRaw;
  const suspect: string[] = [];
  // O número do exercício ("3.") não é conta.
  if (isArialLine(line) && /^\d{1,3}\.?$/.test(plain)) return { plain, latex: plain, suspect };
  if (UNREADABLE.test(plain)) suspect.push("a camada traz símbolo ilegível");
  // O apóstrofo da derivada some da camada e deixa um espaço antes do parêntese: "g (x)" é g″(x).
  for (let i = 0; i + 1 < words.length; i++) {
    const last = words[i]!.glyphs.at(-1)!;
    if (last.italic && /\p{L}/u.test(last.char) && words[i]!.glyphs.length <= 2 && wordText(words[i + 1]!).startsWith("(")) {
      suspect.push("o apóstrofo de derivada pode ter sumido (\"g (x)\")");
      break;
    }
  }
  const out: string[] = [];
  let run: string[] = [];
  const closeRun = () => {
    if (run.length === 0) return;
    // A pontuação que fecha o trecho fica fora da fórmula.
    const joined = run.join(" ");
    const tail = /[.,;:!?]+$/.exec(joined)?.[0] ?? "";
    const core = tail === "" ? joined : joined.slice(0, -tail.length);
    out.push(core === "" ? tail : `$${core}$${tail}`);
    run = [];
  };
  const emphasis = emphasisOf(words);
  for (const [index, word] of words.entries()) {
    if (isMathWord(word, emphasis[index]!)) run.push(mathOf(word));
    else {
      closeRun();
      out.push(escapeLatexText(wordText(word)));
    }
  }
  closeRun();
  return { plain, latex: out.join(" ").replace(/\$\s+\$/g, " "), suspect };
}

/** O texto de várias linhas, unindo a palavra que o fim da linha partiu ("integra-" + "ção"). */
export function joinLines(parts: readonly string[]): string {
  let out = "";
  for (const part of parts) {
    if (out === "") out = part;
    else if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(part)) out = out.slice(0, -1) + part;
    else out += ` ${part}`;
  }
  return out;
}

export type { TextSpan };
