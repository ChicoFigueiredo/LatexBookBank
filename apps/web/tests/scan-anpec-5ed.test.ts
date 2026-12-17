import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { anpecAnswerMath } from "@modules/scan/domain/profiles/anpec-respostas-latex";
import { latexProblem } from "@modules/scan/domain/latex-guard";
import { planAnswerApproval } from "@modules/scan/domain/answer-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { lettersFromItems } from "@modules/scan/domain/profiles/anpec-marcadores";
import { lettersOfMarks } from "@modules/scan/domain/profiles/book-anpec-estatistica-v1";
import { recognizeItem } from "@modules/scan/application/math-recognition";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import type { MathRecognitionProvider } from "@/shared/ports/math-recognition";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-anpec-estatistica-5ed-v1` e `book-anpec-estatistica-5ed-respostas-v1`: a série Questões ANPEC, 5ª edição (Schmidt,
 * Elsevier, 2015), em PDF de Word com a conta em imagem. O fixture (`estatistica-anpec-5ed.json`) traz as pp. 27 (abertura do
 * Capítulo 1), 36 e 37 (a Prova de 2006 com imagens de conta, uma delas na quebra de página do enunciado), 40 e 41 (a Prova de
 * 2008, itens e resolução) e 310 e 311 (o fim do texto e o Gabarito), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-estatistica-5ed-v1")!;
const answers = captureProfile("book-anpec-estatistica-5ed-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estatistica-anpec-5ed.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (profile = book, only?: readonly number[]): PageModel[] =>
  fixture["prova"]!.filter((raw) => only === undefined || only.includes(raw.pageNumber)).map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const items = buildProposal(pagesOf(book, [27, 34, 35, 36, 37]), book).items;
const exam2008 = buildProposal(pagesOf(book, [27, 34, 40, 41]), book).items;

describe("os perfis da 5ª edição", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("a estrutura", () => {
  it("o capítulo abre numa linha só (número e título) e a revisão de conceitos vem depois", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Probabilidade");
    expect(items.some((item) => item.kind === "SECTION" && item.key === "SECTION:CHAPTER:1:revisao")).toBe(true);
  });

  it("a prova do ano é o grupo ano.capítulo e cada Questão N tem a chave ano.questão", () => {
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(["GROUP:2006.1", "GROUP:2007.1"]);
    expect(items.filter((item) => item.kind === "QUESTION").map((item) => item.key)).toEqual([
      "QUESTION:2006.3", "QUESTION:2006.12", "QUESTION:2006.13", "QUESTION:2007.1",
    ]);
  });

  it("os itens (0) a (4), que a camada traz como Ⓞ ① ② ③ ④, são as subquestões a) a e)", () => {
    const parts = exam2008.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2008.1."));
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    expect(parts[0]!.text).toMatch(/^a\) V\(Y/);
    expect(exam2008.find((item) => item.key === "QUESTION:2008.1")!.text).not.toMatch(/Resolu[çc][ãa]o/);
  });
});

describe("a leitura da visão é a fonte do enunciado", () => {
  it("a questão e os itens pedem `visionIsSource`, e a questão também `numberless` (o recorte não leva o \"Questão N\")", () => {
    const question = exam2008.find((item) => item.key === "QUESTION:2008.1")!;
    expect(question.metadata["visionIsSource"]).toBe(1);
    expect(question.metadata["numberless"]).toBe(1);
    const part = exam2008.find((item) => item.key === "QUESTION:2008.1.a")!;
    expect(part.metadata["visionIsSource"]).toBe(1);
    expect(part.metadata["numberless"]).toBeUndefined();
  });

  it("o reconhecimento não troca a leitura pelo texto da camada quando a visão é a fonte (a equação é imagem)", async () => {
    const lines = [{ y0: 0.1, y1: 0.12, x0: 0.1, x1: 0.6, text: "A distribuicao marginal de X e e ;" }];
    const read = "$\\circ$ A distribuição marginal de $X$ é $\\Pr[X = 1] = \\frac{1}{3}$ e $\\Pr[X = 2] = \\frac{2}{3}$;";
    const recognizer = { id: "fake", recognize: async () => ({ latex: read, confidence: null, alternatives: [], providerId: "fake", model: "m", durationMs: 1, recognizedAt: "" }) } as unknown as MathRecognitionProvider;
    const pdf = { renderRegion: async () => new Uint8Array([1]) } as unknown as OpenedPdf;
    const item = { regions: [{ pageNumber: 5, box: { x: 0.05, y: 0.05, width: 0.9, height: 0.2 }, role: "PRIMARY" }] } as never;
    const withLayer = await recognizeItem(recognizer, pdf, item, () => new Date(0), [], async () => lines);
    expect(withLayer.latex).not.toContain("frac");
    const asSource = await recognizeItem(recognizer, pdf, item, () => new Date(0), [], async () => lines, undefined, 300, true);
    expect(asSource.latex).toContain("\\frac{1}{3}");
  });
});

describe("a conta em imagem", () => {
  it("a imagem pequena vira um trecho ilegível na linha dela, e o item vai à visão (a figura não a toma)", () => {
    const thirteen = items.find((item) => item.key === "QUESTION:2006.13")!;
    // A imagem da fórmula está no alto da p. 37, depois da quebra de página do enunciado.
    expect(thirteen.text).toContain("");
    expect(thirteen.needsMath).toBe(true);
    // A única figura do trecho é o gráfico da revisão (p. 34, 226 pt de altura); as contas em imagem não viram figura.
    expect(items.filter((item) => item.kind === "FIGURE").map((item) => item.key)).toEqual(["FIGURE:SECTION:CHAPTER:1:revisao:1"]);
  });

  it("o item só de texto continua na camada, sem visão", () => {
    const first = exam2008.find((item) => item.key === "QUESTION:2008.1.a")!;
    expect(first.needsMath).toBe(false);
  });

  it("a primeira linha da página não é cabeçalho: o livro não tem mobília", () => {
    const resolutions = buildProposal(pagesOf(answers, [27, 34, 35, 36, 37]), answers).items;
    expect(resolutions.map((item) => item.key)).toEqual(["ANSWER:2006.1:3", "ANSWER:2006.1:12", "ANSWER:2006.1:13", "ANSWER:2007.1:1"]);
  });
});

describe("o fim do texto", () => {
  it("o Gabarito não entra: a última questão do texto fecha antes dele", () => {
    const tail = buildProposal(pagesOf(book, [27, 310, 311]), book).items;
    expect(tail.some((item) => item.kind === "CHAPTER" && /Gabarito/.test(item.title ?? ""))).toBe(false);
    expect(tail.some((item) => /Obs\.: A = anulada/.test(item.text))).toBe(false);
  });
});

describe("as resoluções", () => {
  it("cada resolução é uma resposta do grupo ano.capítulo e o \"(0) Verdadeira.\" vira o \"a)\"", () => {
    const proposal = buildProposal(pagesOf(answers, [27, 34, 40, 41]), answers).items;
    expect(proposal.map((item) => item.key)).toEqual(["ANSWER:2008.1:1", "ANSWER:2008.1:8"]);
    expect(proposal[0]!.text).toMatch(/^a\) Verdadeira\./);
    expect(proposal[0]!.text).toMatch(/\n\nb\) Falsa\./);
  });
});

describe("os marcadores dos itens na leitura da visão", () => {
  it("o Ⓞ lido como $\\circ$ e os ①–④ (glifo ou \\textcircled) abrem pela letra", () => {
    const read = "Julgue:\n\n$\\circ$ Primeiro.\n\n① Segundo.\n\n\\textcircled{2} Terceiro.\n\n③ Quarto.\n\n④ Quinto.";
    expect(lettersOfMarks(read)).toBe("Julgue:\n\na) Primeiro.\n\nb) Segundo.\n\nc) Terceiro.\n\nd) Quarto.\n\ne) Quinto.");
  });

  it("a lista \\item que fecha o enunciado vira a) … e); o círculo no meio da frase fica", () => {
    const list = "Considere:\n\\begin{itemize}\n\\item um\n\\item dois\n\\item três\n\\end{itemize}";
    expect(lettersOfMarks(list)).toBe("Considere:\n\na) um\n\nb) dois\n\nc) três");
    expect(lettersOfMarks("A temperatura é $20^\\circ$ C.")).toBe("A temperatura é $20^\\circ$ C.");
  });

  it("o marcador no meio da linha abre parágrafo, e o \"a) [○]\" repetido deixa só a letra", () => {
    expect(lettersOfMarks("Julgue: Ⓞ Primeiro. ① Segundo.")).toBe("Julgue:\n\na) Primeiro.\n\nb) Segundo.");
    expect(lettersOfMarks("Podemos afirmar:\n\na) [○] Primeiro;\n\nb) [①] Segundo;")).toBe("Podemos afirmar:\n\na) Primeiro;\n\nb) Segundo;");
  });

  it("o mesmo círculo nos cinco itens vale a letra seguinte, e a letra entre $ volta a ser letra", () => {
    const same = "Julgue:\n\n$\\circ$ Um.\n\n$\\circ$ Dois.\n\n$\\circ$ Três.";
    expect(lettersOfMarks(same)).toBe("Julgue:\n\na) Um.\n\nb) Dois.\n\nc) Três.");
    expect(lettersOfMarks("a) Um.\n\n$b)$ Dois.\n\nc) Três.")).toBe("a) Um.\n\nb) Dois.\n\nc) Três.");
    expect(lettersOfMarks("Ⓞ Um. ③ Quatro.")).toBe("a) Um.\n\nd) Quatro.");
  });

  it("por pedaço (positional: false) só o marcador com dígito vira letra; o círculo repetido espera a leitura inteira", () => {
    const chunk = "$\\circ$ Um;\n\n② Três;";
    expect(lettersOfMarks(chunk, false)).toBe("$\\circ$ Um;\n\nc) Três;");
    // Na leitura inteira, a letra que já está no texto conta: o círculo depois do "b)" é o "c)".
    expect(lettersOfMarks("$\\circ$ Um;\n\nb) Dois;\n\n$\\circ$ Três;")).toBe("a) Um;\n\nb) Dois;\n\nc) Três;");
  });

  it("a linha inteira em matemática com a letra dentro ($a) E(X) = 0$) volta a abrir pela letra", () => {
    expect(lettersOfMarks("Julgue:\n\n$a) E(X) = 0$\n\n$b)$ Se $Y = cX,$ então $E(Y) = 0.$")).toBe("Julgue:\n\na) $E(X) = 0$\n\nb) Se $Y = cX,$ então $E(Y) = 0.$");
  });

  it("o círculo que abre a leitura (início do texto, sem linha antes) também vira a)", () => {
    expect(lettersOfMarks("$\\circ$ Primeiro;\n\n① Segundo;")).toBe("a) Primeiro;\n\nb) Segundo;");
  });

  it("o \\item[○] / \\item[①] da lista leva a letra do marcador", () => {
    const list = "Podemos afirmar:\n\\begin{itemize}\n  \\item[○] Um;\n  \\item[①] Dois;\n  \\item[③] Quatro;\n\\end{itemize}";
    expect(lettersOfMarks(list)).toBe("Podemos afirmar:\n\na) Um;\n\nb) Dois;\n\nd) Quatro;");
  });
});

describe("a visão que perdeu o marcador dos itens", () => {
  it("os ITEMs do perfil dizem qual parágrafo é cada item, e ele ganha a letra", () => {
    const read = "Considere a função:\n\n$f(x) = kxy$\n\n$\\text{Para que } f(x) \\text{ satisfaça as propriedades de uma densidade, } k = 6.$\n\n$\\text{A densidade marginal de } Y \\text{ é dada por } 3y^2.$";
    const items = ["a) Para que f(x) satisfaça as propriedades de uma densidade, k = 6.", "b) A densidade marginal de Y é dada por 3y^2."];
    const out = lettersFromItems(read, items);
    expect(out).toContain("\n\na) $\\text{Para que }");
    expect(out).toContain("\n\nb) $\\text{A densidade marginal");
    expect(out.startsWith("Considere a função:\n\n$f(x) = kxy$")).toBe(true);
  });

  it("sem achar todos os itens a leitura fica como veio", () => {
    expect(lettersFromItems("Um texto qualquer.\n\nOutro.", ["a) Isto não está aqui.", "b) Nem isto."])).toBe("Um texto qualquer.\n\nOutro.");
  });
});

describe("a resolução com a conta cortada ao meio (respostas da 5ª ed.)", () => {
  it("o fecho sem a abertura e a abertura sem o fecho do `$$` viram `\\[ … \\]`, e a resposta compila", () => {
    const cut = "Para isso:\n\n\\int _ { 0 } ^ { 1 } f ( x ) d x = { \\frac { 1 } { 4 } } = 1$$\n\n$$\\Rightarrow k = { \\frac { 1 } { 12 } } .$$\n\n$$f _ { Y } ( y ) = 2 y";
    expect(latexProblem(cut)).not.toBeNull();
    const fixed = anpecAnswerMath(cut);
    expect(latexProblem(fixed)).toBeNull();
    expect(fixed).not.toContain("$$");
  });

  it("o display cortado em duas linhas do mesmo parágrafo fecha e reabre", () => {
    const fixed = anpecAnswerMath("H _ { 0 } : \\mu = 0$$\n$$H _ { a } : \\mu \\neq 0");
    expect(latexProblem(fixed)).toBeNull();
  });

  it("a conta sem delimitador, o \\log colado e o marcador circulado são arrumados", () => {
    expect(latexProblem(anpecAnswerMath("Var(X) = E[Var(X \\mid Y)] + Var[E(X \\mid Y)]"))).toBeNull();
    expect(anpecAnswerMath("$\\logrenda$")).toContain("\\log renda");
    expect(anpecAnswerMath("② Verdadeira.")).toBe("(2) Verdadeira.");
  });

  it("o display que a visão cortou ao meio (só o fecho `\\]`, só a abertura `\\[`) ganha o par que falta (2013.4:7)", () => {
    const orphanClose = "a) Verdadeiro. A esperança será:\n\n\\left[ \\begin{array}{c} 2 \\\\ N-3 \\end{array} \\right] \\quad N-3 \\]\n\nb) Falsa.";
    expect(latexProblem(anpecAnswerMath(orphanClose))).toBeNull();
    const orphanOpen = "O viés será:\n\n\\[ \\text{Viés}[T] = \\theta - \\frac{N}{\\theta}\n\nc) Verdadeiro.";
    expect(latexProblem(anpecAnswerMath(orphanOpen))).toBeNull();
  });

  it("a conta solta que termina num display vazio `\\[  \\]` entra em matemática (2010.5:13)", () => {
    const loose = "\\rho = \\left( \\begin{bmatrix} 1 & 1 \\end{bmatrix} \\right)^{-1} \\begin{bmatrix} 5 \\\\ 0 \\end{bmatrix}\\[  \\]\n\n\\[ \\hat{\\beta} = 2 \\]";
    expect(latexProblem(anpecAnswerMath(loose))).toBeNull();
  });

  it("o parágrafo sem cifrão, com linhas de conta e uma frase com letra grega, vira matemática linha a linha (2011.7:11)", () => {
    const block = "(1+\\theta_1^2)^2\n\\theta_1^2 = 1\n\\theta_1 = 1\npois \\theta_1 > 0. Isso será um máximo global pois:\n\\lim \\frac{\\theta_1}{\\cdot} = 0";
    const fixed = anpecAnswerMath(block);
    expect(latexProblem(fixed)).toBeNull();
    expect(fixed).toContain("pois $\\theta_1$ > 0.");
  });

  it("o texto com conta correta e a frase comum ficam como estavam", () => {
    const fine = "a) Falsa. A densidade é $f(x) = \\int f(x,y)dy$.\n\nb) Verdadeira.";
    expect(anpecAnswerMath(fine)).toBe(fine);
  });
});

describe("o texto do fim do livro é Resolução, e não Resposta (ADR 0025)", () => {
  it("o perfil das respostas da 5ª ed. marca `answerField: solution`", () => {
    const resolutions = buildProposal(pagesOf(answers, [27, 34, 40, 41]), answers).items;
    expect(resolutions.every((item) => item.metadata["answerField"] === "solution")).toBe(true);
  });

  it("a aprovação escreve na Resolução da questão e das subquestões pela letra, e não toca na Resposta", () => {
    const item = {
      id: "i1",
      key: "ANSWER:2008.1:1",
      kind: "ANSWER",
      number: "1",
      originalLabel: "Questão 1",
      text: "a) Verdadeira. Porque sim.\n\nb) Falsa. Porque não.",
      latex: null,
      needsMath: false,
      metadata: { answerGroup: "2008.1", answerField: "solution" },
      reviewState: "APPROVED",
      documentNodeId: null,
      reviewedLatex: null,
      reviewedText: null,
      mathResult: null,
      regions: [],
      sortOrder: 1,
    } as unknown as ScanItem;
    const child = (letter: string) => ({ nodeId: `n-${letter}`, questionId: `q-${letter}`, label: `${letter})`, solutionLatex: "", answerLatex: "" });
    const plan = planAnswerApproval({
      items: [item],
      includeSuggested: true,
      book: {
        publicationId: "p",
        title: "Livro",
        questions: [{ nodeId: "n", questionId: "q", label: "1", chapter: null, inExercises: true, solutionLatex: "", answerLatex: "", group: "2008.1", children: [child("a"), child("b")] }],
      } as never,
    });
    expect(plan.skipped).toEqual([]);
    const parts = plan.steps.flatMap((step) => step.parts);
    expect(parts.map((part) => [part.nodeId, part.field])).toEqual([["n-a", "solution"], ["n-b", "solution"]]);
    expect(parts[0]!.answerLatex).toMatch(/^Verdadeira\./);
  });
});
