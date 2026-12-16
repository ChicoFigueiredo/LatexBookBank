import { describe, expect, it } from "vitest";

import { latexProblem, segmentProblem } from "@modules/scan/domain/latex-guard";

/**
 * As travas da saída da visão (`latex-guard.ts`): o que nunca vai para a Resolução de uma questão.
 * Cada caso é um defeito real do ensaio do vol. 1 do Fundamentos (2026-11-25).
 */
describe("latexProblem", () => {
  it("deixa passar o LaTeX que o livro escreve", () => {
    expect(latexProblem("a) $\\displaystyle f(x) > g(x) \\Rightarrow 2x - 6 > - \\frac{3}{2} x + 1$")).toBeNull();
    expect(latexProblem("$\\begin{cases} 1=b \\\\ -2=2a+b \\end{cases} \\Rightarrow a = 2$ e $b = 1$")).toBeNull();
    expect(latexProblem("$S = \\{ x \\in \\mathbb{R} | x > 2\\}$ e \\fbox{?} 50\\% de $\\overline{A \\cup B}$")).toBeNull();
    // A figura do livro (D58) entra no LaTeX com \\textwidth.
    expect(latexProblem("\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.30\\textwidth]{fig.pdf}\n\\end{figure}")).toBeNull();
    expect(latexProblem("$\\sen 2\\theta = \\operatorname{tg} x$ e $\\text{\\textcircled{I}}$")).toBeNull();
  });

  it("aceita \\multicolumn e \\cline na tabela e \\succsim na matemática (ambos os preâmbulos carregam amsmath e amssymb)", () => {
    expect(
      latexProblem("\\begin{tabular}{|c|c|c|}\n\\hline\n & \\multicolumn{2}{c|}{Jogador 2} \\\\\n\\cline{2-3}\n $a$ & $b$ & $c$ \\\\\n\\hline\n\\end{tabular}"),
    ).toBeNull();
    expect(latexProblem("Se $A \\succsim B$ e $B \\precsim C$, então $A \\succeq B$ e $Y \\backslash X$.")).toBeNull();
    // fora de matemática o \\succsim continua barrado, como os demais símbolos
    expect(latexProblem("A \\succsim B")).toMatch(/succsim/);
  });

  it("aceita \\medskip, \\smallskip e \\bigskip (espaço vertical válido em modo texto)", () => {
    expect(latexProblem("Primeiro parágrafo.\n\\medskip\nSegundo.\n\\smallskip\nTerceiro.\n\\bigskip\nQuarto.")).toBeNull();
  });

  it("aceita \\dotfill (texto) e o ambiente gather* (matemática)", () => {
    expect(latexProblem("Nome\\dotfill Nota")).toBeNull();
    expect(latexProblem("\\begin{gather*}\nx = 1 \\\\\ny = 2\n\\end{gather*}")).toBeNull();
  });

  it("aceita \\middle entre \\left e \\right (conjunto definido por propriedade)", () => {
    expect(latexProblem("$\\left\\{x \\in \\mathbb{R} \\;\\middle|\\; |x| < 1\\right\\}$")).toBeNull();
  });

  it("aceita \\raisebox (rótulo de célula numa tabela de jogo)", () => {
    expect(latexProblem("\\begin{tabular}{|c|c|}\n\\raisebox{1ex}{JOGADOR 1} & D \\\\\n\\end{tabular}")).toBeNull();
  });

  it("lê o \\\\ como quebra de linha: \\\\pessoas, \\\\( e \\\\[1ex] não são comando nem abertura de matemática", () => {
    expect(latexProblem("\\begin{tabular}{c}Moram com\\\\pessoas do grupo\\\\(de risco)\\end{tabular}")).toBeNull();
    expect(latexProblem("\\[\nf(x) = \\begin{cases} 1, & x > 0 \\\\[1ex] 0, & \\text{c.c.} \\end{cases}\n\\]")).toBeNull();
    // um \\[ de verdade sem fechar continua barrado
    expect(latexProblem("\\[ x = 1")).toMatch(/sem fechar/);
  });

  it("barra a matemática dentro de matemática: o $0$ no ramo do cases, o $x$ dentro de \\( \\)", () => {
    expect(latexProblem("$H(t) = \\begin{cases} $0$ & se $t < 0$ \\\\ $1$ & se $t \\geq 0$ \\end{cases}$")).toMatch(/matemática dentro de matemática/);
    expect(latexProblem("esboce \\(y = $x^3 + 6x^2\\)$")).toMatch(/matemática dentro de matemática/);
    // O \text de dentro do cases e a quebra \\[2pt] são legítimos.
    expect(latexProblem("$f(x) = \\begin{cases} 0 & \\text{se } x < 0 \\\\[2pt] 1 & x \\ge 0 \\end{cases}$ e \\[ x = 1 \\]")).toBeNull();
  });

  it("barra o caractere fora do repertório que o LaTeX compila (①)", () => {
    expect(latexProblem("① p → (r ∧ s)")).toMatch(/fora do repertório: ① \(U\+2460\)/);
    // O símbolo que o escape sabe escrever passa.
    expect(latexProblem("x ≤ y ⇒ z ∈ ℝ")).toBeNull();
  });

  it("barra a repetição degenerada: o \\quad de 5.572 caracteres do 559 d)", () => {
    expect(latexProblem(`$x ${"\\quad ".repeat(40)} y$`)).toMatch(/repetição degenerada: \\quad/);
    expect(latexProblem(`$${"(".repeat(40)}$`)).toMatch(/repetição degenerada/);
    expect(latexProblem(["x = 1", "x = 1", "x = 1", "x = 1"].join("\n\n"))).toMatch(/a mesma linha/);
    expect(latexProblem(`$${"a b ".repeat(12)}$`)).toMatch(/se repete/);
    // 1 000 000 não é repetição: dígito é dígito.
    expect(latexProblem("1000000000000000000 e $a = 1.0000000000000000$")).toBeNull();
  });

  it("barra o $ e a chave desbalanceados", () => {
    expect(latexProblem("$[ x > 2")).toBe("$ sem fechar");
    expect(latexProblem("$\\frac{1}{2$")).toBe("chave { sem fechar");
    expect(latexProblem("$x$}")).toBe("chave } sem abrir");
    expect(latexProblem("\\[ x = 1")).toMatch(/sem fechar/);
    expect(latexProblem("$\\begin{cases} a \\end{array}$")).toMatch(/sem o \\begin certo/);
  });

  it("barra o comando de matemática fora de matemática (o \\implies do 475)", () => {
    expect(latexProblem("então x \\implies y")).toBe("\\implies fora de matemática");
    expect(latexProblem("a^2 + b")).toBe('"^" fora de matemática');
    expect(latexProblem("$x$ \\leq 3")).toBe("\\leq fora de matemática");
    expect(latexProblem("$\\implies$")).toBeNull();
  });

  it("barra comando e ambiente que o preâmbulo não tem", () => {
    expect(latexProblem("$\\notacommand{x}$")).toBe("comando desconhecido: \\notacommand");
    expect(latexProblem("\\begin{tikzpicture} \\end{tikzpicture}")).toMatch(/ambiente desconhecido/);
  });

  it("barra o símbolo ilegível que sobrou", () => {
    expect(latexProblem("A \uF8FF B")).toMatch(/símbolo ilegível/);
  });
});

