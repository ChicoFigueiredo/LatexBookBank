import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { decideSubquestions } from "@modules/questions/domain/subquestion-split";
import { partialItemsSplit } from "@modules/scan/domain/partial-items-split";
import { itemizeLetterLists, lettersFromItems, lettersOfMarks } from "@modules/scan/domain/profiles/anpec-marcadores";
import { layerSymbols } from "@modules/scan/domain/profiles/book-anpec-estatistica-v1";
import { macGlyphChar, minionGlyphChar } from "@modules/scan/domain/profiles/anpec-macro-symbols";
import { buildProposal } from "@modules/scan/domain/structure";
import { UNREADABLE_SYMBOL } from "@modules/scan/domain/symbol-fonts";

/**
 * `book-anpec-macro-v1` e `book-anpec-macro-respostas-v1`: *Questões ANPEC: MacroEconomia* (2ª ed., 2012, Elsevier), PDF de InDesign. O fixture
 * (`anpec-macro-2ed.json`) traz as pp. 31 (abertura do Capítulo 1), 33 a 36 (a Prova de 2003 e a de 2004, a lista "a) … f)" do enunciado antes
 * dos itens, a resolução), 81 e 83 (a Questão 2 de 2008 recomeçando no capítulo 2, no item "(2)"), 188 e 191 (a Questão 11 de 2009, itens "(2)" e "(4)")
 * e 409 (a Prova de 2002, que marca o ⓪ com outro glifo), pelo mesmo leitor do pdf.js.
 */
