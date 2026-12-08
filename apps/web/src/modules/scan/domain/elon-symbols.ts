import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "./symbol-fonts";

/**
 * Os símbolos das fontes Computer Modern dos livros de Análise do Elon Lages Lima (Análise Real vols. 1 a 3 e
 * Curso de Análise vols. 1 e 2), PDFs de LaTeX (dvips + Ghostscript).
 *
 * A camada de texto já traz quase tudo em Unicode certo (∈ ⇒ ∩ ε λ ∑ ∫ √): o que sobra são as fontes de
 * símbolos que usam o código ASCII do glifo.
 *
 * - `MSBM` (AMS blackboard): "R" é ℝ, "N" é ℕ, "Z" é ℤ, "Q" é ℚ, "C" é ℂ.
 * - `CMSY` traz o "\not" (a barra que corta o símbolo) como o ASCII "6": ele cai em cima do "=" ou do "∈" que vem
 *   a seguir, e quem o junta ao símbolo é o leitor da página (`readElonPage`).
 * - Qualquer outro código ASCII solto das fontes de símbolo (CMSY C, F, P e o "7"; as peças de chave do CMEX) não
 *   diz o que desenha: vira o marcador de ilegível, e a visão cuida do trecho. Desconhecido nunca vira caractere
 *   comum.
 */

const BLACKBOARD: Readonly<Record<string, string>> = { N: "ℕ", Z: "ℤ", Q: "ℚ", R: "ℝ", C: "ℂ" };

/** O ASCII que as fontes de símbolos usam para desenhar outra coisa (e que sozinho não diz nada). */
const ASCII_SYMBOL = /[A-Za-z0-9]/;

const familyOf = (fontName: string): string => fontName.replace(/^[A-Z]{6}\+/, "").replace(/\d+$/, "");

/** O "\not" do CMSY, antes de ele ser junto ao símbolo cortado. */
export const NOT_SLASH = "̸";

export const decodeElonText: SpanTextDecoder = (fontName, text) => {
  const family = familyOf(fontName);
  if (/^MSBM/.test(family)) {
    return [...text].map((char) => BLACKBOARD[char] ?? (ASCII_SYMBOL.test(char) ? UNREADABLE_SYMBOL : char)).join("");
  }
  if (/^CMSY/.test(family)) {
    return [...text].map((char) => (char === "6" ? NOT_SLASH : ASCII_SYMBOL.test(char) ? UNREADABLE_SYMBOL : char)).join("");
  }
  return null;
};

/** O símbolo que o "\not" corta, em Unicode. */
export const CUT_SYMBOL: Readonly<Record<string, string>> = {
  "=": "≠",
  "∈": "∉",
  "⊂": "⊄",
  "⊃": "⊅",
  "⊆": "⊈",
  "∋": "∌",
  "∃": "∄",
  "≤": "≰",
  "≥": "≱",
  "≡": "≢",
  "<": "≮",
  ">": "≯",
};
