import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { symbolOfGlyph } from "@modules/scan/domain/profiles/estatistica-anpec-symbols";
import { lettersOfResolution } from "@modules/scan/domain/profiles/book-anpec-estatistica-v1";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-anpec-estatistica-v1` e `book-anpec-estatistica-respostas-v1`: as provas da ANPEC (Moura e Souza, Elsevier).
 *
 * O fixture (`estatistica-anpec.json`) traz a abertura do Capítulo 1 (p. 31) e a Prova de 2003 (pp. 37 a 39, com as
 * questões 3, 9 e 12 e a resolução de cada uma), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-estatistica-v1")!;
const answers = captureProfile("book-anpec-estatistica-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estatistica-anpec.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (profile = book): PageModel[] => fixture["prova"]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const items = buildProposal(pagesOf(), book).items;

describe("os perfis da ANPEC", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("a estrutura das provas", () => {
  it("o capítulo, a revisão de conceitos e a prova do ano formam o grupo ano.capítulo", () => {
    expect(items.find((item) => item.kind === "CHAPTER")?.key).toBe("CHAPTER:1");
    expect(items.some((item) => item.kind === "SECTION" && item.key === "SECTION:CHAPTER:1:revisao")).toBe(true);
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:2003.1");
    expect(group.originalLabel).toBe("2003.1");
    expect(group.title).toBe("Prova de 2003");
  });

  it("cada Questão N vira questão com chave ano.questão, e a resolução não entra no enunciado", () => {
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.key)).toEqual(["QUESTION:2003.3", "QUESTION:2003.9", "QUESTION:2003.12"]);
    expect(questions.map((item) => item.originalLabel)).toEqual(["Questão 3", "Questão 9", "Questão 12"]);
    expect(items.some((item) => item.kind === "NOTE")).toBe(false);
    for (const question of questions) expect(question.text).not.toMatch(/Resolu[çc][ãa]o/);
  });

  it("os itens (0) a (4) são subquestões a) a e), com a chave da questão mais a letra", () => {
    const parts = items.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2003.9."));
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
    expect(parts.map((item) => item.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
  });

  it("o enunciado da questão também abre os itens pela letra, para o divisor reparti-los", () => {
    const nine = items.find((item) => item.key === "QUESTION:2003.9")!;
    expect(nine.text).toMatch(/\na\) /);
    expect(nine.text).toMatch(/\ne\) /);
    expect(nine.text).not.toMatch(/\(\d\)/);
  });

  it("a questão numérica não tem itens", () => {
    expect(items.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:2003.12."))).toHaveLength(0);
  });
});

describe("as resoluções", () => {
  const proposal = buildProposal(pagesOf(answers), answers).items;

  it("cada resolução é uma resposta do grupo ano.capítulo, com o número da questão", () => {
    expect(proposal.map((item) => item.key)).toEqual(["ANSWER:2003.1:3", "ANSWER:2003.1:9", "ANSWER:2003.1:12"]);
    for (const item of proposal) {
      expect(item.kind).toBe("ANSWER");
      expect(item.metadata["answerGroup"]).toBe("2003.1");
      expect(item.metadata["answersTo"]).toBe("QUESTION");
    }
  });

  it("o texto do livro é Resolução, e não Resposta (ADR 0025): `answerField: solution`", () => {
    // A Resposta vem só do gabarito oficial; sem a marca a aprovação gravava a resolução do livro em `answerLatex`.
    expect(proposal.length).toBeGreaterThan(0);
    expect(proposal.every((item) => item.metadata["answerField"] === "solution")).toBe(true);
  });

  it("o \"(0) Falso.\" vira o \"a)\" da questão, para a aprovação repartir pelas letras", () => {
    expect(lettersOfResolution("(0) Falso. Porque sim.\n\n(1) Verdadeiro.\n(2) Anulada.")).toBe("a) Falso. Porque sim.\n\nb) Verdadeiro.\n\nc) Anulada.");
    expect(lettersOfResolution("O item (4) está resolvido no capítulo anterior.")).toBe("O item (4) está resolvido no capítulo anterior.");
    const nine = proposal.find((item) => item.key === "ANSWER:2003.1:9")!;
    expect(nine.text).toMatch(/\n\na\) Falso\. Vamos/);
    expect(nine.text).toMatch(/\n\nb\) Falso\. Basta/);
    expect(nine.text).not.toMatch(/^Resolu/);
  });
});

describe("a fonte de símbolos sem Unicode", () => {
  it("o número do glifo da SymbolMT vira o símbolo: + − Σ ∩ β σ", () => {
    expect([14, 16, 166, 136, 69, 86].map(symbolOfGlyph)).toEqual(["+", "−", "∑", "∩", "β", "σ"]);
  });
});
