import { scriptCapital } from "@modules/latex/domain/latex-escape";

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
 * - Qualquer outro código ASCII solto das fontes de símbolo (as peças de chave do CMEX) não
 *   diz o que desenha: vira o marcador de ilegível, e a visão cuida do trecho. Desconhecido nunca vira caractere
 *   comum.
 */

const BLACKBOARD: Readonly<Record<string, string>> = { N: "ℕ", Z: "ℤ", Q: "ℚ", R: "ℝ", C: "ℂ", P: "ℙ", H: "ℍ" };

/** O ASCII que as fontes de símbolos usam para desenhar outra coisa (e que sozinho não diz nada). */
const ASCII_SYMBOL = /[A-Za-z0-9]/;

const familyOf = (fontName: string): string => fontName.replace(/^[A-Z]{6}\+/, "").replace(/\d+$/, "");

/** O "\not" do CMSY, antes de ele ser junto ao símbolo cortado. */
export const NOT_SLASH = "̸";

/** A barra do `\mapsto` (CMSY "7"): junto da seta que ela cobre, vira "↦". */
export const MAPSTO_BAR = "\u21A6";

export const decodeElonText: SpanTextDecoder = (fontName, text) => {
  const family = familyOf(fontName);
  if (/^MSBM/.test(family)) {
    return [...text].map((char) => BLACKBOARD[char] ?? (ASCII_SYMBOL.test(char) ? UNREADABLE_SYMBOL : char)).join("");
  }
  if (/^CMSY/.test(family)) {
    return [...text]
      .map((char) => {
        if (char === "6") return NOT_SLASH;
        // As letras maiúsculas do CMSY são as cursivas (`\mathcal`): 𝒫(X), 𝒞, ℱ.
        if (/[A-Z]/.test(char)) return scriptCapital(char);
        // O "7" é a barra do `\mapsto`: cai em cima da seta "→" (o leitor da página as junta em "↦").
        if (char === "7") return MAPSTO_BAR;
        return ASCII_SYMBOL.test(char) ? UNREADABLE_SYMBOL : char;
      })
      .join("");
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
