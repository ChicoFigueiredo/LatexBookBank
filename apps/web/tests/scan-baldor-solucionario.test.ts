import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLines, type Graphic, type PageModel, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil do *Solucionario de Aritmética de Baldor* (`book-baldor-solucionario-v1`): o livro de
 * resoluções de chave de dois níveis (Ejercicio N, item k).
 *
 * Duas camadas, como o `scan-fme-resolucoes.test.ts`: uma página em miniatura, com a geometria do
 * livro, que roda em qualquer máquina; e a medição contra o PDF real, que só roda onde ele está.
 */

const profile = captureProfile("book-baldor-solucionario-v1")!;

/* ------------------------------------------------------------------------------------------------
 * A página em miniatura
 * ---------------------------------------------------------------------------------------------- */

const CALIBRI = "Calibri";
const CAMBRIA = "Cambria Math";

function span(text: string, x0: number, x1: number, baseline: number, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 9;
  return {
    text,
    x0,
    x1,
    baseline,
    size,
    y0: baseline - size * 0.8,
    y1: baseline + size * 0.22,
    fontName: CALIBRI,
    bold: false,
    italic: false,
    math: false,
    ...over,
  };
}

const mathSpan = (text: string, x0: number, x1: number, baseline: number, size = 9) =>
  span(text, x0, x1, baseline, { fontName: CAMBRIA, math: true, size });

let counter = 0;
function line(spans: readonly TextSpan[]): TextLine {
  const x0 = Math.min(...spans.map((s) => s.x0));
  const x1 = Math.max(...spans.map((s) => s.x1));
  const y0 = Math.min(...spans.map((s) => s.y0));
  const y1 = Math.max(...spans.map((s) => s.y1));
  const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
  const mathChars = spans.filter((s) => s.math).reduce((sum, s) => sum + s.text.length, 0);
  const chars = spans.reduce((sum, s) => sum + s.text.length, 0);
  counter++;
  return {
    id: `l${counter}`,
    pageNumber: 1,
    text: sorted.map((s) => s.text).join(" "),
    spans: sorted,
    size: spans[0]!.size,
    fontName: spans[0]!.fontName,
    bold: spans.every((s) => s.bold),
    italic: false,
    mathRatio: chars === 0 ? 0 : mathChars / chars,
    x0,
    y0,
    x1,
    y1,
  };
}

const text = (content: string, x0: number, baseline: number, extra: Partial<TextSpan> = {}) =>
  line([span(content, x0, x0 + content.length * 4.3, baseline, extra)]);
const heading = (content: string, x0: number, baseline: number) => text(content, x0, baseline, { bold: true, fontName: "Calibri,Bold" });
const bar = (x0: number, x1: number, y: number): Graphic => ({ kind: "drawing", x0, x1, y0: y - 0.3, y1: y + 0.3 });

const COL1 = 43;
const COL2 = 232;

function page(pageNumber: number, lines: readonly TextLine[], graphics: readonly Graphic[] = []): PageModel {
  return {
    pageNumber,
    width: 595,
    height: 842,
    lines: lines.map((l) => ({ ...l, pageNumber })),
    graphics,
    scanned: false,
  };
}

/** O mobiliário que o livro repete: o título no alto, o autor e o número da página embaixo. */
const furniture = () => [
  text("SOLUCIONARIO DE ARITMETICA DE BALDOR", 199, 50, { fontName: "Algerian", size: 11 }),
  text("LEONARDO F. APALA TITO", 42, 778, { size: 11 }),
  text("7", 570, 778, { size: 11 }),
];

const body = [
  ...furniture(),
  // Coluna 1 — o exercício 5, com o título e a frase de abertura que não são de ninguém.
  heading("EJERCICIO 5", COL1, 90),
  text("Efectuar:", COL1, 112),
  // Com "R.": o enunciado sai, e o "R." fica.
  text("-1. ¿Cuántos son dos más dos?", COL1, 134),
  text("R. Son cuatro.", COL1, 158),
  // Sem "R.": o enunciado é o primeiro parágrafo, e a conta embaixo é a solução.
  text("-2. (7 + 8) + 9", COL1, 190),
  line([mathSpan("7 + (8 + 9) = 7 + 17 = 24", 68, 171, 214)]),
  // Com letras: o enunciado de cada letra sai, e a letra fica diante do "R.".
  text("-3. Explique cuando no son coordinables:", COL1, 246),
  text("a) Un conjunto de alumnos.", COL1, 268),
  text("R. Cuando sobran alumnos.", COL1, 290),
  text("b) Un conjunto de soldados.", COL1, 314),
  text("R. Cuando sobran soldados.", COL1, 336),
  // Coluna 2 — a fração: "x = 3/2" desenhada como o Word desenha.
  text("-4. Simplifique 6/4", COL2, 90),
  line([mathSpan("𝑥 = ", 268, 290, 118.6)]),
  line([mathSpan("3", 292, 297, 111.8)]),
  line([mathSpan("2", 292, 297, 124.6)]),
  // O erro de digitação do autor: EJECICIO.
  heading("EJECICIO 6", COL2, 160),
  text("-1. Calcule", COL2, 182),
  text("R. Es 3,5.", COL2, 204),
  // A solução que é só figura: nenhum texto, e um desenho grande embaixo do enunciado.
  text("-2. Trace el diagrama", COL2, 240),
  // Um sistema com chave: a pilha de números a geometria não explica.
  text("-3. Resuelva el sistema", COL2, 330),
  text("R.", COL2, 352),
  line([mathSpan("24", 255, 265, 372)]),
  line([mathSpan("36", 255, 265, 382.6)]),
  line([mathSpan("} 𝑛𝑜 𝑠𝑜𝑛", 265, 300, 377)]),
];

