import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf, planAnswerApproval, splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import type { ResolvableQuestion, ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * As "Respostas, Sugestões ou Soluções" do fim de cada volume de *Um Curso de Cálculo* (Guidorizzi):
 * cada página é um bloco que a visão lê inteiro, e a aprovação o reparte pela seção "N.M", pelo número do
 * exercício e pela letra, gravando na Resposta da questão do livro.
 */

const profile = captureProfile("book-guidorizzi-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/guidorizzi.json"), "utf8")) as Record<string, RawPage[]>;

describe("o perfil das respostas", () => {
  it("cada página é um bloco que pede a visão com o prompt da resposta", () => {
    const items = buildProposal(fixture["exercicios"]!.slice(0, 2).map((raw) => buildLines(raw)), profile).items;
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answerBlock"]).toBeDefined();
      expect(item.metadata["visionPrompt"]).toBe("guidorizzi-resposta");
      expect(item.regions).toHaveLength(1);
    }
    expect(profile.canContain(null, "ANSWER")).toBe(true);
    expect(profile.canContain(null, "QUESTION")).toBe(false);
  });
});

describe("a chave da resposta", () => {
  it('a seção "3.2" não vira "3"', () => {
    expect(groupKeyOf("3.2")).toBe("3.2");
    expect(groupKeyOf("Exercícios 10.5")).toBe("10.5");
    expect(groupKeyOf("13")).toBe("13");
  });

  it("reparte o bloco pela seção e pelo número do exercício, e junta as linhas que continuam", () => {
    const reading = [
      "1.2 1. a) $x < \\frac{3}{2}$ b) $x < -2$",
      "2. a) $3x - 1 > 0$ para $x > \\frac{1}{3}$",
      "b) $3 - x > 0$ para $x < 3$",
      "1.3 1. $x = 2$",
      "2. $y = 3$",
    ].join("\n");
    const split = splitAnswerBlock(reading, null);
    expect(split.answers.map((a) => [a.group, a.number])).toEqual([
      ["1.2", "1"],
      ["1.2", "2"],
      ["1.3", "1"],
      ["1.3", "2"],
    ]);
    expect(split.answers[1]!.text).toContain("b) $3 - x > 0$");
    expect(split.section).toBe("1.3");
  });

  it("a página que abre sem o número da seção continua a do bloco anterior; o título do vol. 4 também vale", () => {
    expect(splitAnswerBlock("5. a) $1$", "2.1").answers[0]).toMatchObject({ group: "2.1", number: "5" });
    expect(splitAnswerBlock("Exercícios 10.5\n9. $y = x$", "10.4").answers[0]).toMatchObject({ group: "10.5", number: "9" });
  });
});

const region = { pageNumber: 903, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };
const blockItem = (latex: string, over: Partial<ScanItem> = {}): ScanItem =>
  ({
    id: "bloco-1",
    runId: "r",
    key: "ANSWERS:903",
    kind: "ANSWER",
    parentKey: null,
    title: null,
    originalLabel: null,
    number: null,
    pageNumber: 903,
    printedPage: null,
    regions: [region],
    text: "",
    latex: null,
    needsMath: true,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN",
    aiDecision: null,
    mathResult: { latex, confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-12-07T00:00:00Z" },
    documentNodeId: null,
    approvedAt: null,
    reviewState: "APPROVED",
    sortOrder: 1,
    metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION" },
    proposed: { kind: "ANSWER", parentKey: null, title: null, originalLabel: null, number: null, regions: [region], text: "", latex: null, confidence: 0.9 },
    ...over,
  }) as ScanItem;
const target = (group: string, label: string, over: Partial<ResolvableQuestion> = {}): ResolvableQuestion => ({
  nodeId: `n${group}:${label}`,
  questionId: `q${group}:${label}`,
  label: `${label}.`,
  chapter: null,
  inExercises: true,
  solutionLatex: "",
  answerLatex: "",
  children: [],
  group,
  ...over,
});
const book = (...questions: ResolvableQuestion[]): ResolvedBook => ({ publicationId: "p", title: "Cálculo 1", questions });

describe("a aprovação das respostas de um bloco", () => {
  it("grava cada exercício na questão da seção e marca o bloco uma vez só", () => {
    const plan = planAnswerApproval({
      items: [blockItem("1.2 1. $x < 1$\n2. $x > 3$\n1.3 1. $y = 2$")],
      includeSuggested: false,
      book: book(target("1.2", "1"), target("1.2", "2"), target("1.3", "1"), target("3", "1")),
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.map((step) => [step.shown, step.parts[0]!.questionId, step.parts[0]!.answerLatex])).toEqual([
      ["1.2-1", "q1.2:1", "$x < 1$"],
      ["1.2-2", "q1.2:2", "$x > 3$"],
      ["1.3-1", "q1.3:1", "$y = 2$"],
    ]);
    expect(plan.steps.map((step) => step.itemIds.length)).toEqual([1, 0, 0]);
  });

  it("reparte as letras entre as subquestões da questão", () => {
    const plan = planAnswerApproval({
      items: [blockItem("2.1 4. a) $1$\nb) $2$")],
      includeSuggested: false,
      book: book(
        target("2.1", "4", {
          children: [
            { nodeId: "na", questionId: "qa", label: "a)", solutionLatex: "", answerLatex: "" },
            { nodeId: "nb", questionId: "qb", label: "b)", solutionLatex: "", answerLatex: "" },
          ],
        }),
      ),
    });
    expect(plan.steps[0]!.parts.map((part) => [part.label, part.answerLatex])).toEqual([
      ["2.1-4 a)", "$1$"],
      ["2.1-4 b)", "$2$"],
    ]);
  });

  it("o exercício sem questão correspondente vai para a revisão com o motivo", () => {
    const plan = planAnswerApproval({ items: [blockItem("2.1 9. $z$")], includeSuggested: false, book: book(target("2.1", "1")) });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual(['o exercício 2.1 de "Cálculo 1" não tem o item 9']);
  });

  it("o bloco ainda não lido pela visão não entra", () => {
    const plan = planAnswerApproval({ items: [blockItem("", { mathResult: null })], includeSuggested: false, book: book(target("2.1", "1")) });
    expect(plan.skipped[0]!.reason).toContain("precisa da visão");
  });
});
