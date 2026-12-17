import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { planAnswerApproval } from "@modules/scan/domain/answer-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-anpec-bittencourt-v1` e `book-anpec-bittencourt-respostas-v1`: *MacroEconomia: Provas da ANPEC resolvidas e comentadas, 1997 a 2006*
 * (Bittencourt, Ataliba e Suliano), PDF escaneado com camada de OCR do ABBYY. O fixture (`anpec-bittencourt.json`) traz as pp. 8 e 9 (a Prova de 2006, questões 1 e 2,
 * itens com veredito e comentário), 34 a 36 (as contas do comentário que abrem com "(3) = (1) + (2)", que não são item), 79 e 80 (a questão numérica com "Solução 1" e
 * "Solução 2", e a de 2005 que abre o item) e 95 e 96 ("Q U EST Ã O 12" com espaço entre as letras), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-bittencourt-v1")!;
const answers = captureProfile("book-anpec-bittencourt-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/anpec-bittencourt.json"), "utf8")) as { paginas: RawPage[] };
const pagesOf = (only: readonly number[]): PageModel[] => fixture.paginas.filter((raw) => only.includes(raw.pageNumber)).map((raw) => buildLines(raw));
const keys = (items: readonly { kind: string; key: string }[], kind: string) => items.filter((item) => item.kind === kind).map((item) => item.key);
// A abertura do capítulo não está no fixture: o perfil só varre o texto principal quando acha o capítulo; a zona vale do primeiro capítulo em diante.
const withChapter = (pages: PageModel[]): PageModel[] => [...pagesOf([7]), ...pages];

describe("os perfis do livro de Bittencourt", () => {
  it("estão registrados: o das questões e o dos comentários", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER", "FIGURE"]);
  });
});

describe("as questões", () => {
  const items = buildProposal(withChapter(pagesOf([8, 9])), book).items;

  it("a prova do ano e a questão abrem como \"ANPEC 2006\" e \"QUESTÃO 01\"", () => {
    expect(keys(items, "EXERCISE_GROUP")).toEqual(["GROUP:2006.1"]);
    expect(keys(items, "QUESTION")).toEqual(["QUESTION:2006.1", "QUESTION:2006.2"]);
  });

  it("cada item (0) a (4) é uma subquestão com a letra; o veredito e o comentário ficam fora", () => {
    expect(keys(items, "ITEM").filter((key) => key.startsWith("QUESTION:2006.1."))).toEqual(["QUESTION:2006.1.a", "QUESTION:2006.1.b", "QUESTION:2006.1.c", "QUESTION:2006.1.d", "QUESTION:2006.1.e"]);
    const question = items.find((item) => item.key === "QUESTION:2006.1")!;
    expect(question.text).toContain("a) ");
    expect(question.text).toContain("e) O deflator");
    expect(question.text).not.toMatch(/VERDADEIRO|FALSO|Referências/);
    expect(items.some((item) => item.kind === "NOTE")).toBe(false);
  });

  it("a questão não leva o rótulo \"QUESTÃO 01\" no texto", () => {
    expect(items.find((item) => item.key === "QUESTION:2006.1")!.text).not.toMatch(/QUEST/);
  });
});

describe("os itens que a camada de OCR estraga", () => {
  it("a conta do comentário (\"(3) = (1) + (2)\") não abre item: a prova de 1998 tem quatro itens", () => {
    const items = buildProposal(withChapter(pagesOf([33, 34, 35, 36])), book).items;
    expect(keys(items, "ITEM").filter((key) => key.startsWith("QUESTION:1998.15."))).toEqual(["QUESTION:1998.15.a", "QUESTION:1998.15.b", "QUESTION:1998.15.c", "QUESTION:1998.15.d"]);
  });

  it("\"Q U EST Ã O 12\", com espaço entre as letras, abre a questão", () => {
    const items = buildProposal(withChapter(pagesOf([80, 95, 96])), book).items;
    expect(keys(items, "QUESTION")).toContain("QUESTION:2005.12");
  });
});

