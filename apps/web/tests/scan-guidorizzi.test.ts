import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { restoreLigatures } from "@modules/scan/domain/profiles/guidorizzi-ligatures";
import { exampleHeading, exercisesHeading, readGuidorizziPage, renderLine, sectionHeading } from "@modules/scan/domain/profiles/guidorizzi-layout";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * O perfil de *Um Curso de Cálculo* (Guidorizzi, 6ª ed.), do PDF digital. As páginas da fixture são recortes
 * **reais** dos volumes (`fixtures/scan/guidorizzi.json`):
 * - `abertura`  — vol. 1, pp. 120–121: o capítulo 3 (número e título em imagem) e a seção 3.1;
 * - `exemplos`  — vol. 1, pp. 126–127: "Exemplo N", a derivada com apóstrofo, expoente e fração em imagem;
 * - `exercicios`— vol. 1, pp. 141–143: "Exercícios 3.2", 25 exercícios com letras e imagens de fórmula;
 * - `numeroemimagem` — vol. 1, pp. 160–161: exercícios 3 e 4 com o número dentro da imagem;
 * - `v4`         — vol. 4, pp. 36–37: o PDF do Acrobat, em que quase todo o exercício é imagem.
 */

const profile = captureProfile("book-guidorizzi-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/guidorizzi.json"), "utf8")) as Record<string, RawPage[]>;

const pages = (name: string) => fixture[name]!.map((raw) => buildLines(raw));
const propose = (name: string) => buildProposal(pages(name), profile).items;
const ofKind = (items: readonly ProposedItem[], kind: string) => items.filter((item) => item.kind === kind);
const question = (items: readonly ProposedItem[], number: string) => items.find((item) => item.kind === "QUESTION" && item.number === number)!;

describe("o perfil", () => {
  it("emite teoria, exercícios e pede à visão com prompts próprios", () => {
    expect(profile.version).toBe(1);
    expect(profile.settings.emitContent).toBe(true);
    expect(profile.kinds).toEqual(expect.arrayContaining(["CHAPTER", "SECTION", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "CONTENT", "FIGURE"]));
    for (const name of ["guidorizzi-item", "guidorizzi-texto", "guidorizzi-formula", "guidorizzi-resposta"]) {
      expect(visionPromptFor(name, "3")).toBeTruthy();
    }
    expect(visionPromptFor("guidorizzi-item", "3")).toContain('"3."');
  });

  it("reconhece o livro pelo Exemplo em Myriad, pelo Exercícios N.M e pelo número em Arial", () => {
    expect(profile.score(pages("exercicios")).score).toBeGreaterThan(0.3);
    expect(profile.score(pages("exemplos")).score).toBeGreaterThan(0.3);
  });
});

describe("a página lida", () => {
  it("acha o título da seção (o número e o nome vêm em duas linhas) e o Exercícios N.M", () => {
    const read = readGuidorizziPage(pages("abertura")[0]!);
    expect(read.lines.map(sectionHeading).filter(Boolean)).toEqual([{ number: "3.1", title: "Introdução" }]);
    const ex = readGuidorizziPage(pages("exercicios")[0]!);
    expect(ex.lines.map(exercisesHeading).filter(Boolean)).toEqual(["3.2"]);
  });

  it("acha o Exemplo N", () => {
    const read = readGuidorizziPage(pages("exemplos")[0]!);
    expect(read.lines.map(exampleHeading).filter(Boolean)).toEqual(["4", "5"]);
  });

  it("refaz o expoente e o índice pela linha de base, e o apóstrofo vira o primo", () => {
    const read = readGuidorizziPage(pages("exemplos")[0]!);
    const latex = read.lines.map((line) => renderLine(line).latex).join("\n");
    expect(latex).toContain("f(x) = x^{2}");
    expect(latex).toContain("f'(1)");
  });

  it("devolve a ligadura que o pdf.js perde nos trechos em Myriad", () => {
    expect(restoreLigatures("Denição de gráco")).toBe("Definição de gráfico");
    expect(restoreLigatures("final")).toBe("final");
  });
});

