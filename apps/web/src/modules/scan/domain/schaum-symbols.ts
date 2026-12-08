import { decodeStewartFont } from "./stewart-symbols";
import { glyphNameOf } from "./page";
import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "./symbol-fonts";

/**
 * O decodificador das fontes de símbolos dos dois *Schaum's Outline* (Lipschutz, *Probability*, e Spiegel, Schiller e
 * Srinivasan, *Probability and Statistics*): a mesma `MathematicalPi-*` do Stewart (glifos nomeados `H<n>`, que o
 * `stewart-symbols.ts` já traduz) mais os glifos que estes dois livros usam e o Stewart não.
 *
 * Os nomes abaixo foram **vistos um a um** numa prancha de recortes do PDF (o que o nome diz e o glifo desenha nem sempre
 * combinam), e a conferência está no `schaum-symbols.test.ts`. Símbolo sem tabela continua saindo como o marcador de
 * ilegível (U+F8FF): o trecho vai à visão, e a visão lê só ele.
 *
 * As fontes de matemática do Spiegel que não são `MathematicalPi` (`WWPI01` a `WWPI15`, `PBB`, `Rads`, `Mtx`, `Grk`) usam
 * o ASCII como código de glifo, e a tabela delas está em `SPIEGEL_FONTS`.
 */

const SCHAUM_NAMES: Readonly<Record<string, string>> = {
  H20661: "⊆",
  H20662: "⊇",
  HS20661: "⊈",
  HS20662: "⊉",
  H11711: "∖",
  H20003: "⊕",
  H11350: "≥",
  H11541: "′",
  H20900: "[",
  H20901: "]",
  H20902: "{",
  H20903: "}",
  H20885: "∫",
  H20889: "∏",
  H20906: "√",
  H20920: "(",
  H20921: ")",
  H9021: "Φ",
  H9273: "χ",
};

/** O que o PDF do Spiegel entrega nas fontes `Grk`, `Rads` e companhia (completado no `SPIEGEL_FONTS`). */
export const SPIEGEL_FONTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

const NAMED = /^MathematicalPi(?!LTStd)/;
const SUBSET_PREFIX = /^[A-Z]{6}\+/;

export const decodeSchaumText: SpanTextDecoder = (fontName, text) => {
  const family = fontName.replace(SUBSET_PREFIX, "");
  const table = SPIEGEL_FONTS[family.replace(/-(?:Italic|Bold)$/, "")];
  if (table !== undefined) {
    let out = "";
    for (const char of text.normalize("NFC")) out += /\s/u.test(char) ? char : (table[char] ?? UNREADABLE_SYMBOL);
    return out;
  }
  if (NAMED.test(family)) {
    let out = "";
    for (const char of text.normalize("NFC")) {
      const name = glyphNameOf(char);
      const known = name === null ? undefined : SCHAUM_NAMES[name];
      if (known !== undefined) out += known;
      else out += decodeStewartFont(fontName, char)?.text ?? char;
    }
    return out;
  }
  return decodeStewartFont(fontName, text)?.text ?? null;
};

/** Todo caractere que o decodificador pode escrever (para o teste conferir contra o que o `pdflatex` aceita). */
export const SCHAUM_SYMBOLS: ReadonlySet<string> = new Set(
  [SCHAUM_NAMES, ...Object.values(SPIEGEL_FONTS)].flatMap((table) => Object.values(table).flatMap((value) => [...value])),
);
