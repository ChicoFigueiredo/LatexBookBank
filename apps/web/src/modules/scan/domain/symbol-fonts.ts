/**
 * O decodificador das fontes de símbolos do *Fundamentos de Matemática Elementar* (Saraiva, 2013).
 *
 * O PDF do "Complemento para o Professor" tem camada de texto, mas os símbolos saem trocados, e
 * trocados por caracteres **válidos**: "=" vira "5", "−" vira "2", "+" vira "1", e "n(A∪B) = n(A) +
 * n(B) − n(A∩B)" sai "n(AB) 5 n(A) 1 n(B) 2 n(AB)". Corrupção silenciosa — o texto parece
 * legível, e o 5 entra na resolução como se fosse um número.
 *
 * ## De onde vem
 *
 * O livro foi diagramado com a família **MathematicalPi** (Adobe, números One a Six) e a `Symbol`.
 * Todas as MathematicalPi são Type 1 com codificação **própria**: o código `0x35` é o glifo
 * `H11005` — o "=" —, e não o dígito 5. O PDF traz um `ToUnicode` que devolve o próprio código
 * (`<35> → U+0035`, ou `U+E035` quando o glifo não tem Unicode), então o que o pdf.js entrega é o
 * código do glifo disfarçado de caractere. Quem sabe o que o glifo desenha é a **tabela de
 * codificação da fonte**, que está dentro do arquivo da fonte (`dup 53 /H11005 put`) e que nenhuma
 * camada de texto lê.
 *
 * A tabela abaixo foi extraída desses `dup N /nome put`, dos 11 volumes, e cada nome `Hnnnnn` foi
 * conferido olhando o glifo desenhado na página: a regra do livro é que o nome diz o que o glifo
 * é, e o que se vê no papel decide. Entre as 11 PDFs a mesma (fonte, código) sempre dá o mesmo
 * glifo — é isso que permite decidir só com o nome da fonte e o caractere extraído, sem abrir o
 * PDF de novo.
 *
 * ## O que é decidido
 *
 * - **Reconhecido** (`H11005` → "="): o símbolo certo, em Unicode que o `escapeLatexText` sabe
 *   escrever (`UNICODE_MATH`).
 * - **Desconhecido** (`H20898`, a ponta de um parêntese grande): vira U+F8FF, o mesmo marcador da
 *   área privada que `hasUnreadableSymbol` já reconhece. O item sai com `needsMath` e a visão
 *   cuida só dele. Desconhecido **nunca** vira um caractere comum: o erro desta fonte era
 *   exatamente esse.
 * - **Fonte nossa e não conhecida** (`MT-Extra`, `EuclidExtra`: peças de chave e de colchete,
 *   desenhadas com dígitos): tudo vira marcador. Dígito de fonte de símbolos não é dígito.
 *
 * A `Symbol` é outro caso: o Unicode que ela entrega costuma estar certo ("⇒", "√", "="), mas
 * algumas das letras gregas chegam como a letra latina do mesmo código ("α" sai "a", "ε" sai "e").
 * Na `Symbol` o ASCII-letra é sempre grego.
 *
 * Fora do conjunto acima a função devolve `null` — "esta fonte não é minha" — e o texto segue o
 * caminho de sempre. O perfil que não liga o gancho não vê diferença nenhuma.
 */

/** O marcador de "símbolo que a camada de texto não leu": o mesmo de `toTextSpan` e do NUL. */
export const UNREADABLE_SYMBOL = "\uF8FF";

/**
 * Decide o texto de um trecho a partir da fonte. `null` é "não é fonte de símbolos": quem chama
 * segue o caminho de sempre. É o tipo do gancho `decodeSpanText` do perfil de captura.
 */
export type SpanTextDecoder = (fontName: string, text: string) => string | null;

/**
 * O símbolo que cada glifo `H…` da MathematicalPi desenha.
 *
 * Quem não está aqui é reconhecido como **desconhecido** — de propósito: a ponta de parêntese e
 * de chave (`H20898`…`H20921`), o arco sobre três letras (`H6114`) e os polígonos pequenos
 * (`H17034`, `H17040`) não têm um caractere que os represente, e a visão os lê melhor.
 */
