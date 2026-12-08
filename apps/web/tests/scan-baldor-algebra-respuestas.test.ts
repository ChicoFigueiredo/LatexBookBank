import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { isBookAnswer, planAnswerApproval } from "@modules/scan/domain/answer-approval-plan";
import { planAnswerRevert } from "@modules/scan/domain/answer-write";
import { buildLines, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { itemsByExercise, readAlgebraAnswers } from "@modules/scan/domain/profiles/algebra-answers";
import type { ResolvableQuestion, ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * As respostas do fim da Álgebra de Baldor (`book-baldor-algebra-respuestas-v1`, ADR 0017), sobre o PDF
 * DIGITAL: cada "Ejercicio N." abre um bloco, cada "k." em negrito uma resposta, e a resposta é o que vem
 * depois até o marcador seguinte — inclusive na linha de baixo, e na página de baixo.
 *
 * As páginas da fixture são recortes **reais** do PDF (`fixtures/scan/baldor-algebra-respuestas.json`):
 * - `basicas` — p. 540: os Ejercicios 1 a 12, de sinais, graus e número inteiro;
 * - `fracoes` — p. 541: os Ejercicios 13 a 18, de número misto, fração e expoente;
 * - `quebra` — p. 551: respostas que quebram a linha ("(2x +" / "2a + 7y)(…)");
 * - `duas_fracoes` — p. 563: "x = 1/3, y = 1/4" (o PDF desenha as duas barras como um traço só) e o
 *   Ejercicio 175, que começa no item 21;
 * - `passa_pagina` — pp. 561–562: a resposta do Ejercicio 157 passa de uma página para a outra.
 */

const profile = captureProfile("book-baldor-algebra-respuestas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/baldor-algebra-respuestas.json"), "utf8")) as Record<string, RawPage[]>;
const read = (name: string) => readAlgebraAnswers(fixture[name]!.map((raw) => buildLines(raw)));
const answer = (name: string, exercise: number, item: number) => read(name).find((cell) => cell.exercise === exercise && cell.item === item)!;

describe("o perfil", () => {
  it("existe, só emite ANSWER e se reconhece pelo título e pelos rótulos das respostas", () => {
    expect(profile.version).toBe(1);
    expect(profile.kinds).toEqual(["ANSWER"]);
    expect(profile.canContain(null, "ANSWER")).toBe(true);
    expect(profile.canContain(null, "QUESTION")).toBe(false);
    const score = (name: string) => profile.score(fixture[name]!.map((raw) => buildLines(raw))).score;
    expect(score("basicas")).toBeGreaterThan(0.5);
    expect(score("fracoes")).toBeGreaterThan(0.3);
    // O perfil do livro não reconhece a página de respostas, e este não reconhece as do livro.
    const book = captureProfile("book-baldor-algebra-v1")!;
    expect(book.score(fixture["basicas"]!.map((raw) => buildLines(raw))).score).toBeLessThan(0.2);
  });

  it("tem o prompt de visão da resposta, diferente do do item", () => {
    const prompt = visionPromptFor("algebra-respuesta", "7");
    expect(prompt).toContain("item de número 7");
    expect(prompt).not.toBe(visionPromptFor("algebra-item", "7"));
  });
});

