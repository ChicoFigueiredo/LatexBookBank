import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { romanToNumber } from "@modules/scan/domain/profiles/book-elon-curso-analise-v1";

/**
 * O *Curso de Análise* (vols. 1 e 2) e as *Soluções* da UFF, de páginas reais dos PDFs (`fixtures/scan/`):
 * - `elon-curso1.json`    — vol. 1, pp. 14–16 (abertura do capítulo I e a seção 1) e 41–43 (os "Exercícios" do capítulo);
 * - `elon-curso2.json`    — vol. 2, pp. 14–16 (abertura do capítulo I) e 80–81 (os "Exercícios", em blocos "§p." com itens "p.q.");
 * - `elon-solucoes.json`  — soluções, pp. 7–10: o capítulo 1 do Elon, a seção 1 e as "Questão N".
 */

const fixture = (name: string) => JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${name}.json`), "utf8")) as Record<string, RawPage[]>;
const build = (profileId: string, name: string): readonly DraftItem[] => {
  const profile = captureProfile(profileId)!;
  const pages = Object.values(fixture(name)).flat().map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
  return profile.buildItems!(pages);
};
const ofKind = (items: readonly DraftItem[], kind: string) => items.filter((item) => item.kind === kind);

describe("Curso de Análise, vol. 1", () => {
  const items = build("book-elon-curso-analise-v1", "elon-curso1");

  it("abre o capítulo I (romano) como capítulo 1, com o título", () => {
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Conjuntos e Funções");
  });

  it("lê a seção 1 e os exercícios do fim do capítulo, numerados de 1 em diante", () => {
    const section = ofKind(items, "SECTION")[0]!;
    expect(section.key).toBe("SECTION:1.1");
    expect(section.title).toBe("Conjuntos");
    const group = ofKind(items, "EXERCISE_GROUP")[0]!;
    expect(group.key).toBe("GROUP:1");
    const questions = ofKind(items, "QUESTION");
    expect(questions.map((q) => q.key).slice(0, 3)).toEqual(["QUESTION:1:1", "QUESTION:1:2", "QUESTION:1:3"]);
    expect(questions.every((q) => q.parentKey === "GROUP:1")).toBe(true);
    expect(questions[1]!.text).toMatch(/Enuncie e demonstre um resultado análogo/);
  });
});

describe("Curso de Análise, vol. 2", () => {
  const items = build("book-elon-curso-analise-2-v1", "elon-curso2");

  it("abre o capítulo I com o título em duas linhas", () => {
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Topologia do Espaço Euclidiano");
  });

  it("separa os exercícios em blocos \"§p.\" e usa a chave capítulo.bloco:número", () => {
    const groups = ofKind(items, "EXERCISE_GROUP").map((g) => g.key);
    expect(groups).toEqual(expect.arrayContaining(["GROUP:1.1", "GROUP:1.2"]));
    const first = ofKind(items, "QUESTION").find((q) => q.key === "QUESTION:1.1:1")!;
    expect(first.parentKey).toBe("GROUP:1.1");
    expect(first.text).toMatch(/^1\. Mostre que as operações usuais/);
  });
});

describe("numeração romana", () => {
  it("converte os capítulos", () => {
    expect([romanToNumber("I"), romanToNumber("IV"), romanToNumber("IX"), romanToNumber("XII")]).toEqual([1, 4, 9, 12]);
    expect(romanToNumber("abc")).toBeNull();
  });
});

describe("Soluções da UFF", () => {
  const items = build("book-elon-solucoes-uff-v1", "elon-solucoes");

  it("emite uma resolução por exercício, no grupo capítulo.seção", () => {
    expect(items.length).toBeGreaterThan(3);
    for (const item of items) {
      expect(item.kind).toBe("RESOLUTION");
      expect(["1.1", "1.2"]).toContain(item.metadata?.["resolutionGroup"]);
    }
    expect(items.map((i) => i.number)).toEqual(expect.arrayContaining(["1", "3", "4", "5"]));
  });

  it("junta \"Questão 1 a)\" e \"Questão 1 b)\" numa resolução só", () => {
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    const one = items.find((i) => i.number === "1")!;
    expect(one.text).toMatch(/Propriedade 1/);
    expect(one.text).toMatch(/Propriedade 2/);
  });
});