export const GLYPH: Readonly<Record<string, string>> = {
  // Aritmética (MathematicalPi-One).
  H11001: "+",
  H11002: "−",
  H11003: "×",
  H11004: "÷",
  H11005: "=",
  H11006: "±",
  H11009: "∞",
  H11034: "°",
  H11080: "⋅",
  H11021: "<",
  H11022: ">",
  H11088: "≤",
  H11091: "≥",
  H33355: "≤",
  H33356: "≥",
  HS11005: "≠",
  H11014: "≠",
  HS33527: "≠",
  H5008: "−",
  H11408: "/",
  H11341: "∣",
  H11083: "∅",
  H11632: "∅",
  H7002: "∄",
  // Letras gregas.
  H9004: "Δ",
  H9251: "α",
  H9252: "β",
  H9253: "γ",
  H9254: "δ",
  H9258: "θ",
  H9261: "λ",
  H9262: "μ",
  H9266: "π",
  H9267: "ρ",
  H9268: "σ",
  H9272: "φ",
  H9275: "ω",
  H9278: "φ",
  // Relações (MathematicalPi-Three e Five).
  H11011: "∼",
  H33522: "∼",
  H11013: "≡",
  H11015: "≈",
  H11229: "≈",
  H11061: "≅",
  H11625: "∧",
  H11626: "∨",
  // Conjuntos (MathematicalPi-Four).
  H20666: "⊂",
  H20667: "⊃",
  H20668: "∪",
  H33371: "∪",
  H20669: "∩",
  H33370: "∩",
  H20678: "∈",
  HS20678: "∉",
  // Conjuntos numéricos, lógica e geometria (MathematicalPi-Six e Two).
  H11923: "ℂ",
  H11934: "ℕ",
  H11937: "ℚ",
  H11938: "ℝ",
  H11946: "ℤ",
  H11036: "⊥",
  H11568: "∘",
  H11030: "∴",
  H11018: ":",
  H17005: "△",
  H5129: "ℓ",
  H5133: "ℓ",
  // O P de fonte cursiva das partes de um conjunto, "𝒫(A)" (MathematicalPi-Two).
  H5116: "℘",
};

/**
 * A codificação própria de cada MathematicalPi: código do glifo → nome do glifo, como está no
 * arquivo da fonte (`dup <código> /<nome> put`).
 */
const PI_ENCODING: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  One: {
    39: "H7002", 44: "H11021", 46: "H11022", 47: "H11408", 48: "H11033", 49: "H11001", 50: "H11002",
    51: "H11003", 52: "H11004", 53: "H11005", 54: "H11006", 56: "H11034", 60: "H11088", 62: "H11091",
    63: "H11080", 68: "H9004", 91: "H11083", 93: "H5008", 96: "H11009", 97: "H9251", 98: "H9252",
    100: "H9254", 102: "H9278", 103: "H9253", 108: "H9261", 109: "H9262", 112: "H9266", 114: "H9267",
    115: "H9268", 117: "H9258", 118: "H9275", 119: "H9272", 124: "H11341", 178: "HV11021",
    222: "HS11005", 248: "H33355", 249: "H33356",
  },
  Two: { 44: "H5129", 51: "H5116", 60: "H5133" },
  Three: {
    41: "H20919", 42: "H20904", 43: "H20921", 44: "H11011", 46: "H11229", 49: "H20898", 50: "H20899",
    51: "H20900", 52: "H20901", 53: "H20902", 54: "H20903", 59: "H11013", 60: "H11015", 62: "H11061",
    95: "H20920", 96: "H11625", 102: "H20851", 103: "H20852", 117: "H20841", 126: "H11626",
  },
  Four: {
    44: "H20666", 46: "H20667", 60: "H20668", 62: "H20669", 91: "H20678", 92: "H11632",
    211: "HS20678", 247: "HS20666", 248: "H33371", 249: "H33370",
  },
  Five: { 63: "H11014", 67: "H6114", 124: "H33522", 177: "HS33527" },
  Six: {
    39: "H11036", 43: "H11568", 59: "H11018", 67: "H11923", 78: "H11934", 81: "H11937", 82: "H11938",
    90: "H11946", 91: "H11030", 104: "H17040", 110: "H17005", 115: "H17034", 117: "H11623",
  },
};

