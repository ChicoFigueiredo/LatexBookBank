import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { decodeStockWatsonText } from "@modules/scan/domain/profiles/estat-symbols-stock-watson";
import { zonesOf } from "@modules/scan/domain/profiles/book-stock-watson-v1";
import { UNREADABLE_SYMBOL } from "@modules/scan/domain/symbol-fonts";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * *Introduction to Econometrics* (Stock e Watson, 4ª ed.): `book-stock-watson-v1`.
 *
 * As páginas da fixture são recortes **reais** do PDF, lidos pelo leitor do pdf.js (`fixtures/scan/estat-stock-watson.json`):
 * `cap1` (pp. 46, 47, 56, 57 do PDF: abertura do capítulo 1, a seção 1.1, o Key Concept 1.1, Summary e Review the Concepts),
 * `cap2` (58, 63, 64: capítulo 2, seção 2.2 com dois Key Concepts) e `listas` (58, 95, 96, 97, 102, 103: as listas do fim do
 * capítulo 2 e os apêndices).
 */

const profile = captureProfile("book-stock-watson-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-stock-watson.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const itemsOf = (name: string) => buildProposal(pagesOf(name), profile).items;

describe("a estrutura do texto", () => {
  const items = itemsOf("cap1");

  it("o capítulo vem do título de 24 pt e do número de 55 pt, em qualquer ordem das três linhas", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Economic Questions and Data");
    const second = itemsOf("cap2").find((item) => item.kind === "CHAPTER")!;
    expect(second.number).toBe("2");
    expect(second.title).toBe("Review of Probability");
  });

  it("a seção \"1.1\" (número de 21 pt e título de 16 pt na mesma linha) e as subseções de 13 pt", () => {
    const section = items.find((item) => item.kind === "SECTION" && item.number === "1.1")!;
    expect(section.title).toBe("Economic Questions We Examine");
    expect(items.filter((item) => item.kind === "SUBSECTION").map((item) => item.title)).toContain("Question #1: Does Reducing Class Size Improve Elementary School Education?");
  });

  it("o Key Concept é uma nota com número e título, e o resumo e os termos são seções", () => {
    const note = items.find((item) => item.kind === "NOTE")!;
    expect(note.originalLabel).toBe("Key Concept 1.1");
    expect(note.title).toBe("Cross-Sectional, Time Series, and Panel Data");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.title)).toEqual(expect.arrayContaining(["Summary", "Key Terms"]));
  });

  it("a prosa pura fica na camada, em LaTeX escapado, sem visão", () => {
    const content = items.filter((item) => item.kind === "CONTENT");
    expect(content.length).toBeGreaterThan(10);
    expect(content.every((item) => !item.needsMath && item.latex !== null)).toBe(true);
  });
});

describe("as listas de exercícios", () => {
  const items = itemsOf("listas");
  const groups = items.filter((item) => item.kind === "EXERCISE_GROUP");

  it("Review the Concepts, Exercises e Empirical Exercises são três listas, e o código da lista está na chave", () => {
    expect(groups.map((group) => group.key)).toEqual(["GROUP:2.R", "GROUP:2.X", "GROUP:2.E"]);
  });

  it("a numeração repete entre as listas e as chaves não colidem (2.1 da revisão e 2.1 dos exercícios)", () => {
    const keys = items.filter((item) => item.kind === "QUESTION").map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(["QUESTION:2.R:1", "QUESTION:2.X:1", "QUESTION:2.X:7", "QUESTION:2.E:1"]));
    const labels = items.filter((item) => item.kind === "QUESTION" && item.key === "QUESTION:2.E:1").map((item) => item.originalLabel);
    expect(labels).toEqual(["E2.1"]);
  });

  it("as partes a., b. do exercício são linhas do próprio item, e a conta empilhada vai à visão", () => {
    const first = items.find((item) => item.key === "QUESTION:2.X:1")!;
    expect(first.text).toMatch(/\(a\) Derive the probability distribution/);
    const half = items.find((item) => item.key === "QUESTION:2.X:8")!;
    expect(half.needsMath).toBe(true);
    expect(half.metadata["visionPrompt"]).toBe("estat-sw-item");
  });

  it("o rótulo do exercício não entra na fórmula quando a camada lê o item", () => {
    const item = items.find((item) => item.key === "QUESTION:2.X:3")!;
    expect(item.needsMath).toBe(false);
    expect(item.latex).toMatch(/^2\.3 Using the random variables \$X\$ and \$Y\$/);
  });

  it("os apêndices do capítulo são seções, e o texto \"MyLab Economics\" não entra no livro", () => {
    expect(items.filter((item) => item.kind === "SECTION" && /^A2\./.test(item.number ?? "")).map((item) => item.number)).toEqual(["A2.1"]);
    expect(items.some((item) => /MyLab Economics/.test(item.text))).toBe(false);
  });
});

describe("o decodificador das fontes PearsonMATHPRO", () => {
  it("decodifica o que ficou sem dúvida e deixa o resto ilegível", () => {
    expect(decodeStockWatsonText("PearsonMATHPRO18", "12")).toBe("()");
    expect(decodeStockWatsonText("PearsonMATHPRO02", "…")).toBe("≤");
    expect(decodeStockWatsonText("PearsonMATHPRO01", "m")).toBe("μ");
    expect(decodeStockWatsonText("PearsonMATHPRO03", "n")).toBe("\u0302");
    expect(decodeStockWatsonText("PearsonMATHPRO03", "N")).toBe(UNREADABLE_SYMBOL);
    expect(decodeStockWatsonText("TimesTenLTStd-Roman", "abc")).toBeNull();
  });
});

describe("as zonas", () => {
  it("o texto começa no capítulo 1 e as tabelas estatísticas do fim são ignoradas", () => {
    const zones = zonesOf(pagesOf("cap1"));
    expect(zones.some((zone) => zone.label === "Text" && zone.from === 46)).toBe(true);
  });
});
