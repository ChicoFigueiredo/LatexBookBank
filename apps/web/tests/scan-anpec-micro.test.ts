import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decodeMicroText } from "@modules/scan/domain/profiles/book-anpec-micro-v1";
import { UNREADABLE_SYMBOL } from "@modules/scan/domain/symbol-fonts";
import { buildProposal } from "@modules/scan/domain/structure";
import { cutAtNextItem, cutStem, markerFreeGroups, questionLatex } from "@modules/scan/domain/approval-latex";
import { decideSubquestions } from "@modules/questions/domain/subquestion-split";

/**
 * `book-anpec-micro-v1` e `book-anpec-micro-respostas-v1`: *Questões ANPEC: Microeconomia*, 2ª ed. (Schmidt, Elsevier, 2012), em PDF
 * digital com a diagramação da 2ª ed. de Estatística. O fixture (`micro-anpec-2ed.json`) traz as pp. 31 e 32 (a abertura do
 * Capítulo 1 e a Prova de 2003), 33 e 34 (a questão 2 de 2003, com o item (4) que a camada abre com um espaço antes do marcador),
 * 55 e 56 (o fim de 2008), 62 (a questão 10 de 2008, com o gráfico), 94 e 95 ("Questão 01" de 2012), 154 (a conta em imagem), 362 e
 * 363 (o Gabarito) e 371 e 372 (o Material complementar), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-micro-v1")!;
const answers = captureProfile("book-anpec-micro-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/micro-anpec-2ed.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (profile = book, only?: readonly number[]): PageModel[] =>
  fixture["prova"]!.filter((raw) => only === undefined || only.includes(raw.pageNumber)).map((raw) => buildLinesWith(profile.decodeSpanText)(raw));

const first = buildProposal(pagesOf(book, [31, 32, 33, 34]), book).items;

describe("os perfis do livro de Microeconomia", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("a estrutura", () => {
  it("o capítulo 1 abre mesmo com o número de 90 pt na linha do título, e a prova de 2003 é o grupo 2003.1", () => {
    const chapter = first.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Teoria do Consumidor");
    expect(first.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(["GROUP:2003.1", "GROUP:2004.1"]);
    expect(first.filter((item) => item.kind === "QUESTION").map((item) => item.key)).toEqual(["QUESTION:2003.1", "QUESTION:2003.2", "QUESTION:2004.1"]);
  });

  it("a faixa decorativa do capítulo não é figura", () => {
    expect(buildProposal(pagesOf(book, [31, 32, 33]), book).items.some((item) => item.kind === "FIGURE")).toBe(false);
  });

  it("cada item (0) a (4) é a subquestão a) a e), com a letra no texto (também o que a camada abre com um espaço)", () => {
    const parts = first.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2003.2."));
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    expect(parts.map((item) => item.text.slice(0, 3))).toEqual(["a) ", "b) ", "c) ", "d) ", "e) "]);
    for (const item of first.filter((i) => i.kind === "ITEM")) expect(item.text).not.toMatch(/^\([0-4]\)/);
  });

  it("o enunciado do pai é só o comum (sem os itens nem a resolução), e a aprovação o junta aos itens com a letra da estrutura (ADR 0025)", () => {
    const question = first.find((item) => item.key === "QUESTION:2003.1")!;
    expect(question.metadata["stemOnly"]).toBe(1);
    expect(question.text).toMatch(/os preços:$/);
    expect(question.text).not.toMatch(/Resolu[çc][ãa]o|(^|\n)\s*[a-e]\)/);
    const parts = first.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2003.1."));
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);

    // A aprovação: o enunciado + um parágrafo por item, com a letra da estrutura; a leitura da visão pode errar o marcador (⓪ lido como ①).
    const scan = (draft: (typeof first)[number], index: number, mathResult: { latex: string } | null = null) =>
      ({ ...draft, id: draft.key, sortOrder: index, reviewState: "APPROVED", reviewedLatex: null, reviewedText: null, mathResult, proposed: { text: draft.text, latex: draft.latex }, metadata: draft.metadata }) as never;
    const children = parts.map((draft, index) => scan(draft, index + 1, index === 0 ? { latex: "① Ceteris paribus, as quantidades ótimas seriam alteradas se $U = 4 + 5x_1x_2$." } : index === 1 ? { latex: "\\begin{itemize}\n\\item[(1)] As preferências são convexas.\n\\end{itemize}" } : null));
    const latex = questionLatex(scan(question, 0), children, false);
    const decision = decideSubquestions({ type: "DISCURSIVE", statementLatex: latex.statementLatex, answerLatex: "", solutionLatex: "", options: [] });
    expect(decision.kind).toBe("split");
    if (decision.kind !== "split") return;
    expect(decision.parts.map((part) => part.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
    expect(decision.parts.every((part) => !part.bound)).toBe(true);
    expect(decision.parts[0]!.statementLatex).toMatch(/^Ceteris paribus/);
    expect(decision.parts[1]!.statementLatex).toBe("As preferências são convexas.");
    expect(decision.statementLatex).not.toMatch(/(^|\n)\s*[a-e]\)/);
    expect(decision.statementLatex).toMatch(/os preços:/);
  });

  it("o recorte que pega a linha do item seguinte é cortado nela, e \"(a + b)\" do gráfico não vira marcador de item", () => {
    expect(cutAtNextItem("Primeiro item, com $x$.\n\nb) Segundo item que vazou.", "a")).toBe("Primeiro item, com $x$.");
    // A letra anterior no começo de linha é a citação "(b)" quebrada no meio da frase; a resolução que o recorte alcançou não é do item.
    expect(cutAtNextItem("Supondo os dados do item\n\nb) , temos 6.", "d")).toBe("Supondo os dados do item b) , temos 6.");
    expect(cutAtNextItem("Quinto item.\n\nSolução:\n\nDados w.", "e")).toBe("Quinto item.");
    expect(cutStem("Julgue:\n\nb) A primeira linha do item vazou.")).toBe("Julgue:");
    expect(cutStem("Julgue as afirmativas (a ou b) abaixo.")).toBe("Julgue as afirmativas (a ou b) abaixo.");
    expect(markerFreeGroups("(a + b) é a redução; (a + b + d) é o aumento; $(c - e)$ fica.")).toBe("$(a + b)$ é a redução; $(a + b + d)$ é o aumento; $(c - e)$ fica.");
    const decision = decideSubquestions({ type: "DISCURSIVE", statementLatex: `Julgue:\n\na) Um.\n\nb) ${markerFreeGroups("(a + b) é a redução.")}\n\nc) Três.`, answerLatex: "", solutionLatex: "", options: [] });
    expect(decision.kind).toBe("split");
  });

  it("a questão numerada com zero à esquerda (\"Questão 01\") tem o número 1, e o rótulo fica como está", () => {
    const items = buildProposal(pagesOf(book, [31, 94, 95]), book).items;
    const question = items.find((item) => item.kind === "QUESTION" && item.originalLabel === "Questão 01")!;
    expect(question.number).toBe("1");
    expect(question.key).toBe("QUESTION:2012.1");
  });

  it("o gráfico da questão é figura, e a conta em imagem dentro da linha não é", () => {
    const q10 = buildProposal(pagesOf(book, [31, 55, 62]), book).items;
    // O fixture não traz a abertura da Prova de 2008: a questão 10 (p. 62) fica no último grupo aberto, o de 2003.
    expect(q10.filter((item) => item.kind === "FIGURE").map((item) => item.key)).toEqual(["FIGURE:QUESTION:2003.10:1"]);
    const ces = buildProposal(pagesOf(book, [31, 154]), book).items;
    expect(ces.some((item) => item.kind === "FIGURE")).toBe(false);
  });
});

describe("as fontes do livro", () => {
  it("os números circulados da Arial Unicode (glifos em \"tibetano\") são os marcadores (0) a (4)", () => {
    const arial = "OHMPCE+ArialUnicodeMS";
    expect(decodeMicroText(arial, "࿺\u0003")).toBe("(0)  ");
    expect(decodeMicroText(arial, "࿔")).toBe("(0) ");
    expect(["཰", "ཱ", "ི", "ཱི"].map((glyph) => decodeMicroText(arial, glyph))).toEqual(["(1) ", "(2) ", "(3) ", "(4) "]);
    expect(decodeMicroText(arial, "๒")).toBe(UNREADABLE_SYMBOL);
  });

  it("a SymbolMT sem tabela Unicode nunca vira caractere comum: o \"=\" e o \"∂\" chegam como espaço e letra", () => {
    expect(decodeMicroText("OHMPGM+SymbolMT", " w\u0010")).toBe(UNREADABLE_SYMBOL.repeat(3));
    expect(decodeMicroText("Symbol", "=")).toBe("=");
  });
});

describe("o fim do texto e a prova de 2002", () => {
  it("o Gabarito não entra, e a prova de 2002 reabre o capítulo 1 como CHAPTER:C1", () => {
    const tail = buildProposal(pagesOf(book, [31, 362, 363, 371, 372]), book).items;
    expect(tail.some((item) => /Obs\.: A = anulada/.test(item.text))).toBe(false);
    const chapters = tail.filter((item) => item.kind === "CHAPTER").map((item) => item.key);
    expect(chapters).toEqual(["CHAPTER:1", "CHAPTER:C1"]);
    expect(tail.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(["GROUP:2003.1", "GROUP:2002.1"]);
  });
});

describe("as resoluções", () => {
  it("cada resolução é uma resposta do grupo ano.capítulo, e o \"(0) Falso.\" vira o \"a)\"", () => {
    const proposal = buildProposal(pagesOf(answers, [31, 32]), answers).items;
    expect(proposal.map((item) => item.key)).toEqual(["ANSWER:2003.1:1"]);
    expect(proposal[0]!.text).toMatch(/^a\) Falso\./);
    expect(proposal[0]!.text).toMatch(/\n\nb\) Verdadeiro\./);
  });

  it("o texto do livro é Resolução, e não Resposta (ADR 0025): `answerField: solution`", () => {
    const proposal = buildProposal(pagesOf(answers, [31, 32]), answers).items;
    expect(proposal.length).toBeGreaterThan(0);
    expect(proposal.every((item) => item.metadata["answerField"] === "solution")).toBe(true);
  });
});
