import { describe, expect, it } from "vitest";

import { UNICODE_MATH } from "@modules/latex/domain/latex-escape";
import type { CaptureProfile } from "@modules/scan/domain/capture-profile";
import { buildLines, buildLinesWith, toTextSpan } from "@modules/scan/domain/page";
import type { RawPage, RawSpan } from "@modules/scan/domain/page";
import {
  DECODED_SYMBOLS,
  decodeSymbolFont,
  decodeSymbolFontText,
  UNREADABLE_SYMBOL,
} from "@modules/scan/domain/symbol-fonts";

/**
 * O decodificador das fontes de símbolos do *Fundamentos* (livros de resoluções, 2013).
 *
 * A MathematicalPi tem codificação própria: o código `0x35` é o glifo `H11005`, o "=", e o PDF
 * entrega o código como se fosse o caractere — "=" sai "5", "−" sai "2", "+" sai "1". Os casos
 * abaixo são trechos reais do vol. 1, p. 7 e p. 11, conferidos contra a página renderizada.
 */

const pi = (name: string) => `ABCDEF+MathematicalPi-${name}`;

describe("MathematicalPi: o código do glifo vira o símbolo", () => {
  it("n(A∪B) = n(A) + n(B) − n(A∩B): 5, 1 e 2 deixam de ser dígitos", () => {
    expect(decodeSymbolFontText(pi("One"), "5")).toBe("=");
    expect(decodeSymbolFontText(pi("One"), "1")).toBe("+");
    expect(decodeSymbolFontText(pi("One"), "2")).toBe("−");
    // O mesmo glifo chega como U+E035 quando o PDF não lhe dá Unicode.
    expect(decodeSymbolFontText(pi("One"), "")).toBe("=");
    expect(decodeSymbolFontText(pi("One"), "")).toBe("−");
  });

  it("conjuntos, relações e lógica", () => {
    expect(decodeSymbolFontText(pi("Four"), "")).toBe("∪∩∈");
    expect(decodeSymbolFontText(pi("Four"), "")).toBe("∉");
    expect(decodeSymbolFontText(pi("Four"), "")).toBe("⊂⊃");
    expect(decodeSymbolFontText(pi("One"), "")).toBe("⋅≠≤≥");
    expect(decodeSymbolFontText(pi("Three"), "")).toBe("≡≅");
    expect(decodeSymbolFontText(pi("Three"), "")).toBe("∧∨");
    expect(decodeSymbolFontText(pi("Six"), "n")).toBe("ℝ△");
  });

  it("letras gregas e símbolos de geometria", () => {
    expect(decodeSymbolFontText(pi("One"), "pa")).toBe("πα≠");
    expect(decodeSymbolFontText(pi("One"), "8")).toBe("°");
    expect(decodeSymbolFontText(pi("One"), "/")).toBe("/");
  });

  it("o '∪' e o '∩' alternativos chegam como ¯ e ˘ quando o PDF não tem ToUnicode", () => {
    expect(decodeSymbolFontText(pi("Four"), "¯˘")).toBe("∪∩");
  });

  it("subconjunto e variante da fonte (SC700) não mudam a tabela", () => {
    expect(decodeSymbolFontText("ZZZZZZ+MathematicalPi-One-SC700", "")).toBe("⋅");
  });

  it("espaço e tabulação passam; o resto é contado", () => {
    const result = decodeSymbolFont(pi("One"), "5 2\t1");
    expect(result?.text).toBe("= −\t+");
    expect(result).toMatchObject({ decoded: 3, unknown: 0, kept: 0 });
  });
});

describe("o que não tem mapa vira o marcador de ilegível — nunca um caractere comum", () => {
  it("a ponta de parêntese grande (H20898) e o código sem ToUnicode (NUL)", () => {
    expect(decodeSymbolFontText(pi("Three"), "1")).toBe(UNREADABLE_SYMBOL);
    expect(decodeSymbolFontText(pi("One"), "\u0000")).toBe(UNREADABLE_SYMBOL);
    expect(decodeSymbolFontText(pi("One"), "Z")).toBe(UNREADABLE_SYMBOL);
  });

  it("e a lista de quem faltou mapear acompanha", () => {
    const result = decodeSymbolFont(pi("Three"), "1\u0001");
    expect(result?.unknown).toBe(2);
    expect(result?.unknownKeys).toEqual(["MathematicalPi-Three:0x31", "MathematicalPi-Three:0x1"]);
  });

  it("peças de chave desenhadas com dígitos (MT-Extra, EuclidExtra) não são dígitos", () => {
    expect(decodeSymbolFontText("AAAAAA+MT-Extra", "4")).toBe(UNREADABLE_SYMBOL);
    expect(decodeSymbolFontText("EuclidExtra", "123")).toBe(UNREADABLE_SYMBOL.repeat(3));
    expect(decodeSymbolFontText("MathSym", ",")).toBe(UNREADABLE_SYMBOL);
  });
});

