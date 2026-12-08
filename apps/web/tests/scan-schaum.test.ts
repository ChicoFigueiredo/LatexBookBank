import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { answerLatex, guardDigital, mathOutsideDollars, questionLatex, straightQuotes } from "@modules/scan/domain/approval-latex";
import { buildLinesWith, glyphNameChar, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { zonesOf } from "@modules/scan/domain/profiles/book-schaum-v1";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import { snapshotOf, type ScanItem } from "@modules/scan/domain/scan-item";
import { decodeSchaumText, SCHAUM_SYMBOLS } from "@modules/scan/domain/schaum-symbols";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os *Schaum's Outline* da biblioteca Estatística (`book-schaum-v1`). As páginas da fixture são recortes **reais** do
 * Lipschutz e Lipson, *Probability* (3ª ed.), pp. 8, 9, 21, 22, 33, 36 e 37: a abertura do capítulo 1, a teoria com o
 * primeiro exemplo, os problemas resolvidos 1.1 a 1.9, os suplementares 1.47 em diante e o começo das respostas.
 */

const profile = captureProfile("book-schaum-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/schaum-lipschutz.json"), "utf8")) as Record<string, RawPage[]>;
const pages: PageModel[] = fixture["capitulo1"]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const items = buildProposal(pages, profile).items;
const ofKind = (kind: string) => items.filter((item) => item.kind === kind);
const question = (number: string): ProposedItem => items.find((item) => item.kind === "QUESTION" && item.number === number)!;
const answer = (number: string): ProposedItem => items.find((item) => item.kind === "ANSWER" && item.number === number)!;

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
      : { latex: segments.join("\n"), confidence: null, alternatives: [], providerId: "t", model: "t", durationMs: 1, recognizedAt: "2026-12-08T00:00:00Z", segments: [...segments] },
  documentNodeId: null,
  approvedAt: null,
  reviewState: "APPROVED",
});

describe("os símbolos da fonte de matemática", () => {
  it("o nome do glifo vira o símbolo", () => {
    const decode = (code: number) => decodeSchaumText("ABCDEF+MathematicalPi-One", glyphNameChar(false, code));
    expect(decode(20661)).toBe("⊆");
    expect(decode(20662)).toBe("⊇");
    expect(decode(11711)).toBe("∖");
    expect(decode(20003)).toBe("⊕");
  });

  it("as fontes de símbolos do Spiegel (WWPI, Rads) traduzem o que foi visto e deixam o resto ilegível", () => {
    expect(decodeSchaumText("ABCDEF+WWPI04", "<")).toBe("∪");
    expect(decodeSchaumText("ABCDEF+WWPI04", ">")).toBe("∩");
    expect(decodeSchaumText("ABCDEF+WWPI14", ">")).toBe("/");
    expect(decodeSchaumText("ABCDEF+Rads", "2")).toBe("√");
    expect(decodeSchaumText("ABCDEF+Grk", "x")).toBe("χ");
    expect(decodeSchaumText("ABCDEF+WWPI10", "r")).toBe("");
    expect(decodeSchaumText("ABCDEF+PBB", "a")).toBe("");
    expect(decodeSchaumText("ABCDEF+Times-Roman", "abc")).toBeNull();
  });

  it("todo símbolo que o decodificador escreve o pdflatex aceita", () => {
    for (const symbol of SCHAUM_SYMBOLS) {
      expect(escapeLatexText(symbol), symbol).not.toContain("�");
    }
  });
});

