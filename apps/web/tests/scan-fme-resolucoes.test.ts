import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { buildLines, type PageModel, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile, rankProfiles } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { samplePageNumbers } from "@modules/scan/application/suggest-profile";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil do livro de resoluções (ADR 0013): o *Complemento para o Professor* do Fundamentos.
 *
 * Duas camadas, como `scan-fme-profile.test.ts` e `scan-corpus.test.ts`: o que roda em qualquer
 * máquina — as zonas, o reconhecimento e a estrutura de um volume em miniatura — e a medição
 * contra o PDF real do vol. 1, que só roda onde o PDF está.
 */

const profile = captureProfile("book-fme-resolucoes-v1")!;

function span(text: string, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 10;
  return { text, baseline: 100 + size * 0.8, size, fontName: "Franklin", bold: false, italic: false, math: false, x0: 0, y0: 100, x1: 100, y1: 100 + size, ...over };
}

/** Uma linha de uma resolução: o número em negrito no primeiro trecho, o resto no corpo. */
function line(spans: readonly TextSpan[], x0: number, y0: number): TextLine {
  const text = spans.map((s) => s.text).join(" ");
  const size = Math.max(...spans.map((s) => s.size));
  return {
    id: `l-${Math.round(y0)}-${text.slice(0, 6)}`,
    pageNumber: 1,
    text,
    spans: spans.map((s) => ({ ...s, x0, y0, x1: x0 + 100, y1: y0 + s.size })),
    size,
    fontName: spans[0]!.fontName,
    bold: spans.every((s) => s.bold),
    italic: false,
    mathRatio: 0,
    x0,
    y0,
    x1: x0 + 300,
    y1: y0 + size,
  };
}

const plain = (text: string, x0: number, y0: number, size = 10) => line([span(text, { size })], x0, y0);
const numbered = (n: number, rest: string, y0: number) =>
  line([span(`${n}.`, { bold: true, fontName: "FranklinGothic-Demi" }), span(rest)], 73.7, y0);
const header = () => plain("MANUAL | COMPLEMENTO PARA O PROFESSOR", 42.5, 45.3, 6.7);

const page = (pageNumber: number, lines: readonly TextLine[]): PageModel => ({
  pageNumber,
  width: 482,
  height: 680,
  lines: lines.map((l) => ({ ...l, pageNumber })),
  graphics: [],
  scanned: false,
});

describe("as zonas do livro de resoluções", () => {
  const volume: readonly PageModel[] = [
    page(1, [plain("Fundamentos de matemática elementar", 60, 100, 22)]),
    page(5, [plain("Apresentação", 190, 86, 26), plain("Este livro é o Complemento para o Professor.", 70, 190, 12.5)]),
    page(6, [plain("Sumário", 265, 86, 26), plain("CAPÍTULO I — Noções de lógica ........ 1", 42, 200, 10.2)]),
    page(7, [header(), plain("CAPÍTULO I — Noções de lógica", 80, 93, 12), numbered(6, "r s", 120)]),
    page(8, [header(), numbered(48, "n(A)", 100)]),
    page(9, [plain("Fundamentos de matemática elementar é uma coleção", 60, 100, 10)]),
  ];

  it("as resoluções começam na primeira página com o cabeçalho e vão até a última", () => {
    expect(profile.zones!(volume).map((zone) => [zone.label, zone.from, zone.skip === true])).toEqual([
      ["abertura", 1, true],
      ["resoluções", 7, false],
      ["contracapa", 9, true],
    ]);
  });

  it("sem cabeçalho nenhum, é uma zona só", () => {
    expect(profile.zones!([page(1, [plain("Um livro qualquer", 60, 100)])])).toEqual([{ label: "corpo", from: 1 }]);
  });

  it("reconhece o Complemento pelo cabeçalho e pelos números na margem", () => {
    const sample = volume.slice(3, 5);
    const { score, evidence } = profile.score(sample);
    expect(score).toBeGreaterThan(0.9);
    expect(evidence).toContain("2 páginas com o cabeçalho");
    expect(profile.score([volume[0]!, volume[1]!]).score).toBe(0);
  });

  it("a abertura e a contracapa não são varridas: a lista de capítulos do sumário não é capítulo", () => {
    const proposal = buildProposal(volume, profile);
    expect(proposal.items.filter((item) => item.kind === "CHAPTER").map((item) => item.number)).toEqual(["I"]);
    expect(proposal.warnings.join(" ")).toContain('Zona "abertura"');
  });
});