const bodyGraphics: Graphic[] = [
  bar(292, 297, 115.5),
  // O diagrama do item -2 do exercício 6: uma imagem de 100 x 60 pt.
  { kind: "image", x0: 240, x1: 340, y0: 250, y1: 310 },
];

const mini = [page(7, body, bodyGraphics)];

describe("o Solucionario em miniatura", () => {
  const proposal = buildProposal(mini, profile);
  const items = proposal.items;
  const get = (group: string, number: string) =>
    items.find((item) => item.metadata["resolutionGroup"] === group && item.number === number);

  it("cada item é uma resolução com a chave de dois níveis: o exercício no metadata, o item no número", () => {
    expect(items.map((item) => [item.metadata["resolutionGroup"], item.number, item.originalLabel])).toEqual([
      ["5", "1", "-1."],
      ["5", "2", "-2."],
      ["5", "3", "-3."],
      ["5", "4", "-4."],
      ["6", "1", "-1."],
      ["6", "2", "-2."],
      ["6", "3", "-3."],
    ]);
    expect(items.every((item) => item.kind === "RESOLUTION" && item.parentKey === null)).toBe(true);
    // A chave não repete: "5-1" e "6-1" são duas resoluções, e não uma.
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });

  it("fica só a solução: do R. em diante, sem o enunciado, o número do item nem o rodapé", () => {
    expect(get("5", "1")!.text).toBe("R. Son cuatro.");
    expect(get("6", "1")!.text).toBe("R. Es 3,5.");
    expect(items.some((item) => /LEONARDO|SOLUCIONARIO|Efectuar/.test(item.text))).toBe(false);
  });

  it("sem R., tudo depois do primeiro parágrafo é a solução, e a conta sozinha vai em \\[ \\]", () => {
    const item = get("5", "2")!;
    expect(item.text).toBe("7 + (8 + 9) = 7 + 17 = 24");
    expect(item.latex).toBe("\\[ 7 + (8 + 9) = 7 + 17 = 24 \\]");
    expect(item.needsMath).toBe(false);
    expect(item.evidence).toContain('sem "R.": tudo depois do enunciado');
  });

  it("com letras, o enunciado de cada uma sai e a letra fica diante do R. — é o que a aprovação reparte", () => {
    const item = get("5", "3")!;
    expect(item.text).toBe("a) R. Cuando sobran alumnos.\nb) R. Cuando sobran soldados.");
    expect(item.needsMath).toBe(false);
    // Um recorte por trecho de solução: o enunciado das letras não entra na imagem que a visão lê.
    expect(item.regions).toHaveLength(2);
  });

  it("a fração desenhada vira \\frac, e o item não precisa da visão", () => {
    const item = get("5", "4")!;
    // O enunciado ("6/4") sai; a solução é a conta que o Word desenhou depois dele.
    expect(item.latex).toBe("\\[ x = \\frac{3}{2} \\]");
    expect(item.text).toBe("x = (3)/(2)");
    expect(item.needsMath).toBe(false);
  });

  it("a solução que é figura tem o recorte, nenhum texto e liga needsMath", () => {
    const item = get("6", "2")!;
    expect(item.needsMath).toBe(true);
    expect(item.text).toBe("");
    expect(item.latex).toBeNull();
    expect(item.regions.length).toBeGreaterThan(0);
    expect(item.evidence).toContain("a solução é (ou tem) figura");
  });

  it("a pilha com chave, que a geometria não explica, é para a visão ler", () => {
    const item = get("6", "3")!;
    expect(item.needsMath).toBe(true);
    expect(item.latex).toBeNull();
    expect(item.evidence).toContain("a equação precisa da visão");
  });

  it("o EJECICIO do autor abre o grupo 6, e a nova numeração recomeça em 1", () => {
    expect(get("6", "1")).toBeDefined();
    expect(items.filter((item) => item.metadata["resolutionGroup"] === "6")).toHaveLength(3);
  });

  it("reconhece o Solucionario pelo cabeçalho, pelos títulos e pelos itens", () => {
    const { score, evidence } = profile.score(mini);
    expect(score).toBeGreaterThan(0.8);
    expect(evidence).toContain("EJERCICIO N");
    expect(profile.score([page(1, [text("Un libro cualquiera", 60, 100)])]).score).toBe(0);
    expect(rankProfiles(mini)[0]?.id).toBe("book-baldor-solucionario-v1");
  });
});

