import { describe, expect, it } from "vitest";

import { latexProblem } from "@modules/scan/domain/latex-guard";
import { mdToLatex, montarLivro, parseSumario, type PaginaLida } from "@modules/scan/domain/andrade-micro";

const SUMARIO = parseSumario(`CAP: Teoria do Consumidor
ANO: 1991
Q: 3 27
ANO: ANPEC/1992
Q: 1 30
CAP: Incerteza
ANO: 1992
Q: 4 279`);

const P27 = `## Questão 3

Suponha que $U = 10q_1 + 5q_2$ e $p_1 = \\$2$.

(0) A $TMS_{1,2} = q_2 / q_1$.

(1) Os bens são independentes.

[[FIGURA 100 200 900 500]]

(2) Terceiro item, 50% dos casos.

### Solução:

(0) *Falso.*

Da função U:

$$
UMg_1 = 10 + q_2
$$

Sobre este tópico, ver:
- Varian, H. (2000), p. 69 e 70.

[[PAGINA 30]]`;
const P28 = `(1) Falso.

Não são independentes.[^1]

[^1]: Nota de rodapé & mais.

(2) Verdadeiro.

Vale.`;

describe("andrade-micro", () => {
  it("lê o sumário", () => {
    expect(SUMARIO).toHaveLength(3);
    expect(SUMARIO[1]).toEqual({ capitulo: "Teoria do Consumidor", ano: 1992, questao: 1, paginaImpressa: 30 });
  });

  it("monta a questão com itens, solução por item e figura", () => {
    const livro = montarLivro(
      [
        { pagina: 30, md: P27 },
        { pagina: 31, md: P28 },
        { pagina: 33, md: "## Questão 1\n\nEnunciado único.\n\n### Solução\n\nTexto solto." },
      ] as PaginaLida[],
      SUMARIO,
    );
    const cap = livro.capitulos[0]!;
    expect(cap.titulo).toBe("Teoria do Consumidor");
    const q = cap.questoes[0]!;
    expect(q.chave).toBe("ANPEC:1991:microeconomia:3");
    expect(q.itens.map((i) => i.indice)).toEqual([0, 1, 2]);
    expect(q.enunciado).toContain("Suponha");
    expect(q.itens[1]!.figuras).toHaveLength(1);
    expect(q.itens[1]!.texto).toContain("[[figura:1]]");
    expect(q.itens[0]!.solucao).toContain("Falso");
    expect(q.itens[0]!.solucao).toContain("Varian");
    expect(q.itens[1]!.solucao).toContain("{{nota:Nota de rodapé & mais.}}");
    expect(q.itens[2]!.solucao).toContain("Vale.");
    expect(q.avisos).toEqual([]);
    const q2 = cap.questoes[1]!;
    expect(q2.chave).toBe("ANPEC:1992:microeconomia:1");
    expect(q2.itens).toHaveLength(0);
    expect(q2.solucao).toBe("Texto solto.");
  });

  it("converte Markdown em LaTeX que a trava aceita", () => {
    const latex = mdToLatex(P27.split("### Solução:")[1]!.replace(/\[\[PAGINA 30\]\]/, "") + "\nNota{{nota:rodapé 5%}} e 50% $p=\\$2$");
    expect(latex).toContain("\\emph{Falso.}");
    expect(latex).toContain("\\[UMg_1 = 10 + q_2\\]");
    expect(latex).toContain("\\begin{itemize}");
    expect(latex).toContain("50\\%");
    expect(latex).toContain("\\emph{(nota: rodapé 5\\%)}");
    expect(latexProblem(latex)).toBeNull();
  });

  it("a questão repetida em outro capítulo leva sufixo", () => {
    const sum = parseSumario("CAP: A\nANO: 1992\nQ: 4 20\nCAP: B\nANO: 1992\nQ: 4 279");
    const livro = montarLivro(
      [
        { pagina: 23, md: "## Questão 4\n\n(2) x" },
        { pagina: 282, md: "## Questão 4\n\n(3) y" },
      ],
      sum,
    );
    expect(livro.capitulos.flatMap((c) => c.questoes.map((q) => q.chave))).toEqual(["ANPEC:1992:microeconomia:4", "ANPEC:1992:microeconomia:4#2"]);
  });
});

import { countAndrade, planAndradeMicro } from "@modules/scan/domain/andrade-micro-plan";
import { placeFigures } from "@modules/scan/domain/anpec-prova-plan";