describe("a estrutura de um volume em miniatura", () => {
  const body = [
    header(),
    plain("CAPÍTULO II — Conjuntos", 80, 93, 12),
    numbered(48, "", 120),
    plain("Então n(A) = 12.", 113.4, 134),
    numbered(60, "a) A = {a, b}", 170),
    plain("b) B = {c}", 113.4, 184),
    plain("Portanto vale.", 127.6, 198),
    // O "1." de uma lista dentro do texto não está em negrito: não é resolução.
    plain("1. Dados x1 e x2 tais que", 113.4, 212),
    plain("CAPÍTULO III — Conjuntos numéricos", 79, 260, 12),
    numbered(63, "Chamando M4, M6", 290),
  ];
  const proposal = buildProposal([page(1, [header(), plain("a", 60, 300)]), page(2, body), page(3, [header(), numbered(66, "Fim", 100)])], profile);
  const resolutions = proposal.items.filter((item) => item.kind === "RESOLUTION");

  it("cada número em negrito abre uma resolução; o capítulo vai no metadata", () => {
    expect(resolutions.map((item) => [item.number, item.originalLabel, item.metadata["chapter"]])).toEqual([
      ["48", "48.", "II"],
      ["60", "60.", "II"],
      ["63", "63.", "III"],
      ["66", "66.", "III"],
    ]);
  });

  it("o texto da resolução vai até a próxima, com as letras dentro", () => {
    const sessenta = resolutions.find((item) => item.number === "60")!;
    expect(sessenta.text).toContain("b) B = {c}");
    expect(sessenta.text).toContain("Portanto vale.");
    expect(sessenta.text).toContain("1. Dados x1");
    expect(sessenta.text).not.toContain("CAPÍTULO III");
  });

  it("o subitem recuado é ITEM, filho da resolução", () => {
    const itens = proposal.items.filter((item) => item.kind === "ITEM");
    expect(itens.map((item) => item.originalLabel)).toEqual(["b)"]);
    expect(itens[0]!.parentKey).toBe(resolutions.find((item) => item.number === "60")!.key);
  });
});

describe("o número de quatro algarismos (vol. 10, capítulos XIV a XVI)", () => {
  const body = [
    header(),
    plain("CAPÍTULO XV — Superfícies e sólidos de revolução", 80, 93, 12),
    numbered(999, "Então V = 1.", 120),
    plain("Logo A = 3 e B = 4.", 113.4, 134),
    plain("Assim, a soma vale 7.", 113.4, 148),
    numbered(1000, "ABM ⇒ m2 = 35", 170),
    plain("Portanto vale.", 127.6, 184),
    plain("Então h = 4 cm e r = 5 cm.", 113.4, 198),
    numbered(1038, "Então r = 12 cm.", 230),
  ];
  const proposal = buildProposal([page(1, [header(), plain("a", 60, 300)]), page(2, body), page(3, [header(), plain("Fim.", 113.4, 100)])], profile);
  const resolutions = proposal.items.filter((item) => item.kind === "RESOLUTION");

  it("o 1000 abre uma resolução, e o 999 não engole o texto dele", () => {
    expect(resolutions.map((item) => [item.number, item.originalLabel])).toEqual([
      ["999", "999."],
      ["1000", "1000."],
      ["1038", "1038."],
    ]);
    expect(resolutions[0]!.text).not.toContain("1000");
    expect(resolutions[1]!.text).toContain("Portanto vale.");
    // O número é do nó, e não do texto: o LaTeX montado pela geometria não o repete.
    expect(resolutions[1]!.latex ?? "").not.toMatch(/1000/);
  });
});

describe("o ponto do número em outro trecho (vol. 10, p. 14: \"32\" em negrito e \".\" em fonte comum)", () => {
  const split = (n: number, y0: number) =>
    line([span(String(n), { bold: true, fontName: "FranklinGothic-Demi" }), span(".")], 73.7, y0);
  const body = [
    header(),
    plain("CAPÍTULO II — Paralelismo", 52, 92, 12),
    split(32, 128),
    plain("ABCD é um quadrilátero reverso.", 255, 139),
    plain("Vamos provar que MNPQ é um paralelogramo.", 255, 153),
    plain("Demonstração", 113.4, 170),
    plain("No triângulo ABD: MN // BD, MN = BD/2.", 113.4, 184),
    numbered(33, "Então MN // PQ.", 200),
    plain("Logo vale.", 113.4, 214),
  ];
  const proposal = buildProposal([page(1, [header(), plain("a", 60, 300)]), page(2, body), page(3, [header(), plain("Fim.", 113.4, 100)])], profile);
  const resolutions = proposal.items.filter((item) => item.kind === "RESOLUTION");

  it("a resolução 32 abre, mesmo com o ponto fora do trecho em negrito", () => {
    expect(resolutions.map((item) => item.number)).toEqual(["32", "33"]);
    expect(resolutions[0]!.text).toContain("ABCD é um quadrilátero reverso.");
    expect(resolutions[0]!.latex ?? "").not.toMatch(/32/);
  });
});

