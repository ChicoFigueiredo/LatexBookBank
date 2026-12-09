import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { cleanReading, labelledAnswersToBlocks, mathSignalsEn, normalizeLead, repairDisplay } from "@modules/scan/domain/profiles/alglin-en-kit";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os dois livros escaneados de Álgebra Linear em inglês: Lang (*Linear Algebra*, 3ª ed., camada de OCR) e Strang (*Linear
 * Algebra and Its Applications*, só imagem, reconhecido pelo OCR do app). As páginas dos fixtures são trechos reais: a abertura
 * do capítulo 1, exemplos, teoremas, exercícios, a seção com dois blocos de exercícios, o apêndice e o índice (Lang); a
 * abertura do capítulo 1, seções, exercícios, a revisão, a abertura do capítulo 8 e as respostas (Strang).
 */

const lang = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/alglin-lang.json"), "utf8")) as Record<string, RawPage[]>;
const strang = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/alglin-strang.json"), "utf8")) as Record<string, RawPage[]>;
const itemsOf = (fixture: Record<string, RawPage[]>, profileId: string, set: string) =>
  buildProposal(fixture[set]!.map((raw) => buildLines(raw)), captureProfile(profileId)!).items;

describe("o critério de visão em inglês", () => {
  it("a prosa fica na camada", () => {
    expect(mathSignalsEn("We observe that both the real numbers and the complex numbers are fields.")).toEqual([]);
    expect(mathSignalsEn("Chapter 2 begins with the idea of a vector space, in 1988.")).toEqual([]);
  });

  it("a letra solta, o expoente, o símbolo e a relação mandam o item à visão", () => {
    expect(mathSignalsEn("Let V be a vector space over the field K.")).toContain("variable");
    expect(mathSignalsEn("Show that the set of all (x, y) such that x = y is a subspace.")).toContain("relation");
    expect(mathSignalsEn("elements a 1, ••• ,an in K not all equal to zero")).toContain("symbol");
    expect(mathSignalsEn("the function f(x) is continuous")).toContain("function");
    expect(mathSignalsEn("the sum a1 + a2")).toContain("index");
  });

  it('"a", "A" e "I" no começo de frase são palavras; a matriz A no meio da frase, não', () => {
    expect(mathSignalsEn("A vector is a list. I think so.")).toEqual([]);
    expect(mathSignalsEn("Multiply the matrix A by the vector.")).toContain("variable");
  });
});