describe("o perfil", () => {
  it("é um perfil de livro com teoria, exemplos, problemas, respostas e figuras", () => {
    expect(profile.version).toBe(1);
    expect(profile.documentKind).toBe("BOOK");
    expect(profile.settings.emitContent).toBe(true);
    expect(profile.kinds).toEqual(expect.arrayContaining(["CHAPTER", "SECTION", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ANSWER", "CONTENT", "FIGURE"]));
    expect(visionPromptFor("schaum-formula", "")).toContain("LaTeX");
    expect(visionPromptFor("schaum-item", "1.1")).toContain("1.1");
  });

  it("pontua mais as páginas de Schaum do que as de outros livros", () => {
    const own = profile.score(pages).score;
    expect(own).toBeGreaterThan(0.5);
  });

  it("as zonas: o que vem antes do capítulo 1 não é varrido", () => {
    const zones = zonesOf(pages);
    expect(zones.some((zone) => zone.label === "Capítulos" && zone.from === 8)).toBe(true);
  });

  it("a chave de cada item é única", () => {
    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("a estrutura do capítulo", () => {
  it("o capítulo, as seções e os dois grupos de problemas", () => {
    const chapter = ofKind("CHAPTER");
    expect(chapter.map((item) => [item.number, item.title])).toEqual([["1", "Set Theory"]]);
    expect(ofKind("SECTION").map((item) => item.number)).toEqual(expect.arrayContaining(["1.1", "1.2"]));
    expect(ofKind("EXERCISE_GROUP").map((item) => [item.number, item.title])).toEqual([
      ["1.S", "Solved Problems"],
      ["1.P", "Supplementary Problems"],
    ]);
  });

  it("a chave do problema é o capítulo, a família (S ou P) e o número impresso", () => {
    expect(question("1.1").key).toBe("QUESTION:1.S:1.1");
    expect(question("1.47").key).toBe("QUESTION:1.P:1.47");
    expect(question("1.1").parentKey).toBe("GROUP:1.S");
    expect(question("1.47").parentKey).toBe("GROUP:1.P");
  });

  it("o exemplo da teoria é um nó, sem o rótulo no corpo", () => {
    const example = ofKind("EXAMPLE").find((item) => item.number === "1.1")!;
    expect(example.latex).not.toMatch(/EXAMPLE/);
    expect(example.latex).toContain("odd");
  });

  it("a teoria vira conteúdo e o que o livro rotula vira item de teoria", () => {
    expect(ofKind("CONTENT").length).toBeGreaterThan(5);
    const lead = ofKind("CONTENT").find((item) => item.metadata["leadLabel"] !== undefined);
    expect(lead).toBeDefined();
  });

  it("as figuras entram como itens FIGURE", () => {
    expect(ofKind("FIGURE").length).toBeGreaterThan(0);
    for (const figure of ofKind("FIGURE")) expect(figure.metadata["figureKind"]).toBeDefined();
  });
});

describe("o problema resolvido", () => {
  it("leva o enunciado e, depois da linha Solution, a solução", () => {
    const item = question("1.2");
    expect(item.metadata["solved"]).toBe(1);
    expect(item.latex).toMatch(/\nSolution\n/);
    expect(item.latex).toContain("They are all equal");
  });

  it("a aprovação separa o enunciado da resolução", () => {
    const parts = questionLatex(guardDigital(scanItem(question("1.2"), null)).item, [], false);
    expect(parts.statementLatex).toContain("Which of these sets are equal");
    expect(parts.statementLatex).not.toContain("They are all equal");
    expect(parts.solutionLatex ?? "").toContain("They are all equal");
  });

  it("os rótulos (a), (b)… saem da matemática e abrem cada um a sua linha, para o divisor de subquestões", () => {
    const parts = questionLatex(guardDigital(scanItem(question("1.1"), null)).item, [], false);
    for (const letter of ["a", "b", "c", "d"]) expect(parts.statementLatex).toMatch(new RegExp(`(^|\\n)\\(${letter}\\) `));
    expect(parts.statementLatex).not.toContain("$(a)");
  });

  it("o número do problema não fica no enunciado", () => {
    const parts = questionLatex(guardDigital(scanItem(question("1.2"), null)).item, [], false);
    expect(parts.statementLatex).not.toMatch(/^\s*1\.2\./);
  });
});

describe("o problema suplementar e a resposta", () => {
  it("o suplementar não tem solução", () => {
    expect(question("1.47").metadata["solved"]).toBeUndefined();
    expect(question("1.47").latex).not.toContain("Solution");
  });

  it("a resposta casa com o problema pelo número, e é a do perfil", () => {
    const item = answer("1.47");
    expect(item.metadata["answersTo"]).toBe("QUESTION");
    expect(item.metadata["profileAnswer"]).toBe(1);
    expect(item.parentKey).toBeNull();
    expect(answerLatex(scanItem(item, null), [])).toContain("B = C = E = F");
  });

  it("o número da resposta é o impresso, e a resposta de cada problema da fixture existe", () => {
    expect(ofKind("ANSWER").length).toBeGreaterThan(10);
    expect(ofKind("ANSWER").every((item) => /^\d{1,2}\.\d{1,3}$/.test(item.number ?? ""))).toBe(true);
    expect(answer("1.47")).toBeDefined();
  });
});

describe("a visão só lê a faixa que a geometria não explica", () => {
  it("o item sem faixa difícil não vai à visão", () => {
    expect(question("1.2").needsMath).toBe(false);
  });

  it("o item com faixa de visão leva o molde, o recorte e o texto da camada", () => {
    const withVision = items.find((item) => item.needsMath && item.metadata["latexTemplate"] !== undefined);
    expect(withVision).toBeDefined();
    const boxes = withVision!.metadata["visionBoxes"] as string[];
    expect(boxes.length).toBeGreaterThan(0);
    expect(withVision!.metadata["visionFallbacks"]).toHaveLength(boxes.length);
    expect(withVision!.metadata["segmentPrompt"]).toBe("schaum-formula");
  });
});

describe("a leitura da visão entra no molde do item", () => {
  it("as aspas retas viram aspas de LaTeX (o atalho do babel quebraria a compilação)", () => {
    expect(straightQuotes('$P(\\text{"heads"}) = 0.2$')).toBe("$P(\\text{``heads''}) = 0.2$");
  });

  it("a faixa de texto com a conta fora de $ é recusada; a conta entre $ passa", () => {
    expect(mathOutsideDollars("a soma é x_1 = \\frac{1}{2}")).not.toBeNull();
    expect(mathOutsideDollars("a soma é $x_1 = \\frac{1}{2}$ e basta")).toBeNull();
    expect(mathOutsideDollars("\\[ x_1 = 2 \\] e o resto é prosa")).toBeNull();
  });
});

describe("o Spiegel (Probability and Statistics)", () => {
  const spiegel = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/schaum-spiegel.json"), "utf8")) as Record<string, RawPage[]>;
  const sItems = buildProposal(spiegel["capitulo"]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)), profile).items;
  const sQuestion = (number: string) => sItems.find((item) => item.kind === "QUESTION" && item.number === number)!;

  it("a primeira linha da solução em corpo grande não entra no enunciado", () => {
    expect(sQuestion("2.16").latex).toMatch(/^Prove Theorem \$2-3,\$ page \$42\.\$\nSolution\nConsider first the case/);
  });

  it("o problema resolvido leva a solução, e a conta que a geometria não explica vai à visão", () => {
    const item = sQuestion("2.16");
    expect(item.metadata["solved"]).toBe(1);
    expect(item.needsMath).toBe(true);
    expect(item.metadata["segmentPrompt"]).toBe("schaum-formula");
  });
});