/**
 * O código de alguns glifos quando o PDF **não** tem `ToUnicode` para eles: o pdf.js cai na
 * codificação padrão e entrega "¯" (0xAF) e "˘" (0x2D8) em vez de 0xF8 e 0xF9 — o "∪" e o "∩"
 * alternativos da MathematicalPi-Four.
 */
const FALLBACK_CODE: Readonly<Record<string, number>> = { "¯": 0xf8, "˘": 0xf9 };

/**
 * Os glifos da `EuropeanPi` que a camada de texto entrega com o código da fonte e que se leram na
 * página: o triângulo pequeno entre duas letras ("A △ B", a diferença simétrica) é o `g` da
 * `EuropeanPi-Three`. Só entra o que se conferiu olhando o glifo desenhado.
 */
const EUROPEAN_GLYPHS: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  "EuropeanPi-Three": { 0x67: "△" },
};

const SUBSET_PREFIX = /^[A-Z]{6}\+/;
const PI_FAMILY = /^MathematicalPi-(One|Two|Three|Four|Five|Six)(?:-SC\d+)?$/;
/** Fontes de peças (chave, colchete, reticências) desenhadas com dígitos e letras. */
const PIECE_FONT = /^(?:MT-Extra|EuclidExtra|MathSimbol|MathSym|EuropeanPi(?:-\w+)?|Wingdings\d?)$/;
const SYMBOL_FONT = /^Symbol(?:Std|MT)?$/;
/**
 * A MathematicalPi**LTStd** (OpenType, só no vol. 5) é outra fonte, com Unicode de verdade: "=" é
 * "=", "∪" é "∪". O nome casa com `MathematicalPi`, e o caminho de sempre trataria o ASCII dela
 * como ilegível; aqui ela fica como vem — menos o "𝓵" (fora do plano básico, que o `pdflatex` não
 * lê) e o "▭", que não tem caractere.
 */
const PI_UNICODE_FONT = /^MathematicalPiLTStd$/;
/** A seta do limite ("lim x ➞ a") sai da ZapfDingbats; só o "→" o `pdflatex` conhece. */
const ZAPF_FONT = /^ZapfDingbats(?:ITC)?$/;
const ZAPF_ARROW = "➞";
const LTSTD_FIXES: Readonly<Record<string, string>> = { "𝓵": "ℓ" };

const WHITESPACE = /\s/u;
const PRIVATE_USE = /[\uE000-\uF8FF]/u;

/** As letras da `Symbol` (codificação padrão da Adobe): o ASCII-letra é sempre grego. */
const SYMBOL_LETTERS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    a: "α", b: "β", c: "χ", d: "δ", e: "ε", f: "φ", g: "γ", h: "η", i: "ι", j: "φ", k: "κ", l: "λ",
    m: "μ", n: "ν", p: "π", q: "θ", r: "ρ", s: "σ", t: "τ", u: "υ", v: "ϖ", w: "ω", x: "ξ",
    y: "ψ", z: "ζ", D: "Δ", F: "Φ", G: "Γ", L: "Λ", P: "Π", Q: "Θ", S: "Σ", W: "Ω", X: "Ξ",
    Y: "Ψ",
  }),
);
/**
 * As maiúsculas gregas que são **idênticas** a uma latina (Α Β Ε Ζ Η Ι Κ Μ Ν Ο Ρ Τ Χ) e o "o" (ο): não dá
 * para dizer, só pelo texto, se o livro quis a grega — e o `pdflatex` não conhece nenhuma delas.
 */
const SYMBOL_AMBIGUOUS = /[ABCEHIJKMNOPRTVZ]/;

/**
 * Todo caractere que o decodificador pode escrever além do que a fonte já entrega: o que os
 * testes conferem contra `UNICODE_MATH` — símbolo que o `escapeLatexText` não sabe escrever
 * derruba a compilação do documento inteiro.
 */
export const DECODED_SYMBOLS: ReadonlySet<string> = new Set([
  ...Object.values(GLYPH),
  ...Object.values(SYMBOL_LETTERS),
  ...Object.values(LTSTD_FIXES),
  "Δ",
  "→",
]);

