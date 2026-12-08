import { glyphNameOf } from "./page";
import { GLYPH, UNREADABLE_SYMBOL, type SpanTextDecoder } from "./symbol-fonts";

/**
 * O decodificador das fontes de símbolos do *Cálculo* de James Stewart (7ª ed. norte-americana, tradução da
 * Cengage, 2013; volumes 1 e 2). É o terceiro livro da família de problemas das fontes Adobe — o primeiro é o
 * *Fundamentos* (`symbol-fonts.ts`) — e o mais traiçoeiro.
 *
 * ## O que o PDF faz
 *
 * O Acrobat Distiller 8.3 gravou a `MathematicalPi-*` com uma **codificação nova a cada objeto de fonte**: o
 * código 3 é "=" num objeto, "+" noutro e "−" num terceiro (`/Differences 2 /H11002 /H11001 /H33355 …`). O
 * pdf.js não acha Unicode para `H11005` e devolve o próprio código ("\u0003"), que sozinho não diz nada. O
 * `pdftotext` mostra "共x兲 苷 x 5 ⫺ 5x" porque o nome `H<n>` é, para ele, o ponto de código `<n>`: H20849 é U+5171
 * (共), e é daí que vêm o 共 兲 苷 ⫺ ⫹ ⬘ ⬁ do texto copiado — nenhuma delas é o símbolo.
 *
 * O leitor (`withGlyphNames`, `pdfjs-document-reader.ts`) lê o `differences` do objeto de fonte e troca o código
 * pelo **nome do glifo**, escrito como um caractere do plano 15 da área privada (`glyphNameChar`). Aqui o nome
 * vira o símbolo, e vale em qualquer objeto de fonte.
 *
 * ## Como a tabela foi feita
 *
 * Os 100 nomes de glifo que os dois volumes usam (`H…`/`HS…`) foram desenhados a partir do programa da fonte
 * (o CFF embutido no PDF) e **vistos um a um**: o que o nome diz e o que o glifo desenha nem sempre combinam
 * (H33527, "苷", é o "="; HS33527 é o "≠"; o glifo `approxequal` da `TECHMath-Mix` desenha "x²"). As demais
 * fontes de símbolos — as gregas (`Grk`, `Greek-Italic`, `LTSGreek-Italic`), a `MATH`, a `Rads`, a `TECHMath-Mix`
 * (uma "mistura" de glifos compostos para rótulos de gráfico) e as setas da `UniversalChemicalPi` — usam o ASCII
 * como código de glifo, e a tabela delas é a do glifo desenhado.
 *
 * Símbolo **sem tabela** vira o marcador de ilegível (U+F8FF): o item ganha `needsMath` e a visão cuida só dele.
 * Desconhecido nunca vira um caractere comum.
 */

const SUBSET_PREFIX = /^[A-Z]{6}\+/;

/** Os nomes `H<n>` do livro. O que o *Fundamentos* já tinha (`symbol-fonts.ts`) vale, e isto o completa e corrige. */
const STEWART_NAMES: Readonly<Record<string, string>> = {
  ...GLYPH,
  // Operadores e relações.
  H11001: "+",
  H11002: "−",
  H11003: "×",
  H11005: "=",
  H33527: "=",
  HS33527: "≠",
  H11014: "≠",
  H11006: "±",
  H11007: "∓",
  H11009: "∞",
  H11557: "∞",
  H11015: "≈",
  H11021: "<",
  H11022: ">",
  H11088: "≤",
  H11349: "≤",
  H33355: "≤",
  H11091: "≥",
  H33356: "≥",
  H33522: "∼",
  H33528: "∈",
  H20678: "∈",
  HS20678: "∉",
  H20666: "⊂",
  H20668: "∪",
  H20669: "∩",
  H11546: "−",
  H11554: "⋅",
  H11080: "⋅",
  H6013: "⋅",
  H11568: "∘",
  // Cálculo.
  H11032: "′",
  H11033: "″",
  H11630: "′′′",
  H11635: "′′′′",
  H11034: "°",
  H11128: "∂",
  H11509: "∂",
  H11612: "∇",
  H11028: "∠",
  H11036: "⊥",
  H11938: "ℝ",
  H5118: "ℛ",
  H5129: "ℓ",
  H5133: "ℓ",
  // O traço, a barra e a barra dupla; o "|" do valor absoluto e do "tal que".
  H11341: "|",
  H20895: "|",
  H20919: "|",
  H20841: "|",
  H20648: "‖",
  H11408: "/",
  H20862: "/",
  H5007: "—",
  // Os parênteses, colchetes, chaves e colchetes angulares, em todos os tamanhos que o livro usa.
  H20849: "(",
  H20850: ")",
  H20873: "(",
  H20874: ")",
  H20898: "(",
  H20899: ")",
  H20851: "[",
  H20852: "]",
  H20875: "[",
  H20876: "]",
  H20864: "[",
  H20865: "]",
  H20915: "[",
  H20916: "]",
  H20853: "{",
  H20854: "}",
  H20877: "{",
  H20878: "}",
  H20855: "⟨",
  H20856: "⟩",
  // Raiz, somatório e integral (o sinal; o que ele cobre vem de outros trechos e de desenhos).
  H20857: "√",
  H20881: "√",
  H20858: "∑",
  H20888: "∑",
  H20848: "∫",
  // Letras gregas.
  H9001: "A",
  H9002: "B",
  H9004: "Δ",
  H9012: "M",
  H9024: "Ω",
  H9251: "α",
  H9252: "β",
  H9253: "γ",
  H9254: "δ",
  H9255: "ε",
  H9257: "η",
  H9258: "θ",
  H9260: "κ",
  H9261: "λ",
  H9262: "μ",
  H9266: "π",
  H9267: "ρ",
  H9268: "σ",
  H9270: "τ",
  H9275: "ω",
  H9278: "φ",
};

