import { describe, expect, it } from "vitest";

import {
  planResolutionApproval,
  resolutionGroupOf,
  type ResolvableQuestion,
  type ResolvedBook,
} from "@modules/scan/domain/resolution-approval-plan";
import { RESOLUTION_MARK } from "@modules/scan/domain/resolution-write";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * A aprovação cruzada de chave de dois níveis (ADR 0013), no plano puro.
 *
 * O Solucionario da *Aritmética* de Baldor resolve "o item k do Ejercicio N": o livro resolvido
 * guarda cada Ejercicio como grupo (`QUESTION_GROUP`, rótulo "N") e cada item como questão dentro
 * dele (rótulo "k"). A resolução traz `metadata.resolutionGroup` = N e `number` = k. Sem o grupo na
 * resolução, tudo é como era: o *Fundamentos* casa pelo número, e continua casando.
 */

const region = { pageNumber: 20, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };

const base = {
  parentKey: null,
  originalLabel: null,
  title: null,
  pageNumber: 20,
  printedPage: null,
  regions: [region],
  latex: null,
  needsMath: false,
  confidence: 0.9,
  confidenceParts: {},
  evidence: [],
  diagnostic: null,
  metadata: {},
  sortOrder: 0,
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
function item(over: Partial<ScanItem> & Pick<ScanItem, "text">): ScanItem {
  counter++;
  return {
    ...base,
    id: `i${counter}`,
    key: `k${counter}`,
    kind: "RESOLUTION",
    number: null,
    sortOrder: counter,
    proposed: { kind: "RESOLUTION", parentKey: null, title: null, originalLabel: null, number: null, regions: [region], text: over.text, latex: null, confidence: 0.9 },
    ...over,
  } as ScanItem;
}

/** A resolução do item k do Ejercicio N, como o perfil do Solucionario a entrega. */
const solution = (group: string, number: string, text: string, over: Partial<ScanItem> = {}) =>
  item({ number, originalLabel: `-${number}.`, text, metadata: { resolutionGroup: group, exercise: Number(group) }, ...over });

const question = (group: string | null, label: string, over: Partial<ResolvableQuestion> = {}): ResolvableQuestion => ({
  nodeId: `n${group}.${label}`,
  questionId: `q${group}.${label}`,
  label,
  chapter: null,
  inExercises: true,
  solutionLatex: "",
  children: [],
  group,
  ...over,
});

const child = (parent: string, letter: string, solutionLatex = "") => ({
  nodeId: `n${parent}${letter}`,
  questionId: `q${parent}${letter}`,
  label: `${letter})`,
  solutionLatex,
});

const book = (...questions: ResolvableQuestion[]): ResolvedBook => ({ publicationId: "pub-aritmetica", title: "Aritmética", questions });

const plan = (items: readonly ScanItem[], resolved: ResolvedBook | null) => planResolutionApproval({ items, includeSuggested: false, resolved });

describe("resolutionGroupOf", () => {
  it("o N do Ejercicio, em número; sem grupo, a resolução é de um nível só", () => {
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "12" } })).toBe("12");
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "Ejercicio 012" } })).toBe("12");
    expect(resolutionGroupOf({ metadata: { chapter: "II" } })).toBeNull();
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "" } })).toBeNull();
  });
});