/** O resultado de ler um trecho, com a contagem que a medição precisa. */
export interface SymbolDecoding {
  readonly text: string;
  /** Glifos trocados pelo símbolo que a tabela da fonte diz. */
  readonly decoded: number;
  /** Glifos que a fonte já entregava certos (a `Symbol`) e ficaram como vieram. */
  readonly kept: number;
  /** Glifos sem mapa, que viraram o marcador de ilegível — o item vai à visão. */
  readonly unknown: number;
  /** `Família:0xCÓDIGO` de cada glifo sem mapa, para a medição dizer o que falta mapear. */
  readonly unknownKeys: readonly string[];
}

const hex = (char: string): string => `0x${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}`;

/** O código do glifo que o `ToUnicode` do livro escondeu num caractere, ou `null` se não dá. */
function pdfCode(char: string): number | null {
  const point = char.codePointAt(0) ?? 0;
  if (point >= 0x20 && point <= 0x7e) return point;
  if (point >= 0xe000 && point <= 0xe0ff) return point - 0xe000;
  return FALLBACK_CODE[char] ?? null;
}

/**
 * Lê um trecho de fonte de símbolos e conta o que fez. `null` quando a fonte não é nenhuma das
 * que este módulo conhece.
 */
export function decodeSymbolFont(fontName: string, text: string): SymbolDecoding | null {
  const family = fontName.replace(SUBSET_PREFIX, "");
  const pi = PI_FAMILY.exec(family)?.[1];
  const isSymbol = SYMBOL_FONT.test(family);
  const isUnicodePi = PI_UNICODE_FONT.test(family);
  const isZapf = ZAPF_FONT.test(family);
  if (pi === undefined && !isSymbol && !isUnicodePi && !isZapf && !PIECE_FONT.test(family)) return null;

  let out = "";
  let decoded = 0;
  let kept = 0;
  let unknown = 0;
  const unknownKeys: string[] = [];
  const miss = (char: string) => {
    unknown++;
    unknownKeys.push(`${family}:${hex(char)}`);
    return UNREADABLE_SYMBOL;
  };

  for (const char of text.normalize("NFC")) {
    if (WHITESPACE.test(char)) {
      out += char;
    } else if (pi !== undefined) {
      const code = pdfCode(char);
      const name = code === null ? undefined : PI_ENCODING[pi]?.[code];
      const symbol = name === undefined ? undefined : GLYPH[name];
      if (symbol === undefined) {
        out += miss(char);
      } else {
        decoded++;
        out += symbol;
      }
    } else if (isZapf) {
      if (char === ZAPF_ARROW) {
        decoded++;
        out += "→";
      } else {
        out += miss(char);
      }
    } else if (isUnicodePi) {
      const fixed = LTSTD_FIXES[char];
      if (char === "▭") {
        out += miss(char);
      } else if (fixed !== undefined) {
        decoded++;
        out += fixed;
      } else {
        kept++;
        out += char;
      }
    } else if (isSymbol) {
      const greek = SYMBOL_LETTERS[char];
      if (PRIVATE_USE.test(char)) {
        // As peças de parêntese, chave e colchete grandes, e a barra do radical.
        out += miss(char);
      } else if (char === "∆") {
        // O INCREMENT (U+2206) é o Δ da matemática; só o Δ o `pdflatex` conhece.
        decoded++;
        out += "Δ";
      } else if (/[A-Za-z]/.test(char)) {
        if (greek === undefined || SYMBOL_AMBIGUOUS.test(char)) {
          out += miss(char);
        } else {
          decoded++;
          out += greek;
        }
      } else {
        kept++;
        out += char;
      }
    } else if (EUROPEAN_GLYPHS[family]?.[pdfCode(char) ?? -1] !== undefined) {
      decoded++;
      out += EUROPEAN_GLYPHS[family]![pdfCode(char)!]!;
    } else {
      out += miss(char);
    }
  }

  return { text: out, decoded, kept, unknown, unknownKeys };
}

/**
 * O gancho: o texto do trecho decodificado, ou `null` quando a fonte não é de símbolos.
 *
 * É o valor que um perfil põe em `decodeSpanText`:
 *
 * ```ts
 * export const resolutionProfile: CaptureProfile = {
 *   // …
 *   decodeSpanText: decodeSymbolFontText,
 * };
 * ```
 */
export const decodeSymbolFontText: SpanTextDecoder = (fontName, text) =>
  decodeSymbolFont(fontName, text)?.text ?? null;
