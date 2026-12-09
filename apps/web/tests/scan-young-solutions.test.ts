import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import { letterRows, resolutionFigures } from "@modules/scan/domain/profiles/young-solutions-figures";
import { youngResolucaoPrompt } from "@modules/scan/domain/profiles/young-solutions-prompts";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil do *Solutions Manual* de Young e Freedman (`book-young-solutions-v1`): o livro de resoluções de
 * chave "capítulo.número" (ADR 0013).
 *
 * Duas camadas, como o `scan-larson-solucionario.test.ts`: uma página em miniatura, com a geometria do manual,
 * que roda em qualquer máquina; e a medição contra o PDF real, que só roda onde ele está.
 */

const profile = captureProfile("book-young-solutions-v1")!;

const TIMES = "TimesNewRoman";
const BOLD = "TimesNewRoman,Bold";
const SYMBOL = "Symbol";

function span(text: string, x0: number, baseline: number, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 9.5;
  return {
    text,
    x0,
    x1: x0 + text.length * size * 0.5,
    baseline,
    size,
    y0: baseline - size * 0.8,
    y1: baseline + size * 0.22,
    fontName: TIMES,
    bold: false,
    italic: false,
    math: false,
    ...over,
  };
}

let counter = 0;
function line(pageNumber: number, spans: readonly TextSpan[]): TextLine {
  const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
  counter++;
  return {
    id: `p${pageNumber}-l${counter}`,
    pageNumber,
    text: sorted.map((s) => s.text).join(" "),
    spans: sorted,
    size: sorted[0]!.size,
    fontName: sorted[0]!.fontName,
    bold: sorted.every((s) => s.bold),
    italic: false,
    mathRatio: 0,
    x0: Math.min(...spans.map((s) => s.x0)),
    y0: Math.min(...spans.map((s) => s.y0)),
    x1: Math.max(...spans.map((s) => s.x1)),
    y1: Math.max(...spans.map((s) => s.y1)),
  };
}

const M = 65; // a margem do número
const B = 99; // o corpo
/** "2.13. IDENTIFY: …": o número e a primeira frase no mesmo trecho em negrito, como no PDF. */
const num = (n: number, label: string, baseline: number, rest = "IDENTIFY: Find the speed.") =>
  line(n, [span(`${label} ${rest}`, M, baseline, { bold: true, fontName: BOLD })]);
const prose = (n: number, content: string, baseline: number) => line(n, [span(content, B, baseline)]);
const title = (n: number, content: string, baseline: number) => line(n, [span(content, 104, baseline, { bold: true, fontName: BOLD, size: 13.5 })]);

/** O cabeçalho corrente, o copyright e o número da página: mobília que o livro repete. */
const furniture = (n: number, head: string, folio: string) => [
  line(n, [span(head, 60, 66, { bold: true, fontName: BOLD })]),
  line(n, [span("© Copyright 2012 Pearson Education, Inc. All rights reserved. This material is protected", 60, 746, { size: 8 })]),
  line(n, [span("No portion of this material may be reproduced, in any form or by any means,", 60, 755, { size: 8 })]),
  line(n, [span(folio, 539, 764, { bold: true, fontName: BOLD })]),
];

function page(pageNumber: number, lines: readonly TextLine[]): PageModel {
  return { pageNumber, width: 612, height: 792, lines, graphics: [], scanned: false };
}

const p1 = page(2, [
  ...furniture(2, "1-2 Chapter 1", "1-2"),
  // A marca d'água cruza a conta e cola o seu texto à linha.
  line(2, [span("https://www.jamarana.com", 165, 400, { size: 36, fontName: "Helvetica" }), span("19.3 g", 300, 400)]),
  num(2, "1.1.", 100, "IDENTIFY: Convert units from mi to km."),
  prose(2, "SET UP: 1 in. 2 54 cm, 1 km = 1000 m.", 114),
  // 1.2: só prosa, sem dígito nem símbolo: o texto da camada basta.
  num(2, "1.2.", 160, "IDENTIFY: Think about the situation qualitatively."),
  prose(2, "EVALUATE: The answer makes sense.", 174),
  // 1.3: símbolo da fonte Symbol e número com ponto decimal perdido.
  num(2, "1.3.", 220, "IDENTIFY: Apply the definition."),
  line(2, [span("C = + .", 120, 236, { fontName: SYMBOL })]),
  prose(2, "EXECUTE: (a) The value is 5 934 cm.", 250),
  prose(2, "(b) The other value is 2 906 cm.", 264),
]);

const p2 = page(3, [
  ...furniture(3, "Units, Physical Quantities and Vectors 1-3", "1-3"),
  prose(3, "EVALUATE: Continuação da 1.3, na página seguinte.", 90),
  num(3, "1.4.", 130, "IDENTIFY: Convert the units."),
  // O título da página de abertura de capítulo fecha a resolução anterior.
  title(3, "MOTION ALONG A STRAIGHT LINE", 300),
  num(3, "2.1.", 340, "IDENTIFY: Average velocity."),
  prose(3, "SET UP: Use v = d/t.", 354),
]);

