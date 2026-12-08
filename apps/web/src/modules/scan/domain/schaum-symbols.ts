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
  H9274: "ψ",
  H9003: "Γ",
  H9280: "ε",
  H9011: "Λ",
  H9016: "Π",
};

/**
 * O que o PDF do Spiegel entrega nas fontes `Rads` e `Grk`, com o ASCII como código de glifo (vistos numa prancha de
 * recortes). `Rads` é o sinal de raiz em quatro tamanhos (o traço de cima é um filete desenhado à parte); as letras gregas
 * que o `stewart-symbols.ts` já traduz (θ, σ, μ, α, β…) ficam por conta dele, e aqui só entram as que ele não tem.
 * Em `Rads` o que não está na tabela fica ilegível; em `Grk` cai no decodificador do Stewart.
 */
export const SPIEGEL_FONTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Rads: { "1": "√", "2": "√", A: "√", B: "√" },
  Grk: { x: "χ", n: "ν", j: "υ" },
  Grk2k: { B: "β" },
  // As fontes WWPI são conjuntos de símbolos com o ASCII como código (o `>` da WWPI14 é a barra de fração, o `<` da WWPI04
  // é a união), e cada código foi visto numa prancha de recortes. O que não está aqui fica ilegível e vai à visão.
  WWPI01: { "`": "∞", "~": "∝" },
  WWPI03: { "<": "≈", u: "|" },
  WWPI04: { "?": "⋅", ">": "∩", "<": "∪", "\\": "∅" },
  WWPI07: { a: "∑", g: "∑", "3": "∫" },
  WWPI09: { "'": "∂" },
  WWPI10: {},
  WWPI13: { c: ". . ." },
  WWPI14: { ">": "/", "^": "/", "!": "√", Q: "(", R: ")" },
  WWPI15: { B: "[", R: "]" },
  CoreTI: { v: "∑" },
  // Sem tabela: todo o texto destas fontes é peça de símbolo grande (parêntese de binomial, chave, barra de avaliação).
  WWPI02: {},
  WWPI05: {},
  WWPI08: {},
  WWPI12: {},
  PBB: {},
  Mtx: {},
  Optr: {},
  Optr2k: {},
  Fancy2k: {},
};
const STRICT_FONTS: ReadonlySet<string> = new Set(Object.keys(SPIEGEL_FONTS).filter((name) => name !== "Grk" && name !== "Grk2k"));

const NAMED = /^MathematicalPi(?!LTStd)/;
const SUBSET_PREFIX = /^[A-Z]{6}\+/;

export const decodeSchaumText: SpanTextDecoder = (fontName, text) => {
  const family = fontName.replace(SUBSET_PREFIX, "");
  const table = SPIEGEL_FONTS[family.replace(/-(?:Italic|Bold)$/, "")];
  if (table !== undefined) {
    const fallback = STRICT_FONTS.has(family.replace(/-(?:Italic|Bold)$/, "")) ? null : decodeStewartFont(fontName, text)?.text ?? null;
    let out = "";
    for (const char of text.normalize("NFC")) {
      if (/\s/u.test(char)) out += char;
      else if (table[char] !== undefined) out += table[char];
      else if (fallback !== null) out += decodeStewartFont(fontName, char)?.text ?? UNREADABLE_SYMBOL;
      else out += UNREADABLE_SYMBOL;
    }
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