describe("planResolutionApproval — chave de dois níveis", () => {
  it("casa o item k com a questão k do grupo N, e não com a k de outro grupo", () => {
    const resolved = book(question("12", "1"), question("12", "2"), question("13", "1"), question("13", "2"));
    const result = plan([solution("12", "2", "R. dos doze"), solution("13", "1", "R. dos treze")], resolved);

    expect(result.skipped).toEqual([]);
    expect(result.steps.map((step) => [step.nodeId, step.number])).toEqual([
      ["n12.2", "12-2"],
      ["n13.1", "13-1"],
    ]);
    expect(result.steps[0]!.parts[0]).toMatchObject({ nodeId: "n12.2", questionId: "q12.2", label: "12-2" });
    expect(result.steps[0]!.parts[0]!.solutionLatex).toBe(`${RESOLUTION_MARK}\n\nR. dos doze`);
    // A âncora é de papel SOLUTION, e a Resposta nem aparece no plano.
    expect(result.steps[0]!.parts[0]!.anchors.map((anchor) => anchor.role)).toEqual(["SOLUTION"]);
  });

  it("a questão de um nível só de mesmo número não serve: a chave é o par", () => {
    // O "1" solto, sem grupo, não é o item 1 do Ejercicio 12.
    const result = plan([solution("12", "1", "x")], book(question(null, "1"), question("13", "1")));
    expect(result.steps).toEqual([]);
    expect(result.skipped).toEqual([{ itemId: expect.any(String), reason: 'não há exercício 12 em "Aritmética"' }]);
  });

  it("o grupo que existe sem o item pede o motivo certo", () => {
    const result = plan([solution("12", "9", "x")], book(question("12", "1")));
    expect(result.skipped[0]!.reason).toBe('o exercício 12 de "Aritmética" não tem o item 9');
  });

  it("o rótulo do grupo e da questão pode trazer texto: 'Ejercicio 12' e '-2.'", () => {
    const result = plan([solution("12", "2", "R. ok")], book(question("Ejercicio 12", "-2.")));
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]!.nodeId).toBe("nEjercicio 12.-2.");
  });

  it("o mesmo (exercício, item) lido duas vezes não vale para nenhuma das duas", () => {
    const result = plan([solution("12", "1", "a"), solution("12", "1", "b")], book(question("12", "1")));
    expect(result.steps).toEqual([]);
    expect(result.skipped.map((entry) => entry.reason)).toEqual([
      "há mais de uma resolução 12-1 nesta varredura",
      "há mais de uma resolução 12-1 nesta varredura",
    ]);
  });

  it("dois itens de exercícios diferentes com o mesmo k não se confundem", () => {
    const result = plan([solution("12", "1", "a"), solution("13", "1", "b")], book(question("12", "1"), question("13", "1")));
    expect(result.steps).toHaveLength(2);
    expect(result.skipped).toEqual([]);
  });

  it("as letras vão às subquestões da questão k, com o rótulo do par", () => {
    const resolved = book(question("12", "3", { children: [child("12.3", "a"), child("12.3", "b")] }));
    const result = plan([solution("12", "3", "Antes.\n\na) R. um\n\nb) R. dois")], resolved);

    const step = result.steps[0]!;
    expect(step.flagged).toBeNull();
    expect(step.parts.map((part) => [part.label, part.piece])).toEqual([
      ["12-3", "Antes."],
      ["12-3 a)", expect.stringContaining("R. um")],
      ["12-3 b)", expect.stringContaining("R. dois")],
    ]);
  });

  it("a questão com letras e a solução sem elas vai para Com problema, como no livro de um nível", () => {
    const resolved = book(question("12", "3", { children: [child("12.3", "a"), child("12.3", "b")] }));
    const result = plan([solution("12", "3", "R. tudo junto")], resolved);
    expect(result.steps[0]!.flagged).toMatch(/não traz as letras/);
    expect(result.flagged).toHaveLength(1);
  });

  it("onde a questão já tem o texto do livro de resoluções, não escreve de novo", () => {
    const marked = `A do livro.\n\n${RESOLUTION_MARK}\n\njá estava`;
    const result = plan([solution("12", "1", "outro")], book(question("12", "1", { solutionLatex: marked })));
    expect(result.steps).toEqual([]);
    expect(result.skipped[0]!.reason).toBe("o item 1 do exercício 12 já tem o texto do livro de resoluções");
  });

  it("junta à resolução que a questão já tinha, sob a marca", () => {
    const result = plan([solution("12", "1", "R. nova")], book(question("12", "1", { solutionLatex: "A do livro." })));
    expect(result.steps[0]!.parts[0]!.solutionLatex).toBe(`A do livro.\n\n${RESOLUTION_MARK}\n\nR. nova`);
  });

  it("o LaTeX que o perfil montou da geometria vale, quando a visão não leu nada", () => {
    const frac = solution("12", "1", "x = (3)/(2)", { latex: "\\[ x = \\frac{3}{2} \\]" });
    const result = plan([frac], book(question("12", "1")));
    expect(result.steps[0]!.parts[0]!.piece).toBe("\\[ x = \\frac{3}{2} \\]");
  });

  it("a visão, e depois a pessoa, valem mais que o LaTeX do perfil", () => {
    const needs = solution("12", "1", "x", { latex: "\\[ x \\]", needsMath: true });
    expect(plan([needs], book(question("12", "1"))).steps[0]!.parts[0]!.piece).toBe("x");

    const seen = solution("12", "2", "x", {
      latex: "\\[ x \\]",
      mathResult: { latex: "x = 1", confidence: 0.9, alternatives: [], providerId: "p", model: "m", durationMs: 1, recognizedAt: "2026-11-25T00:00:00Z" },
    });
    expect(plan([seen], book(question("12", "2"))).steps[0]!.parts[0]!.piece).toBe("x = 1");

    const edited = solution("12", "3", "x", { latex: "\\[ x \\]", reviewedLatex: "x = 2" });
    expect(plan([edited], book(question("12", "3"))).steps[0]!.parts[0]!.piece).toBe("x = 2");
  });

  it("o item recusado, o que não foi aceito e o já aprovado não entram", () => {
    const result = plan(
      [
        solution("12", "1", "a", { reviewState: "REJECTED" }),
        solution("12", "2", "b", { reviewState: "NEEDS_REVIEW" }),
        solution("12", "3", "c", { documentNodeId: "outro" }),
      ],
      book(question("12", "1"), question("12", "2"), question("12", "3")),
    );
    expect(result.steps).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("a publicação que não diz qual livro resolve recusa cada resolução, como sempre", () => {
    const result = plan([solution("12", "1", "a")], null);
    expect(result.skipped).toEqual([{ itemId: expect.any(String), reason: "esta publicação não diz qual livro resolve" }]);
  });
});

describe("planResolutionApproval — o Fundamentos não muda", () => {
  it("sem resolutionGroup, o número casa com a questão de primeiro nível, mesmo que o livro tenha grupos", () => {
    const fme = item({ number: "48", originalLabel: "48.", text: "48.\nEntão n(A) = 12.", metadata: { chapter: "II" } });
    const result = plan([fme], book(question("7", "48", { chapter: "II" })));
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ nodeId: "n7.48", number: "48" });
    expect(result.steps[0]!.parts[0]!.label).toBe("48");
  });

  it("o texto cru vai pelo caminho de sempre: uma linha vira um parágrafo escapado", () => {
    const fme = item({ number: "48", originalLabel: "48.", text: "48.\n100% de 5 = 5", metadata: { chapter: "II" }, latex: "ignorado" });
    const result = plan([fme], book(question(null, "48", { chapter: "II" })));
    expect(result.steps[0]!.parts[0]!.piece).toBe("100\\% de 5 = 5");
  });
});