/** O vol. 1 do Complemento, no acervo desta máquina: o PDF das resoluções está fora do git. */
const VOL1 = path.join(
  fileURLToPath(new URL("..", import.meta.url)),
  "data/storage/7dfcb4c1-a448-4eb2-9e96-01c96d4d76f3/c1/c1535dba6720f4bcd0b0fab4fd75dce019c8c1a5ef588863e13092a7892be3b2.pdf",
);

describe.skipIf(!existsSync(VOL1))("o Complemento do vol. 1, contra o PDF real", () => {
  it("acha as 219 resoluções, em ordem, nos 12 capítulos", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(VOL1)));
    const pages: PageModel[] = [];
    try {
      for (let n = 1; n <= pdf.pageCount; n++) pages.push(buildLines(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }

    const zones = profile.zones!(pages);
    expect(zones.map((zone) => [zone.label, zone.from])).toEqual([["abertura", 1], ["resoluções", 7], ["contracapa", 98]]);
    // A amostra espalhada que a tela usa já mostra que é o Complemento, e não um livro qualquer.
    const amostra = samplePageNumbers(pages.length).flatMap((n) => pages[n - 1] ?? []);
    const ranking = rankProfiles(amostra);
    expect(ranking[0]?.id, ranking.map((r) => `${r.id}:${r.score.toFixed(2)}`).join(" ")).toBe("book-fme-resolucoes-v1");

    const proposal = buildProposal(pages, profile);
    const items = proposal.items;
    const resolutions = items.filter((item) => item.kind === "RESOLUTION");
    const numbers = resolutions.map((item) => Number(item.number));

    // Medido: 219 números em negrito na margem — o livro resolve 219 dos 568 exercícios.
    expect(resolutions).toHaveLength(219);
    expect(new Set(numbers).size, "nenhuma resolução repetida").toBe(219);
    expect(numbers.every((n, i) => i === 0 || n > numbers[i - 1]!), "na ordem do livro").toBe(true);
    expect(numbers[0]).toBe(6);
    expect(numbers.at(-1)).toBe(568);
    expect(numbers.every((n) => n >= 1 && n <= 568)).toBe(true);

    // Os dez capítulos e os dois apêndices, e cada resolução sabe em qual está.
    const capitulos = items.filter((item) => item.kind === "CHAPTER");
    expect(capitulos.map((item) => item.metadata["chapter"])).toEqual([
      "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "APÊNDICE I", "APÊNDICE II",
    ]);
    expect(resolutions.every((item) => typeof item.metadata["chapter"] === "string")).toBe(true);
    expect(resolutions.find((item) => item.number === "387")?.metadata["chapter"]).toBe("VIII");

    // Nada da abertura entra, e o sumário não vira capítulo: só há resolução dentro das zonas.
    expect(items.every((item) => item.pageNumber >= 7 && item.pageNumber <= 97)).toBe(true);
    // Subitens por letra e figuras recortadas existem, filhos de resolução.
    expect(items.filter((item) => item.kind === "ITEM").length).toBeGreaterThan(50);
    // Só a figura de verdade: a chave, o teto de raiz e a barra que o detector tomava por figura (440
    // no vol. 1, a maioria conta) agora são da faixa de texto (`resolution-layout.ts`).
    expect(items.filter((item) => item.kind === "FIGURE").length).toBeGreaterThan(50);
    expect(items.filter((item) => item.kind === "FIGURE").length).toBeLessThan(200);
    const chaves = new Set(resolutions.map((item) => item.key));
    expect(items.filter((item) => item.kind === "ITEM").every((item) => chaves.has(item.parentKey ?? ""))).toBe(true);
    expect(proposal.metrics.lowConfidence).toBe(0);

    // A 60 tem as letras a), b), c) e d): é o que a aprovação reparte pelas subquestões.
    const sessenta = resolutions.find((item) => item.number === "60")!;
    expect(sessenta.text).toMatch(/b\)[\s\S]*c\)[\s\S]*d\)/);
  });
});