describe("Lang: o livro", () => {
  const items = itemsOf(lang, "book-lang-linear-algebra-v1", "principal");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo não tem número na camada: vale a sequência, e o título é o do sumário", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("Vector Spaces");
  });

  it('a seção é "I, §N" e o código é capítulo.seção', () => {
    expect(byKey.get("SECTION:1.1")?.title).toBe("DEFINITIONS");
    expect(byKey.get("SECTION:1.2")?.title).toBe("BASES");
    expect(byKey.get("SECTION:1.1")?.parentKey).toBe("CHAPTER:1");
  });

  it("o exemplo é seção.número, e o parágrafo que a fórmula em destaque separou volta para ele", () => {
    const example = byKey.get("EXAMPLE:1.1.1")!;
    expect(example.kind).toBe("EXAMPLE");
    expect(example.text).toContain("Example 1.");
    expect(example.text).toContain("components, or coordinates");
    expect(example.regions.length).toBeGreaterThan(1);
  });

  it("o teorema é o item de teoria, só quando está em itálico", () => {
    const theorem = byKey.get("SUBSECTION:Theorem-2.1")!;
    expect(theorem.kind).toBe("SUBSECTION");
    expect(theorem.title).toBe("Theorem 2.1");
  });

  it('"I, §1. EXERCISES" é o grupo da seção, e o número do exercício recomeça em 1', () => {
    const group = byKey.get("GROUP:1.1")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    expect(group.originalLabel).toBe("1.1");
    expect(byKey.get("QUESTION:1.1:1")?.parentKey).toBe("GROUP:1.1");
    expect(byKey.get("QUESTION:1.2:1")?.parentKey).toBe("GROUP:1.2");
    expect(byKey.get("QUESTION:1.1:14")).toBeDefined();
  });

  it("a letra da subquestão vem depois do número", () => {
    expect(byKey.get("QUESTION:1.1:8:a")?.parentKey).toBe("QUESTION:1.1:8");
  });

  it('o segundo bloco de exercícios da mesma seção ("ON DIMENSION") ganha b', () => {
    expect(byKey.get("GROUP:2.1")).toBeDefined();
    expect(byKey.get("GROUP:2.1b")).toBeDefined();
    expect(byKey.get("QUESTION:2.1b:1")?.parentKey).toBe("GROUP:2.1b");
  });

  it("o apêndice é o capítulo A1, com os exercícios dele", () => {
    expect(byKey.get("CHAPTER:A1")?.title).toBe("Complex Numbers");
    expect(byKey.get("GROUP:A1")?.kind).toBe("EXERCISE_GROUP");
  });

  it("o índice remissivo fica de fora", () => {
    expect(items.some((item) => item.pageNumber >= 304)).toBe(false);
  });

  it("a cabeça corrente não entra no texto do item", () => {
    const text = items.map((item) => item.text).join("\n");
    expect(text).not.toMatch(/^\[I, §[12]\]$/m);
    expect(text).not.toMatch(/^VECTOR SPACES$/m);
  });

  it("o exercício com matemática vai à visão, com o prompt em inglês e o recorte inteiro", () => {
    const exercise = byKey.get("QUESTION:1.1:2")!;
    expect(exercise.needsMath).toBe(true);
    expect(exercise.metadata["visionPrompt"]).toBe("alglin-en-item");
    expect(visionPromptFor("alglin-en-item", "2.")).toContain("linear algebra textbook");
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Strang: o livro", () => {
  const items = itemsOf(strang, "book-strang-linear-algebra-v1", "principal");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo é o título em maiúsculas, o número é a sequência e o título é o do sumário", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("Matrices and Gaussian Elimination");
    expect(byKey.get("CHAPTER:2")?.title).toBe("Vector Spaces and Linear Equations");
  });

  it("a seção é achada pelo título do sumário, com o número antes ou depois do quadrado que o OCR leu mal", () => {
    expect(byKey.get("SECTION:1.1")?.title).toBe("Introduction");
    expect(byKey.get("SECTION:1.2")?.title).toBe("The Geometry of Linear Equations");
    expect(byKey.get("SECTION:1.3")?.title).toBe("An Example of Gaussian Elimination");
    expect(byKey.get("SECTION:2.1")?.parentKey).toBe("CHAPTER:2");
  });

  it('"1.3.3 Solve…" é o exercício 3 do grupo 1.3, ainda que o OCR leia "41.3.2" e "4.3.4"', () => {
    const group = byKey.get("GROUP:1.3")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    expect(group.originalLabel).toBe("1.3");
    for (const n of [1, 2, 3, 4, 5]) expect(byKey.get(`QUESTION:1.3:${n}`)?.parentKey, `1.3.${n}`).toBe("GROUP:1.3");
  });

  it("a letra da subquestão vem depois do número", () => {
    expect(byKey.get("QUESTION:1.3:11:a")?.parentKey).toBe("QUESTION:1.3:11");
  });

  it('o "REVIEW EXERCISES" do capítulo tem o número "1.2" na margem: cada faixa é um exercício', () => {
    expect(byKey.get("GROUP:1.RE")?.parentKey).toBe("CHAPTER:1");
    const review = items.filter((item) => item.kind === "EXERCISE" && item.parentKey === "GROUP:1.RE");
    expect(review.length).toBeGreaterThanOrEqual(8);
    expect(byKey.get("QUESTION:1.RE:2")?.needsMath).toBe(true);
    expect(byKey.get("QUESTION:1.RE:2")?.metadata["review"]).toBe(1);
  });

  it('o enunciado em destaque "1A" é o item de teoria do capítulo', () => {
    const boxes = items.filter((item) => item.kind === "SUBSECTION");
    for (const box of boxes) expect(box.key).toMatch(/^SUBSECTION:\d[A-Z]$/);
  });

  it("todo item textual vai à visão (a camada do OCR não basta para a prosa)", () => {
    const textual = items.filter((item) => ["EXERCISE", "CONTENT", "SUBSECTION"].includes(item.kind));
    expect(textual.every((item) => item.needsMath)).toBe(true);
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Strang: as respostas do fim", () => {
  const answers = itemsOf(strang, "book-strang-respostas-v1", "respostas");

  it("cada página de respostas é um bloco que a visão lê inteiro", () => {
    expect(answers.length).toBeGreaterThanOrEqual(2);
    for (const answer of answers) {
      expect(answer.kind).toBe("ANSWER");
      expect(answer.metadata["answerBlock"]).toBe(1);
      expect(answer.metadata["visionPrompt"]).toBe("alglin-en-resposta");
    }
  });

  it('a leitura "Exercises 1.2 / 4. …" se reparte pela seção e pelo número', () => {
    const split = splitAnswerBlock("Exercises 1.2\n4. No; 3 lines through origin; 3, 0, 1.\n6. $(-2, 1, 3)$.\nExercises 1.3\n2. $u = 3$,\n$v = -2$.", null);
    expect(split.answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["1.2-4", "1.2-6", "1.3-2"]);
    expect(split.answers[2]!.text).toContain("v = -2");
  });

  it("o rótulo impresso (3.3.12) vira Exercises 3.3 e 12., que o plano sabe repartir", () => {
    const blocks = labelledAnswersToBlocks("continua a anterior\n3.2.16 (a) $P^2 = P$.\n3.3.1 $(10 - 3x)^2$\n3.3.3 $\\bar{x}$\nmais uma linha\nA.1 resposta do apêndice");
    expect(blocks).toBe("continua a anterior\nExercises 3.2\n16. (a) $P^2 = P$.\nExercises 3.3\n1. $(10 - 3x)^2$\n3. $\\bar{x}$\nmais uma linha\nExercises 0.0\n1. resposta do apêndice");
    const split = splitAnswerBlock(blocks, null);
    expect(split.answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["3.2-16", "3.3-1", "3.3-3", "0.0-1"]);
    expect(split.answers[2]!.text).toContain("mais uma linha");
  });

  it("o prompt de respostas pede o rótulo impresso, sem cabeçalho", () => {
    expect(visionPromptFor("alglin-en-resposta", null)).toContain("FULL label");
  });
});

