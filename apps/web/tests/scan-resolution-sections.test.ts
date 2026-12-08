import { describe, expect, it } from "vitest";

import { sectionGroupOf, sectionKeyOf, type GroupPathEntry } from "@modules/scan/domain/resolution-group";
import {
  planResolutionApproval,
  resolutionGroupOf,
  type ResolvableQuestion,
  type ResolvedBook,
} from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * A aprovação cruzada do Solucionario do Larson: o grupo da chave é a **seção** ("2.4", "P.1",
 * "2.R", "2.SP") e a numeração recomeça em cada uma (ADR 0013).
 */

const entry = (kind: string, label: string | null, title: string | null = null): GroupPathEntry => ({ kind, label, title });

describe("o grupo de seção", () => {
  it("a forma canônica é a mesma para o que o livro de resoluções escreve", () => {
    expect(sectionGroupOf("2.4")).toBe("2.4");
    expect(sectionGroupOf("p.1")).toBe("P.1");
    expect(sectionGroupOf("2.04")).toBe("2.4");
    expect(sectionGroupOf("2.r")).toBe("2.R");
    expect(sectionGroupOf("10.sp")).toBe("10.SP");
    // O número de um "Ejercicio N" não é seção.
    expect(sectionGroupOf("12")).toBeNull();
    expect(sectionGroupOf("Ejercicio 12")).toBeNull();
  });

  it("o grupo da questão vem do caminho dela: a seção, o grupo de exercícios e o capítulo", () => {
    // O título da seção traz o capítulo.seção.
    expect(sectionKeyOf([entry("QUESTION_GROUP", null, "Ejercicios"), entry("SECTION", "P.1", "Gráficas y modelos")])).toBe("P.1");
    expect(sectionKeyOf([entry("SECTION", null, "2.4 La regla de la cadena"), entry("CHAPTER", "2", "Derivación")])).toBe("2.4");
    expect(sectionKeyOf([entry("SECTION", null, "Sección 10.3 Ecuaciones paramétricas")])).toBe("10.3");
    // O repaso e a solução de problemas ficam sob o capítulo.
    expect(sectionKeyOf([entry("QUESTION_GROUP", null, "Ejercicios de repaso"), entry("CHAPTER", "2", "Derivación")])).toBe("2.R");
    expect(sectionKeyOf([entry("QUESTION_GROUP", null, "Solución de problemas"), entry("CHAPTER", null, "Capítulo P Preparación")])).toBe("P.SP");
    // Sem seção nem repaso, não há grupo.
    expect(sectionKeyOf([entry("CHAPTER", "2", "Derivación")])).toBeNull();
    expect(sectionKeyOf([entry("QUESTION_GROUP", null, "Ejercicios de repaso")])).toBeNull();
  });

  it("um decimal no título não é seção, e o capítulo não vira seção sozinho", () => {
    expect(sectionKeyOf([entry("SECTION", null, "Versión 2.4.1")])).toBeNull();
    expect(sectionKeyOf([entry("SECTION", null, "Capítulo 2")])).toBeNull();
  });
});

const region = { pageNumber: 20, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } };
let counter = 0;
function resolution(group: string, number: string, text: string): ScanItem {
  counter++;
  return {
    id: `i${counter}`,
    key: `RESOLUTION:${group}:${number}`,
    kind: "RESOLUTION",
    parentKey: null,
    number,
    originalLabel: `${number}.`,
    title: null,
    pageNumber: 20,
    printedPage: null,
    regions: [region],
    text,
    latex: null,
    needsMath: false,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    metadata: { resolutionGroup: group, chapter: group.split(".")[0] },
    sortOrder: counter,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN",
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
    reviewState: "APPROVED",
    proposed: { kind: "RESOLUTION", parentKey: null, title: null, originalLabel: null, number, regions: [region], text, latex: null, confidence: 0.9 },
  } as unknown as ScanItem;
}

const question = (path: GroupPathEntry[], label: string, over: Partial<ResolvableQuestion> = {}): ResolvableQuestion => ({
  nodeId: `n${path[1]?.label ?? path[0]?.title}.${label}`,
  questionId: `q${path[1]?.label ?? path[0]?.title}.${label}`,
  label,
  chapter: null,
  inExercises: true,
  solutionLatex: "",
  children: [],
  groupPath: path,
  ...over,
});

const book = (questions: ResolvableQuestion[]): ResolvedBook => ({ publicationId: "pub", title: "Cálculo, Tomo I", questions });

const sec = (label: string) => [entry("QUESTION_GROUP", null, "Ejercicios"), entry("SECTION", label, "Título"), entry("CHAPTER", "2")];
const repaso = [entry("QUESTION_GROUP", null, "Ejercicios de repaso"), entry("CHAPTER", "2", "Derivación")];

describe("o plano da aprovação cruzada por seção", () => {
  const questions = [question(sec("2.4"), "1"), question(sec("2.4"), "2"), question(sec("2.5"), "1"), question(repaso, "1")];

  it("a resolução k do grupo 2.4 vai para a questão k da seção 2.4, e a de 2.5 para a de 2.5", () => {
    const plan = planResolutionApproval({
      items: [resolution("2.4", "1", "R 2.4-1"), resolution("2.5", "1", "R 2.5-1"), resolution("2.R", "1", "R 2.R-1")],
      includeSuggested: false,
      resolved: book(questions),
    });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.map((step) => [step.number, step.nodeId])).toEqual([
      ["2.4-1", "n2.4.1"],
      ["2.5-1", "n2.5.1"],
      ["2.R-1", "n2.1"],
    ]);
  });

  it("o exercício que a seção não tem fica de fora, com o motivo", () => {
    const plan = planResolutionApproval({
      items: [resolution("2.4", "9", "R"), resolution("3.1", "1", "R")],
      includeSuggested: false,
      resolved: book(questions),
    });
    expect(plan.steps).toHaveLength(0);
    expect(plan.skipped.map((entry) => entry.reason)).toEqual([
      'a seção 2.4 de "Cálculo, Tomo I" não tem o exercício 9',
      'não há seção 3.1 em "Cálculo, Tomo I"',
    ]);
  });

  it("o grupo numérico do Baldor segue como era, e o de seção não o confunde", () => {
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "12" } })).toBe("12");
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "Ejercicio 12" } })).toBe("12");
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "2.4" } })).toBe("2.4");
    expect(resolutionGroupOf({ metadata: { resolutionGroup: "2.SP" } })).toBe("2.SP");
  });
});
