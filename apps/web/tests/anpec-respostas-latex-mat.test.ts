import { describe, expect, it } from "vitest";
import { anpecAnswerMath, normalizesAnswerMath } from "@modules/scan/domain/profiles/anpec-respostas-latex";
import { latexProblem } from "@modules/scan/domain/latex-guard";

/**
 * As respostas do livro de Matemática (Questões ANPEC, Calibre 2685): a leitura antiga do Hub deixou conta sem `$` e display
 * cortado, e 55 respostas ficaram de fora da aprovação ("o LaTeX da resposta não compila"). A mesma normalização das
 * respostas da 5ª ed. e da Micro as resgata, sem tocar nas que já compilam.
 */
describe("a normalização das respostas da ANPEC vale também para a Matemática", () => {
  it("o livro de Matemática passa pela normalização, como as respostas da 5ª ed. e da Micro", () => {
    for (const book of ["anpec5", "anpec", "micro", "mat"]) expect(normalizesAnswerMath(book)).toBe(true);
    for (const book of ["anpecbitt", "est", "macro"]) expect(normalizesAnswerMath(book)).toBe(false);
  });

  it("a resposta com displays colados e \\Lambda fora de matemática (2006.3:11) passa a compilar", () => {
    const answer =
      "e) Verdadeiro. Como todos os autovalores são diferentes, então a matriz é diagonalizável.\n\n$A = C^{-1}\\Lambda C$\n\nonde $C$ é a matriz cujas colunas são os autovetores. Portanto,\n\n$$A ^ { t } = C ^ { - 1 } \\Lambda ^ { t } C$$\n$$\\operatorname* { l i m } _ { t \\to \\infty } A ^ { t } = C ^ { - 1 } 0 C = 0$$\nem que:";
    expect(latexProblem(answer)).not.toBeNull();
    const fixed = anpecAnswerMath(answer);
    expect(latexProblem(fixed)).toBeNull();
    expect(fixed).toContain("Verdadeiro");
  });

  it("a resposta que já compila não muda de sentido (a letra e o veredito ficam)", () => {
    const ok = "a) Verdadeiro. Como $A$ é invertível, $\\det A \\neq 0$.\n\nb) Falso. Pois $x^2 \\geq 0$.";
    expect(latexProblem(ok)).toBeNull();
    expect(anpecAnswerMath(ok)).toBe(ok);
  });
});
