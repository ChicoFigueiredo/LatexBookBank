import type { SpanTextDecoder } from "../symbol-fonts";
import { decodeSymbolFont, decodeSymbolFontText } from "../symbol-fonts";

/**
 * Os glifos da MathematicalPi da *Estatística Básica* (Morettin e Bussab), que o pdf.js entrega como código de plano
 * privado (U+F2D6B, U+F2B50 …) e o `decodeSymbolFont` do Fundamentos não conhece (a fonte é outra, com outra tabela).
 *
 * Medidos no livro inteiro (557 páginas) e conferidos olhando o glifo desenhado na página:
 *
 * | código  | glifo | vezes | conferência                                          |
 * |---------|-------|-------|------------------------------------------------------|
 * | U+F2D6B | ⊢     | 765   | imagem: "4,00 ⊢ 8,00", a classe fechada à esquerda    |
 * | U+F2B0D | <     | 221   | imagem: "s < 4,00" da função por partes (p. 48)      |
 * | U+F2B50 | ≤     | 393   | imagem: "4,00 ≤ s < 4,56" (p. 48)                    |
 * | U+F2B53 | ≥     | 110   | contexto: "se x ≥ 5", "x ≥ 15"                       |
 * | U+F2B0E | >     | 108   | contexto: "x > 1", "u > 1/2"                         |
 * | U+F2B03 | ∼     | 164   | contexto: "X ∼ Ber(", "X ∼ hip("                     |
 *
 * O que não está aqui continua ilegível (U+F8FF) e leva o item à visão: o somatório grande (U+F51B1), as peças de
 * parêntese e de chave (U+F51A2, U+F51A3, U+F2BD7), a seta e o infinito (U+F2B01), a união e a interseção (U+F50BD).
 */
const MORETTIN_PI: Readonly<Record<string, string>> = {
  "\u{F2D6B}": "⊢",
  "\u{F2B0D}": "<",
  "\u{F2B50}": "≤",
  "\u{F2B53}": "≥",
  "\u{F2B0E}": ">",
  "\u{F2B03}": "∼",
};

export const decodeMorettinText: SpanTextDecoder = (fontName, text) => {
  if (!/MathematicalPi/.test(fontName)) return decodeSymbolFontText(fontName, text);
  let out = "";
  for (const char of text.normalize("NFC")) {
    const known = MORETTIN_PI[char];
    out += known ?? decodeSymbolFont(fontName, char)?.text ?? char;
  }
  return out;
};