const book = captureProfile("book-anpec-macro-v1")!;
const answers = captureProfile("book-anpec-macro-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/anpec-macro-2ed.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (only: readonly number[]): PageModel[] => fixture["prova"]!.filter((raw) => only.includes(raw.pageNumber)).map((raw) => buildLinesWith(book.decodeSpanText)(raw));
const first = buildProposal(pagesOf([31, 33, 34, 35, 36]), book).items;
const letters = (items: readonly { kind: string; key: string }[], prefix: string) => items.filter((item) => item.kind === "ITEM" && item.key.startsWith(prefix)).map((item) => item.key.slice(prefix.length));

describe("os perfis do livro de Macroeconomia", () => {
  it("estão registrados: o das questões e o das resoluções", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("as fontes sem Unicode", () => {
  it("TrueType em ordem do Mac: o glifo menos 29 é o ASCII, e ú, ç, õ, í têm o lugar delas", () => {
    expect(macGlyphChar(3)).toBe(" ");
    expect([..."GHPRGR"].map((char) => macGlyphChar(char.charCodeAt(0))).join("")).toBe("demodo");
    expect([126, 111, 125, 116].map(macGlyphChar).join("")).toBe("úçõí");
    expect([0x87, 0x8f, 0x92, 0x9b].map(macGlyphChar).join("")).toBe("•≠∞π");
    expect(macGlyphChar(2)).toBe(UNREADABLE_SYMBOL);
  });

  it("Minion Identity-H: o glifo menos 31 é o ASCII e o 't' é o marcador da lista", () => {
    expect([..."#BMBO"].map((char) => minionGlyphChar(char.charCodeAt(0))).join("")).toBe("Balan");
    expect(minionGlyphChar(0xce)).toBe("ç");
    expect(minionGlyphChar(0x74)).toBe("•");
    expect(minionGlyphChar(0x6f)).toBe(UNREADABLE_SYMBOL);
  });
});

describe("a estrutura", () => {
  it("o capítulo, a revisão de conceitos e a prova do ano abrem como na 2ª edição de Estatística", () => {
    const chapter = first.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Contas Nacionais");
    expect(first.some((item) => item.kind === "SECTION")).toBe(true);
    expect(first.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(["GROUP:2003.1", "GROUP:2004.1"]);
  });

  it("os itens (0) a (4), que a camada traz em tibetano, são as subquestões a) a e)", () => {
    expect(first.filter((item) => item.kind === "QUESTION").map((item) => item.key)).toEqual(["QUESTION:2003.1", "QUESTION:2004.1"]);
    expect(letters(first, "QUESTION:2003.1.")).toEqual(["a", "b", "c", "d", "e"]);
    expect(letters(first, "QUESTION:2004.1.")).toEqual(["a", "b", "c", "d", "e"]);
    const itemA = first.find((item) => item.key === "QUESTION:2003.1.a")!;
    expect(itemA.text).toMatch(/^a\) O PNB foi maior do que o PIB\./);
    // A lista "a) … f)" do enunciado (as operações do balanço) não é item: fica na questão, antes do "(0)".
    expect(first.find((item) => item.key === "QUESTION:2003.1")!.text).toMatch(/f\) O país recebeu capitais de curto prazo/);
  });

  it("a resolução sai do enunciado e a numeração das resoluções não vira item", () => {
    const question = first.find((item) => item.key === "QUESTION:2003.1")!;
    expect(question.text).not.toMatch(/Resolu[çc][ãa]o/);
    expect(first.some((item) => item.kind === "NOTE")).toBe(false);
  });
});

describe("a questão que a ANPEC divide por assunto", () => {
  const pieces = buildProposal(pagesOf([31, 81, 83]), book).items;
  it("o pedaço abre no item que cabe ao assunto, e a letra segue o número do item", () => {
    expect(letters(pieces, "QUESTION:2008.2.")).toEqual(["c", "d"]);
    expect(pieces.find((item) => item.key === "QUESTION:2008.2.c")!.text).toMatch(/^c\) Senhoriagem/);
  });

  it("itens crescentes e não consecutivos, o ⓪ com outro glifo e a linha que abre com um trecho vazio", () => {
    const both = buildProposal(pagesOf([31, 188, 191]), book).items;
    expect(letters(both, "QUESTION:2009.11.")).toEqual(["c", "e"]);
    // A resolução que abre direto em "(2) Verdadeiro." (sem o "Resolução:") não entra no enunciado do pedaço.
    expect(both.find((item) => item.key === "QUESTION:2009.11")!.text).not.toMatch(/Verdadeiro/);
    expect(both.find((item) => item.key === "QUESTION:2009.11.e")!.text).not.toMatch(/Verdadeiro/);
    expect(both.find((item) => item.key === "QUESTION:2009.11.c")!.text).toMatch(/^c\) Segundo o modelo/);
    const exam2002 = buildProposal(pagesOf([409]), book).items;
    expect(letters(exam2002, "QUESTION:2002.1.")).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("os itens na leitura da visão (ADR 0025: cada item é subquestão livre)", () => {
  const stem = "Julgue as afirmativas.";
  const reading = [
    stem,
    "⑩ Se $\\alpha = \\beta$, a variação do IPC mede o custo de vida.",
    "⑪ Se A e B são complementares, o IPC subestima a mudança.",
    "c) Se A e B são substitutos, o IPC superestima a mudança.",
    "d) Se A e B são complementos perfeitos, o IPC prevê a mudança.",
    "(4) Se A e B são substitutos perfeitos, o IPC subestima a mudança.",
  ].join("\n\n");

  it("o círculo lido como ⑩ ⑪ e a numeração (4) da camada viram as letras a) a e)", () => {
    const out = lettersOfMarks(reading);
    expect(out.split("\n\n").map((paragraph) => paragraph.slice(0, 2))).toEqual(["Ju", "a)", "b)", "c)", "d)", "e)"]);
  });

  it("a letra sozinha entre $ no meio da linha, depois do ponto, abre o parágrafo do item", () => {
    expect(lettersOfMarks("Julgue as afirmativas. $a)$ Se α = β, o IPC mede.\n\nb) Se A e B, o IPC subestima.")).toMatch(/afirmativas\.\n\na\) Se α/);
  });

  it("o divisor separa os cinco itens e a lista a) a f) do enunciado fica no pai, rotulada", () => {
    const withList = ["As operações no ano t:", "a) O país recebeu donativos.", "b) A renda enviada foi nula.", "c) O país importou equipamentos.", "Avalie. No ano t:", "a) O PNB foi maior do que o PIB.", "b) Os donativos exerceram impacto positivo.", "c) A importação não teve impacto algum.", "d) O saldo foi deficitário e equivalente a 15.", "e) Não houve variação de reservas cambiais."].join("\n\n");
    const itemTexts = ["a) O PNB foi maior do que o PIB.", "b) Os donativos exerceram impacto positivo.", "c) A importação não teve impacto algum.", "d) O saldo foi deficitário e equivalente a 15.", "e) Não houve variação de reservas cambiais."];
    const lettered = lettersFromItems(withList, itemTexts);
    expect(lettered).toContain("\\begin{itemize}\n\\item[a)] O país recebeu donativos.");
    const decision = decideSubquestions({ type: "DISCURSIVE", statementLatex: lettered, answerLatex: "", solutionLatex: "", options: [] });
    expect(decision.kind).toBe("split");
    if (decision.kind !== "split") return;
    expect(decision.parts.map((part) => part.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
    expect(decision.statementLatex).toContain("\\item[c)] O país importou equipamentos.");
    expect(decision.statementLatex).not.toContain("O PNB");
  });

  it("os itens que o livro junta numa linha só (b) … c) …) são separados antes de procurar", () => {
    const lettered = lettersFromItems("Julgue:\n\na) Um texto longo sobre moeda e juros. b) Outro texto longo sobre câmbio e preços.", ["a) Um texto longo sobre moeda e juros.", "b) Outro texto longo sobre câmbio e preços."]);
    expect(lettered.split("\n\n")).toHaveLength(3);
  });

  it("a questão numérica não tem item: os dados a) b) viram lista rotulada e o divisor não os toma por filhas", () => {
    const numeric = "Calcule o montante.\n\na) O público mantém 20%.\n\nb) Do total, os bancos mantêm 30%.\n\nPara marcação, multiplique por 40.";
    expect(decideSubquestions({ type: "DISCURSIVE", statementLatex: numeric, answerLatex: "", solutionLatex: "", options: [] }).kind).toBe("split");
    const safe = itemizeLetterLists(numeric);
    expect(safe).toContain("\\item[b)] Do total");
    expect(decideSubquestions({ type: "DISCURSIVE", statementLatex: safe, answerLatex: "", solutionLatex: "", options: [] }).kind).toBe("none");
  });

  it("o pedaço de questão (itens c e e, ou um d só) vira subquestões com a letra do item", () => {
    const piece = (letters: string[], text: string) => partialItemsSplit({ type: "DISCURSIVE", statementLatex: text, answerLatex: "", solutionLatex: "", options: [] }, letters);
    const two = piece(["c", "e"], "Julgue as afirmativas:\n\nc) Primeiro texto longo.\n\ne) Segundo texto longo.");
    expect(two?.kind === "split" && two.parts.map((part) => part.originalLabel)).toEqual(["c)", "e)"]);
    expect(two?.kind === "split" && two.statementLatex).toBe("Julgue as afirmativas:");
    const one = piece(["d"], "Julgue a afirmativa:\n\nd) Único texto longo.");
    expect(one?.kind === "split" && one.parts).toHaveLength(1);
    expect(piece(["a", "b"], "Julgue:\n\na) só um.")).toBeNull();
  });

  it("a letra repetida no enunciado (a lista dele e a dos itens, ou um a) perdido) cai na ocorrência certa", () => {
    const run = (text: string, letters: string[]) => partialItemsSplit({ type: "DISCURSIVE", statementLatex: text, answerLatex: "", solutionLatex: "", options: [] }, letters);
    const lost = run("a) Considere o modelo. Julgue:\n\na) Primeiro item longo.\n\nb) Segundo item longo.", ["a", "b"]);
    expect(lost?.kind === "split" && lost.statementLatex).toBe("Considere o modelo. Julgue:");
    expect(lost?.kind === "split" && lost.parts.map((part) => part.statementLatex)).toEqual(["Primeiro item longo.", "Segundo item longo."]);
    const inline = run("a) Com base nos modelos, julgue: a) O crescimento depende.\n\nb) O modelo básico.", ["a", "b"]);
    expect(inline?.kind === "split" && inline.parts.map((part) => part.originalLabel)).toEqual(["a)", "b)"]);
    expect(inline?.kind === "split" && inline.statementLatex).toBe("Com base nos modelos, julgue:");
    const twice = run("Dados:\n\na) a renda cresce.\n\nb) a taxa cai.\n\nJulgue:\n\na) Primeiro item.\n\nb) Segundo item.", ["a", "b"]);
    expect(twice?.kind === "split" && twice.statementLatex).toContain("Dados:");
    expect(twice?.kind === "split" && twice.parts[0]!.statementLatex).toBe("Primeiro item.");
  });
});

describe("a resolução que fica com o texto da camada (noteFromLayer)", () => {
  it("as peças de parêntese grandes, a seta, as ligaduras e as maiúsculas gregas iguais às latinas voltam a símbolos que o LaTeX aceita", () => {
    expect(layerSymbols("Y ⎛\n⎜\n⎝ P ⎞\n⎟\n⎠ ⎯ Ζ ﬁm œ ↓ ›")).toBe("Y ( P ) - Z fim oe $\\downarrow$ $>$");
  });
});