describe("os comentários", () => {
  const found = buildProposal(withChapter(pagesOf([8, 9])), answers).items;

  it("um ANSWER por item, com a letra, no campo Resolução; o veredito abre o texto", () => {
    expect(found.map((item) => item.key)).toEqual(["ANSWER:2006.1:1:a", "ANSWER:2006.1:1:b", "ANSWER:2006.1:1:c", "ANSWER:2006.1:1:d", "ANSWER:2006.1:1:e", "ANSWER:2006.1:2:a"]);
    const first = found[0]!;
    expect(first.kind).toBe("ANSWER");
    expect(first.metadata["answerField"]).toBe("solution");
    expect(first.metadata["answerLetter"]).toBe("a");
    expect(first.metadata["answerGroup"]).toBe("2006.1");
    expect(first.text).toMatch(/^VERDADEIRO\. A Renda Nacional Bruta/);
    expect(first.text).toContain("Referências");
  });

  it("a conta vai à visão; a prosa fica com o texto da camada", () => {
    const byKey = new Map(found.map((item) => [item.key, item]));
    expect(byKey.get("ANSWER:2006.1:1:a")!.needsMath).toBe(false);
    expect(byKey.get("ANSWER:2006.1:1:d")!.needsMath).toBe(true);
  });

  it("a questão numérica tem um comentário só, com a \"Solução 1\" e a \"Solução 2\" juntas", () => {
    const numeric = buildProposal(withChapter(pagesOf([65, 79, 80])), answers).items.filter((item) => item.key.startsWith("ANSWER:"));
    const q14 = numeric.find((item) => item.key.endsWith(":14"))!;
    expect(q14.metadata["answerLetter"]).toBeUndefined();
    expect(q14.text).toMatch(/So[li]u[çc][ãa]o 2/);
    expect(q14.text).not.toMatch(/Macroeconomia •/);
  });
});

describe("a aprovação do comentário de cada item (ADR 0025)", () => {
  const comment = (letter: string): ScanItem =>
    ({
      id: `i-${letter}`,
      key: `ANSWER:2006.1:1:${letter}`,
      kind: "ANSWER",
      number: "1",
      originalLabel: `Questão 1, item ${letter})`,
      text: `FALSO. Comentário do item ${letter}.`,
      latex: `FALSO. Comentário do item ${letter}.`,
      needsMath: false,
      metadata: { answerGroup: "2006.1", answerField: "solution", answerLetter: letter },
      reviewState: "APPROVED",
      documentNodeId: null,
      reviewedLatex: null,
      reviewedText: null,
      mathResult: null,
      regions: [],
      sortOrder: letter.charCodeAt(0),
    }) as unknown as ScanItem;
  const child = (letter: string) => ({ nodeId: `n-${letter}`, questionId: `q-${letter}`, label: `${letter})`, solutionLatex: "", answerLatex: "" });
  const book = (letters: string[]) =>
    ({ publicationId: "p", title: "Livro", questions: [{ nodeId: "n", questionId: "q", label: "1", chapter: null, inExercises: true, solutionLatex: "", answerLatex: "", group: "2006.1", children: letters.map(child) }] }) as never;

  it("cada comentário vai só à Resolução da subquestão da letra dele, sem tocar na Resposta", () => {
    const plan = planAnswerApproval({ items: [comment("a"), comment("b"), comment("c")], includeSuggested: true, book: book(["a", "b", "c"]) });
    expect(plan.skipped).toEqual([]);
    const parts = plan.steps.flatMap((step) => step.parts);
    expect(parts.map((part) => [part.nodeId, part.field])).toEqual([["n-a", "solution"], ["n-b", "solution"], ["n-c", "solution"]]);
    expect(parts[1]!.answerLatex).toBe("FALSO. Comentário do item b.");
  });

  it("a questão que não tem a subquestão da letra deixa o comentário de fora, com o motivo", () => {
    const plan = planAnswerApproval({ items: [comment("a"), comment("d")], includeSuggested: true, book: book(["a", "b"]) });
    expect(plan.steps.flatMap((step) => step.parts.map((part) => part.nodeId))).toEqual(["n-a"]);
    expect(plan.skipped.map((entry) => entry.reason)).toEqual([expect.stringContaining("não tem a subquestão d)")]);
  });
});
