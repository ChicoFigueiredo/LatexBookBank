import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { decodeElonText } from "@modules/scan/domain/elon-symbols";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { buildLinesWith, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import type { DraftItem } from "@modules/scan/domain/capture-profile";

/**
 * Os perfis da *Análise Real* de Elon Lages Lima. As páginas da fixture são recortes **reais** do volume 1
 * (`fixtures/scan/elon-analise.json`):
 * - `capitulo`   — pp. 12–22: o capítulo 1 inteiro (abertura, seções, exercícios em corpo de 9 pt com o número na margem);
 * - `figuras`    — pp. 74–78: a abertura do capítulo 6 e a página 78, com figuras vetoriais;
 * - `respostas`  — pp. 186–187: o capítulo "Sugestões e Respostas" (rótulo "p.q.").
 */

const livro = captureProfile("book-elon-analise-v1")!;
const respostas = captureProfile("book-elon-analise-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/elon-analise.json"), "utf8")) as Record<string, RawPage[]>;

const build = (profile: NonNullable<typeof livro>, name: string): readonly DraftItem[] =>
  profile.buildItems!(fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
const ofKind = (items: readonly DraftItem[], kind: string) => items.filter((item) => item.kind === kind);

describe("os perfis", () => {
  it("existem, com prompts de visão próprios", () => {
    expect(livro.version).toBe(1);
    expect(livro.kinds).toEqual(expect.arrayContaining(["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"]));
    expect(respostas.kinds).toEqual(["ANSWER"]);
    for (const name of ["elon-item", "elon-teoria", "elon-resposta"]) expect(visionPromptFor(name, "3")).toBeTruthy();
  });
});

describe("o livro", () => {
  it("abre o capítulo 1 e a seção 1 com o título certo", () => {
    const items = build(livro, "capitulo");
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toMatch(/Conjuntos Finitos e Infinitos/);
    const section = ofKind(items, "SECTION")[0]!;
    expect(section.parentKey).toBe("CHAPTER:1");
    expect(section.number).toBe("1");
    expect(section.title).toMatch(/números naturais/i);
  });

  it("lê os exercícios por grupo de seção, com a chave C.k:N, e os liga ao grupo", () => {
    const items = build(livro, "capitulo");
    const groups = ofKind(items, "EXERCISE_GROUP");
    expect(groups.map((g) => g.key)).toEqual(expect.arrayContaining(["GROUP:1.1", "GROUP:1.2", "GROUP:1.3", "GROUP:1.4"]));
    const first = ofKind(items, "QUESTION").find((q) => q.key === "QUESTION:1.1:1")!;
    expect(first.parentKey).toBe("GROUP:1.1");
    expect(first.text).toMatch(/Usando indução, prove/);
    // cada número aparece uma vez por grupo
    const keys = ofKind(items, "QUESTION").map((q) => q.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("mapeia o ℕ do MSBM e manda à visão todo item que ainda tem símbolo ilegível (se restar algum)", () => {
    const items = build(livro, "capitulo");
    expect(items.map((i) => i.text).join("\n")).toContain("ℕ");
    const perdidos = items.filter((i) => /[\uE000-\uF8FF\uFFFD]/u.test(i.text));
    for (const item of perdidos) expect(item.needsMath).toBe(true);
  });

  it("emite a figura vetorial como FIGURE com região ILLUSTRATION", () => {
    const figures = ofKind(build(livro, "figuras"), "FIGURE");
    expect(figures.length).toBeGreaterThan(0);
    for (const figure of figures) {
      expect(figure.regions.some((r) => r.role === "ILLUSTRATION")).toBe(true);
      expect(figure.pageNumber).toBe(78);
    }
  });

  it("pede à visão só o que a geometria não explicou, sempre com o prompt do Elon", () => {
    const items = build(livro, "capitulo");
    const asked = items.filter((i) => i.needsMath);
    expect(asked.length).toBeGreaterThan(0);
    for (const item of asked) expect(String(item.metadata?.["visionPrompt"] ?? "")).toMatch(/^elon-/);
    for (const item of items.filter((i) => !i.needsMath && i.latex !== null)) expect(item.latex).not.toMatch(/\?\?/);
  });
});

describe("as respostas", () => {
  it("lê o rótulo p.q. como a chave ANSWER:C.p:q e liga ao grupo do capítulo", () => {
    const items = build(respostas, "respostas");
    expect(items.length).toBeGreaterThan(10);
    const second = items.find((i) => i.key === "ANSWER:1.1:2")!;
    expect(second.kind).toBe("ANSWER");
    expect(second.metadata?.["answerGroup"]).toBe("1.1");
    expect(second.metadata?.["answersTo"]).toBe("QUESTION");
    expect(second.text).toMatch(/múltiplos de m maiores do que n/);
  });

  it("não repete chave e guarda o rótulo", () => {
    const items = build(respostas, "respostas");
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const item of items) expect(item.originalLabel).toMatch(/^\d+\.\d+\.$/);
  });
});

describe("os símbolos do CMSY e do MSBM", () => {
  it("lê as letras cursivas, o ℙ e a barra do ↦ em vez de marcá-los ilegíveis", () => {
    expect(decodeElonText("CMSY10", "P")).toBe("\u{1D4AB}");
    expect(decodeElonText("CMSY10", "F")).toBe("ℱ");
    expect(decodeElonText("MSBM10", "P")).toBe("ℙ");
    expect(decodeElonText("CMSY10", "7")).toBe("↦");
  });

  it("escreve as cursivas como \\mathcal e o ↦ como \\mapsto, e nunca como caixa com interrogação", () => {
    const latex = escapeLatexText(`${decodeElonText("CMSY10", "P")}(X) e ${decodeElonText("CMSY10", "C")} e ℱ e x ↦ y`);
    expect(latex).toContain("$\\mathcal{P}$(X)");
    expect(latex).toContain("$\\mathcal{C}$");
    expect(latex).toContain("$\\mathcal{F}$");
    expect(latex).toContain("$\\mapsto$");
    expect(latex).not.toContain("fbox");
  });
});
