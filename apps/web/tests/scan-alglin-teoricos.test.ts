import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os três livros de Álgebra Linear em inglês do grupo "teóricos": Friedberg, Insel e Spence (`book-alglin-friedberg-v1` e as
 * respostas), Meyer (`book-alglin-meyer-v1`) e Axler (`book-alglin-axler-v1`).
 *
 * As páginas das fixtures são recortes **reais** dos PDFs, lidos pelo leitor do pdf.js (`fixtures/scan/alglin-*.json`).
 */

const load = (file: string) => JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan", file), "utf8")) as Record<string, RawPage[]>;
const pagesFor = (profileId: string, raw: RawPage[]): PageModel[] => {
  const profile = captureProfile(profileId)!;
  return raw.map((page) => buildLinesWith(profile.decodeSpanText)(page));
};

describe("Friedberg, Insel e Spence", () => {
  const profile = captureProfile("book-alglin-friedberg-v1")!;
  const fixture = load("alglin-friedberg.json");
  const itemsOf = (name: string) => buildProposal([...pagesFor(profile.id, [fixture["abertura"]![0]!]), ...(name === "abertura" ? pagesFor(profile.id, fixture[name]!.slice(1)) : pagesFor(profile.id, fixture[name]!))], profile).items;

  it("o capítulo, a seção e a lista de seções da abertura que não é corpo", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Vector Spaces");
    expect(items.find((item) => item.kind === "SECTION")!.number).toBe("1.1");
    expect(items.filter((item) => item.kind === "CONTENT" && /^\\\[\s*1\.\d\s*\\\]$/.test(item.latex ?? item.text))).toHaveLength(0);
  });

  it("o exemplo \"Example N\" é um exemplo com chave estável por seção, e a figura vira item de figura", () => {
    const items = itemsOf("abertura");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.key)).toEqual(expect.arrayContaining(["EXAMPLE:1.1:1", "EXAMPLE:1.1:2"]));
    expect(items.some((item) => item.kind === "FIGURE")).toBe(true);
  });

  it("o teorema, o corolário e a demonstração até o quadradinho são itens rotulados", () => {
    const items = itemsOf("teorema");
    const statements = items.filter((item) => item.kind === "CONTENT" && item.title !== null);
    expect(statements.map((item) => item.title)).toEqual(expect.arrayContaining(["Theorem 1.1 (Cancellation Law for Vector Addition)", "Theorem 1.2"]));
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "Proof")).toBe(true);
  });

  it("a letra da parte \"(a)\" fica fora da conta, para o divisor de subquestões", () => {
    const questions = itemsOf("exercicios").filter((item) => item.kind === "QUESTION" && item.latex !== null);
    const lines = questions.flatMap((item) => item.latex!.split("\n"));
    expect(lines.some((line) => /^\(([a-h]|[ivx]{1,4})\) /.test(line))).toBe(true);
    expect(lines.filter((line) => /^\s*\$\(([a-h]|[ivx]{1,4})\)/.test(line))).toEqual([]);
  });

  it("os exercícios \"N.\" da seção têm chave estável por seção e número, sem lacuna", () => {
    const items = itemsOf("exercicios");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toMatch(/^GROUP:\d\.\d$/);
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(Array.from({ length: questions.length }, (_, k) => String(k + 1)));
    expect(questions.length).toBeGreaterThanOrEqual(10);
    expect(questions[0]!.key).toBe(`QUESTION:${group.key.slice(6)}:1`);
    expect(questions[0]!.metadata["visionPrompt"]).toBe("alglin-teo-item");
  });

  it("os exercícios em duas colunas e a chamada de nota (\"2.³\") não perdem o número", () => {
    const items = itemsOf("matrizes");
    const numbers = items.filter((item) => item.kind === "QUESTION").map((item) => Number(item.number));
    expect(numbers).toEqual(expect.arrayContaining([11, 12, 13, 14, 15, 16, 17, 18]));
  });

  it("a matriz com delimitador alto vai à visão, e o enunciado só de palavras não", () => {
    const items = itemsOf("matrizes");
    const q23 = items.find((item) => item.kind === "QUESTION" && item.number === "23")!;
    expect(q23.needsMath).toBe(false);
    expect(items.some((item) => item.kind === "QUESTION" && item.needsMath)).toBe(true);
  });
});

