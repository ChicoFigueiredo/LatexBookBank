import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage, type TextSpan } from "@modules/scan/domain/page";
import { readElonPage } from "@modules/scan/domain/profiles/elon-layout";
import { captureProfile } from "@modules/scan/domain/profiles";
import { composeSpacingAccents } from "@modules/scan/domain/text";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * A *Álgebra Linear* e a *Geometria Analítica e Álgebra Linear* de Elon Lages Lima, de páginas reais dos PDFs
 * (`fixtures/scan/`):
 * - `elon-algebra-linear.json`: `capitulo` (pp. 12–19, a seção 1 inteira), `exercicios11` (pp. 151–152: itens com número sem o
 *   ponto, "11.2"), `erro` (pp. 183–184: o "11.17." impresso por engano no capítulo 13) e `apendice` (pp. 332–334);
 * - `elon-geometria-analitica.json`: `capitulo` (pp. 14–19, a seção 1 e a abertura da 2) e `exercicios` (pp. 305–307).
 */

const algebra = captureProfile("book-elon-algebra-linear-v1")!;
const geometria = captureProfile("book-elon-geometria-analitica-v1")!;
const read = (name: string) => JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${name}.json`), "utf8")) as Record<string, RawPage[]>;
const alg = read("elon-algebra-linear");
const geo = read("elon-geometria-analitica");
const build = (profile: NonNullable<typeof algebra>, pages: readonly RawPage[]): readonly DraftItem[] =>
  profile.buildItems!(pages.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
const ofKind = (items: readonly DraftItem[], kind: string) => items.filter((item) => item.kind === kind);

describe("os perfis", () => {
  it("existem, com prompts de visão próprios (com matriz)", () => {
    for (const profile of [algebra, geometria]) {
      expect(profile.version).toBe(1);
      expect(profile.kinds).toEqual(expect.arrayContaining(["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"]));
    }
    expect(visionPromptFor("alglin-item", "1.1")).toMatch(/bmatrix/);
    expect(visionPromptFor("alglin-teoria", null)).toMatch(/bmatrix/);
  });

  it("reconhecem o próprio livro e não o do outro", () => {
    const pagesOf = (pages: readonly RawPage[]) => pages.map((raw) => buildLinesWith(algebra.decodeSpanText)(raw));
    expect(algebra.score(pagesOf(alg["capitulo"]!)).score).toBeGreaterThan(0.1);
    expect(algebra.score(pagesOf(geo["capitulo"]!)).score).toBe(0);
  });
});

describe("Álgebra Linear", () => {
  const items = build(algebra, alg["capitulo"]!);

  it("abre a seção 1 com o título e acentua a cedilha que vem em outro trecho", () => {
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Espaços Vetoriais");
    const text = items.map((i) => i.text).join("\n");
    expect(text).toMatch(/operações/);
    expect(text).toMatch(/números/);
    expect(text).not.toMatch(/c¸|n úmero|s ão /);
  });

  it("lê os 21 exercícios do bloco, com a chave S:N, e não perde nenhum", () => {
    const group = ofKind(items, "EXERCISE_GROUP")[0]!;
    expect(group.key).toBe("GROUP:1");
    const questions = ofKind(items, "QUESTION");
    expect(questions.map((q) => q.key)).toEqual(Array.from({ length: 21 }, (_, k) => `QUESTION:1:${k + 1}`));
    expect(questions[4]!.originalLabel).toBe("1.5.");
    expect(questions[4]!.number).toBe("1.5");
    expect(questions.every((q) => q.parentKey === "GROUP:1")).toBe(true);
    expect(questions[4]!.text).toMatch(/^1\.5\. Dados u = \(1, 2, 3\)/);
  });

  it("manda à visão o exercício com matriz (colchete alto), e só ele", () => {
    const byKey = new Map(ofKind(items, "QUESTION").map((q) => [q.key, q]));
    expect(byKey.get("QUESTION:1:1")!.needsMath).toBe(true);
    expect(byKey.get("QUESTION:1:3")!.needsMath).toBe(true);
    expect(byKey.get("QUESTION:1:1")!.metadata["visionPrompt"]).toBe("alglin-item");
    expect(byKey.get("QUESTION:1:5")!.needsMath).toBe(false);
    expect(byKey.get("QUESTION:1:1")!.metadata["digitalGuard"]).toBe(1);
  });

  it("lê o número sem ponto ('11.2') e a margem da página que muda, sem perder o item 11.2 a 11.7", () => {
    const eleven = ofKind(build(algebra, alg["exercicios11"]!), "QUESTION");
    expect(eleven.map((q) => q.key).slice(0, 4)).toEqual(["QUESTION:11:1", "QUESTION:11:2", "QUESTION:11:3", "QUESTION:11:4"]);
    expect(eleven[1]!.text).toMatch(/^11\.2\. Use o exercício anterior/);
    expect(eleven[1]!.text).not.toMatch(/^11\.2\. \./);
  });

  it("o '11.17.' impresso por engano numa página do capítulo 13 não abre exercício", () => {
    const keys = ofKind(build(algebra, alg["erro"]!), "QUESTION").map((q) => q.key);
    expect(keys.some((key) => key.includes("#"))).toBe(false);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("QUESTION:13:29");
  });

  it("o Apêndice vira a seção 23, com os subtítulos A1., A2.", () => {
    const items23 = build(algebra, alg["apendice"]!);
    expect(ofKind(items23, "CHAPTER")[0]!.key).toBe("CHAPTER:23");
    expect(ofKind(items23, "CHAPTER")[0]!.title).toMatch(/^Apêndice: A Forma Canônica de Jordan$/);
    expect(ofKind(items23, "SECTION").map((s) => s.key)).toContain("SECTION:23.A1");
  });
});

describe("Geometria Analítica e Álgebra Linear", () => {
  const items = build(geometria, geo["capitulo"]!);

  it("abre a seção 1 e a 2, sem subtítulos", () => {
    expect(ofKind(items, "CHAPTER").map((c) => c.key)).toEqual(["CHAPTER:1", "CHAPTER:2"]);
    expect(ofKind(items, "CHAPTER")[0]!.title).toBe("Coordenadas na Reta");
    expect(ofKind(items, "SECTION")).toHaveLength(0);
  });

  it("lê os exercícios da seção 1, de 1 a 9, com as partes (i)–(iv) dentro do 9", () => {
    const questions = ofKind(items, "QUESTION");
    expect(questions.map((q) => q.key)).toEqual(Array.from({ length: 9 }, (_, k) => `QUESTION:1:${k + 1}`));
    expect(questions[8]!.text).toMatch(/\(i\)/);
    expect(questions[8]!.text).toMatch(/\(iv\)/);
  });
});

describe("acentos soltos do TeX", () => {
  const span = (text: string, x0: number, x1: number): TextSpan => ({ text, x0, x1, y0: 100, y1: 110, baseline: 108, size: 10.9, fontName: "NewCenturySchlbk-Roman", bold: false, italic: false, math: false });
  const spoken = (...parts: [string, number, number][]): string => {
    const page = { pageNumber: 1, width: 453, height: 652, lines: [{ id: "p1-l0", x0: 0, x1: 400, y0: 100, y1: 110, spans: parts.map(([t, a, b]) => span(t, a, b)) }] } as unknown as PageModel;
    return readElonPage(page).spans.map((s) => s.text).join("");
  };

  it("compõe o acento que vem no fim de um trecho com a letra do outro", () => {
    expect(composeSpacingAccents("¸co")).toBe("ço");
    expect(spoken(["veja os Corol ´", 40, 100], ["arios 1 e 2", 96, 150])).toBe("veja os Corolários 1 e 2");
    expect(spoken(["a matriz é diagonaliz ´", 40, 140], ["avel", 136, 160])).toBe("a matriz é diagonalizável");
    expect(spoken(["ele ser ˜", 40, 80], ["ao ", 76, 90])).toContain("serão");
    expect(spoken(["isto ´", 40, 80], ["e ortogonal", 76, 130])).toContain("isto é ortogonal");
    expect(spoken(["uma ´", 40, 80], ["unica", 76, 100])).toContain("uma única");
  });
});