/** As letras das fontes gregas (`Grk`, `Greek-Italic`, `LTSGreek-*`): o código é a letra latina e o glifo é grego. */
const GREEK_LETTERS: Readonly<Record<string, string>> = {
  a: "α",
  b: "β",
  c: "ψ",
  d: "δ",
  f: "φ",
  g: "γ",
  h: "η",
  k: "κ",
  l: "λ",
  m: "μ",
  p: "π",
  P: "π",
  r: "ρ",
  s: "σ",
  t: "τ",
  u: "θ",
  v: "ω",
  y: "υ",
  z: "ζ",
  M: "M",
};

/** A fonte `MATH` (vol. 2 em diante, e a de figuras): o glifo desenhado de cada código. */
const MATH_GLYPHS: Readonly<Record<string, string>> = {
  L: "ℓ",
  R: "ℝ",
  T: "ℛ",
  a: "α",
  e: "ε",
  h: "∫",
  j: "∫",
  k: "⟨",
  l: "⟩",
  m: "→",
  s: "{",
  d: "}",
  "[": "[",
  "]": "]",
  "+": "+",
  w: "w",
  x: "×",
  // Os números dentro de círculo dos passos de uma resolução.
  "!": "(1)",
  "@": "(2)",
  "#": "(3)",
  $: "(4)",
  "%": "(5)",
  "^": "(6)",
  "&": "(7)",
  "*": "(8)",
};

/**
 * A `TECHMath-Mix`: uma fonte de glifos compostos dos rótulos de gráfico ("y³", "f(x)", "x₁"), em que o ASCII é
 * o ASCII e o resto é o que o glifo desenha. Cada caractere é o do **nome do glifo** (a fonte usa a codificação
 * MacRoman ou nomes explícitos; o pdf.js dá o mesmo caractere nos dois casos).
 */
const TECH_GLYPHS: Readonly<Record<string, string>> = {
  Á: "y³",
  Å: "≈",
  Î: "Δ",
  Œ: UNREADABLE_SYMBOL,
  "´": UNREADABLE_SYMBOL,
  "≈": "x²",
  å: "α",
  "^": "⁶",
  "@": "²",
  "|": "|",
  "{": "(",
  "}": ")",
  "[": "‖",
  "]": "‖",
  "˘": "≥",
  ç: "γ",
  "¸": "₀",
  "¢": "₄",
  ˆ: "₈",
  "©": "g(x)",
  "¤": "x₂",
  "†": UNREADABLE_SYMBOL,
  "‡": "f(x)",
  "°": "°",
  "¨": "θ",
  $: "⁴",
  "˙": "φ",
  "–": "−",
  "!": "¹",
  "¡": "₁",
  ƒ: "f(x)",
  "⁄": "x₁",
  ß: "₆",
  "`": "∞",
  "‹": "x₃",
  "›": "y₁",
  "-": "−",
  "∞": "₅",
  "∫": "β",
  "¯": "≤",
  "≠": "≠",
  "#": "³",
  œ: "√",
  "˛": "x³",
  ª: "′",
  "¶": "₇",
  "∂": "δ",
  "%": "⁵",
  "·": "″",
  π: "π",
  "±": "∇",
  "∏": "ρ",
  "?": "/",
  "„": UNREADABLE_SYMBOL,
  "”": "(",
  "’": ")",
  "'": "⁹",
  "√": "v",
  "®": UNREADABLE_SYMBOL,
  "£": "₃",
  "∑": "ε",
  "˜": "₉",
  "™": "₂",
  _: "−",
  ÿ: "ψ",
  "¥": "y²",
  μ: "μ",
  Δ: "Δ",
};

