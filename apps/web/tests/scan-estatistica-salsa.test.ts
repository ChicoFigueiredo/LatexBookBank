import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * `book-salsa-estatistica-v1`: *Probabilidade e Estatística*, de Salsa e Moreira (EDUFRN).
 *
 * As páginas do fixture (`estatistica-salsa.json`) saem do PDF digital pelo mesmo leitor do pdf.js: a
 * abertura da Aula 1 (p. 9), a Atividade 1 (pp. 16–17), os Exemplos 1 a 3 (pp. 21–23) e a Autoavaliação
 * (pp. 30–31, com o número da questão em 20 pt na margem).
 */
const book = captureProfile("book-salsa-estatistica-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estatistica-salsa.json"), "utf8")) as Record<string, RawPage[]>;
const pages: PageModel[] = fixture["aula"]!.map((raw) => buildLinesWith(book.decodeSpanText)(raw));
const items = buildProposal(pages, book).items;

describe("o perfil do Salsa e Moreira", () => {
  it("está registrado como livro", () => {
    expect(book.documentKind).toBe("BOOK");
  });

  it("a aula vira capítulo, com a chave do número da aula", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER");
    expect(chapter?.key).toBe("CHAPTER:1");
  });

  it("a Atividade vira questão com chave aula.AT + número, e as partes a), b) são subquestões", () => {
    const activity = items.find((item) => item.key === "QUESTION:1.AT:1");
    expect(activity?.kind).toBe("QUESTION");
    const parts = items.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:1.AT:1."));
    expect(parts.map((item) => item.key)).toEqual(["QUESTION:1.AT:1.a", "QUESTION:1.AT:1.b"]);
  });

  it("os exemplos viram itens de teoria com a chave aula.n", () => {
    expect(items.filter((item) => item.kind === "EXAMPLE").map((item) => item.key)).toEqual(["EXAMPLE:1.1", "EXAMPLE:1.2", "EXAMPLE:1.3"]);
  });

  it("a Autoavaliação é um grupo, e o número de 20 pt na margem faz de cada enunciado uma questão aula.AV + número", () => {
    expect(items.some((item) => item.key === "GROUP:1.AV" && item.kind === "EXERCISE_GROUP")).toBe(true);
    const questions = items.filter((item) => item.kind === "QUESTION" && item.key.includes(".AV:"));
    expect(questions.map((item) => item.key)).toEqual(["QUESTION:1.AV:1", "QUESTION:1.AV:2", "QUESTION:1.AV:3", "QUESTION:1.AV:4"]);
    // O número da margem não rouba o primeiro verso do enunciado.
    expect(questions[0]!.text).toMatch(/^1\.\s*De um baralho/);
  });

  it("as partes da Autoavaliação seguem a letra", () => {
    const parts = items.filter((item) => item.kind === "ITEM" && item.key.startsWith("QUESTION:1.AV:2."));
    expect(parts.map((item) => item.key.slice(-1))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("a chave de cada item é única", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("a Atividade dentro do quadro vermelho", () => {
  const boxed = buildProposal(fixture["caixa"]!.map((raw) => buildLinesWith(book.decodeSpanText)(raw)), book).items;

  it("o enunciado acaba na borda do quadro, e o texto da aula que vem depois é teoria", () => {
    const activity = boxed.find((item) => item.kind === "QUESTION")!;
    expect(activity.text).toMatch(/Apresente graficamente/);
    expect(activity.text).not.toMatch(/Em relação ao exemplo 3/);
    const after = boxed.find((item) => item.kind === "CONTENT" && /Em relação ao exemplo 3/.test(item.text));
    expect(after).toBeDefined();
  });
});

