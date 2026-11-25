import { describe, expect, it } from "vitest";

import { cutAtSubquestionsMark, SUBQUESTIONS_MARK } from "@modules/questions/domain/subquestion-position";
import {
  decideSubquestions,
  type SplitInput,
  type SubquestionDecision,
} from "@modules/questions/domain/subquestion-split";

/**
 * O divisor de subquestões (ADR 0012): cada caso é um recorte, encurtado, de uma questão real do
 * *Fundamentos de Matemática Elementar*, e cada regra do dono do acervo tem o seu.
 *
 * Sem `String.raw`: o Bun corrompe o acento dentro dele, e o LaTeX é o que está sendo testado.
 */

const FIG = (name: string) => `\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{${name}.pdf}\n\\end{figure}`;

function decide(over: Partial<SplitInput> & Pick<SplitInput, "statementLatex">): SubquestionDecision {
  return decideSubquestions({
    type: "DISCURSIVE",
    answerLatex: "",
    solutionLatex: "",
    options: [],
    ...over,
  });
}

function splitOf(decision: SubquestionDecision) {
  if (decision.kind !== "split") throw new Error(`esperava split, veio ${decision.kind}: ${JSON.stringify(decision)}`);
  return decision;
}

const labels = (decision: SubquestionDecision) => splitOf(decision).parts.map((part) => part.originalLabel);
const answers = (decision: SubquestionDecision) => splitOf(decision).parts.map((part) => part.answerLatex ?? null);