/** As setas da `UniversalChemicalPi` (as de "se e somente se" e de implicação). */
const ARROW_GLYPHS: Readonly<Record<string, string>> = { "&": "⇐", l: "→", "?": "⇒" };

/**
 * A `BeaconDingbatsTypeOne`: não é só ícone. O livro a usa para o sinal de raiz (`s`, `p`), para o **g** itálico de
 * "g(x)" (`t`: o "36. t(x)" do `pdftotext` é g(x)) e para o sinal de integral (`x`, `y`); o ponto e vírgula é o
 * ícone da calculadora gráfica e a barra "|" o do sistema de computação algébrica (ícones de margem, sem texto).
 */
const BEACON_GLYPHS: Readonly<Record<string, string>> = { s: "√", p: "√", t: "g", x: "∫", y: "∫", ";": "", "|": "" };

/** O que a `Symbol` entrega e o pdflatex não escreve: as peças dos delimitadores altos. */
const SYMBOL_PIECES = /[⌠-⏿-]/u;

/** A `MathematicalPiLTStd` (OpenType, só em algumas páginas do vol. 2) traz Unicode de verdade e fica como vem. */
const NAMED_FONT = /^(?:MathematicalPi(?!LTStd)|Universal-GreekwithMathPi|MathPiOneBold)/;
const GREEK_FONT = /^(?:Grk2?k?|Greek-Italic|LTSGreek-(?:Italic|Bold)|UniversalMathGrk-Obl)$/;
const SYMBOL_FONT = /^Symbol(?:Std|MT)?$/;

const WHITESPACE = /\s/u;

/** O texto de um trecho de fonte de símbolos, ou `null` se a fonte não é uma delas. */
export function decodeStewartFont(fontName: string, text: string): { readonly text: string; readonly unknown: readonly string[] } | null {
  const family = fontName.replace(SUBSET_PREFIX, "");
  const unknown: string[] = [];
  const miss = (what: string): string => {
    unknown.push(`${family}:${what}`);
    return UNREADABLE_SYMBOL;
  };
  const map = (table: Readonly<Record<string, string>>, keyOf: (char: string) => string | null = (char) => char): { text: string; unknown: string[] } => {
    let out = "";
    for (const char of text.normalize("NFC")) {
      if (WHITESPACE.test(char)) {
        out += char;
        continue;
      }
      const key = keyOf(char);
      const symbol = key === null ? undefined : table[key];
      out += symbol ?? miss(key ?? `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);
    }
    return { text: out, unknown };
  };

  if (NAMED_FONT.test(family)) return map(STEWART_NAMES, glyphNameOf);
  if (GREEK_FONT.test(family)) return map(GREEK_LETTERS);
  if (family === "MATH") return map(MATH_GLYPHS);
  if (family === "Rads") return map({ v: "√" });
  if (/^UniversalChemicalPi/.test(family)) return map(ARROW_GLYPHS);
  if (/^BeaconDingbats/.test(family)) return map(BEACON_GLYPHS);
  if (family.startsWith("TECHMath")) {
    let out = "";
    for (const char of text.normalize("NFC")) {
      const symbol = TECH_GLYPHS[char];
      if (symbol !== undefined) out += symbol;
      else if (WHITESPACE.test(char) || /[A-Za-z0-9=+(),.:/<>*-]/.test(char)) out += char;
      else out += miss(`U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);
    }
    return { text: out, unknown };
  }
  if (SYMBOL_FONT.test(family)) {
    // O Unicode da `Symbol` do livro vem certo (∞ Δ √ ° ∑ ∂ ∇ ∅); só as peças dos delimitadores altos não.
    let out = "";
    for (const char of text.normalize("NFC")) out += SYMBOL_PIECES.test(char) ? miss(`U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}`) : char;
    return { text: out, unknown };
  }
  // As fontes de texto: o "f" de função em Times com gancho (ƒ) e a caixa de seleção do exercício de múltipla escolha.
  if (/[ƒ☐™]/u.test(text)) {
    const fixed = text.normalize("NFC").replace(/ƒ/g, "f").replace(/☐/g, UNREADABLE_SYMBOL).replace(/™/g, "TM");
    return { text: fixed, unknown };
  }
  return null;
}

/** O gancho `decodeSpanText` do perfil do Stewart. */
export const decodeStewartText: SpanTextDecoder = (fontName, text) => decodeStewartFont(fontName, text)?.text ?? null;

/** Todo caractere que o decodificador pode escrever: o teste confere cada um contra o que o `pdflatex` aceita. */
export const STEWART_SYMBOLS: ReadonlySet<string> = new Set(
  [STEWART_NAMES, GREEK_LETTERS, MATH_GLYPHS, TECH_GLYPHS, ARROW_GLYPHS, BEACON_GLYPHS].flatMap((table) => Object.values(table).flatMap((value) => [...value])),
);