describe("o Solutions Manual de Young e Freedman em miniatura", () => {
  const items = buildProposal([p1, p2], profile).items;
  const get = (printed: string) => items.find((item) => item.metadata["printed"] === printed);

  it("a chave é capítulo:número, e o rótulo impresso é o número do item", () => {
    expect(items.map((item) => [item.key, item.metadata["resolutionGroup"], item.number, item.originalLabel])).toEqual([
      ["RESOLUTION:1:1", "1", "1", "1.1."],
      ["RESOLUTION:1:2", "1", "2", "1.2."],
      ["RESOLUTION:1:3", "1", "3", "1.3."],
      ["RESOLUTION:1:4", "1", "4", "1.4."],
      ["RESOLUTION:2:1", "2", "1", "2.1."],
    ]);
    expect(items.every((item) => item.kind === "RESOLUTION" && item.parentKey === null)).toBe(true);
    expect(get("1.1")!.metadata["chapter"]).toBe("1");
    expect(get("2.1")!.metadata["chapter"]).toBe("2");
    // O capítulo é o grupo, e o número recomeça em 1 em cada um: a chave "capítulo:número" é única.
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });

  it("o texto não leva o número, o cabeçalho, o copyright nem a marca d'água", () => {
    expect(get("1.1")!.text).toBe("IDENTIFY: Convert units from mi to km.\nSET UP: 1 in. 2 54 cm, 1 km = 1000 m.");
    expect(items.some((item) => /jamarana|Copyright|No portion|Chapter 1|1-3/.test(item.text))).toBe(false);
  });

  it("o número vai à visão com o prompt do manual; a prosa sem dígito fica com a camada", () => {
    const one = get("1.1")!;
    expect(one.needsMath).toBe(true);
    expect(one.latex).toBeNull();
    expect(one.metadata["visionPrompt"]).toBe("young-solutions-resolucao");
    expect(get("1.3")!.needsMath).toBe(true);
    const two = get("1.2")!;
    expect(two.needsMath).toBe(false);
    expect(two.latex).toBe("IDENTIFY: Think about the situation qualitatively.\n\nEVALUATE: The answer makes sense.");
    expect(two.metadata["visionPrompt"]).toBeUndefined();
  });

  it("a resolução que vira a página tem uma região por página, e o título do capítulo a fecha", () => {
    const three = get("1.3")!;
    expect(three.regions.map((region) => [region.pageNumber, region.role])).toEqual([
      [2, "PRIMARY"],
      [3, "CONTINUATION"],
    ]);
    // 1.4 acaba antes do título "MOTION ALONG…" (y ≈ 292); a região de 2.1 começa depois dele.
    const four = get("1.4")!.regions[0]!;
    expect((four.box.y + four.box.height) * 792).toBeLessThan(295);
    expect(get("2.1")!.regions[0]!.box.y * 792).toBeGreaterThan(320);
  });

  it("toda resolução tem de onde recortar", () => {
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });

  it("o prompt de visão do manual está registrado e pede unidades em \\mathrm e o rótulo em negrito", () => {
    const prompt = visionPromptFor("young-solutions-resolucao", "2.15")!;
    expect(prompt).toBe(youngResolucaoPrompt("2.15"));
    expect(prompt).toContain("2.15");
    expect(prompt).toContain("\\mathrm{}");
    expect(prompt).toContain("\\textbf{IDENTIFY:}");
  });

  it("reconhece o manual pelo copyright da Pearson e pelos números em negrito", () => {
    const { score, evidence } = profile.score([p1, p2]);
    expect(score).toBeGreaterThan(0.5);
    expect(evidence).toContain("copyright");
    expect(profile.score([page(1, [prose(1, "Um livro qualquer", 100)])]).score).toBe(0);
    // O perfil genérico do livro também pontua; quem manda é o perfil gravado na publicação.
    expect(rankProfiles([p1, p2]).slice(0, 2).map((r) => r.id)).toContain("book-young-solutions-v1");
  });
});

/* ------------------------------------------------------------------------------------------------
 * O PDF real
 * ---------------------------------------------------------------------------------------------- */

const PDF = "/mnt/e/Livros/Hugh D. Young/Sears and Zemansky's University Phy (1919)/Sears and Zemansky's University - Hugh D. Young.pdf";

describe.skipIf(!existsSync(PDF))("o Solutions Manual de Young, contra o PDF real", () => {
  it("lê os capítulos 1 a 3 sem salto, com a mobília e a marca d'água fora", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF)));
    const pages: PageModel[] = [];
    try {
      expect(pdf.pageCount).toBe(1401);
      for (let n = 2; n <= 119; n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    const items = buildProposal(pages, profile).items;
    const numbers = (chapter: string) => items.filter((item) => item.metadata["chapter"] === chapter).map((item) => Number(item.number));
    const sequence = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

    expect(numbers("1")).toEqual(sequence(102));
    expect(numbers("2")).toEqual(sequence(99));
    expect(numbers("3")).toEqual(sequence(90));
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    expect(items.some((item) => /jamarana|universitarios|Copyright|No portion/.test(item.text))).toBe(false);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
    // A camada perde o ponto decimal: a visão lê tudo o que tem número.
    expect(items.filter((item) => item.needsMath).length).toBeGreaterThan(items.length * 0.95);
  });

  it("acha os diagramas das resoluções e a resolução e a parte de cada um", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF)));
    const pages: PageModel[] = [];
    try {
      for (let n = 2; n <= 30; n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    const items = profile.buildItems!(pages);
    const figures = resolutionFigures(pages, items);
    const of = (key: string) => figures.filter((figure) => figure.ownerKey === `RESOLUTION:${key}`);
    // 1.26: os três diagramas (a), (b), (c) num desenho só, dentro da resolução.
    expect(of("1:26")).toHaveLength(1);
    // 1.67: um diagrama em cada parte, (a) e (b).
    expect(of("1:67").map((figure) => figure.letter)).toEqual(["a", "b"]);
    expect(figures.every((figure) => figure.draft.kind === "FIGURE")).toBe(true);
    // A decoração da página de abertura do capítulo (o número em corpo 70) não tem resolução que a cubra.
    expect(figures.filter((figure) => figure.ownerKey === null).every((figure) => figure.pageNumber === 2)).toBe(true);
    expect(letterRows(items.find((item) => item.metadata["printed"] === "1.67")!).map((row) => row.letter)).toEqual(["a", "b"]);
  });
});
