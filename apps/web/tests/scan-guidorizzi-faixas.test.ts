import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { composeSegments, guardDigital, questionLatex } from "@modules/scan/domain/approval-latex";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { snapshotOf, type ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * O item que o perfil monta por faixas (`latexTemplate`): o texto exato da camada, e a visão só na imagem de fórmula.
 * A aprovação põe a leitura de cada faixa no lugar dela, se ela passa nas travas.
 */

const profile = captureProfile("book-guidorizzi-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/guidorizzi.json"), "utf8")) as Record<string, RawPage[]>;
const items = buildProposal(fixture["exercicios"]!.map((raw) => buildLines(raw)), profile).items;
const question = (number: string): ProposedItem => items.find((item) => item.kind === "QUESTION" && item.number === number)!;

const scanItem = (item: ProposedItem, segments: readonly string[] | null): ScanItem => ({
  ...item,
  id: `id-${item.key}`,
  sortOrder: 1,
  reviewedText: null,
  reviewedLatex: null,
  proposed: snapshotOf(item),
  origin: "SCAN",
  aiDecision: null,
  mathResult:
    segments === null
      ? null
      : { latex: segments.join("\n"), confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-12-07T00:00:00Z", segments: [...segments] },
  documentNodeId: null,
  approvedAt: null,
  reviewState: "APPROVED",
});

describe("o item montado por faixas", () => {
  it("a leitura da faixa entra no lugar da imagem, entre $, e o texto em volta é o da camada", () => {
    const item = scanItem(question("4"), ["f(x) = \\sqrt{x}"]);
    const composed = composeSegments(item)!;
    expect(composed.problems).toEqual([]);
    expect(composed.latex).toContain("Prove que $f(x) = \\sqrt{x}$ é contínua.");
    expect(guardDigital(item).item.mathResult).toBeNull();
  });

  it("a faixa que a visão não leu fica com a marca, e a que não compila também, com o motivo", () => {
    const unread = composeSegments(scanItem(question("4"), null))!;
    expect(unread.latex).toContain("\\fbox{?}");
    expect(unread.problems.join(" ")).toContain("sem leitura");
    const broken = composeSegments(scanItem(question("4"), ["\\frac{1}{"]))!;
    expect(broken.latex).toContain("\\fbox{?}");
    expect(broken.problems.join(" ")).toContain("faixa 1");
    const meta = composeSegments(scanItem(question("4"), ["A imagem está vazia."]))!;
    expect(meta.problems.join(" ")).toContain("frase do modelo");
  });

  it("o enunciado que vai ao livro tem o texto da camada e a fórmula lida, sem o número", () => {
    const latex = questionLatex(guardDigital(scanItem(question("4"), ["f(x) = \\sqrt{x}"])).item, [], false).statementLatex;
    expect(latex).toContain("Prove que $f(x) = \\sqrt{x}$ é contínua.");
    expect(latex).not.toMatch(/^\s*4\./);
  });

  it("o exercício sem imagem não é montado por faixas", () => {
    expect(composeSegments(scanItem(question("3"), null))).toBeNull();
  });
});