describe("Friedberg, Insel e Spence: as respostas", () => {
  const profile = captureProfile("book-alglin-friedberg-respostas-v1")!;
  const fixture = load("alglin-friedberg.json");
  const items = buildProposal(pagesFor(profile.id, fixture["respostas"]!), profile).items;

  it("cada resposta leva a seção e o número do exercício, para a aprovação achar a questão", () => {
    const answers = items.filter((item) => item.kind === "ANSWER");
    expect(answers.length).toBeGreaterThan(15);
    expect(answers.every((item) => item.metadata["answersTo"] === "QUESTION")).toBe(true);
    const first = answers.find((item) => item.key === "ANSWER:2.2:1")!;
    expect(first.metadata["answerGroup"]).toBe("2.2");
    expect(first.text).toMatch(/^1\. \(a\) T/);
    expect(first.needsMath).toBe(false);
  });

  it("a resposta com matriz vai à visão com o prompt de resposta", () => {
    const answers = items.filter((item) => item.kind === "ANSWER");
    const matrix = answers.find((item) => item.key === "ANSWER:2.2:2")!;
    expect(matrix.needsMath).toBe(true);
    expect(matrix.metadata["visionPrompt"]).toBe("alglin-teo-resposta");
  });
});

describe("Meyer", () => {
  const profile = captureProfile("book-alglin-meyer-v1")!;
  const fixture = load("alglin-meyer.json");
  const itemsOf = (name: string) => buildProposal([...pagesFor(profile.id, [fixture["abertura"]![0]!]), ...(name === "abertura" ? pagesFor(profile.id, fixture[name]!.slice(1)) : pagesFor(profile.id, fixture[name]!))], profile).items;

  it("a abertura \"CHAPTER 1\" junta o título de duas linhas, e a seção abre em maiúsculas na margem", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Linear Equations");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.number)).toEqual(["1.1", "1.2"]);
    expect(items.find((item) => item.kind === "SECTION" && item.number === "1.2")!.title).toBe("Gaussian Elimination and Matrices");
  });

  it("a caixa de teorema tem o nome centrado como título e acaba no fundo da caixa; o exemplo é numerado", () => {
    const items = itemsOf("caixa");
    const box = items.find((item) => item.kind === "CONTENT" && item.title === "Partial Pivoting")!;
    expect(box).toBeDefined();
    expect(box.text).not.toMatch(/On the surface/);
    expect(items.find((item) => item.kind === "EXAMPLE")!.key).toBe("EXAMPLE:1.5.1");
  });

  it("os exercícios \"N.M.K.\" têm a chave da seção e do número, e o recuo pendente não corta o enunciado", () => {
    const items = itemsOf("exercicios");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:1.5");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5"]);
    expect(questions[0]!.key).toBe("QUESTION:1.5:1");
    expect(questions[0]!.metadata["answerless"]).toBe(1);
  });

  it("o teorema em caixa, as demonstrações \"Proof of\" até o quadradinho e o exemplo de \"Problem\"", () => {
    const items = itemsOf("teorema");
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "Characterizations of a Basis")).toBe(true);
    expect(items.filter((item) => item.kind === "CONTENT" && item.title === "Proof").length).toBeGreaterThanOrEqual(3);
    expect(items.filter((item) => item.kind === "EXAMPLE").map((item) => item.number)).toEqual(expect.arrayContaining(["4.4.2", "4.4.3"]));
  });
});

