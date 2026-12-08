import { glyphNameOf } from "./page";
import { decodeStewartFont } from "./stewart-symbols";
import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "./symbol-fonts";

/**
 * Os decodificadores das fontes de matemática dos dois livros de Estatística (Larson e Farber; Devore).
 *
 * São dois PDFs digitais com a mesma doença dos outros livros da casa: a fonte de símbolos entrega o
 * código do glifo, e o código nem sempre é o caractere. O que cada decodificador sabe está medido (a lista
 * de (fonte, código) das páginas de texto de cada livro, `scripts/zz-fonts.ts`), e o que não sabe vira o
 * marcador de ilegível (U+F8FF), o item ganha `needsMath` e a visão lê só ele — desconhecido nunca vira
 * um caractere comum.
 *
 * ## Larson (Pearson, 2016)
 *
 * - `PearsonMATHPRO01/15/18` e `WWDOC01` são as letras gregas e latinas em itálico de matemática: as
 *   gregas vêm com o código da letra latina de mesmo som (`m` é μ, `s` é σ, `a` é α, `b` é β) e as latinas
 *   (x, S, A, M, r…) com o próprio código. `PearsonMATHPRO20/03/14/16` são as latinas em itálico (A, B, C, H, n, N)
 *   e o acento (`^` do p̂, `ˆ`), que a camada não põe sobre a letra: acento é desconhecido.
 * - `PearsonMATHPRO02` e `WWDOC08` são os operadores: `=`, `+` e `-` valem; os demais (`#`, `6`, `7`, `Z`, `Ú`) ficam
 *   sem tabela até alguém olhar o glifo.
 * - `WWDOC14` é a fonte da conta em destaque (parênteses, raiz): só as letras gregas e o zero valem.
 * - `EuclidSymbol`, `SymbolStd`, `Symbol` e `MathematicalPiLTStd` trazem Unicode de verdade.
 *
 * ## Devore (Cengage, 2010)
 *
 * A `MathematicalPi-*` e as `MathPi*` do QuarkXPress usam o nome de glifo `H<n>` como o Distiller do
 * Stewart (`withGlyphNames` o põe no plano 15), e a tabela de `stewart-symbols.ts` vale. O que ela não
 * conhece fica ilegível.
 */

const LARSON_ITALIC_FAMILIES = /^(?:PearsonMATHPRO(?:01|03|14|15|16|18|20)|WWDOC01)$/;
const LARSON_OPERATORS = /^(?:PearsonMATHPRO02|PearsonMATHPRO08|WWDOC08)$/;
const LARSON_GREEK: Readonly<Record<string, string>> = { a: "α", b: "β", m: "μ", s: "σ" };
const LARSON_OPERATOR_GLYPHS: Readonly<Record<string, string>> = { "=": "=", "+": "+", "-": "−", "*": "*" };
const UNICODE_FONTS = /^(?:EuclidSymbol(?:-Bold)?|SymbolStd|Symbol|MathematicalPiLTStd(?:-\d)?)$/;
const SUBSET_PREFIX = /^[A-Z]{6}\+/;

/** As letras gregas que a Pearson põe no código da latina, nas fontes de itálico de matemática. */
function larsonItalic(text: string, greek: boolean): string {
  let out = "";
  for (const char of text) {
    if (/\s/u.test(char)) out += char;
    else if (char === "^" || char === "ˆ" || char === "˜") out += UNREADABLE_SYMBOL;
    else if (greek && LARSON_GREEK[char] !== undefined) out += LARSON_GREEK[char];
    else if (/[A-Za-z0-9.,()]/.test(char)) out += char;
    else out += UNREADABLE_SYMBOL;
  }
  return out;
}

export const decodeLarsonEstatText: SpanTextDecoder = (fontName, text) => {
  const family = fontName.replace(SUBSET_PREFIX, "");
  if (LARSON_ITALIC_FAMILIES.test(family)) return larsonItalic(text, /^(?:PearsonMATHPRO(?:01|15|18)|WWDOC01)$/.test(family));
  if (LARSON_OPERATORS.test(family)) {
    let out = "";
    for (const char of text) out += /\s/u.test(char) ? char : (LARSON_OPERATOR_GLYPHS[char] ?? UNREADABLE_SYMBOL);
    return out;
  }
  if (family === "WWDOC14") {
    let out = "";
    for (const char of text) out += /\s/u.test(char) ? char : (LARSON_GREEK[char] ?? (char === "0" ? "0" : UNREADABLE_SYMBOL));
    return out;
  }
  if (UNICODE_FONTS.test(family)) {
    // O que a Symbol entrega em Unicode vale; as peças dos delimitadores altos não.
    return [...text].map((char) => (/[⌠-⏿]/u.test(char) ? UNREADABLE_SYMBOL : char)).join("");
  }
  return null;
};

const DEVORE_GLYPH_FAMILIES = /^(?:MathematicalPi-(?:One|Two|Three|Four|Five|Six)|MathPi(?:One|Two|Three|Four|Five|Six)(?:Bold|Italic|BoldItalic)?)$/;

/**
 * Os glifos que o Devore usa e a tabela do Stewart não tem. Os gregos seguem a numeração do Unicode (H9251 é α, H9262 é
 * μ: H9263 é ν, H9273 é χ, H9003 é Γ, H9021 é Φ — o "Φ(1,25)" da tabela normal) e foram conferidos no contexto; o H11350 é o
 * "≥" ("como ≥15"), vizinho do "≤" (H11349), e o H33526, depois do "x", é a barra da média (x̄); a H20913, da fonte em negrito, é a mesma barra posta ANTES da letra.
 */
const DEVORE_EXTRA: Readonly<Record<string, string>> = { H9263: "ν", H9273: "χ", H9003: "Γ", H9021: "Φ", H11350: "≥", H33526: "\u0304", H20913: "\u0305", H20885: "Δ", H33702: "√" };

export const decodeDevoreText: SpanTextDecoder = (fontName, text) => {
  const family = fontName.replace(SUBSET_PREFIX, "");
  if (DEVORE_GLYPH_FAMILIES.test(family)) {
    // A tabela do Stewart é por nome de glifo e vale em qualquer fonte da família.
    let out = "";
    for (const char of text) {
      const name = glyphNameOf(char);
      const extra = name === null ? undefined : DEVORE_EXTRA[name];
      if (extra !== undefined) {
        out += extra;
        continue;
      }
      const decoded = decodeStewartFont("MathematicalPi-One", char);
      out += decoded === null ? char : decoded.text;
    }
    return out;
  }
  if (family === "Symbol") {
    return [...text.normalize("NFC")].map((char) => (/[⌠-⏿]/u.test(char) || /[-]/u.test(char) ? UNREADABLE_SYMBOL : char)).join("");
  }
  return null;
};

/** Fonte que desenha matemática (e não prosa): o item que a usa e não foi decodificado inteiro vai à visão. */
export const isEstatMathFont = (fontName: string): boolean =>
  /^(?:[A-Z]{6}\+)?(?:PearsonMATHPRO|WWDOC|EuclidSymbol|SymbolStd|Symbol$|MathematicalPi|MathPi)/.test(fontName);
