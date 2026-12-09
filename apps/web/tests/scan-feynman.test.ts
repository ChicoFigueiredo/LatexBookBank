import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * As Lições de Física de Feynman (vols. I a III, `book-feynman-licoes-v1`) e o Dicas de Física (vol. IV, `book-feynman-dicas-v1`
 * e `book-feynman-dicas-respostas-v1`), em português.
 *
 * As páginas das fixtures são recortes **reais** dos PDFs, lidos pelo leitor do pdf.js (`fixtures/scan/feynman.json`).
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/feynman.json"), "utf8")) as Record<string, RawPage[]>;
const pagesFor = (profileId: string, raw: RawPage[]): PageModel[] => {
  const profile = captureProfile(profileId)!;
  return raw.map((page) => buildLinesWith(profile.decodeSpanText)(page));
};
const itemsOf = (profileId: string, ...names: string[]) => {
  const profile = captureProfile(profileId)!;
  return buildProposal(pagesFor(profileId, names.flatMap((name) => fixture[name]!)), profile).items;
};

describe("Lições de Física (vols. I a III)", () => {
  const id = "book-feynman-licoes-v1";

  it("o capítulo, as seções \"N-M\" e os parágrafos em coluna única, sem o rodapé", () => {
    const items = itemsOf(id, "licoes-abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Átomos em Movimento");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.number)).toEqual(["1-1", "1-2"]);
    expect(items.filter((item) => item.kind === "CONTENT").length).toBeGreaterThanOrEqual(10);
    expect(items.some((item) => item.kind === "FIGURE")).toBe(true);
  });

  it("a conta em imagem vai à visão, num item de equação com a chave do número impresso", () => {
    const items = itemsOf(id, "licoes-abertura", "licoes-equacoes");
    const equation = items.find((item) => item.key === "EQUATION:19.3")!;
    expect(equation).toBeDefined();
    expect(equation.needsMath).toBe(true);
    expect(equation.metadata["visionPrompt"]).toBe("feynman-equacao");
  });

  it("a figura com legenda leva o texto da legenda", () => {
    const items = itemsOf(id, "licoes-abertura", "licoes-equacoes");
    expect(items.some((item) => item.kind === "FIGURE" && /O CM de um objeto composto/.test(`${item.title ?? ""} ${item.text} ${item.latex ?? ""}`))).toBe(true);
  });

  it("expoentes e índices seguidos na mesma base viram um só, e nenhuma linha em destaque leva `$` dentro de `\\[ \\]`", () => {
    const items = itemsOf(id, "licoes-abertura", "licoes-equacoes");
    for (const item of items) {
      const latex = item.latex ?? "";
      expect(latex).not.toMatch(/\^\{[^{}]*\}\^\{|_\{[^{}]*\}_\{/);
      for (const display of latex.match(/\\\[[\s\S]*?\\\]/g) ?? []) expect(display).not.toContain("$");
    }
  });

  it("o gráfico da página 96 vira figura", () => {
    const items = itemsOf(id, "licoes-abertura", "licoes-tabela");
    expect(items.some((item) => item.kind === "FIGURE" && item.pageNumber === 96)).toBe(true);
  });
});

describe("Dicas de Física: as lições e os exercícios", () => {
  const id = "book-feynman-dicas-v1";

  it("o capítulo \"N / Título\" e as seções \"N.M\"", () => {
    const items = itemsOf(id, "dicas-licoes");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.number)).toEqual(["1.1", "1.2"]);
  });

  it("os exercícios \"* N- M\" têm a chave da seção e do número, e a seção abre o grupo deles", () => {
    const items = itemsOf(id, "dicas-exercicios");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:5.1");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(questions[0]!.key).toBe("QUESTION:5.1:1");
    expect(questions[1]!.text).toMatch(/^1-2\. O sistema mostrado/);
    expect(questions[0]!.metadata["visionPrompt"]).toBe("feynman-item");
  });

  it("a página em duas colunas lê a da esquerda antes da da direita, com um grupo por seção", () => {
    const items = itemsOf(id, "dicas-exercicios", "dicas-colunas");
    const keys = items.filter((item) => item.kind === "QUESTION").map((item) => item.key);
    expect(keys).toEqual(expect.arrayContaining(["QUESTION:5.7:1", "QUESTION:5.7:2", "QUESTION:5.7:3", "QUESTION:5.8:1", "QUESTION:5.8:2"]));
    expect(items.filter((item) => item.kind === "EXERCISE_GROUP").map((item) => item.key)).toEqual(expect.arrayContaining(["GROUP:5.7", "GROUP:5.8"]));
  });
});

describe("Dicas de Física: as respostas", () => {
  const id = "book-feynman-dicas-respostas-v1";
  const answers = () => itemsOf(id, "dicas-respostas").filter((item) => item.kind === "ANSWER");

  it("cada resposta leva a seção e o número do exercício, para a aprovação achar a questão", () => {
    const items = answers();
    expect(items.length).toBeGreaterThan(30);
    expect(items.every((item) => item.metadata["answersTo"] === "QUESTION")).toBe(true);
    const first = items.find((item) => item.key === "ANSWER:5.1:1")!;
    expect(first.metadata["answerGroup"]).toBe("5.1");
    expect(first.metadata["visionPrompt"]).toBe("feynman-resposta");
  });

  it("toda resposta vai à visão (a camada perde expoente e unidade), inclusive a palavra solta", () => {
    const items = answers();
    expect(items.every((item) => item.needsMath)).toBe(true);
    expect(items.find((item) => item.key === "ANSWER:5.3:3")!.text).toMatch(/Baixo/);
  });
});

describe("os prompts da visão", () => {
  it("os quatro prompts estão registrados e pedem LaTeX em português", () => {
    for (const name of ["feynman-teoria", "feynman-equacao", "feynman-item", "feynman-resposta"]) {
      const prompt = visionPromptFor(name, "3");
      expect(prompt).toMatch(/LaTeX/);
    }
  });
});