describe("segmentProblem", () => {
  it("barra o texto inventado, bem maior que o da página", () => {
    const invented = "$" + "\\sum_{i=1}^{n} \\int_0^1 \\cos(x) dx + ".repeat(8) + "$";
    expect(segmentProblem(invented, "x − 1 2")).toMatch(/texto inventado/);
  });

  it("aceita o reconhecimento do tamanho do trecho", () => {
    expect(segmentProblem("$r = \\frac{ad + bc}{2bd}$", "r = ad + bc 2bd")).toBeNull();
  });

  it("barra o símbolo que a página tem e a visão trocou por letra (∪ lido como U)", () => {
    expect(segmentProblem("n(AUB) = 350", "n(P) = n(A∪B) = 350")).toBe("o símbolo ∪ da página não está no reconhecimento");
    expect(segmentProblem("$n(A \\cup B) = 350$", "n(A∪B) = 350")).toBeNull();
  });

  it("barra a letra acentuada perdida (o \"é\" de \"p é V\" que a visão trocou por ∨)", () => {
    expect(segmentProblem("$q \\wedge \\sim s \\vee \\overline{e} \\vee V$", "então q ∧ ∼ s é V;")).toMatch(/letras acentuadas/);
    expect(segmentProblem("então $q \\wedge \\sim s$ é $V$;", "então q ∧ ∼ s é V;")).toBeNull();
  });

  it("barra o vazio quando a página tem texto", () => {
    expect(segmentProblem("", "a ⋅ g(0) = y(−s) ⇒ ag(0)")).toBe("o reconhecimento veio vazio");
  });
});
