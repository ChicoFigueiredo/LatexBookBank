import { glyphNameOf } from "../page";
import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "../symbol-fonts";

/**
 * O decodificador das fontes de matemática do *Introduction to Econometrics* (Stock e Watson, 4ª ed., Pearson, 2018), PDF
 * digital (InDesign; texto em TimesTen e MundoSans).
 *
 * As fontes `PearsonMATHPRO<nn>` entregam o código do glifo, e o código quase nunca é o caractere: o parêntese é "1" e "2", o
 * "≤" é "…", o μ é "m". O que cada código vale foi medido nas páginas de texto do livro (frequência por fonte e código, com a
 * vizinhança de cada um, em `/home/chico/lbb-ensaios/sw/`), e **só o que ficou sem dúvida entra aqui**. O resto vira o
 * marcador de ilegível (U+F8FF): o item ganha `needsMath` e a visão lê só ele. Desconhecido nunca vira caractere comum.
 *
 * | fonte               | o que é                                  | tabela                                              |
 * | ------------------- | ---------------------------------------- | --------------------------------------------------- |
 * | `PearsonMATHPRO01`  | letra grega em itálico (código latino)   | b β, d δ, g γ, l λ, m μ, r ρ, s σ, x χ; k e outras latinas valem |
 * | `PearsonMATHPRO02`  | operadores                               | + − * ×, … ≤, Ú ≥, 6 <, 7 >, S →, ¡ →              |
 * | `PearsonMATHPRO08`  | o igual                                  | = =                                                 |
 * | `PearsonMATHPRO18`  | delimitadores                            | 1 (, 2 ), 3 [, 4 ], 5 {, 6 }, > /                    |
 * | `PearsonMATHPRO13`  | reticências                              | c ⋯, g ⋯                                            |
 * | `PearsonMATHPRO11`  | travessão e hífen dentro da palavra      | 9 –, @ -                                            |
 * | `MathematicalPiLTStd` | Unicode de verdade + glifos nomeados   | ∆ Φ ∞ ∼ ≅ ≃ valem; o glifo H20841 é a barra "\|"     |
 * | `MathematicalPiLTStd-1/-4` | símbolos de célula de tabela      | # ≤, 5 =                                            |
 *
 * O chapéu estreito (`PearsonMATHPRO03`, um "n" depois da letra) vira o acento combinante U+0302, que o `renderEstat` põe sobre a letra
 * (`\\hat{Y}`). Fica de fora, de propósito: o chapéu largo ("N"), o somatório e o conjunto
 * (`PearsonMATHPRO07`), os delimitadores altos (`PearsonMATHPRO17`, `MathematicalPiLTStd` em código de controle) e tudo
 * que a medida não esclareceu.
 */

const SUBSET_PREFIX = /^[A-Z]{6}\+/;

const GREEK_ITALIC: Readonly<Record<string, string>> = {
  b: "β",
  d: "δ",
  g: "γ",
  l: "λ",
  m: "μ",
  r: "ρ",
  s: "σ",
  x: "χ",
};
const OPERATORS: Readonly<Record<string, string>> = {
  "+": "+",
  "-": "−",
  "*": "×",
  "…": "≤",
  Ú: "≥",
  "6": "<",
  "7": ">",
  S: "→",
  "¡": "→",
};
const DELIMITERS: Readonly<Record<string, string>> = {
  "1": "(",
  "2": ")",
  "3": "[",
  "4": "]",
  "5": "{",
  "6": "}",
  ">": "/",
};
const DOTS: Readonly<Record<string, string>> = { c: "⋯", g: "⋯" };
const DASHES: Readonly<Record<string, string>> = { "9": "–", "@": "-" };
const TABLE_SYMBOLS: Readonly<Record<string, string>> = { "#": "≤", "5": "=", ",": ",", ".": "." };
/** Os glifos nomeados que a `MathematicalPiLTStd` usa e foram conferidos no contexto. */
const NAMED: Readonly<Record<string, string>> = { H20841: "|" };

function map(text: string, table: Readonly<Record<string, string>>): string {
  let out = "";
  for (const char of text) out += /\s/u.test(char) ? char : (table[char] ?? UNREADABLE_SYMBOL);
  return out;
}

/**
 * Os códigos de controle da MathematicalPiLTStd que o pdf.js entrega e que dá para esclarecer pelo texto da página (pdftotext) e pela
 * imagem: o til de μ̃ (\x1f), a barra de |Z| (\x1a), o menos de z = (x − μ)/σ (\x1b), o "=" (\x1c, \x1e) e o "≠" de H1: E(Y) ≠ μ (\x1d).
 * O \x19 (o s² do erro-padrão) segue ilegível.
 */
const CONTROL_CODES: Readonly<Record<string, string>> = {
  "\x1a": "|",
  "\x1b": "-",
  "\x1c": "=",
  "\x1d": "\u2260",
  "\x1e": "=",
  "\x1f": "\u0303",
};

export const decodeStockWatsonText: SpanTextDecoder = (fontName, text) => {
  const family = fontName.replace(SUBSET_PREFIX, "");
  switch (family) {
    case "PearsonMATHPRO01": {
      // A letra latina em itálico (b, k, B…) vale ela mesma; a grega vem no código da latina de mesmo som.
      let out = "";
      for (const char of text)
        out += /\s/u.test(char)
          ? char
          : (GREEK_ITALIC[char] ??
            (/[A-Za-z]/.test(char) && !/[bdglmrsx]/.test(char) ? char : UNREADABLE_SYMBOL));
      return out;
    }
    case "PearsonMATHPRO02":
      return map(text, OPERATORS);
    case "PearsonMATHPRO08":
      return map(text, { "=": "=" });
    case "PearsonMATHPRO18":
      return map(text, DELIMITERS);
    case "PearsonMATHPRO13":
      return map(text, DOTS);
    case "PearsonMATHPRO11":
      return map(text, DASHES);
    case "PearsonMATHPRO03":
      // O chapéu estreito (β̂, Ŷ): um "n" depois da letra. O "N" é o chapéu largo sobre um nome inteiro (TestScore): fica ilegível.
      return map(text, { n: "\u0302" });
    case "MathematicalPiLTStd": {
      let out = "";
      for (const char of text) {
        const name = glyphNameOf(char);
        if (name !== null) out += NAMED[name] ?? UNREADABLE_SYMBOL;
        else if (char in CONTROL_CODES) out += CONTROL_CODES[char];
        else if (/[\u0000-\u001f]/.test(char)) out += UNREADABLE_SYMBOL;
        else out += char;
      }
      return out;
    }
    case "MathematicalPiLTStd-1":
    case "MathematicalPiLTStd-4":
      return map(text, TABLE_SYMBOLS);
    default:
      // As outras PearsonMATHPRO (03, 07, 09, 15, 16, 17, 20…) não foram esclarecidas: tudo ilegível.
      return /^PearsonMATHPRO\d+$/.test(family) ? map(text, {}) : null;
  }
};
