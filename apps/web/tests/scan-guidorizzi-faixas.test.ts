import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { composeSegments, guardDigital, questionLatex } from "@modules/scan/domain/approval-latex";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { isEbookIcon } from "@modules/scan/domain/profiles/guidorizzi-layout";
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

  it("tira o número que a visão pôs na frente da fórmula e recusa a leitura maior do que a imagem comporta", () => {
    const base = question("4");
    const withSize = (size: string): ProposedItem => ({ ...base, metadata: { ...base.metadata, visionSizes: [size] } });
    const numbered = composeSegments(scanItem(withSize("80|20"), ["3. a) $\\lim_{x \\to 2} x$"]))!;
    expect(numbered.latex).toContain("a) $\\lim_{x \\to 2} x$");
    expect(numbered.latex).not.toContain("3. a)");
    const invented = "3. $f(x) = \\begin{cases}\nx^2 & \\text{se } x \\leq 0 \\\\\n2x + 1 & \\text{se } x > 0\n\\end{cases}$";
    const tiny = composeSegments(scanItem(withSize("11|11"), [invented]))!;
    expect(tiny.latex).toContain("\\fbox{?}");
    expect(tiny.problems.join(" ")).toContain("invenção");
  });
});

describe("a leitura que é só a conta", () => {
  it("entra entre $ antes das travas: \\vec solto, \\iint e o número circulado compilam", () => {
    const withKinds = (kinds: string[]): ProposedItem => ({ ...question("4"), metadata: { ...question("4").metadata, visionKinds: kinds } });
    const vec = composeSegments(scanItem(withKinds(["inline"]), ["\\vec{F}(x, y) = y\\vec{i}"]))!;
    expect(vec.problems.join(" ")).toBe("");
    expect(vec.latex).toContain("$\\vec{F}(x, y) = y\\vec{i}$");
    const iint = composeSegments(scanItem(withKinds(["display"]), ["\\iint_S f \\, dS ①"]))!;
    expect(iint.problems).toEqual([]);
    expect(iint.latex).toContain("\\iint_S f \\, dS \\text{\\textcircled{\\scriptsize 1}}");
  });
});

describe("os ícones do e-book", () => {
  it("o play e o ícone de imagem quebrada (quadrados de 12, 21, 28 e 54 pt) não são fórmula", () => {
    const box = (side: number) => ({ x0: 100, y0: 100, x1: 100 + side, y1: 100 + side });
    for (const side of [10, 12, 21, 28, 54]) expect(isEbookIcon(box(side), 595)).toBe(true);
    expect(isEbookIcon(box(16), 595)).toBe(false);
    expect(isEbookIcon({ x0: 0, y0: 0, x1: 25, y1: 40 }, 595)).toBe(false);
  });
});