describe("a estrutura", () => {
  it("o capítulo vem da seção 3.1 (a abertura é imagem), e a seção traz o título", () => {
    const items = propose("abertura");
    const chapter = ofKind(items, "CHAPTER")[0]!;
    expect(chapter.number).toBe("3");
    const section = ofKind(items, "SECTION")[0]!;
    expect([section.number, section.title]).toEqual(["3.1", "Introdução"]);
    expect(section.parentKey).toBe(chapter.key);
  });

  it("cada Exemplo N é um nó da seção, e a teoria dele fica embaixo", () => {
    const items = propose("exemplos");
    const examples = ofKind(items, "EXAMPLE");
    expect(examples.map((e) => e.number)).toEqual(["4", "5", "6"]);
    const body = items.filter((item) => item.kind === "CONTENT" && item.parentKey === examples[0]!.key);
    expect(body.length).toBeGreaterThan(0);
    expect(body.map((item) => item.latex ?? item.text).join(" ")).toContain("f(x) = x^{2}");
  });
});

describe("os exercícios", () => {
  const items = propose("exercicios");
  const group = ofKind(items, "EXERCISE_GROUP")[0]!;

  it("a lista Exercícios 3.2 tem os 25 exercícios, em ordem, sem salto", () => {
    expect(group.number).toBe("3.2");
    const questions = ofKind(items, "QUESTION").filter((item) => item.parentKey === group.key);
    expect(questions.map((item) => item.number)).toEqual(Array.from({ length: 25 }, (_, i) => String(i + 1)));
    expect(group.confidenceParts["continuity"]).toBeGreaterThan(0.9);
  });

  it("a chave é capítulo.seção + número", () => {
    expect(question(items, "4").key).toBe("QUESTION:3.2:4");
    expect(question(items, "24").key).toBe("QUESTION:3.2:24");
  });

  it("o exercício só de texto sai da camada, sem visão, com o expoente refeito", () => {
    const q = question(items, "3");
    expect(q.needsMath).toBe(false);
    expect(q.latex).toContain("x^{n}");
    expect(q.latex).toMatch(/^3\./);
  });

  it("o exercício com imagem de fórmula vai à visão só na faixa da imagem, com a guarda digital", () => {
    const q = question(items, "4");
    expect(q.needsMath).toBe(true);
    expect(q.metadata["segmentPrompt"]).toBe("guidorizzi-formula");
    expect(q.metadata["latexTemplate"]).toContain("Prove que");
    expect((q.metadata["visionBoxes"] as string[]).length).toBe(1);
    expect(q.metadata["visionKinds"]).toEqual(["inline"]);
    expect(q.latex).toContain("Prove que \\fbox{?} é contínua.");
    expect(q.metadata["digitalGuard"]).toBeDefined();
    expect(q.metadata["answerless"]).toBeDefined();
  });

  it("o exercício com letras mantém a linha de cada letra no enunciado", () => {
    const q = question(items, "1");
    expect(q.text).toMatch(/\na\) /);
    expect(q.text).toMatch(/\nb\) /);
  });

  it("o recorte de cada exercício tem região e não passa do vizinho", () => {
    const q4 = question(items, "4");
    const q5 = question(items, "5");
    expect(q4.regions.length).toBeGreaterThan(0);
    expect(q4.regions[0]!.box.y + q4.regions[0]!.box.height).toBeLessThanOrEqual(q5.regions[0]!.box.y + 0.005);
  });
});

describe("o número do exercício dentro da imagem", () => {
  it("deduz o 3 e o 4 pela sequência (o 2 antes e o 5 depois conferem)", () => {
    const items = propose("numeroemimagem");
    const numbers = ofKind(items, "QUESTION").map((item) => item.number);
    expect(numbers).toEqual(expect.arrayContaining(["3", "4", "5"]));
    const inferred = question(items, "3");
    expect(inferred.needsMath).toBe(true);
    expect(inferred.evidence.join(" ")).toContain("deduzido");
  });
});

describe("o PDF do Acrobat (vol. 4)", () => {
  it("o exercício feito de imagem pede a visão, e a lista não perde o 1", () => {
    const items = propose("v4");
    const questions = ofKind(items, "QUESTION");
    expect(questions.length).toBeGreaterThan(0);
    expect(questions[0]!.number).toBe("1");
    expect(questions[0]!.needsMath).toBe(true);
  });
});