describe("a leitura das respostas", () => {
  it("lê o número inteiro, o grau e a unidade, sem o ponto final do livro", () => {
    expect(answer("basicas", 1, 1).latex).toBe("$+260,000$ bolívares");
    expect(answer("basicas", 1, 4).latex).toBe("$+437$ nuevos soles");
    expect(answer("basicas", 2, 4).latex).toBe("$13^{\\circ}$");
    expect(answer("basicas", 2, 9).latex).toBe("Long. $- 66^{\\circ};$ lat. $- 20^{\\circ}$");
  });

  it("refaz a fração, o número misto e o expoente pelas posições dos glifos", () => {
    expect(answer("fracoes", 13, 3).latex).toBe("$7 \\frac{1}{2}$");
    expect(answer("fracoes", 13, 20).latex).toBe("$\\frac{11}{12}$");
    expect(answer("fracoes", 15, 15).latex).toBe("$\\frac{1}{2}a- \\frac{2}{3}b$");
    expect(answer("basicas", 7, 12).latex).toBe("$\\frac{7}{10} ab$");
    expect(answer("passa_pagina", 166, 12).latex).toBe("$120 m^{2}$");
  });

  it("junta a resposta que quebra a linha, e não deixa parêntese aberto em cada metade", () => {
    expect(answer("quebra", 94, 32).latex).toBe("$(2x + 2a + 7y)(2x + 2a - 7y)$");
    expect(answer("fracoes", 14, 5).latex).toBe("$y + 2, y + 4, y + 6$");
  });

  it("o expoente fracionário (dois algarismos empilhados) é 3/2, e não 32", () => {
    expect(answer("expoentes", 221, 16).latex).toBe("$\\frac{1}{a^{3/2}}$");
    expect(answer("expoentes", 221, 18).latex).toBe("$a^{2/3} x^{5/2}$");
    expect(answer("expoentes", 224, 5).latex).toBe("$3a^{2/3}- 5+10a^{- 4/3} - 8a^{- 2}$");
    // A base levantada pelo expoente (baseline 2,5 pt acima da linha) continua na linha da resposta.
    expect(answer("expoentes", 225, 3).latex).toBe("$m^{3/4}$");
  });

  it("o expoente fracionário que cai no denominador de uma fração vai à visão, e não sai errado", () => {
    const hard = answer("expoentes", 219, 7);
    expect(hard.failed).toBe(true);
    expect(hard.latex).toBeNull();
  });

  it("separa as duas frações que o PDF desenha como um traço só", () => {
    expect(answer("duas_fracoes", 176, 5).latex).toBe("$x =\\frac{1}{3}, y =\\frac{1}{4}$");
  });

  it("a resposta é de (exercício, item): o item 1 de cada exercício é outra resposta", () => {
    const cells = read("basicas");
    const ones = cells.filter((cell) => cell.item === 1);
    expect(ones.length).toBeGreaterThan(8);
    expect(new Set(ones.map((cell) => cell.exercise)).size).toBe(ones.length);
    expect(ones.find((cell) => cell.exercise === 1)!.plain).toContain("260,000");
    expect(ones.find((cell) => cell.exercise === 2)!.plain).toContain("3°");
  });

  it("a numeração segue em cada exercício, e o que o livro não imprime aparece como salto", () => {
    const byExercise = itemsByExercise(read("fracoes"));
    for (const [exercise, items] of byExercise) {
      expect(items, `Ejercicio ${exercise}`).toEqual(Array.from({ length: items.length }, (_, i) => i + 1));
    }
    // O Ejercicio 175 começa no item 21 (os 20 primeiros não têm resposta impressa).
    expect(itemsByExercise(read("duas_fracoes")).get(175)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  });

  it("a resposta que passa de uma página para a outra leva as duas áreas", () => {
    const cells = read("passa_pagina");
    const across = cells.filter((cell) => cell.slices.size > 1);
    expect(across.length).toBeGreaterThan(0);
    expect(across.every((cell) => cell.exercise === 157)).toBe(true);
    expect([...across[0]!.slices.keys()]).toEqual([561, 562]);
  });

  it("o que a geometria não explica fica sem LaTeX, com o motivo, para a visão", () => {
    const hard = answer("fracoes", 14, 30);
    expect(hard.failed).toBe(true);
    expect(hard.latex).toBeNull();
    expect(hard.reasons.length).toBeGreaterThan(0);
    // O resto da página não pede visão.
    const cells = read("fracoes");
    expect(cells.filter((cell) => cell.failed).length / cells.length).toBeLessThan(0.08);
  });
});

describe("a proposta", () => {
  const pages = ["basicas", "fracoes"].flatMap((name) => fixture[name]!.map((raw) => buildLines(raw)));

  it("cada resposta é um ANSWER solto, com a chave do exercício e uma região", () => {
    const items = buildProposal(pages, profile).items;
    expect(items.length).toBeGreaterThan(300);
    expect(items.every((item) => item.kind === "ANSWER" && item.parentKey === null)).toBe(true);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    const one = items.find((item) => item.metadata["answerGroup"] === "13" && item.number === "3")!;
    expect(one).toMatchObject({ originalLabel: "3.", latex: "$7 \\frac{1}{2}$", needsMath: false });
    expect(one.metadata["answersTo"]).toBe("QUESTION");
  });

  it("a que a geometria não leu pede o prompt de visão da resposta", () => {
    const items = buildProposal(pages, profile).items;
    const hard = items.find((item) => item.metadata["answerGroup"] === "14" && item.number === "30")!;
    expect(hard.needsMath).toBe(true);
    expect(hard.latex).toBeNull();
    expect(hard.metadata["visionPrompt"]).toBe("algebra-respuesta");
    expect(isBookAnswer({ kind: hard.kind, metadata: hard.metadata })).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// O plano da aprovação
// ---------------------------------------------------------------------------------------------

const region = { pageNumber: 540, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };
const baseItem = {
  parentKey: null,
  title: null,
  pageNumber: 540,
  printedPage: null,
  regions: [region],
  latex: null,
  needsMath: false,
  confidence: 0.9,
  confidenceParts: {},
  evidence: [],
  diagnostic: null,
  reviewedText: null,
  reviewedLatex: null,
  origin: "SCAN" as const,
  aiDecision: null,
  mathResult: null,
  documentNodeId: null,
  approvedAt: null,
  reviewState: "APPROVED" as const,
};
let counter = 0;
function entry(group: string, number: string, text: string, over: Partial<ScanItem> = {}): ScanItem {
  counter++;
  return {
    ...baseItem,
    id: `a${counter}`,
    key: `ANSWER:${group}:${number}`,
    kind: "ANSWER",
    originalLabel: `${number}.`,
    number,
    text: `${number}. ${text}`,
    latex: text,
    sortOrder: counter,
    metadata: { answerGroup: group, exercise: group, answersTo: "QUESTION" },
    proposed: { kind: "ANSWER", parentKey: null, title: null, originalLabel: `${number}.`, number, regions: [region], text, latex: text, confidence: 0.9 },
    ...over,
  } as ScanItem;
}
const question = (group: string | null, label: string, over: Partial<ResolvableQuestion> = {}): ResolvableQuestion => ({
  nodeId: `n${group}.${label}`,
  questionId: `q${group}.${label}`,
  label,
  chapter: null,
  inExercises: true,
  solutionLatex: "",
  answerLatex: "",
  children: [],
  group,
  ...over,
});
const book = (...questions: ResolvableQuestion[]): ResolvedBook => ({ publicationId: "p", title: "Álgebra", questions });

describe("o plano da aprovação das respostas", () => {
  it("casa pelo par (exercício, item): o item 1 do exercício 13 não é o do 14", () => {
    const plan = planAnswerApproval({
      items: [entry("13", "1", "$5$"), entry("14", "1", "$a + b + m$")],
      includeSuggested: false,
      book: book(question("13", "1"), question("14", "1"), question(null, "1")),
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.map((step) => [step.shown, step.parts[0]!.questionId, step.parts[0]!.answerLatex])).toEqual([
      ["13-1", "q13.1", "$5$"],
      ["14-1", "q14.1", "$a + b + m$"],
    ]);
    expect(plan.steps[0]!.anchors.map((anchor) => anchor.role)).toEqual(["ANSWER"]);
  });

  it("o que não casa vai para a revisão com o motivo, e as outras entram", () => {
    const plan = planAnswerApproval({
      items: [entry("13", "1", "$5$"), entry("99", "1", "$1$"), entry("13", "9", "$2$")],
      includeSuggested: false,
      book: book(question("13", "1"), question("13", "2")),
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.skipped.map((skip) => skip.reason).sort()).toEqual(['não há exercício 99 em "Álgebra"', 'o exercício 13 de "Álgebra" não tem o item 9']);
  });

  it("a resposta que é só uma conta, sem cifrões, entra entre cifrões; a frase com comando solto continua de fora", () => {
    const plan = planAnswerApproval({
      items: [entry("13", "1", "\\ln x + C"), entry("13", "2", "\\iint f \\, dA = \\cosh 2"), entry("13", "3", "veja a figura abaixo e \\cos x")],
      includeSuggested: false,
      book: book(question("13", "1"), question("13", "2"), question("13", "3")),
    });
    expect(plan.steps.map((step) => step.parts[0]!.answerLatex)).toEqual(["$\\ln x + C$", "$\\iint f \\, dA = \\cosh 2$"]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual([expect.stringContaining("fora de matemática")]);
  });

  it("a resposta que a geometria não leu e a visão ainda não leu não entra", () => {
    const plan = planAnswerApproval({
      items: [entry("13", "1", "", { latex: null, needsMath: true, text: "1. a21 + a41" })],
      includeSuggested: false,
      book: book(question("13", "1")),
    });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped[0]!.reason).toContain("precisa da visão");
    // Lida pela visão, entra — sem o número do item.
    const read = entry("13", "1", "", {
      latex: null,
      needsMath: true,
      mathResult: { latex: "1. $a^{1/2} + a^{1/4}$", confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-12-06T00:00:00Z" },
    });
    const again = planAnswerApproval({ items: [read], includeSuggested: false, book: book(question("13", "1")) });
    expect(again.steps[0]!.parts[0]!.answerLatex).toBe("$a^{1/2} + a^{1/4}$");
  });

  it("não escreve por cima da Resposta que a questão já tem, nem com LaTeX que não compila", () => {
    const plan = planAnswerApproval({
      items: [entry("13", "1", "$5$"), entry("13", "2", "\\frac{1}{")],
      includeSuggested: false,
      book: book(question("13", "1", { answerLatex: "$4$" }), question("13", "2")),
    });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual(["o item 1 do exercício 13 já tem resposta", expect.stringContaining("não compila")]);
  });

  it("a mesma resposta duas vezes na varredura não vale para nenhuma", () => {
    const plan = planAnswerApproval({ items: [entry("13", "1", "$5$"), entry("13", "1", "$6$")], includeSuggested: false, book: book(question("13", "1")) });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual(["há mais de uma resposta 13-1 nesta varredura", "há mais de uma resposta 13-1 nesta varredura"]);
  });

  it("só os aceitos entram, e os sugeridos só com a aprovação em lote", () => {
    const suggested = entry("13", "1", "$5$", { reviewState: "AUTO_ACCEPTABLE" });
    expect(planAnswerApproval({ items: [suggested], includeSuggested: false, book: book(question("13", "1")) }).steps).toEqual([]);
    expect(planAnswerApproval({ items: [suggested], includeSuggested: true, book: book(question("13", "1")) }).steps).toHaveLength(1);
  });

  it("a questão com subquestões por letra recebe cada resposta na sua; sem letras, fica inteira no pai", () => {
    const children = [
      { nodeId: "n13.3a", questionId: "q13.3a", label: "a)", solutionLatex: "", answerLatex: "" },
      { nodeId: "n13.3b", questionId: "q13.3b", label: "b)", solutionLatex: "", answerLatex: "" },
    ];
    const split = planAnswerApproval({
      items: [entry("13", "3", "a) $x = 1$ b) $x = 2$")],
      includeSuggested: false,
      book: book(question("13", "3", { children })),
    });
    expect(split.steps[0]!.parts.map((part) => [part.label, part.questionId])).toEqual([
      ["13-3 a)", "q13.3a"],
      ["13-3 b)", "q13.3b"],
    ]);
    const whole = planAnswerApproval({ items: [entry("13", "3", "$x = 1$")], includeSuggested: false, book: book(question("13", "3", { children })) });
    expect(whole.steps[0]!.parts.map((part) => part.questionId)).toEqual(["q13.3"]);
    expect(whole.steps[0]!.notes[0]).toContain("ficou inteira nela");
  });

  it("sem livro, nenhuma resposta é escrita", () => {
    const plan = planAnswerApproval({ items: [entry("13", "1", "$5$")], includeSuggested: false, book: null });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
  });
});

describe("a remoção da importação", () => {
  it("devolve a Resposta vazia, menos onde alguém a editou depois", () => {
    const plan = planAnswerRevert([
      { questionId: "q1", nodeId: "n1", label: "13-1", editedAfter: false },
      { questionId: "q2", nodeId: "n2", label: "13-2", editedAfter: true },
    ]);
    expect(plan.revert).toEqual([{ questionId: "q1", nodeId: "n1" }]);
    expect(plan.refused).toEqual([{ questionId: "q2", nodeId: "n2", label: "13-2", reason: "a resposta foi editada à mão depois da aprovação" }]);
  });
});

/**
 * A medição contra o PDF digital de verdade: `BALDOR_ALGEBRA_PDF` aponta para ele (582 páginas). Fora da
 * máquina de quem o tem, o teste é pulado.
 */
const ALGEBRA_PDF = process.env["BALDOR_ALGEBRA_PDF"] ?? "";
describe.skipIf(ALGEBRA_PDF === "" || !existsSync(ALGEBRA_PDF))("as respostas da Álgebra de Baldor, contra o PDF real", () => {
  it("pp. 540–577: 291 exercícios, ~5.4 mil respostas, e só ~3% pedem a visão", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(ALGEBRA_PDF)));
    const pages: PageModel[] = [];
    try {
      for (let n = 540; n <= 578; n++) pages.push(buildLines(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    const cells = readAlgebraAnswers(pages);
    const byExercise = itemsByExercise(cells);
    // Os 14 exercícios sem resposta impressa: 4–6 (definições), 160–161, 168–172, 189–190, 264 e 281.
    const absent = [4, 5, 6, 160, 161, 168, 169, 170, 171, 172, 189, 190, 264, 281];
    const expected = Array.from({ length: 305 }, (_, i) => i + 1).filter((n) => !absent.includes(n));
    expect([...byExercise.keys()].sort((a, b) => a - b)).toEqual(expected);
    // Dentro de cada exercício a numeração só salta onde o livro não imprimiu a resposta (61: itens 2, 15, 21 e 29).
    const jumps = [...byExercise].filter(([, items]) => items.some((n, i) => i > 0 && n !== items[i - 1]! + 1));
    expect(jumps.map(([exercise]) => exercise)).toEqual([61, 76, 140]);
    expect(byExercise.get(175)![0]).toBe(21);
    expect(cells.length).toBeGreaterThan(5400);
    expect(cells.length).toBeLessThan(5500);
    expect(cells.filter((cell) => cell.failed).length / cells.length).toBeLessThan(0.05);
    expect(cells.every((cell) => cell.slices.size > 0)).toBe(true);
  });
});
