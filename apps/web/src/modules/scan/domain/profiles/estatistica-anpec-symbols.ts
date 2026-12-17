import { decodeSymbolFontText, UNREADABLE_SYMBOL, type SpanTextDecoder } from "../symbol-fonts";

/**
 * A fonte SymbolMT que o PDF das *Questões ANPEC* embute **sem tabela Unicode** (`pdffonts`: "CID TrueType, Identity-H, uni
 * não"): o pdf.js entrega, em vez do caractere, o **número do glifo** — o "+" vem como U+000E, o "−" como U+0010, o
 * somatório como U+00A6.
 *
 * O número do glifo segue a ordem da fonte Symbol da Adobe: até o glifo 0x61, o código Symbol é o glifo mais 29 (0x20
 * espaço = glifo 3, 0x2B "+" = glifo 14, 0x62 "β" = glifo 69); a partir do 0x62 o código sobe para 0xA1, e então é o
 * glifo mais 63 (0xA6 "ƒ" = glifo 103, 0xE5 "Σ" = glifo 166). Os dois patamares foram conferidos contra a frequência do
 * livro: o glifo 166 é o somatório, os 170/172/186/188 são os colchetes grandes e o 136 é a interseção.
 *
 * As outras versões da SymbolMT (a de Unicode, "JFBEAC+SymbolMT", e a que traz ASCII puro) passam como estão.
 */
const GLYPH_INDEXED = /^JFCCNL\+SymbolMT/;

/** O código da fonte Symbol da Adobe (0x20 a 0xFE) para o Unicode. */
const SYMBOL: Readonly<Record<number, string>> = (() => {
  const low =
    " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼";
  const high: Readonly<Record<number, string>> = {
    0xa1: "ϒ", 0xa2: "′", 0xa3: "≤", 0xa4: "⁄", 0xa5: "∞", 0xa6: "ƒ", 0xa7: "♣", 0xa8: "♦", 0xa9: "♥", 0xaa: "♠",
    0xab: "↔", 0xac: "←", 0xad: "↑", 0xae: "→", 0xaf: "↓", 0xb0: "°", 0xb1: "±", 0xb2: "″", 0xb3: "≥", 0xb4: "×",
    0xb5: "∝", 0xb6: "∂", 0xb7: "•", 0xb8: "÷", 0xb9: "≠", 0xba: "≡", 0xbb: "≈", 0xbc: "…", 0xbd: "⏐", 0xbe: "⎯",
    0xbf: "↵", 0xc0: "ℵ", 0xc1: "ℑ", 0xc2: "ℜ", 0xc3: "℘", 0xc4: "⊗", 0xc5: "⊕", 0xc6: "∅", 0xc7: "∩", 0xc8: "∪",
    0xc9: "⊃", 0xca: "⊇", 0xcb: "⊄", 0xcc: "⊂", 0xcd: "⊆", 0xce: "∈", 0xcf: "∉", 0xd0: "∠", 0xd1: "∇", 0xd5: "∏",
    0xd6: "√", 0xd7: "⋅", 0xd8: "¬", 0xd9: "∧", 0xda: "∨", 0xdb: "⇔", 0xdc: "⇐", 0xdd: "⇑", 0xde: "⇒", 0xdf: "⇓",
    0xe0: "◊", 0xe1: "〈", 0xe5: "∑", 0xe6: "⎛", 0xe7: "⎜", 0xe8: "⎝", 0xe9: "⎡", 0xea: "⎢", 0xeb: "⎣", 0xec: "⎧",
    0xed: "⎨", 0xee: "⎩", 0xef: "⎪", 0xf1: "〉", 0xf2: "∫", 0xf3: "⌠", 0xf4: "⎮", 0xf5: "⌡", 0xf6: "⎞", 0xf7: "⎟",
    0xf8: "⎠", 0xf9: "⎤", 0xfa: "⎥", 0xfb: "⎦", 0xfc: "⎫", 0xfd: "⎬", 0xfe: "⎭",
  };
  const table: Record<number, string> = { ...high };
  [...low].forEach((char, index) => {
    table[0x20 + index] = char;
  });
  return table;
})();

const CIRCLED: Readonly<Record<string, string>> = { "Ⓞ": "(0)", "⓪": "(0)", "①": "(1)", "②": "(2)", "③": "(3)", "④": "(4)" };

/** O símbolo que o glifo `gid` da SymbolMT sem Unicode desenha, ou `null`. */
export function symbolOfGlyph(gid: number): string | null {
  const code = gid <= 0x61 ? gid + 29 : gid + 63;
  return SYMBOL[code] ?? null;
}

/** As fontes de símbolos de sempre, a SymbolMT por número de glifo e os números circulados dos itens "(0)" a "(4)". */
export const decodeAnpecText: SpanTextDecoder = (fontName, text) => {
  let base: string | null;
  if (GLYPH_INDEXED.test(fontName)) {
    let out = "";
    for (const char of text.normalize("NFC")) {
      const code = char.codePointAt(0)!;
      out += /\s/.test(char) ? char : (symbolOfGlyph(code) ?? UNREADABLE_SYMBOL);
    }
    base = out;
  } else {
    base = decodeSymbolFontText(fontName, text);
  }
  const source = base ?? text;
  let out = "";
  let changed = base !== null;
  for (const char of source) {
    const mark = CIRCLED[char];
    if (mark !== undefined) {
      out += `${mark} `;
      changed = true;
    } else if (char === "ƒ") {
      // O "f" itálico de função, que a fonte do livro de Matemática põe no florim (U+0192): o `pdflatex` não o conhece (viraria `\fbox{?}`).
      out += "f";
      changed = true;
    } else out += char;
  }
  return changed ? out : null;
};
