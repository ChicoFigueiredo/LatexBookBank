import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "../symbol-fonts";
import { decodeAnpecText, symbolOfGlyph } from "./estatistica-anpec-symbols";

/**
 * As fontes do PDF de *Questões ANPEC: MacroEconomia* (2ª ed., 2012, Elsevier) que a camada de texto entrega **sem Unicode**: o pdf.js
 * devolve o número do glifo no lugar do caractere, e o texto sai "legível" e errado (`2IDWRGDRIHUWD` por "O fator da oferta").
 * A família de cada fonte decide a conta, e o que não se conhece vira o marcador ilegível, para a visão ler o item.
 *
 * - **Marcadores dos itens** (`ArialUnicodeMS`): o ⓪ a ④ saem como U+0FFA, U+0F70 a U+0F73 (tibetano!), com o ⓪ também como U+0FD4 na prova de 2002, e voltam a "(0) " a "(4) ".
 * - **TrueType em ordem do Mac** (Times New Roman e Swiss721 com subconjunto, Identity-H): glifo 3 a 97 é o ASCII 32 a 126 (o
 *   glifo é o código menos 29; o 3 é o espaço) e 98 em diante segue o Mac Roman de 0x80 (ú é o 126, ç o 111, • o 135, ≠ o 143, ∞ o 146, π o 155).
 * - **Minion e Myriad Identity-H** (listas com marcador, `t` é o "•"): o glifo é o código menos 31 até o ASCII 126, e ã, ç, é são
 *   os glifos 205, 206 e 207; o resto é desconhecido.
 * - **SymbolMT sem Unicode** (`HDPNBP`, `HEDCCL`): o número do glifo segue a ordem da Symbol da Adobe (`symbolOfGlyph`).
 */
const ITEM_MARKS: Readonly<Record<string, string>> = { "࿺": "(0) ", "࿔": "(0) ", "཰": "(1) ", "ཱ": "(2) ", "ི": "(3) ", "ཱི": "(4) " };

/** O Mac Roman de 0x80 a 0xFF (Ä, ç, ú, •, ≠, π, ∞…): o glifo 98 é o 0x80. */
const MAC_ROMAN_HIGH = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
const MAC_FIRST_HIGH = 98;

/** TrueType com os glifos em ordem do Mac: o subconjunto do livro que chega como número de glifo. */
const MAC_GLYPH_FONT = /^(?:HEAGFM\+TimesNewRomanPSMT|HEBDIO\+TimesNewRomanPS-ItalicMT|HDPPMA\+Swiss721BT-RomanCondensed|HDPPHP\+Swiss721BT-BoldCondensed|HECEIC\+Swiss721BT-BoldCondensedItalic)$/;
/** Type 1C (Minion, Myriad) com o glifo no lugar do caractere. */
const MINION_GLYPH_FONT = /^(?:HDPNLG\+MinionPro-Regular|HDPPJA\+MinionPro-It|HEAFMP\+MinionPro-Bold|HEBNEP\+MyriadPro-Regular|HECBJE\+MyriadPro-BoldIt)$/;
const SYMBOL_GLYPH_FONT = /^(?:HDPNBP|HEDCCL)\+SymbolMT$/;
const ARIAL_ITEM_FONT = /^[A-Z]{6}\+ArialUnicodeMS/;

const MINION_ACCENTS: Readonly<Record<number, string>> = { 205: "ã", 206: "ç", 207: "é" };

/** O caractere que o glifo `code` desenha numa TrueType em ordem do Mac, ou o marcador ilegível. */
export function macGlyphChar(code: number): string {
  if (code === 3) return " ";
  if (code > 3 && code <= 97) return String.fromCharCode(code + 29);
  if (code >= MAC_FIRST_HIGH && code < MAC_FIRST_HIGH + MAC_ROMAN_HIGH.length) return MAC_ROMAN_HIGH[code - MAC_FIRST_HIGH]!;
  return UNREADABLE_SYMBOL;
}

/** O caractere que o glifo `code` desenha numa Minion/Myriad Identity-H do livro, ou o marcador ilegível. */
export function minionGlyphChar(code: number): string {
  if (code === 1) return " ";
  if (code > 1 && code <= 95) return String.fromCharCode(code + 31);
  // O "t" sozinho é o glifo do marcador da lista ("•"), que a camada escreve com o código 0x74.
  if (code === 0x74) return "•";
  return MINION_ACCENTS[code] ?? UNREADABLE_SYMBOL;
}

export const decodeMacroText: SpanTextDecoder = (fontName, text) => {
  const map = (convert: (code: number) => string): string => {
    let out = "";
    for (const char of text) out += convert(char.codePointAt(0)!);
    return out;
  };
  if (ARIAL_ITEM_FONT.test(fontName)) {
    let out = "";
    for (const char of text) out += /\s/u.test(char) ? char : char === "\u0003" ? " " : (ITEM_MARKS[char] ?? UNREADABLE_SYMBOL);
    return out;
  }
  if (MAC_GLYPH_FONT.test(fontName)) return map(macGlyphChar);
  if (MINION_GLYPH_FONT.test(fontName)) return map(minionGlyphChar);
  if (SYMBOL_GLYPH_FONT.test(fontName)) return map((code) => (/\s/u.test(String.fromCodePoint(code)) ? String.fromCodePoint(code) : (symbolOfGlyph(code) ?? UNREADABLE_SYMBOL)));
  return decodeAnpecText(fontName, text);
};