/* ------------------------------------------------------------------------------------------------
 * O PDF real
 * ---------------------------------------------------------------------------------------------- */

const PDF = "/mnt/e/Livros/Aurelio Baldor/Aritmetica, Solucionario (2357)/Aritmetica, Solucionario - Aurelio Baldor.pdf";

describe.skipIf(!existsSync(PDF))("o Solucionario de Baldor, contra o PDF real", () => {
  it("acha os 363 exercícios e as resoluções de cada um", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF)));
    const pages: PageModel[] = [];
    try {
      for (let n = 1; n <= pdf.pageCount; n++) pages.push(buildLines(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    expect(pages).toHaveLength(503);

    const proposal = buildProposal(pages, profile);
    const items = proposal.items;
    const groups = new Map<number, number>();
    for (const item of items) {
      const group = Number(item.metadata["resolutionGroup"]);
      groups.set(group, (groups.get(group) ?? 0) + 1);
    }

    // O sumário (pág. 2) lista 363 exercícios, e cada um tem pelo menos duas resoluções.
    expect(groups.size).toBe(363);
    expect([...groups.keys()].sort((a, b) => a - b)).toEqual(Array.from({ length: 363 }, (_, i) => i + 1));
    expect(Math.min(...groups.values())).toBeGreaterThanOrEqual(2);
    // Medido: 6.008 itens "-k." no livro; os que ficam são os que têm solução.
    expect(items.length).toBeGreaterThan(5700);
    expect(items.length).toBeLessThanOrEqual(6008);
    expect(items.every((item) => item.kind === "RESOLUTION")).toBe(true);
    // Chave de dois níveis única: nenhum (exercício, item) repetido.
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);

    // A mesma ordem do livro: o exercício nunca volta atrás.
    const order = items.map((item) => Number(item.metadata["resolutionGroup"]));
    expect(order.every((group, index) => index === 0 || group >= order[index - 1]!)).toBe(true);

    // Exemplos conferidos à mão no PDF.
    const get = (group: number, number: number) =>
      items.find((item) => item.metadata["resolutionGroup"] === String(group) && item.number === String(number))!;
    // Ejercicio 1, item 2: o enunciado ("¿Son cuerpos una piedra y una gota de agua?") sai.
    expect(get(1, 2).text.startsWith("R. Si, por que al tener volumen")).toBe(true);
    expect(get(1, 2).text).not.toContain("gota de agua");
    // Ejercicio 3, item 3: as letras ficam, cada uma com o "R." dela.
    expect(get(3, 3).text).toMatch(/^a\) R\. Cuando el número de alumnos[\s\S]*\nb\) R\. Cuando[\s\S]*\nc\) R\./);
    // Ejercicio 281, item 12: a fração do Word, remontada.
    expect(get(281, 12).latex).toContain("\\frac{3}{8}");
    expect(get(281, 12).needsMath).toBe(false);
    // O erro de digitação do autor (EJECICIO 36, EJERICICIO 78) não perde o exercício.
    expect(groups.has(36)).toBe(true);
    expect(groups.has(78)).toBe(true);

    // O que a visão precisa ler: a figura, e a equação que a geometria não explica.
    const needsMath = items.filter((item) => item.needsMath);
    const withFigure = needsMath.filter((item) => item.evidence.includes("a solução é (ou tem) figura"));
    // Medido: 1.371 (23%) — 611 por figura, 760 por equação com chave, matriz ou raiz aninhada.
    expect(needsMath.length).toBeGreaterThan(1200);
    expect(needsMath.length).toBeLessThan(1500);
    expect(needsMath.length / items.length).toBeLessThan(0.3);
    expect(withFigure.length).toBeGreaterThan(500);
    // Item que não precisa da visão leva o LaTeX pronto.
    expect(items.filter((item) => !item.needsMath).every((item) => typeof item.latex === "string")).toBe(true);
    // Toda resolução tem de onde recortar.
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
  });
});
