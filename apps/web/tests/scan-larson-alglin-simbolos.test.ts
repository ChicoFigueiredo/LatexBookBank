import { describe, expect, it } from "vitest";

import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { buildLinesWith, glyphNameChar, type RawPage } from "@modules/scan/domain/page";
import { decodeLarsonAlglinText, LARSON_AL_SYMBOLS, readLarsonSymbols, withLarsonSymbols } from "@modules/scan/domain/profiles/alglin-sl-kit";

/**
 * Os símbolos da camada de texto dos *Fundamentos de Álgebra Lineal* de Larson. As fontes `MathematicalPi-*` entregam o nome do
 * glifo (`H11005` é o "="), e a `Grk` põe o grego nas letras latinas; sem decodificar, a instrução do grupo saía com `\fbox{?}`.
 */

const glyph = (n: number, special = false) => glyphNameChar(special, n);
const decodeRaw = (font: string, text: string) => decodeLarsonAlglinText(font, text);
const decode = (font: string, text: string) => {
  const raw = decodeRaw(font, text);
  return raw === null ? null : readLarsonSymbols(raw);
};
const PI_ONE = "PBHJOD+MathematicalPi-One";
const PI_THREE = "PBLFGG+MathematicalPi-Three";

describe("Larson Álgebra — símbolos da camada", () => {
  it("o glifo nomeado vira o símbolo que a página desenha", () => {
    expect(decode(PI_ONE, `x ${glyph(11005)} 0`)).toBe("x = 0");
    expect(decode(PI_ONE, glyph(11005, true))).toBe("≠");
    expect(decode(PI_ONE, `u${glyph(11003)}v`)).toBe("u×v");
    expect(decode(PI_THREE, `${glyph(20855)}u, v${glyph(20856)}`)).toBe("⟨u, v⟩");
    expect(decode(PI_THREE, `${glyph(20648)}v${glyph(20648)}`)).toBe("‖v‖");
    expect(decode(PI_ONE, `${glyph(11349)} ${glyph(11350)} ${glyph(11032)}`)).toBe("≤ ≥ ′");
    expect(decode(PI_ONE, glyph(9261))).toBe("λ");
  });

  it("o glifo sem tabela continua ilegível, e nunca vira outro caractere", () => {
    expect(decode(PI_ONE, glyph(5007))).toBe("");
    expect(decode(PI_ONE, "\u0003")).toBe("");
  });

  it("a fonte Grk põe o grego nas letras latinas (l é λ, u é θ)", () => {
    expect(decode("PBJAAI+Grk", "l")).toBe("λ");
    expect(decode("PBJAAI+Grk", "u")).toBe("θ");
    expect(decode("PBJAAI+Grk", "v")).toBe("ω");
    expect(decode("PBJAAI+Grk", "L")).toBe("");
  });

  it("as outras fontes seguem o decodificador do Cálculo", () => {
    expect(decode("PBHLGI+Symbol", "−")).toBeNull();
    expect(decode("PBHJCI+Times-Roman", "a")).toBeNull();
  });

  it("todo símbolo decodificado compila no pdflatex", () => {
    for (const char of LARSON_AL_SYMBOLS) expect(escapeLatexText(char)).not.toMatch(/[^\x20-\x7E -ÿ—]/);
  });

  it("a instrução do grupo sai sem a caixa de interrogação", () => {
    const raw = {
      pageNumber: 1,
      width: 600,
      height: 760,
      spans: [
        { text: "Resuelva con x ", x0: 50, x1: 120, baseline: 300, size: 9, fontName: "TimesLTStd-Roman", endsLine: false },
        { text: glyph(11005), x0: 121, x1: 128, baseline: 300, size: 9, fontName: PI_ONE, endsLine: false },
        { text: " 0.", x0: 129, x1: 140, baseline: 300, size: 9, fontName: "TimesLTStd-Roman", endsLine: true },
      ],
      graphics: [],
      pieces: [],
    } as unknown as RawPage;
    const page = buildLinesWith(decodeLarsonAlglinText)(raw);
    const text = page.lines.map((line) => line.text).join(" ");
    // Para o leitor do Cálculo o símbolo segue ilegível (o item vai à visão como antes); quem entrega o item o lê.
    expect(text).toMatch(/[-]/);
    expect(readLarsonSymbols(text)).toContain("con x = 0");
  });

  it("o item entregue traz o símbolo e continua marcado para a visão", () => {
    const [item] = withLarsonSymbols([
      {
        text: "1. " + decodeRaw(PI_ONE, glyph(11005)),
        latex: null,
        title: null,
        evidence: ["x"],
        needsMath: true,
        metadata: { instruction: "con x " + decodeRaw(PI_ONE, glyph(11005)) + " 0" },
      } as never,
    ]);
    expect(item!.text).toBe("1. =");
    expect(item!.needsMath).toBe(true);
    expect(item!.metadata["instruction"]).toBe("con x = 0");
  });
});