describe("Axler", () => {
  const profile = captureProfile("book-alglin-axler-v1")!;
  const fixture = load("alglin-axler.json");
  const itemsOf = (name: string) => buildProposal([...pagesFor(profile.id, [fixture["abertura"]![0]!]), ...(name === "abertura" ? pagesFor(profile.id, fixture[name]!.slice(1)) : pagesFor(profile.id, fixture[name]!))], profile).items;

  it("a abertura do capítulo, a seção \"1.A\" e a subseção", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Vector Spaces");
    expect(items.find((item) => item.kind === "SECTION")!.number).toBe("1.A");
    expect(items.some((item) => item.kind === "SUBSECTION" && item.title === "Complex Numbers")).toBe(true);
  });

  it("a definição em caixa, o exemplo entre filetes e a nota de margem que não entra", () => {
    const items = itemsOf("abertura");
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "1.1 Definition: complex numbers")).toBe(true);
    expect(items.find((item) => item.kind === "EXAMPLE" && item.key === "EXAMPLE:1.2")).toBeDefined();
    expect(items.every((item) => !/first used to de/.test(item.text))).toBe(true);
  });

  it("a demonstração e o teorema em caixa, com a coluna estreita ao lado da nota", () => {
    const items = itemsOf("teorema");
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "1.34 Conditions for a subspace")).toBe(true);
    const proof = items.find((item) => item.kind === "CONTENT" && item.title === "Proof")!;
    expect(proof.text).toMatch(/Conversely, suppose/);
    expect(items.every((item) => !/closed under scalar multiplication would imply/.test(item.text))).toBe(true);
  });

  it("os exercícios \"N\" sem ponto, com matriz no enunciado, têm a chave da seção e do número", () => {
    const items = itemsOf("exercicios");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:3.C");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number).slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(questions[1]!.needsMath).toBe(true);
    expect(questions[0]!.metadata["answerless"]).toBe(1);
  });
});

describe("os prompts de visão em inglês", () => {
  it("cada nome guardado no item resolve para um prompt em inglês", () => {
    for (const name of ["alglin-teo-item", "alglin-teo-teoria", "alglin-teo-exemplo", "alglin-teo-resposta"]) {
      const prompt = visionPromptFor(name, "3");
      expect(prompt).toMatch(/Linear Algebra textbook/);
    }
    expect(visionPromptFor("alglin-teo-item", "3")).toMatch(/exercise number 3/);
  });
});

describe("recusa do modelo no recorte sem o que se pediu", () => {
  it("a frase e o resto da linha saem; o enunciado fica", async () => {
    const { modelLatex } = await import("@modules/scan/domain/approval-latex");
    expect(modelLatex("Prove that $T$ is invertible.  The provided image does not contain exercise number 29. It contains 32.")).toBe(
      "Prove that $T$ is invertible.",
    );
    expect(modelLatex("Antes.\n\nI am sorry, but the provided image does not contain text.")).toBe("Antes.");
  });
});

describe("matriz que o modelo deixou pela metade", () => {
  it("o fim que falta entra antes de fechar a equação", async () => {
    const { closeEnvironments } = await import("@modules/scan/domain/approval-latex");
    expect(closeEnvironments("\\[ A = \\begin{pmatrix} 1 & 2 \\\\ 3 \\]")).toBe("\\[ A = \\begin{pmatrix} 1 & 2 \\\\ 3 \\end{pmatrix} \\]");
    expect(closeEnvironments("\\[ \\begin{pmatrix} 1 \\end{pmatrix} \\]")).toBe("\\[ \\begin{pmatrix} 1 \\end{pmatrix} \\]");
    expect(closeEnvironments("\\begin{enumerate} \\item \\[ x \\] \\end{enumerate}")).toBe("\\begin{enumerate} \\item \\[ x \\] \\end{enumerate}");
  });
});

describe("equação cortada pela janela de teoria", () => {
  it("o pedaço fecha o que abriu e abre o que fechou", async () => {
    const { balanceDisplays } = await import("@modules/scan/domain/approval-latex");
    expect(balanceDisplays("a = b \\] depois")).toBe("\\[ a = b \\] depois");
    expect(balanceDisplays("antes \\[ a = b")).toBe("antes \\[ a = b \\]");
    expect(balanceDisplays("x \\[ a \\] y")).toBe("x \\[ a \\] y");
    expect(balanceDisplays("\\begin{pmatrix} 1 \\\\[2pt] 2 \\end{pmatrix}")).toBe(
      "\\begin{pmatrix} 1 \\\\[2pt] 2 \\end{pmatrix}",
    );
  });
});
