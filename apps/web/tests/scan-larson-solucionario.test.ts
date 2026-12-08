import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil do *Solucionario do Cálculo de Larson* (`book-larson-solucionario-v1`): o livro de
 * resoluções de chave "seção + número" (ADR 0013).
 *
 * Duas camadas, como o `scan-baldor-solucionario.test.ts`: uma página em miniatura, com a geometria
 * do livro, que roda em qualquer máquina; e a medição contra o PDF real, que só roda onde ele está.
 */

const profile = captureProfile("book-larson-solucionario-v1")!;

const TIMES = "TimesNewRomanPSMT";
const BOLD = "TimesNewRomanPS-BoldMT";
const SYMBOL = "SymbolMT";

function span(text: string, x0: number, baseline: number, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 9;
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

const L = 77;
const R = 329;
const prose = (n: number, content: string, x: number, baseline: number) => line(n, [span(content, x, baseline)]);
const head = (n: number, content: string, baseline: number) => line(n, [span(content, 66, baseline, { bold: true, fontName: BOLD, size: 13 })]);
/** O número do exercício: um trecho em negrito, na margem da coluna. */
const num = (n: number, label: string, x: number, baseline: number) => line(n, [span(label, x, baseline, { bold: true, fontName: BOLD })]);

function page(pageNumber: number, lines: readonly TextLine[]): PageModel {
  return { pageNumber, width: 612, height: 792, lines, graphics: [], scanned: false };
}

/** O cabeçalho corrente e o rodapé: mobília que o livro repete e que nunca é solução. */
const furniture = (n: number) => [
  line(n, [span("Section 2.4 The Chain Rule 150", 300, 44)]),
  line(n, [span("https://www.jamarana.com", 253, 770)]),
  line(n, [span("151", 66, 750, { bold: true, fontName: BOLD })]),
];

const p1 = page(151, [
  ...furniture(151),
  head(151, "Section 2.4 The Chain Rule", 80),
  // 1. A conta vem uns pontos ACIMA do número, e com símbolo da fonte Symbol: vai à visão.
  line(151, [span("y \u0002 3x", 90, 117), span("\u0003 2", 130, 117, { fontName: SYMBOL })]),
  num(151, "1.", L, 120),
  // 2. Prosa pura: o texto da camada basta.
  num(151, "2.", L, 160),
  prose(151, "x-intercept: (2, 0)", 87, 175),
  prose(151, "Matches graph (b).", 87, 189),
  // 3. Duas letras: ficam no texto, uma em cada linha.
  num(151, "3.", L, 220),
  prose(151, "(a) True", 87, 220),
  prose(151, "(b) False. The function is even.", 87, 234),
  // 9. Na coluna da direita, ACIMA do título da seção 2.5: ainda é da 2.4.
  line(151, [span("9.", R, 100, { bold: true, fontName: BOLD }), span("Because it is odd.", R + 14, 100)]),
  // A marca d'água cola o "49." da direita ao fim de uma linha da esquerda: o trecho dela sai.
  line(151, [
    span("https://www.jamarana.com", 137, 140, { size: 36 }),
    span("49.", R, 140, { bold: true, fontName: BOLD }),
    span("Proof by induction.", R + 14, 140),
  ]),
  head(151, "Section 2.5 Implicit Differentiation", 300),
  // Abaixo do título, nas duas colunas: a 2.5.
  line(151, [span("1.", L, 330, { bold: true, fontName: BOLD }), span("Differentiate both sides.", L + 13, 330)]),
  line(151, [span("2.", R, 330, { bold: true, fontName: BOLD }), span("See the figure.", R + 13, 330)]),
]);

const p2 = page(189, [
  head(189, "Review Exercises for Chapter 2", 80),
  line(189, [span("1.", L, 110, { bold: true, fontName: BOLD }), span("The slope is 3.", L + 13, 110)]),
  head(189, "Problem Solving for Chapter 2", 300),
  line(189, [span("1.", L, 330, { bold: true, fontName: BOLD }), span("The limit is 0.", L + 13, 330)]),
]);

describe("o Solucionario do Larson em miniatura", () => {
  const items = buildProposal([p1, p2], profile).items;
  const get = (group: string, number: string) =>
    items.find((item) => item.metadata["resolutionGroup"] === group && item.number === number);

  it("a chave é seção + número: o grupo no metadata e o número do exercício", () => {
    expect(items.map((item) => [item.metadata["resolutionGroup"], item.number, item.originalLabel])).toEqual([
      ["2.4", "1", "1."],
      ["2.4", "2", "2."],
      ["2.4", "3", "3."],
      ["2.5", "1", "1."],
      ["2.4", "9", "9."],
      ["2.4", "49", "49."],
      ["2.5", "2", "2."],
      ["2.R", "1", "1."],
      ["2.SP", "1", "1."],
    ]);
    expect(items.every((item) => item.kind === "RESOLUTION" && item.parentKey === null)).toBe(true);
    // "2.4:1" e "2.5:1" são duas resoluções, e não uma.
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    expect(get("2.4", "1")!.metadata["chapter"]).toBe("2");
  });

  it("a revisão e os problemas do capítulo são grupos próprios: 2.R e 2.SP", () => {
    expect(get("2.R", "1")!.text).toBe("The slope is 3.");
    expect(get("2.SP", "1")!.text).toBe("The limit is 0.");
    expect(get("2.R", "1")!.evidence[0]).toBe("revisão do capítulo 2, exercício 1");
    expect(get("2.SP", "1")!.evidence[0]).toBe("problemas do capítulo 2, exercício 1");
  });

  it("a coluna da direita acima do título da seção nova ainda é da seção antiga", () => {
    expect(get("2.4", "9")!.text).toBe("Because it is odd.");
    expect(get("2.5", "1")!.text).toBe("Differentiate both sides.");
    expect(get("2.5", "2")!.text).toBe("See the figure.");
  });

  it("a marca d'água sai, e o número da direita que ela colava à esquerda abre a resolução", () => {
    expect(get("2.4", "49")!.text).toBe("Proof by induction.");
    expect(items.some((item) => /jamarana|universitarios/i.test(item.text))).toBe(false);
  });

  it("o cabeçalho corrente e o número da página não entram em solução nenhuma", () => {
    expect(items.some((item) => /Chain Rule 150|^151$/.test(item.text))).toBe(false);
  });

  it("a conta que a camada dá acima do número é da resolução dele, e o símbolo perdido vai à visão", () => {
    const item = get("2.4", "1")!;
    expect(item.text).toContain("3x");
    expect(item.needsMath).toBe(true);
    expect(item.latex).toBeNull();
    expect(item.evidence).toContain("a camada de texto perdeu os símbolos");
    // A conta de 1 não vaza para a resolução anterior (não há) nem para a 2.
    expect(get("2.4", "2")!.text).not.toContain("3x");
  });

  it("a solução em prosa leva o texto e o LaTeX da camada, sem visão; as letras ficam", () => {
    const two = get("2.4", "2")!;
    expect(two.text).toBe("x-intercept: (2, 0) Matches graph (b).");
    expect(two.needsMath).toBe(false);
    expect(two.latex).toBe("x-intercept: (2, 0) Matches graph (b).");
    const three = get("2.4", "3")!;
    expect(three.text).toBe("(a) True\n(b) False. The function is even.");
    expect(three.needsMath).toBe(false);
  });

  it("toda resolução tem de onde recortar", () => {
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });

  it("reconhece o Solucionario pelo cabeçalho corrente, pelos títulos e pelos números", () => {
    const { score, evidence } = profile.score([p1, p2]);
    expect(score).toBeGreaterThan(0.5);
    expect(evidence).toContain("Solucionario");
    expect(profile.score([page(1, [prose(1, "Un libro cualquiera", 60, 100)])]).score).toBe(0);
    // O perfil do Complemento do Fundamentos também reconhece número em negrito na margem e empata:
    // quem manda é o perfil gravado na publicação, e o Larson fica entre os dois primeiros.
    expect(rankProfiles([p1, p2]).slice(0, 2).map((r) => r.id)).toContain("book-larson-solucionario-v1");
  });
});

/* ------------------------------------------------------------------------------------------------
 * O PDF real
 * ---------------------------------------------------------------------------------------------- */

const PDF = "/mnt/e/Livros/Ron Larson/Calculo, Tomo I & II, Solucionario, (1884)/Calculo, Tomo I & II, Soluciona - Ron Larson.pdf";

describe.skipIf(!existsSync(PDF))("o Solucionario do Larson, contra o PDF real", () => {
  it("lê o capítulo P: as quatro seções, a revisão e os problemas, com a coluna do pé da página certa", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF)));
    const pages: PageModel[] = [];
    try {
      expect(pdf.pageCount).toBe(1609);
      for (let n = 1; n <= 50; n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    const items = buildProposal(pages, profile).items;
    const numbers = (group: string) => items.filter((item) => item.metadata["resolutionGroup"] === group).map((item) => Number(item.number));

    expect([...new Set(items.map((item) => item.metadata["resolutionGroup"]))]).toEqual(["P.1", "P.2", "P.3", "P.4", "P.R", "P.SP"]);
    // P.1: o exercício 1 abre a seção, e a conta dele (a camada a dá acima do número) é dele.
    expect(numbers("P.1")[0]).toBe(1);
    expect(numbers("P.1")).toContain(49);
    // P.3 termina na coluna da direita acima do título de P.4 (p. 35): 106 a 112 são de P.3.
    expect(numbers("P.3")).toEqual(expect.arrayContaining([106, 107, 108, 109, 110, 111, 112]));
    expect(numbers("P.4")).not.toContain(106);
    expect(numbers("P.4")[0]).toBe(1);
    // Nenhum cabeçalho, rodapé ou marca d'água vira solução.
    expect(items.some((item) => /jamarana|universitarios|Chapter P/.test(item.text))).toBe(false);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
    // Item que não precisa da visão leva o LaTeX pronto.
    expect(items.filter((item) => !item.needsMath).every((item) => typeof item.latex === "string")).toBe(true);
  });
});