describe("andrade-micro-plan", () => {
  const livro = montarLivro(
    [
      { pagina: 30, md: P27 },
      { pagina: 31, md: P28 },
      { pagina: 33, md: "## Questão 1\n\nEnunciado único.\n\n[[FIGURA 100 100 105 105]]\n\n### Solução\n\nTexto solto." },
    ],
    SUMARIO,
  );
  const plan = planAndradeMicro({ capitulos: livro.capitulos });

  it("capítulo, prova, questão e itens livres, Resposta vazia e Resolução do livro", () => {
    expect(plan.filter((n) => n.kind === "CHAPTER").map((n) => n.title)).toEqual(["Teoria do Consumidor"]);
    expect(plan.filter((n) => n.kind === "QUESTION_GROUP").map((n) => n.title)).toEqual(["Prova de 1991", "Prova de 1992"]);
    const item0 = plan.find((n) => n.question?.nickname === "ANPEC:1991:microeconomia:3:0")!;
    expect(item0.originalLabel).toBe("(0)");
    expect(item0.parent).toBe("q:ANPEC:1991:microeconomia:3");
    expect(item0.question!.solutionLatex).toContain("Falso");
    expect(item0.tags.map((t) => t.name)).toContain("resolucao-do-livro");
    expect(item0.solutionAnchors.length).toBeGreaterThan(0);
    const item1 = plan.find((n) => n.question?.nickname === "ANPEC:1991:microeconomia:3:1")!;
    expect(item1.figures).toHaveLength(1);
    expect(placeFigures(item1.question!.statementLatex, ["FIG"])).toContain("FIG");
  });

  it("a figura com caixa inútil sai do texto e a questão vai à revisão", () => {
    const q = plan.find((n) => n.question?.nickname === "ANPEC:1992:microeconomia:1")!;
    expect(q.figures).toHaveLength(0);
    expect(q.question!.statementLatex).not.toContain("figura:");
    expect(q.tags.map((t) => t.name)).toContain("captura-revisar");
  });

  it("conta", () => {
    const c = countAndrade(plan);
    expect(c.questoes).toBe(2);
    expect(c.subquestoes).toBe(3);
    expect(c.figuras).toBe(1);
  });
});

describe("andrade-micro: solução sem cabeçalho", () => {
  it("o veredito que volta a um número já usado abre a solução", () => {
    const livro = montarLivro([{ pagina: 21, md: "## Questão 1\n\nEnunciado.\n\n(0) um\n(1) dois\n\n(0) Falso.\n\nPorque sim.\n\n(1) Verdadeiro.\n\nPorque não." }], SUMARIO.slice(0, 1).concat());
    void livro;
    const sum = parseSumario("CAP: A\nANO: 1991\nQ: 1 24");
    const l = montarLivro([{ pagina: 21, md: "## Questão 1\n\nEnunciado.\n\n(0) um\n(1) dois\n\n(0) Falso.\n\nPorque sim.\n\n(1) Verdadeiro.\n\nPorque não." }], sum);
    const q = l.capitulos[0]!.questoes[0]!;
    expect(q.itens.map((i) => i.texto)).toEqual(["um", "dois"]);
    expect(q.itens[0]!.solucao).toContain("Porque sim.");
    expect(q.itens[1]!.solucao).toContain("Porque não.");
    expect(q.avisos).toContain("solucao-sem-cabecalho");
  });
});

describe("andrade-micro: cifrão e notas no LaTeX", () => {
  it("cifrão de dinheiro em prosa não abre matemática", () => {
    const tex = mdToLatex("O imposto de $1 sobre a calça que custa$10 é sobre quantidade, e $x+y$ fica.");
    expect(tex).toContain("\\$1");
    expect(tex).toContain("$x+y$");
    expect(latexProblem(tex)).toBeNull();
  });
  it("nota com chaves e nota dentro de equação saem como texto depois da equação", () => {
    const tex = mdToLatex("$$a = b {{nota:Ver $\\text{cov}(X,Y)$ agora.}}$$\n\nFim.");
    expect(tex).toContain("\\[a = b\\]");
    expect(tex).toContain("(nota:");
    expect(tex).not.toContain("{{nota");
  });
});

describe("andrade-micro: tabelas", () => {
  it("tabela em Markdown vira tabular aceita pela trava", () => {
    const tex = mdToLatex("Antes.\n\n| A \\ B | c | d |\n|---|---|---|\n| a | 5,5 | 0,10 |\n| b | 10,0 | $x^2$ |\n\nDepois.");
    expect(tex).toContain("\\begin{tabular}{|c|c|c|}");
    expect(tex).toContain("a & 5,5 & 0,10 \\\\ \\hline");
    expect(tex).not.toContain("|---");
    expect(latexProblem(tex)).toBeNull();
  });
});