describe("a discursiva com a), b)… vira subquestões livres", () => {
  it("o enunciado do pai é o texto antes do primeiro item; uma resposta por linha", () => {
    const decision = decide({
      statementLatex: "Determine o domínio das funções:\n\na) $f(x) = \\log_{(3-x)} (x + 2)$\nb) $f(x) = \\log_x (x^2 + x - 2)$\nc) $f(x) = x$",
      answerLatex: "a) $D = \\{x \\mid -2 < x < 3\\}$\n\nb) $D = \\{x \\mid x > 1\\}$\n\nc) $D = \\mathbb{R}$",
    });
    const split = splitOf(decision);
    expect(split.statementLatex).toBe("Determine o domínio das funções:");
    expect(split.parts.map((part) => [part.originalLabel, part.bound])).toEqual([["a)", false], ["b)", false], ["c)", false]]);
    expect(split.parts[1]?.statementLatex).toBe("$f(x) = \\log_x (x^2 + x - 2)$");
    expect(answers(decision)).toEqual(["$D = \\{x \\mid -2 < x < 3\\}$", "$D = \\{x \\mid x > 1\\}$", "$D = \\mathbb{R}$"]);
    expect(split.answerLatex).toBe("");
  });

  it("o enumerate com \\item[a)] é a mesma lista", () => {
    const decision = decide({
      statementLatex:
        "Numa circunferência são tomados 8 pontos.\n\\begin{enumerate}\n  \\item[a)] Quantas cordas?\n  \\item[b)] Quantos triângulos?\n\\end{enumerate}",
      answerLatex: "a) 28 cordas\n\nb) 56 triângulos",
    });
    expect(splitOf(decision).statementLatex).toBe("Numa circunferência são tomados 8 pontos.");
    expect(answers(decision)).toEqual(["28 cordas", "56 triângulos"]);
  });

  it("o formato misto: a) no texto e b) no enumerate", () => {
    const decision = decide({
      statementLatex: "a) Mostre que existe $a$.\n\\begin{enumerate}\n  \\item[b)] Mostre que $a$ é racional.\n\\end{enumerate}",
    });
    expect(labels(decision)).toEqual(["a)", "b)"]);
    expect(splitOf(decision).statementLatex).toBe("");
  });

  it("a ordem é a da letra, não a da leitura: as colunas dão a, e, b, f", () => {
    const decision = decide({
      statementLatex: "Calcule:\n\na) $x_1$\n\ne) $x_5$\n\nb) $x_2$\n\nf) $x_6$\n\nc) $x_3$\n\ng) $x_7$\n\nd) $x_4$\n\nh) $x_8$",
      answerLatex: "a) 1\n\nc) 3\n\ne) 5\n\ng) 7\n\nb) 2\n\nd) 4\n\nf) 6\n\nh) 8",
    });
    expect(labels(decision)).toEqual(["a)", "b)", "c)", "d)", "e)", "f)", "g)", "h)"]);
    expect(answers(decision)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(splitOf(decision).parts[4]?.statementLatex).toBe("$x_5$");
  });

  it("vários itens na mesma linha, no enunciado e na resposta", () => {
    const decision = decide({
      statementLatex: "Calcule:\na) $\\sum_{i=0}^{10} i$ b) $\\sum_{i=1}^{10} i$ c) $\\sum_{i=2}^{10} i$",
      answerLatex: "a) 1024 b) 1023 c) 1013",
    });
    expect(labels(decision)).toEqual(["a)", "b)", "c)"]);
    expect(answers(decision)).toEqual(["1024", "1023", "1013"]);
  });

  it("colunas na resposta: a) c) e) numa linha, b) d) f) na outra", () => {
    const decision = decide({
      statementLatex: "Calcule:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$",
      answerLatex: "a) $-27$ c) $81$\nb) $-2$ d) $1$",
    });
    expect(answers(decision)).toEqual(["$-27$", "$-2$", "$81$", "$1$"]);
  });

  it("a continuação do item, depois de uma linha em branco, é do item anterior", () => {
    const decision = decide({
      statementLatex:
        "a) Num sistema cartesiano, considere $M(2, 1)$.\n\nDetermine o ponto A.\n\nb) Considere o plano sem sistema de coordenadas.",
      answerLatex: "a) $A(3, 1/2)$\n\nb) Construção",
    });
    expect(splitOf(decision).parts[0]?.statementLatex).toBe("Num sistema cartesiano, considere $M(2, 1)$.\n\nDetermine o ponto A.");
  });

  it("item com display math", () => {
    const decision = decide({
      statementLatex: "(Fuvest-SP)\n\na) Sendo $i$ a unidade imaginária, determine\n\n\\[ z_0 = \\frac{1}{1 + i} \\]\n\nb) Determine um polinômio.",
    });
    expect(splitOf(decision).parts[0]?.statementLatex).toContain("\\[ z_0 = \\frac{1}{1 + i} \\]");
    expect(labels(decision)).toEqual(["a)", "b)"]);
  });

  it("(a), (b), (c) — a forma com parêntese do Curso de Análise, sem resposta", () => {
    const decision = decide({
      statementLatex: "5. As afirmações são equivalentes:\n\n(a) converge em toda parte limitada;\n\n(b) idem em toda parte compacta;\n\n(c) idem em todo intervalo.",
    });
    expect(labels(decision)).toEqual(["(a)", "(b)", "(c)"]);
    expect(splitOf(decision).statementLatex).toBe("5. As afirmações são equivalentes:");
  });

  it("só o primeiro nível vira filha: a lista interna 1), 2) fica no texto da filha", () => {
    const decision = decide({
      statementLatex:
        "Observe os gráficos.\n\\begin{enumerate}\n  \\item[a)] Complete:\n  \\begin{enumerate}\n    \\item[1)] As classes A e B...\n    \\item[2)] As classes C e D...\n  \\end{enumerate}\n  \\item[b)] Julgue.\n\\end{enumerate}",
      answerLatex: "a) 1) 23 — 58\n\n2) 18,4\n\nb) 1) V",
    });
    const parts = splitOf(decision).parts;
    expect(parts.map((part) => part.originalLabel)).toEqual(["a)", "b)"]);
    expect(parts[0]?.statementLatex).toContain("\\item[1)] As classes A e B");
    expect(parts[0]?.answerLatex).toBe("1) 23 — 58\n\n2) 18,4");
  });

  it("o item que começa com a variável ('h = 3') é item", () => {
    const decision = decide({ statementLatex: "Determine a tangente nos casos:\n\na) h = 3\n\nb) h = 2", answerLatex: "a) $1/2$\n\nb) $1$" });
    expect(answers(decision)).toEqual(["$1/2$", "$1$"]);
  });

  it("a resolução se reparte pelas mesmas letras; o prefixo fica no pai", () => {
    const decision = decide({
      statementLatex: "Determine primitivas:\n\na) $f(x) = \\sqrt{x}$\nb) $f(x) = 1/x^3$",
      solutionLatex: "Lembrando das regras, temos:\n\na) $F = x^{3/2}$\n\nb) $F = -1/(2x^2)$",
    });
    const split = splitOf(decision);
    expect(split.solutionLatex).toBe("Lembrando das regras, temos:");
    expect(split.parts.map((part) => part.solutionLatex)).toEqual(["$F = x^{3/2}$", "$F = -1/(2x^2)$"]);
  });
});

describe("a resposta repartida", () => {
  const statement = "Resolva:\n\na) $x = 1$\n\nb) $x = 2$\n\nc) $x = 3$";

  it("menos letras que o enunciado: reparte o que há, e a filha sem resposta é ok", () => {
    const decision = decide({ statementLatex: statement, answerLatex: "b) $S = \\{2\\}$" });
    expect(answers(decision)).toEqual([null, "$S = \\{2\\}$", null]);
  });

  it("uma letra só respondida ('a) e')", () => {
    const decision = decide({ statementLatex: statement, answerLatex: "a) e" });
    expect(answers(decision)).toEqual(["e", null, null]);
  });

  it("rótulos só com figuras na resposta: a figura i vai à letra i", () => {
    const decision = decide({
      statementLatex: "Construa os gráficos:\n\na) $y = x$\nb) $y = 2x$",
      answerLatex: `a)\n\n${FIG("g1")}\n\nb)\n\n${FIG("g2")}`,
    });
    expect(answers(decision)[0]).toContain("g1.pdf");
    expect(answers(decision)[1]).toContain("g2.pdf");
  });

  it("rótulos vazios seguidos das figuras, na ordem: casam por posição", () => {
    const decision = decide({
      statementLatex: "Construa os gráficos:\n\na) $y = x$\nb) $y = 2x$",
      answerLatex: `a)\n\nb)\n\n${FIG("g1")}\n\n${FIG("g2")}`,
    });
    expect(answers(decision)[0]).toContain("g1.pdf");
    expect(answers(decision)[1]).toContain("g2.pdf");
  });

  it("rótulos vazios em ordem de coluna (a, e, b…) e figuras no fim: não há como casar", () => {
    const decision = decide({
      statementLatex: "Construa:\n\na) $y = x$\nb) $y = 2x$\nc) $y = 3x$",
      answerLatex: `a)\n\nc)\n\nb)\n\n${FIG("g1")}\n\n${FIG("g2")}\n\n${FIG("g3")}`,
    });
    expect(decision).toMatchObject({ kind: "problem" });
  });

  it("a figura depois da última resposta, com todas respondidas, é do pai", () => {
    const decision = decide({
      statementLatex: "Considere:\n\na) desenhe\nb) calcule",
      answerLatex: `a) gráfico\n\nb) 5,5\n\n${FIG("g1")}`,
    });
    const split = splitOf(decision);
    expect(answers(decision)).toEqual(["gráfico", "5,5"]);
    expect(split.answerLatex).toContain("g1.pdf");
  });
});

describe("a resposta que não se reparte vai a 'problem'", () => {
  const statement = "Quais são verdadeiras?\n\na) $0 \\in \\mathbb{N}$\nb) $\\mathbb{N} \\subset \\mathbb{Z}$\nc) $1 \\in \\mathbb{Z}$\nd) $2 \\in \\mathbb{Z}$";

  it("cita as letras no meio do texto", () => {
    const decision = decide({ statementLatex: statement, answerLatex: "a, b, d" });
    expect(decision).toMatchObject({ kind: "problem", reason: expect.stringContaining("cita as letras") });
    // O que dava para fazer com segurança: as filhas do enunciado, e a resposta inteira no pai.
    if (decision.kind !== "problem") throw new Error();
    expect(decision.fallback?.parts).toHaveLength(4);
    expect(decision.fallback?.answerLatex).toBe("a, b, d");
  });

  it("'a, b, e, f: falsas; c, d, g: verdadeiras'", () => {
    expect(decide({ statementLatex: statement, answerLatex: "a, b, e, f: falsas; c, d, g: verdadeiras" }).kind).toBe("problem");
  });

  it("V/F por posição, nas letras e nos números", () => {
    expect(decide({ statementLatex: statement, answerLatex: "V, F, F, V" })).toMatchObject({ kind: "problem", reason: expect.stringContaining("V/F") });
    const numbered = decide({
      statementLatex: "Analise e assinale V ou F:\n\n1) A população é menor.\n\n2) A máxima ocorre em 7 anos.\n\n3) Existirá um ano.",
      answerLatex: "F, V, F",
    });
    expect(numbered).toMatchObject({ kind: "problem", reason: expect.stringContaining("V/F") });
  });

  it("'Demonstração' para várias partes e 'todas'", () => {
    expect(decide({ statementLatex: statement, answerLatex: "todas" }).kind).toBe("problem");
    expect(decide({ statementLatex: statement, answerLatex: "Demonstração" }).kind).toBe("problem");
  });

  it("número de outra questão vazado ('534.', '361. e')", () => {
    const leaked = decide({ statementLatex: statement, answerLatex: "a) $S = \\{1\\}$ c) $S = \\{0\\}$\nb) $S = 2$\n534. $\\begin{cases} a < b \\end{cases}$" });
    expect(leaked).toMatchObject({ kind: "problem", reason: expect.stringContaining("outra questão") });
    expect(decide({ statementLatex: statement, answerLatex: "361. e\n362. c\n382. a) $49$\nb) $0$" }).kind).toBe("problem");
  });

  it("a resposta que não cita letra nenhuma e o enunciado de dados (a) o módulo é 5…)", () => {
    expect(
      decide({ statementLatex: "Calcule sabendo que:\n\na) o módulo de $a + bi$ é $5$ e\n\nb) o quadrado de $c + di$ é $-5$.", answerLatex: "a = 3; b = 4; c = -2" }).kind,
    ).toBe("problem");
  });

  it("figuras da resposta que não casam com os rótulos vazios", () => {
    const decision = decide({
      statementLatex: "Calcule:\n\na) $1$\nb) $2$\nc) $3$",
      answerLatex: `a)\n\nb)\n\nc)\n\n${FIG("g1")}\n\n${FIG("g2")}`,
    });
    expect(decision.kind).toBe("problem");
  });
});

describe("itens só com rótulo e figuras (a figura i vai à filha i)", () => {
  it("N rótulos na mesma linha e N figuras depois", () => {
    const decision = decide({
      statementLatex: `Determine o valor de x nos casos: a) b)\n\n${FIG("f1")}\n\n${FIG("f2")}`,
      answerLatex: "a) $50^\\circ$ b) $40^\\circ$",
    });
    const split = splitOf(decision);
    expect(split.statementLatex).toBe("Determine o valor de x nos casos:");
    expect(split.parts[0]?.statementLatex).toContain("f1.pdf");
    expect(split.parts[1]?.statementLatex).toContain("f2.pdf");
    expect(answers(decision)).toEqual(["$50^\\circ$", "$40^\\circ$"]);
  });

  it("rótulos em linhas separadas", () => {
    const decision = decide({ statementLatex: `Determine x:\n\na)\n\nb)\n\n${FIG("f1")}\n\n${FIG("f2")}` });
    expect(splitOf(decision).parts[1]?.statementLatex).toContain("f2.pdf");
  });

  it("o número de figuras não bate: problem", () => {
    const decision = decide({ statementLatex: `Em cada caso: a) b) c)\n\n${FIG("f1")}\n\n${FIG("f2")}` });
    expect(decision.kind).toBe("problem");
  });

  it("rótulos fora de ordem (b, a, c): não há como saber qual figura é de qual — doubtful", () => {
    const decision = decide({ statementLatex: `Determine a incógnita. b) a) c)\n\n${FIG("f1")}\n\n${FIG("f2")}\n\n${FIG("f3")}` });
    expect(decision.kind).toBe("doubtful");
  });

  it("itens com texto e figuras demais: as figuras ficam no pai", () => {
    const decision = decide({ statementLatex: `Considere o prisma.\n\na) Calcule a área.\n\nb) Calcule o volume.\n\n${FIG("prisma")}` });
    const split = splitOf(decision);
    expect(split.statementLatex).toContain("prisma.pdf");
    expect(split.parts[1]?.statementLatex).toBe("Calcule o volume.");
  });
});

describe("lista a)–e) cuja resposta é uma letra é de alternativas", () => {
  const alternatives = "Qual a medida de AD?\n\na) $\\sqrt{3}$\nb) $4\\sqrt{3}$\nc) $5$\nd) $\\sqrt{25 + 12\\sqrt{3}}$";

  it("vira múltipla escolha, com a correta marcada pela letra", () => {
    const decision = decide({ statementLatex: alternatives, answerLatex: "d" });
    if (decision.kind !== "toMultipleChoice") throw new Error(decision.kind);
    expect(decision.statementLatex).toBe("Qual a medida de AD?");
    expect(decision.options.map((option) => option.isCorrect)).toEqual([false, false, false, true]);
    expect(decision.parts).toEqual([]);
    expect(decision.answerLatex).toBe("");
  });

  it("as alternativas saem ordenadas pela letra (a, b, d, e, c)", () => {
    const decision = decide({
      statementLatex: "O par $(x, y)$ é igual a:\n\na) $(\\tan, \\sen)$\nb) $(\\cos, \\tan)$\nd) $(\\cos, \\sen)$\ne) $(\\sen^2, \\cos^2)$\n\nc) $(\\sen, \\cos)$",
      answerLatex: "d)",
    });
    if (decision.kind !== "toMultipleChoice") throw new Error(decision.kind);
    expect(decision.options.map((option) => option.statementLatex)).toEqual([
      "$(\\tan, \\sen)$",
      "$(\\cos, \\tan)$",
      "$(\\sen, \\cos)$",
      "$(\\cos, \\sen)$",
      "$(\\sen^2, \\cos^2)$",
    ]);
    expect(decision.options[3]?.isCorrect).toBe(true);
  });

  it("o parágrafo e a figura que vêm depois da última alternativa são do enunciado", () => {
    const decision = decide({
      statementLatex: `Na figura, ABC é equilátero. Qual a medida?\n\na) $1$\nb) $2$\nc) $3$\nd) $4$\n\n${FIG("fig")}`,
      answerLatex: "b",
    });
    if (decision.kind !== "toMultipleChoice") throw new Error(decision.kind);
    expect(decision.options[3]?.statementLatex).toBe("$4$");
    expect(decision.statementLatex).toContain("fig.pdf");
  });

  it("letra faltando (a, b, d) e letra repetida (a, b, b, d) vão para a IA", () => {
    const missing = decide({ statementLatex: "Calcule:\n\na) $1$\nb) $2$\nd) $4$", answerLatex: "d" });
    expect(missing).toMatchObject({ kind: "doubtful", reason: expect.stringContaining("faltando") });
    const repeated = decide({ statementLatex: "Calcule:\n\na) $1$\nb) $2$\nb) $3$\nd) $4$\ne) $5$" });
    expect(repeated).toMatchObject({ kind: "doubtful", reason: expect.stringContaining("repetida") });
    const again = decide({ statementLatex: "a) $1$ b) $2$\n\na) $1$ b) $2$" });
    expect(again.kind).toBe("doubtful");
  });

  it("a resposta é uma letra mas a lista é curta: doubtful", () => {
    expect(decide({ statementLatex: "Qual a proposição correta?\n\na) A equação não tem raiz.\n\nb) A equação tem raiz racional.", answerLatex: "b" }).kind).toBe("doubtful");
  });

  it("a resposta é uma letra e o enunciado só traz d), e): as outras estão na figura", () => {
    expect(decide({ statementLatex: `Uma possível representação é:\n\nd)\n\ne)\n\n${FIG("a")}\n\n${FIG("b")}`, answerLatex: "c" }).kind).toBe("doubtful");
  });

  it("afirmações I, II, III + alternativas a)–e) e resposta de uma letra: múltipla escolha com as afirmações presas", () => {
    const decision = decide({
      statementLatex:
        "(ITA-SP) Considere as afirmações:\n\nI) Se $M$ é quadrada, então existe $N$.\n\nII) Se $M$ é inversível, então existe $X$.\n\nIII) A matriz é inversível.\n\nDessas, é (são) verdadeira(s):\n\na) Apenas II.\nd) Apenas II e III.\n\nb) Apenas I e II.\nc) Apenas I e III.\ne) Todas.",
      answerLatex: "e",
    });
    if (decision.kind !== "toMultipleChoice") throw new Error(decision.kind);
    expect(decision.parts.map((part) => [part.originalLabel, part.bound])).toEqual([["I)", true], ["II)", true], ["III)", true]]);
    expect(decision.parts[2]?.statementLatex).toBe("A matriz é inversível.");
    expect(decision.statementLatex).toBe("(ITA-SP) Considere as afirmações:\n\n% [subquestoes]\n\nDessas, é (são) verdadeira(s):");
    expect(decision.options).toHaveLength(5);
    expect(decision.options[4]?.isCorrect).toBe(true);
  });
});

describe("lista a)–e) sem resposta", () => {
  it("'Determine primitivas: a) … b) …' é discursiva comum — subquestões", () => {
    const decision = decide({
      statementLatex: "Determine primitivas para as funções:\n\na) $f(x) = \\sqrt{x}$\nb) $f(x) = 1/x^3$\nc) $f(x) = x$\nd) $f(x) = 1$\ne) $f(x) = 2$",
    });
    expect(labels(decision)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
  });

  it("o enunciado que termina em 'é:' e traz a tag do vestibular tem cara de múltipla escolha", () => {
    expect(decide({ statementLatex: "(Uneb-BA) O valor de $x$ é:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$" }).kind).toBe("doubtful");
  });

  it("'Assinale' também", () => {
    expect(decide({ statementLatex: "Assinale a correta:\n\na) $1$\nb) $2$\nc) $3$\nd) $4$\ne) $5$" }).kind).toBe("doubtful");
  });

  it("a tag do vestibular com 4 itens curtos tem cara de múltipla escolha; com itens longos, não", () => {
    const short = "(Unesp-SP) Seja $f$ a função.\n\na) $1$\nb) $2$\nc) $3$\nd) $4$";
    expect(decide({ statementLatex: short }).kind).toBe("doubtful");
    const long = (text: string) => `(UF-ES) Considere a situação.\n\na) ${text}\nb) ${text}\nc) ${text}\nd) ${text}`;
    expect(decide({ statementLatex: long("Determine a queda percentual do preço final de um veículo novo ao consumidor, em função do preço estipulado.") }).kind).toBe("split");
  });
});

describe("numerais numa discursiva", () => {
  it("1), 2), 3) cuja resposta se reparte pelos mesmos números são subquestões", () => {
    const decision = decide({
      statementLatex: "Julgue os itens:\n\n1) Se $a = 7$, então $h > 5$.\n2) Se $b = 2a$, então vale.\n3) Os termos formam uma P.A.",
      answerLatex: "1) F; $h = 5,8$\n2) V\n3) V; $h = 1/b$",
    });
    expect(labels(decision)).toEqual(["1)", "2)", "3)"]);
    expect(answers(decision)).toEqual(["F; $h = 5,8$", "V", "V; $h = 1/b$"]);
  });

  it("lista de dados (I), II), III)) com uma pergunta só no fim não é subquestão", () => {
    expect(decide({ statementLatex: "Obtenha quatro números sabendo que:\nI) $a + d = 32$\nII) $b + c = 24$\nIII) $(a, b, c)$ é P.G.", answerLatex: "a = 2; b = 6; c = 18" }).kind).toBe("none");
    expect(decide({ statementLatex: "Num triângulo ABC são dados:\n\n(1) A (-4, 3)\n(2) M (-4, 6)\n(3) $d_{AC} = 8$\nObtenha o vértice C.", answerLatex: "C(4, 3)" }).kind).toBe("none");
    expect(decide({ statementLatex: "É dada uma função tal que:\n\n1. $f(x)f(y) = f(x + y)$\n2. $f(1) = 2$\n\nCalcule $f(3)$.", answerLatex: "32" }).kind).toBe("none");
  });

  it("o itemize de condições, sem rótulo, não é lista de subquestões", () => {
    expect(
      decide({ statementLatex: "Seja $f$ definida pelas condições:\n\\begin{itemize}\n  \\item para $0 \\leq x \\leq 1$, $f(x) = 3x$;\n  \\item $f$ é linear.\n\\end{itemize}\nDetermine a área.", answerLatex: "$9$" }).kind,
    ).toBe("none");
  });

  it("I., II., III., IV. na mesma linha e a resposta que os cita não dividem", () => {
    expect(
      decide({ statementLatex: "Identifique as afirmativas corretas: I. A quantidade cresceu. II. A média foi 53. III. A moda foi 52.", answerLatex: "São corretas: I, III e IV." }).kind,
    ).toBe("none");
  });
});

describe("afirmações numa múltipla escolha são subquestões presas", () => {
  const mc = (statementLatex: string, options: readonly string[]) =>
    decide({ type: "MULTIPLE_CHOICE", statementLatex, options: options.map((statementLatex) => ({ statementLatex, isCorrect: false })) });

  it("as alternativas citam os numerais romanos ('só I', 'I e II')", () => {
    const decision = mc("Das afirmações:\n\nI. $p(-1) \\notin \\mathbb{R}$,\n\nII. $|p(x)| \\le 4$.\n\nIII. $a_8 = a_4$,\n\né(são) verdadeira(s) apenas:", ["I", "II", "III", "I e II", "II e III"]);
    const split = splitOf(decision);
    expect(split.parts.map((part) => [part.originalLabel, part.bound])).toEqual([["I.", true], ["II.", true], ["III.", true]]);
    expect(split.statementLatex).toBe("Das afirmações:\n\n% [subquestoes]\n\né(são) verdadeira(s) apenas:");
    expect(split.parts[2]?.statementLatex).toBe("$a_8 = a_4$,");
  });

  it("o numeral entre parênteses '(I)' e a alternativa que o cita", () => {
    const decision = mc("Considerando as afirmações:\n\n(I) $\\cos^2 x = 1$\n\n(II) $\\sen 4x = 0$\n\n(III) $\\tg x = 1$\n\nPodemos garantir que:", [
      "Todas as afirmações são falsas.",
      "Somente a afirmação (II) é verdadeira.",
      "Somente (I) e (III) são verdadeiras.",
    ]);
    expect(labels(decision)).toEqual(["(I)", "(II)", "(III)"]);
  });

  it("as afirmações numeradas 1., 2., 3. ('Somente as afirmativas 1 e 3')", () => {
    const decision = mc("Considere as afirmativas:\n1. A velocidade é constante.\n2. A distância cresce.\n3. O gráfico é linear.\n\nAssinale a alternativa correta:", [
      "Somente as afirmativas 1 e 3 são verdadeiras.",
      "Somente as afirmativas 2 e 3 são verdadeiras.",
      "Somente a afirmativa 1 é verdadeira.",
    ]);
    expect(labels(decision)).toEqual(["1.", "2.", "3."]);
    expect(splitOf(decision).statementLatex).toBe("Considere as afirmativas:\n\n% [subquestoes]\n\nAssinale a alternativa correta:");
  });

  it("'1, 2 e 3 apenas'", () => {
    expect(mc("Analise:\n\n1. $f$ é injetora.\n2. $f$ é sobrejetora.\n3. $f$ é invertível.\n4. $f(x + 1) = x$.\n\nEstão corretas:", ["1, 2 e 3 apenas", "2, 3 e 4 apenas", "1, 3 e 4 apenas", "1, 2 e 4 apenas"]).kind).toBe("split");
  });

  it("alternativas que contam: '0, 1, 2, 3' com 'o número de afirmativas verdadeiras'", () => {
    const decision = mc("Examine cada uma das afirmativas:\n\nI. O número é múltiplo de 3.\n\nII. Pelo menos um algarismo é ímpar.\n\nIII. O algarismo das dezenas é par.\n\nO número de afirmativas verdadeiras é:", ["0", "1", "2", "3"]);
    expect(labels(decision)).toEqual(["I.", "II.", "III."]);
  });

  it("'Responda verdadeiro ou falso para cada proposição'", () => {
    expect(
      mc("Responda verdadeiro ou falso para cada proposição.\n\nI. Se $3^x \\leq 243$, então $x \\leq 5$.\n\nII. A função é crescente.\n\nA quantidade de proposições verdadeiras é:", ["1", "2", "3"]).kind,
    ).toBe("split");
  });

  it("lista para associar (I–V com a)–e), alternativas 'I – d; II – e') fica no enunciado", () => {
    expect(
      mc("Associe cada equação ao gráfico:\n\nI. $x - 1 = 0$\nII. $x^2 - 1 = 0$\nIII. $x^2 = y$\n\na) uma parábola \\quad b) uma elipse \\quad c) uma reta\n\nAs associações corretas são:", [
        "I – c; II – c; III – a",
        "I – c; II – b; III – a",
      ]).kind,
    ).toBe("none");
  });

  it("os gráficos numerados de uma figura ('II. III. IV.' sem texto; alternativas 'I, III e II') ficam no enunciado", () => {
    expect(mc("Os gráficos I, II e III, abaixo, ilustram modelos.\n\nII. III. IV.\n\nA evolução é:", ["I, III e II", "II, I e III", "II, III e I"]).kind).toBe("none");
    expect(mc("Os gráficos:\n\nI. II.\n\nQual representa?", ["I, II", "II, I"]).kind).toBe("none");
  });

  it("a lista de dados que nenhuma alternativa cita fica no enunciado", () => {
    expect(mc("Um número satisfaz somente uma das inequações:\n\nI. $\\log x \\leq 0$\n\nII. $2 \\log x \\leq \\log (4x)$\n\nIII. $2^{x} \\leq 2$\n\nEntão, esse número está entre", ["0 e 1.", "1 e 2.", "2 e 3."]).kind).toBe("none");
  });

  it("'I.' e 'III' no meio da frase não são marcadores", () => {
    expect(mc("Capítulo III. Considere o ponto I. do plano.", ["a", "b"]).kind).toBe("none");
  });

  it("as alternativas não mudam, e o ruído 'arc sen x)' não é lista", () => {
    expect(mc("Se arc sen x) é igual a:", ["$1$", "$2$"]).kind).toBe("none");
  });

  it("a múltipla escolha cujo enunciado repete os subitens, ou traz alternativas soltas, é problem", () => {
    expect(mc("(Fuvest-SP)\n\na) Determine as partes.\n\nb) Determine um polinômio.\n\nc) Determine $w$.", ["Determine as partes", "Determine um polinômio"]).kind).toBe("problem");
    expect(mc("Qual a quantidade?\n\nb) 9\nc) 12\ne) 24", ["8", "9", "12", "15", "24"]).kind).toBe("problem");
  });
});

describe("o somatório (UFBA)", () => {
  const statement =
    "(UF-BA) Considerando a matriz $M$, é correto afirmar:\n\n(01) Existem $a$ e $b$ tais que $M = 0$.\n\n(02) Se $a = b = 0$, então $N$ existe.\n(04) Se $a = b$, então $M$ é simétrica.\n\n(08) Se $a = 0$, então o sistema tem solução.";

  it("as proposições são subquestões presas, com os rótulos 01, 02, 04…, e a soma fica no pai", () => {
    const decision = decide({ statementLatex: statement, answerLatex: "02 + 04 + 08 = 14" });
    const split = splitOf(decision);
    expect(split.parts.map((part) => [part.originalLabel, part.bound])).toEqual([["(01)", true], ["(02)", true], ["(04)", true], ["(08)", true]]);
    expect(split.answerLatex).toBe("02 + 04 + 08 = 14");
    expect(split.statementLatex).toBe("(UF-BA) Considerando a matriz $M$, é correto afirmar:");
  });

  it("a figura e o parágrafo depois da última proposição são do enunciado", () => {
    const decision = decide({ statementLatex: `${statement}\n\nDê como resposta a soma.`, answerLatex: "02 + 04 = 06" });
    expect(splitOf(decision).statementLatex).toContain("Dê como resposta a soma.");
    expect(splitOf(decision).parts[3]?.statementLatex).toBe("Se $a = 0$, então o sistema tem solução.");
  });
});

describe("os falsos positivos", () => {
  it.each([
    ["fim de frase: 'aresta a.'", "Calcule a área da esfera circunscrita a um tetraedro regular de aresta a."],
    ["'30 m.' no fim de frase", "O perímetro do trapézio é de 30 m. Calcule a altura."],
    ["(a; b; c) e (c) no texto", "Determine o 3º termo (c) da P.A. (a; b; c)."],
    ["f(x) = … no começo de linha", "Dados os polinômios:\nf(x) = $7 - 2x$\ng(x) = $5 + x$\ncalcule (f + g) (x)."],
    ["par ordenado (a, b) e intervalo ]a, b)", "Considere o par (a, b) e o intervalo $]a, b)$ em que x) é real."],
    ["R\\$ 700 com cifrão escapado", "Um produto custa R\\$ 700,00 e a) 2\\$ de imposto."],
  ])("%s", (_name, statement) => {
    expect(decide({ statementLatex: statement }).kind).toBe("none");
  });

  it("a matemática é apagada antes de procurar marcador: '$n(A \\cap B)$' não tem alternativa B)", () => {
    expect(decide({ statementLatex: "Se $n(A \\cap B)$ e $n(B \\cup A)$ valem 3, então a) $x$ b) $y$ c) $z$ vale?" }).kind).toBe("split");
    expect(decide({ statementLatex: "Calcule $n(A \\cap B) = 3$ e $(B^c \\cup A)^c$." }).kind).toBe("none");
  });

  it("o '(d)' solto no meio da frase não é item; os itens a) e b) são", () => {
    const decision = decide({
      statementLatex: "Um observador vê o horizonte a uma distância $d$.\n\na) Prove que $d = \\sqrt{2Rh}$.\n\nb) Calcule a distância (d) do horizonte.",
      answerLatex: "a) Use Pitágoras.\n\nb) 21 km",
    });
    expect(labels(decision)).toEqual(["a)", "b)"]);
  });

  it("o número da questão que sobrou antes de a) não é enunciado", () => {
    const decision = decide({ statementLatex: "20. a) Se $X$ é finito, então enumerável.\n\nb) Prove que $X$ é enumerável." });
    expect(splitOf(decision).statementLatex).toBe("");
    expect(labels(decision)).toEqual(["a)", "b)"]);
  });

  it("o tipo que não é discursivo nem múltipla escolha não se divide", () => {
    expect(decide({ type: "TRUE_FALSE", statementLatex: "a) $1$\nb) $2$" }).kind).toBe("none");
  });
});

describe("o fechamento depois da lista vai depois da marca de posição", () => {
  const MARK = "\n\n% [subquestoes]\n\n";
  const mc = (statementLatex: string, options: readonly string[]) =>
    decide({ type: "MULTIPLE_CHOICE", statementLatex, options: options.map((statementLatex) => ({ statementLatex, isCorrect: false })) });

  it("Q354: a pergunta colada na afirmação IV (sem linha em branco) não é do item", () => {
    const decision = mc(
      "Seja $f(x) = e^x$. Considere as afirmações:\n\nI. $f$ é injetora.\n\nII. $f$ é contínua.\n\nIII. $f(0) = 1$.\n\nIV. $f$ não é sobrejetiva, pois $f(x) > 0$ para todo $x \\in \\mathbb{R}$.\nÉ (são) verdadeira(s):",
      ["Apenas I", "I e II", "II e III", "I, II e III", "I, II, III e IV"],
    );
    const split = splitOf(decision);
    expect(labels(decision)).toEqual(["I.", "II.", "III.", "IV."]);
    expect(split.parts[3]?.statementLatex).toBe("$f$ não é sobrejetiva, pois $f(x) > 0$ para todo $x \\in \\mathbb{R}$.");
    expect(split.statementLatex).toBe("Seja $f(x) = e^x$. Considere as afirmações:" + MARK + "É (são) verdadeira(s):");
  });

  it("Q44: 'Destas, é (são) falsa(s)' depois das afirmações vai depois da marca", () => {
    const decision = mc(
      "Considere as afirmações:\nI. $A \\subset B$.\nII. $B \\subset C$.\nIII. $A \\subset C$.\nDestas, é (são) falsa(s)",
      ["Apenas I", "Apenas II", "Apenas III", "I e II", "II e III"],
    );
    const split = splitOf(decision);
    expect(labels(decision)).toEqual(["I.", "II.", "III."]);
    expect(split.parts[2]?.statementLatex).toBe("$A \\subset C$.");
    expect(split.statementLatex).toBe("Considere as afirmações:" + MARK + "Destas, é (são) falsa(s)");
  });

  it("a quebra de linha só termina o item se a linha seguinte abre uma frase de fechamento", () => {
    const body = (closing: string) =>
      mc(`Julgue:\n\nI. A função é crescente\nem todo o domínio.\n\nII. A função é par.\n\nIII. A função é limitada\n${closing}`, ["I", "II", "III", "I e II", "II e III"]);
    for (const closing of [
      "São verdadeiras apenas:", "Está(ão) correta(s):", "Estão corretas:", "Das afirmações acima:", "Então:", "Pode-se afirmar que:",
      "Assinale a correta.", "Conclui-se que:", "Com relação às afirmações:", "Logo,", "Portanto,", "Quais são verdadeiras?", "Qual é correta?",
      "Considerando o exposto, temos:",
    ]) {
      const split = splitOf(body(closing));
      expect(split.parts[2]?.statementLatex, closing).toBe("A função é limitada");
      expect(split.statementLatex, closing).toBe("Julgue:" + MARK + closing);
    }
    // Continuação do item (e não frase de fechamento): fica no item, sem marca.
    const continued = splitOf(body("em todo o intervalo."));
    expect(continued.parts[2]?.statementLatex).toBe("A função é limitada\nem todo o intervalo.");
    expect(continued.statementLatex).toBe("Julgue:");
  });

  it("a matemática no começo da linha não vale como frase de fechamento", () => {
    const decision = mc("Julgue:\n\nI. A igualdade\n$Qual = 1$ vale.\n\nII. $x$ é par.\n\nIII. $x$ é primo.", ["I", "II", "III", "I e II", "II e III"]);
    const split = splitOf(decision);
    expect(split.parts[0]?.statementLatex).toBe("A igualdade\n$Qual = 1$ vale.");
    expect(split.statementLatex).toBe("Julgue:");
  });

  it("o fechamento vem depois da linha em branco, como antes, e ganha a marca", () => {
    const decision = mc("Considere:\n\n1. $x > 0$\n\n2. $x < 1$\n\n3. $x = 1$\n\nA quantidade de afirmações verdadeiras é:", ["1", "2", "3", "0"]);
    expect(splitOf(decision).statementLatex).toBe("Considere:" + MARK + "A quantidade de afirmações verdadeiras é:");
  });

  it("sem nada depois da lista, o enunciado do pai não ganha a marca", () => {
    const decision = mc("Considere as afirmações:\n\nI. $x > 0$\n\nII. $x < 1$\n\nIII. $x = 1$", ["I", "II", "III", "I e II", "II e III"]);
    expect(splitOf(decision).statementLatex).toBe("Considere as afirmações:");
  });

  it("o somatório: a pergunta de fechamento depois das proposições vai depois da marca", () => {
    const decision = decide({
      type: "MULTIPLE_CHOICE",
      statementLatex: "(UFBA) Sobre os números:\n(01) $2 > 1$\n(02) $3 > 2$\n(04) $4 > 5$\n(08) $0 > 1$\nA soma das verdadeiras é:",
      answerLatex: "03",
    });
    const split = splitOf(decision);
    expect(split.parts.map((part) => part.originalLabel)).toEqual(["(01)", "(02)", "(04)", "(08)"]);
    expect(split.parts[3]?.statementLatex).toBe("$0 > 1$");
    expect(split.statementLatex).toBe("(UFBA) Sobre os números:" + MARK + "A soma das verdadeiras é:");
  });

  it("múltipla escolha com lista de letras (toMultipleChoice): o fechamento das afirmações também", () => {
    const decision = decide({
      statementLatex:
        "Considere as afirmações:\n\nI) Se $M$ é quadrada, então existe $N$.\n\nII) Se $M$ é inversível, então existe $X$.\n\nIII) A matriz é inversível.\nDestas, é (são) verdadeira(s):\n\na) Apenas II.\nd) Apenas II e III.\n\nb) Apenas I e II.\nc) Apenas I e III.\ne) Todas.",
      answerLatex: "e",
    });
    if (decision.kind !== "toMultipleChoice") throw new Error(decision.kind);
    expect(decision.parts[2]?.statementLatex).toBe("A matriz é inversível.");
    expect(decision.statementLatex).toBe("Considere as afirmações:" + MARK + "Destas, é (são) verdadeira(s):");
  });

  it("a lista livre (discursiva) só corta na linha em branco: item de várias linhas é comum", () => {
    const decision = decide({ statementLatex: "Resolva:\n\na) Calcule o valor de $x$\nEntão determine $y$.\nb) Calcule $z$.", answerLatex: "" });
    const split = splitOf(decision);
    expect(split.parts[0]?.statementLatex).toBe("Calcule o valor de $x$\nEntão determine $y$.");
    expect(split.statementLatex).toBe("Resolva:");
  });

  it("a discursiva (somatório) com parágrafo depois da lista também ganha a marca", () => {
    const decision = decide({
      statementLatex: "(UF-BA) Considere:\n(01) $a > 0$\n(02) $b > 0$\n(04) $c > 0$\n\nDê como resposta a soma.",
      answerLatex: "05",
    });
    const split = splitOf(decision);
    expect(split.parts).toHaveLength(3);
    expect(split.statementLatex).toBe("(UF-BA) Considere:" + MARK + "Dê como resposta a soma.");
  });

  it("a discursiva livre: o parágrafo depois da lista continua no último item; a figura que sobra fica com o enunciado", () => {
    const paragraph = splitOf(decide({ statementLatex: "Considere $f$.\n\na) Calcule $f(1)$.\nb) Calcule $f(2)$.\n\nJustifique." }));
    expect(paragraph.parts[1]?.statementLatex).toBe("Calcule $f(2)$.\n\nJustifique.");
    expect(paragraph.statementLatex).toBe("Considere $f$.");

    const figure = splitOf(decide({ statementLatex: `Considere o prisma.\n\na) Calcule a área.\n\nb) Calcule o volume.\n\n${FIG("prisma")}` }));
    // A figura que sobrou ilustra o enunciado: fica antes da lista, sem marca.
    expect(figure.statementLatex).toBe("Considere o prisma.\n\n" + FIG("prisma"));

    // Só figura depois da última proposição (não há pergunta de fechamento): idem.
    const sum = splitOf(decide({ statementLatex: `(UF-BA) Considere:\n(01) $a > 0$\n(02) $b > 0$\n(04) $c > 0$\n\n${FIG("g")}`, answerLatex: "03" }));
    expect(sum.statementLatex).toBe("(UF-BA) Considere:\n\n" + FIG("g"));
  });

  it("o corte da marca devolve a abertura e o fechamento", () => {
    const cut = cutAtSubquestionsMark("Abertura.\n\n" + SUBQUESTIONS_MARK + "\n\nFechamento.");
    expect(cut?.opening).toBe("Abertura.\n\n");
    expect(cut?.closing).toBe("\nFechamento.");
    expect(cutAtSubquestionsMark("Sem marca.\n% outro comentário")).toBeNull();
    expect(cutAtSubquestionsMark("a % [subquestoes] b")).toBeNull();
  });
});
