import { describe, expect, it } from "vitest";
import { renderMath } from "@modules/preview/ui/render-math";

/**
 * Os pacotes do MathJax precisam estar registrados, não só listados: com "ams" na lista e sem o
 * import da configuração, `cases` saía "Unknown environment" — a barra preta do preview rápido
 * (Questão 355 do Fundamentos vol. 1).
 */
describe("renderMath: ambientes do AMS desenham", () => {
  it.each([
    ["cases", "f(x) = \\begin{cases} x + 1 & \\text{se } x \\geq 0 \\\\ -x & \\text{se } x < 0 \\end{cases}"],
    ["pmatrix", "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}"],
    ["vmatrix", "\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix} = ad - bc"],
    ["aligned", "\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}"],
    ["dcases (mathtools)", "\\begin{dcases} 1 & x > 0 \\\\ 0 & x \\leq 0 \\end{dcases}"],
    ["cancel", "\\cancel{x}"],
  ])("%s", (_name, latex) => {
    expect(renderMath(latex, false)).not.toBeNull();
  });

  it("erro de TeX vira null (texto cru), não um retângulo preenchido", () => {
    expect(renderMath("\\begin{ambienteinexistente} x \\end{ambienteinexistente}", false)).toBeNull();
  });
});