describe("Symbol: o Unicode certo fica, a letra latina é grega", () => {
  it("fica como vem", () => {
    expect(decodeSymbolFontText("AAAAAA+Symbol", "⇒ = + ( ) − √")).toBe("⇒ = + ( ) − √");
  });

  it("'a' é α, 'e' é ε, 'D' é Δ; ∆ (INCREMENT) é Δ", () => {
    expect(decodeSymbolFontText("Symbol", "abdeg")).toBe("αβδεγ");
    expect(decodeSymbolFontText("Symbol", "D∆")).toBe("ΔΔ");
  });

  it("a maiúscula grega igual a uma latina é ambígua, e as peças de parêntese são ilegíveis", () => {
    expect(decodeSymbolFontText("Symbol", "A")).toBe(UNREADABLE_SYMBOL);
    expect(decodeSymbolFontText("Symbol", "")).toBe(UNREADABLE_SYMBOL.repeat(2));
  });
});

describe("outras fontes", () => {
  it("a MathematicalPiLTStd (vol. 5) é Unicode de verdade", () => {
    expect(decodeSymbolFontText("AAAAAA+MathematicalPiLTStd", "= + ∪ ∩")).toBe("= + ∪ ∩");
    expect(decodeSymbolFontText("MathematicalPiLTStd", "\u{1D4F5}")).toBe("ℓ");
  });

  it("a seta do limite da ZapfDingbats é →", () => {
    expect(decodeSymbolFontText("ZapfDingbats", "➞")).toBe("→");
  });

  it("fonte de texto não é do decodificador", () => {
    expect(decodeSymbolFontText("FranklinGothic-Book", "5 + 1")).toBeNull();
    expect(decodeSymbolFont("Eurostile", "2")).toBeNull();
  });
});

describe("tudo que o decodificador escreve o escapeLatexText sabe escrever", () => {
  it("cada símbolo fora do ASCII está em UNICODE_MATH ou é de texto comum do latin-1", () => {
    const latin1 = new Set(["°", "×", "÷"]);
    const missing = [...DECODED_SYMBOLS].filter((char) => char > "~" && !(char in UNICODE_MATH) && !latin1.has(char));
    expect(missing).toEqual([]);
  });
});

const span = (fontName: string, text: string, x0: number, endsLine = false): RawSpan => ({
  text,
  x0,
  x1: x0 + 6 * text.length,
  baseline: 100,
  size: 10,
  fontName,
  endsLine,
});

const page = (spans: RawSpan[]): RawPage => ({ pageNumber: 1, width: 400, height: 400, spans, graphics: [] });

describe("o gancho do perfil na leitura da página", () => {
  const raw = page([
    span("AAAAAA+FranklinGothic-Book", "n(A) ", 10),
    span("BBBBBB+MathematicalPi-One", "5", 40),
    span("AAAAAA+FranklinGothic-Book", " n(B) ", 50),
    span("BBBBBB+MathematicalPi-One", "2", 80),
    span("CCCCCC+MathematicalPi-Three", "1", 90, true),
  ]);

  it("sem gancho nada muda: o ASCII da fonte de símbolos continua ilegível", () => {
    const text = buildLines(raw).lines[0]!.text;
    expect(text).not.toMatch(/[=−]/);
    expect(text).toContain(UNREADABLE_SYMBOL);
    expect(buildLinesWith(undefined)(raw).lines[0]!.text).toBe(text);
  });

  it("com o gancho: '=' e '−' lidos, e a ponta de parêntese vira ilegível", () => {
    const text = buildLinesWith(decodeSymbolFontText)(raw).lines[0]!.text;
    expect(text.replace(/\s+/g, " ")).toBe(`n(A) = n(B) − ${UNREADABLE_SYMBOL}`);
  });

  it("fonte de texto fica igual com e sem o gancho", () => {
    const plain = page([span("AAAAAA+FranklinGothic-Book", "1 + 5 = 6", 10)]);
    expect(buildLinesWith(decodeSymbolFontText)(plain).lines[0]!.text).toBe("1 + 5 = 6");
    expect(toTextSpan(plain.spans[0]!, decodeSymbolFontText).text).toBe(toTextSpan(plain.spans[0]!).text);
  });

  it("é um campo opcional do contrato do perfil", () => {
    const hook: CaptureProfile["decodeSpanText"] = decodeSymbolFontText;
    expect(hook?.("MathematicalPi-One", "5")).toBe("=");
  });
});