describe("a leitura da visão que traz comentário do modelo", () => {
  it("corta o comentário e conserva a transcrição que vinha antes", () => {
    expect(cleanReading("Solve $x = 1$.\n\nI am sorry, but the image provided does not contain an item numbered 13.")).toBe("Solve $x = 1$.");
    expect(cleanReading("1.2.3 text\n\nThe image provided contains only a running head.")).toBe("1.2.3 text");
  });

  it("descarta a leitura que é só comentário e deixa a prosa que fala de imagem", () => {
    expect(cleanReading("The image provided contains only a running head and a page number.")).toBeNull();
    expect(cleanReading("The image of $T$ is the subspace $W$.")).toBe("The image of $T$ is the subspace $W$.");
  });
});

describe("o número no começo da leitura do exercício", () => {
  it('o rótulo impresso ("1.3.1", "3.1", "3") que termina no número esperado vira "n."', () => {
    expect(normalizeLead("1.3.1 Apply elimination", "1")).toBe("1. Apply elimination");
    expect(normalizeLead("3.1 Apply elimination", "1")).toBe("1. Apply elimination");
    expect(normalizeLead("7 Express the inner product", "7")).toBe("7. Express the inner product");
    expect(normalizeLead("7. Express", "7")).toBe("7. Express");
  });

  it("o número que não é o esperado fica, e a leitura que é só o rótulo é descartada", () => {
    expect(normalizeLead("2 by 2 matrices are", "5")).toBe("2 by 2 matrices are");
    expect(normalizeLead("1.4.4", "4")).toBeNull();
    expect(normalizeLead("6.5.9", "6")).toBeNull();
    expect(cleanReading("Since the image provided contains item 4.2.12 and not 9.")).toBeNull();
  });
});

describe("a fórmula em destaque que a visão fecha duas vezes", () => {
  it("o fechamento sobrando sai, o aberto é fechado, e o comando vazio some", () => {
    expect(repairDisplay("Let\n\\[ A = B. \\]. \\]\nThen")).toBe("Let\n\\[ A = B. \\]. \nThen");
    expect(repairDisplay("\\[ a \\\\ b")).toBe("\\[ a \\\\ b\n\\]");
    expect(repairDisplay("$V^{\\textbf{}}$ e \\[ x \\]")).toBe("$V^{}$ e \\[ x \\]");
    expect(repairDisplay("\\[ \\begin{aligned} a \\\\[2pt] b \\end{aligned} \\]")).toBe("\\[ \\begin{aligned} a \\\\[2pt] b \\end{aligned} \\]");
  });

  it("o ambiente solto ganha \\[ \\], o aberto fecha na linha em branco, e o em linha fica", () => {
    expect(repairDisplay("det\n\n\\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix}.\n\nThen")).toBe("det\n\n\\[ \\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix}. \\]\n\nThen");
    expect(repairDisplay("\\[ a\n\nfoo \\]")).toBe("\\[ a\n\\]\n\nfoo ");
    expect(repairDisplay("$\\begin{pmatrix} 1 \\end{pmatrix}$ e mais")).toBe("$\\begin{pmatrix} 1 \\end{pmatrix}$ e mais");
  });
});
