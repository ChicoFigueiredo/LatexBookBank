import { describe, expect, it } from "vitest";

import { composeMath, type MathBar, type MathSpan } from "@modules/scan/domain/spatial-math";

/**
 * A matemática que o Word desenha, remontada pela geometria (`spatial-math.ts`).
 *
 * As coordenadas são as do Solucionario de Aritmética, medidas no PDF: corpo de 9 pt, o numerador
 * 4 pt acima da barra e o denominador 8,5 pt abaixo, o teto da raiz 8 pt acima da linha de base do
 * radicando, e o expoente em 6,5 pt, 3 pt acima da linha.
 */

const math = (text: string, x0: number, x1: number, baseline: number, size = 9): MathSpan => ({ text, x0, x1, baseline, size, prose: false });
const prose = (text: string, x0: number, x1: number, baseline: number): MathSpan => ({ text, x0, x1, baseline, size: 9, prose: true });
const bar = (x0: number, x1: number, y: number): MathBar => ({ x0, x1, y });

describe("composeMath", () => {
  it("a conta sem estrutura sai como está, com as letras do bloco matemático normalizadas", () => {
    const result = composeMath([math("𝑚 + (𝑛 + 𝑝) = 𝑚 + 𝑛 + 𝑝", 70, 169, 300)], []);
    expect(result).toEqual({ latex: "m + (n + p) = m + n + p", plain: "m + (n + p) = m + n + p", onlyMath: true });
  });

  it("os operadores viram comandos de LaTeX", () => {
    expect(composeMath([math("2 × 7 ÷ 𝑥 − 3", 70, 130, 300)], [])?.latex).toBe("2 \\times 7 \\div x - 3");
  });

  it("o milhar do livro vira espaço fino, e não some", () => {
    expect(composeMath([math("123 456 + 46 000", 70, 160, 300)], [])?.latex).toBe("123\\,456 + 46\\,000");
  });

  it("numerador, barra e denominador viram \\frac", () => {
    // "= 3/2": o numerador em b311,8, o denominador em b324,6 e a barra em y 316,1.
    const result = composeMath(
      [math("𝑥 = ", 268, 290, 318.6), math("3", 290, 295, 311.8), math("2", 290, 295, 324.6)],
      [bar(290, 295, 316.1)],
    );
    expect(result?.latex).toBe("x = \\frac{3}{2}");
    expect(result?.plain).toBe("x = (3)/(2)");
  });

  it("a fração que tem uma conta no numerador mantém a conta", () => {
    const result = composeMath(
      [math("(35 + 44)", 300, 336, 428), math("120", 312, 324, 441), math("= ", 280, 296, 435)],
      [bar(300, 336, 432.5)],
    );
    expect(result?.latex).toBe("= \\frac{(35 + 44)}{120}");
  });

  it("o teto da raiz com o √ colado e o índice menor em cima viram \\sqrt[n]{}", () => {
    // ∛(8 × 27): o índice 3 (corpo 5) em cima do √, o teto cobrindo "8 × 27".
    const result = composeMath(
      [math("√8 × 27", 246.5, 277.8, 127.5), math("3", 246.3, 249.3, 122.3, 5)],
      [bar(252.4, 277.7, 119.5)],
    );
    expect(result?.latex).toBe("\\sqrt[3]{8 \\times 27}");
  });

  it("a raiz quadrada não leva índice", () => {
    const result = composeMath([math("√64", 246.5, 262.5, 127.5)], [bar(252.4, 262.5, 119.5)]);
    expect(result?.latex).toBe("\\sqrt{64}");
  });

  it("o expoente é o trecho menor acima da linha, colado ao que ele marca", () => {
    const result = composeMath([math("2 × 3", 100, 120, 300), math("2", 120, 123.5, 297.2, 6.5)], []);
    expect(result?.latex).toBe("2 \\times 3^{2}");
  });

  it("o índice é o menor abaixo da linha", () => {
    const result = composeMath([math("20", 100, 110, 300), math("3", 110, 113.5, 302.5, 6.5)], []);
    expect(result?.latex).toBe("20_{3}");
  });

  it("a palavra escrita em Cambria Math é texto, e a variável solta continua conta", () => {
    const result = composeMath([math("𝑣𝑎𝑙𝑜𝑟 𝑟𝑒𝑙𝑎𝑡𝑖𝑣𝑜 𝑑𝑒 𝑙𝑎 𝑐𝑖𝑓𝑟𝑎 7:", 100, 200, 300)], []);
    // Sem conta nenhuma, é um parágrafo de texto — e não vai para \[ \].
    expect(result).toMatchObject({ latex: "valor relativo de la cifra 7:", onlyMath: false });
    const variable = composeMath([math("𝑎𝑏 = 6", 100, 130, 300)], []);
    expect(variable?.latex).toBe("ab = 6");
  });

  it("prosa e conta na mesma linha: a prosa fica texto, a conta entra em $ $", () => {
    const result = composeMath([prose("Siendo", 100, 125, 300), math("𝑥 = 2", 128, 150, 300)], []);
    expect(result).toMatchObject({ latex: "Siendo $x = 2$", onlyMath: false });
  });

  it("a pilha de números com chave não é conta de uma linha: devolve null", () => {
    // "24 / 36 / 42 / 14 }": quatro linhas de base e a chave — um sistema, que a visão lê.
    const result = composeMath(
      [math("24", 66, 76, 201.6), math("36", 66, 76, 212.2), math("42", 66, 76, 222.7), math("14", 66, 76, 233.3), math("} 𝑛𝑜 𝑠𝑜𝑛", 76, 120, 217)],
      [],
    );
    expect(result).toBeNull();
  });

  it("um traço que não é fração nem raiz deixa a geometria sem explicação: null", () => {
    expect(composeMath([math("2 + 2", 100, 120, 300)], [bar(100, 120, 290)])).toBeNull();
  });

  it("símbolo ilegível (área privada) não se monta", () => {
    expect(composeMath([math("2  3", 100, 120, 300)], [])).toBeNull();
  });
});
