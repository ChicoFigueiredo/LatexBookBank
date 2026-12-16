import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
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
