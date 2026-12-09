import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { segmentProblem } from "@modules/scan/domain/latex-guard";
import { HALLIDAY_VISION_PROMPT, repairDisplayMath } from "@modules/scan/domain/profiles/book-halliday-resolucao-v1";
import { hallidayFigures } from "@modules/scan/domain/profiles/halliday-resolucao-figures";
import { planResolutionApproval, type ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

/**
 * O perfil da *Resolução do Halliday e Resnick* (`book-halliday-resolucao-v1`): o livro de resoluções
 * de chave `<capítulo>:<número>` (ADR 0013).
 *
 * Duas camadas, como o `scan-larson-solucionario.test.ts`: páginas em miniatura, com a geometria do
 * livro, que rodam em qualquer máquina; e a medição contra os PDFs reais, que só roda onde eles estão.
 */

const profile = captureProfile("book-halliday-resolucao-v1")!;

const TIMES = "Times-Roman";
const BOLD = "Times-Bold";
const IMAGO = "Imago-Book";

function span(text: string, x0: number, baseline: number, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 10.5;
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

const prose = (n: number, content: string, baseline: number) => line(n, [span(content, 40, baseline)]);
const chapter = (n: number, content: string) => line(n, [span(content, 207, 72, { bold: true, fontName: BOLD, size: 14 })]);
/** O cabeçalho corrente: a faixa de cima, corpo 9. */
const header = (n: number) => line(n, [span("2", 40, 40, { size: 9, fontName: IMAGO }), span("SOLUÇÕES DOS PROBLEMAS", 72, 40, { size: 9, fontName: IMAGO })]);

function page(pageNumber: number, lines: readonly TextLine[]): PageModel {
  return { pageNumber, width: 595, height: 794, lines, graphics: [], scanned: false };
}

const p5 = page(5, [
  chapter(5, "Capítulo 1"),
  prose(5, "1. Várias fórmulas geométricas são dadas no Apêndice E.", 160),
  // 2. A conta: o expoente e a vírgula decimal saem em outro trecho; a visão lê.
  line(5, [span("2. Como 1 km =", 40, 200), span("10", 160, 200), span("3", 172, 196, { size: 6 }), span("m", 180, 200)]),
  prose(5, "e a vírgula ,", 220),
  // 3. Prosa pura, em duas letras.
  prose(5, "3. (a) A resposta é afirmativa.", 260),
  prose(5, "(b) Porque a grandeza se conserva.", 275),
  // "2." que calha no começo de uma linha da 3 não abre nada: não segue a sequência.
  prose(5, "2. Esta linha continua a resolução anterior.", 290),
]);

const p6 = page(6, [header(6), prose(6, "4. A solução continua na página seguinte com 7,5 m.", 70)]);

const p7 = page(7, [
  header(7),
  chapter(7, "Capítulo 2"),
  prose(7, "1. O manual começa o capítulo 2 pelo problema 1: v = 25 m/s.", 100),
  // O manual salta o 3: o 4 ainda é o seguinte.
  prose(7, "2. Segundo problema.", 140),
  prose(7, "4. Quarto problema, o terceiro não foi resolvido.", 180),
]);

describe("a Resolução do Halliday em miniatura", () => {
  const items = buildProposal([p5, p6, p7], profile).items;
  const get = (chapterNumber: string, number: string) =>
    items.find((item) => item.metadata["chapter"] === chapterNumber && item.number === number);

  it("a chave é capítulo + número, com o capítulo no metadata", () => {
    expect(items.map((item) => item.key)).toEqual([
      "RESOLUTION:1:1",
      "RESOLUTION:1:2",
      "RESOLUTION:1:3",
      "RESOLUTION:1:4",
      "RESOLUTION:2:1",
      "RESOLUTION:2:2",
      "RESOLUTION:2:4",
    ]);
    expect(items.every((item) => item.kind === "RESOLUTION")).toBe(true);
  });

  it("o cabeçalho corrente não entra em solução nenhuma", () => {
    expect(items.some((item) => /SOLU/.test(item.text))).toBe(false);
  });

  it("o número seguinte abre a resolução; o que não segue a sequência é texto da aberta", () => {
    expect(get("1", "3")!.text).toContain("Esta linha continua a resolução anterior.");
    expect(get("1", "2")!.text).toContain("1 km");
  });

  it("a conta (expoente, vírgula, dígito) vai à visão; a prosa pura leva o texto da camada", () => {
    const conta = get("1", "2")!;
    expect(conta.needsMath).toBe(true);
    expect(conta.latex).toBeNull();
    expect(conta.evidence.join(" ")).toContain("a camada de texto não lê a conta");
    const pura = get("1", "1")!;
    expect(pura.needsMath).toBe(false);
    expect(pura.latex).toBe("Várias fórmulas geométricas são dadas no Apêndice E.");
  });

  it("as letras ficam no texto, uma por linha", () => {
    expect(get("1", "3")!.text).toContain("\n(b) Porque a grandeza se conserva.");
  });

  it("a resolução que vira a página fica inteira, e o capítulo novo zera a sequência", () => {
    expect(get("1", "4")!.pageNumber).toBe(6);
    expect(get("2", "1")).toBeDefined();
  });

  it("o manual que salta um problema não perde o seguinte", () => {
    expect(get("2", "4")!.text).toContain("Quarto problema");
    expect(get("2", "3")).toBeUndefined();
  });

  it("toda resolução tem de onde recortar e a leitura da visão é a 300 dpi", () => {
    expect(items.every((item) => item.regions.length > 0)).toBe(true);
    expect(items.every((item) => item.metadata["visionDpi"] === 300)).toBe(true);
  });

  it("o pedido de leitura traz o formato do gabarito com unidade: número, unidade em letra reta, sem converter", () => {
    expect(HALLIDAY_VISION_PROMPT).toContain("12\\,\\mathrm{m/s}");
    expect(HALLIDAY_VISION_PROMPT).toContain("3{,}0 \\times 10^{5}\\,\\mathrm{N}");
    expect(HALLIDAY_VISION_PROMPT).toMatch(/sem converter nem arredondar/);
  });

  it("conserta a conta em destaque: $$ esquecido (abre, fecha ou os dois), $$ por linha de aligned, e sai como \\[ \\]", () => {
    const fecha = "(a) a distância é\n\nd = 4{,}0\\,\\mathrm{m} = 160\\,\\mathrm{varas}$$\n\ntexto";
    expect(repairDisplayMath(fecha)).toContain("\n\\[d = 4{,}0\\,\\mathrm{m} = 160\\,\\mathrm{varas}\\]\n");
    expect(repairDisplayMath("$$z = 3\\,\\mathrm{m} = 2")).toBe("\\[z = 3\\,\\mathrm{m} = 2\\]");
    expect(repairDisplayMath("r = 2\\,\\mathrm{km} \\frac{1}{2} = 3")).toBe("\\[r = 2\\,\\mathrm{km} \\frac{1}{2} = 3\\]");
    const junk = "$$$$\n\\begin{aligned}\n$$A &= 1 \\\\$$\n$$&= 2$$\n\\end{aligned}\n$$$$";
    const fixed = repairDisplayMath(junk);
    expect(fixed).not.toContain("$");
    expect(fixed).toContain("\\begin{aligned}");
    expect(fixed.startsWith("\\[")).toBe(true);
    const certo = "Como $x = 1\\,\\mathrm{m}$ e\n\nNote que o valor é grande.";
    expect(repairDisplayMath(certo)).toBe(certo);
  });

  it("o \u00D7 da camada de texto não conta como letra acentuada que a visão perdeu", () => {
    expect(segmentProblem("$F = 3{,}0 \\times 10^{5}\\,\\mathrm{N}$", "F = 3,0 \u00D7 10 5 N")).toBeNull();
    expect(segmentProblem("a for\u00E7a e", "a for\u00E7a e a for\u00E7a \u00E9")).not.toBeNull();
  });

  it("reconhece a Resolução pelo cabeçalho, pelos capítulos e pelos números", () => {
    const { score, evidence } = profile.score([p5, p6, p7]);
    expect(score).toBeGreaterThan(0.3);
    expect(evidence).toContain("Soluções dos Problemas");
    expect(profile.score([page(1, [prose(1, "Um livro qualquer", 100)])]).score).toBe(0);
  });
});

/* ------------------------------------------------------------------------------------------------
 * A aprovação: "Capítulo 5" no livro resolvido, "5" na resolução
 * ---------------------------------------------------------------------------------------------- */

function resolution(chapterNumber: string, number: string, id: string): ScanItem {
  return {
    id,
    runId: "r",
    key: `RESOLUTION:${chapterNumber}:${number}`,
    parentKey: null,
    kind: "RESOLUTION",
    originalLabel: `${number}.`,
    number,
    title: null,
    text: "v = 25 m/s",
    latex: "$v = 25\\,\\mathrm{m/s}$",
    reviewedText: null,
    reviewedLatex: null,
    mathResult: null,
    needsMath: false,
    metadata: { chapter: chapterNumber },
    reviewState: "APPROVED",
    documentNodeId: null,
    sortOrder: Number(number),
    pageNumber: 1,
    regions: [],
  } as unknown as ScanItem;
}

describe("a aprovação liga a resolução pelo capítulo e pelo número", () => {
  const question = (nodeId: string, label: string, chapterLabel: string) => ({
    nodeId,
    questionId: `q-${nodeId}`,
    label,
    chapter: chapterLabel,
    inExercises: true,
    solutionLatex: "",
    children: [],
  });
  const book: ResolvedBook = {
    publicationId: "pub",
    title: "Fundamentos de Física: Mecânica",
    // O problema 1 existe nos capítulos 1 e 2: só o capítulo desempata.
    questions: [question("n11", "1", "Capítulo 1"), question("n21", "1", "Capítulo 2"), question("n22", "2", "Capítulo 2")],
  };

  it("o 1 do capítulo 2 vai para a questão do capítulo 2, e o do 1 para a do 1", () => {
    const plan = planResolutionApproval({
      items: [resolution("1", "1", "a"), resolution("2", "1", "b"), resolution("2", "2", "c")],
      includeSuggested: false,
      resolved: book,
    });
    expect(plan.skipped).toEqual([]);
    const target = (itemKey: string) => plan.steps.find((step) => step.itemKey === itemKey)!.nodeId;
    expect(target("RESOLUTION:1:1")).toBe("n11");
    expect(target("RESOLUTION:2:1")).toBe("n21");
    expect(target("RESOLUTION:2:2")).toBe("n22");
  });

  it("o problema que o livro resolvido não tem fica de fora, com o motivo", () => {
    const plan = planResolutionApproval({ items: [resolution("3", "1", "a")], includeSuggested: false, resolved: book });
    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------------------------------------
 * Os PDFs reais
 * ---------------------------------------------------------------------------------------------- */

const ROOT = "/mnt/e/Livros/David Halliday";
const REAL = [
  { volume: 1, dir: "Fundamentos De Fisica_ Mecanica - Vo (14)", file: "Fundamentos De Fisica_ Mecanica - David Halliday.pdf", pages: 382, chapters: [1, 11], total: 1055 },
  { volume: 2, dir: "Fundamentos De Fisica_ Gravitacao, O (17)", file: "Fundamentos De Fisica_ Gravitac - David Halliday.pdf", pages: 270, chapters: [12, 20], total: 828 },
  { volume: 3, dir: "Fundamentos De Fisica_ Eletromagneti (16)", file: "Fundamentos De Fisica_ Eletroma - David Halliday.pdf", pages: 310, chapters: [21, 32], total: 1042 },
  { volume: 4, dir: "Fundamentos De Fisica_ Optica e Fisi (15)", file: "Fundamentos De Fisica_ Optica e - David Halliday.pdf", pages: 289, chapters: [33, 44], total: 974 },
] as const;

describe.each(REAL)("a Resolução do vol. $volume, contra o PDF real", (book) => {
  const path = `${ROOT}/${book.dir}/${book.file}`;
  it.skipIf(!existsSync(path))(
    "todo capítulo vai de 1 ao último problema, sem buraco e sem chave repetida",
    { timeout: 600_000 },
    async () => {
      const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(path)));
      const pages: PageModel[] = [];
      try {
        expect(pdf.pageCount).toBeGreaterThanOrEqual(book.pages);
        for (let n = 1; n <= pdf.pageCount; n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
      } finally {
        await pdf.close();
      }
      const items = buildProposal(pages, profile).items;
      const chapters = [...new Set(items.map((item) => Number(item.metadata["chapter"])))];
      expect(chapters).toEqual(Array.from({ length: book.chapters[1] - book.chapters[0] + 1 }, (_, index) => book.chapters[0] + index));
      for (const c of chapters) {
        const numbers = items.filter((item) => item.metadata["chapter"] === String(c)).map((item) => Number(item.number));
        expect(numbers, `capítulo ${c}`).toEqual(Array.from({ length: Math.max(...numbers) }, (_, index) => index + 1));
      }
      expect(items).toHaveLength(book.total);
      expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
      expect(items.every((item) => item.regions.length > 0)).toBe(true);
    },
  );
});

describe.skipIf(!existsSync(`${ROOT}/${REAL[0].dir}/${REAL[0].file}`))("as figuras da Resolução do vol. 1, contra o PDF real", () => {
  it("o gráfico do problema 2 do capítulo 2 é da parte (c) dele; nenhuma figura cai sob o cabeçalho", { timeout: 300_000 }, async () => {
    const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(`${ROOT}/${REAL[0].dir}/${REAL[0].file}`)));
    const pages: PageModel[] = [];
    try {
      for (let n = 1; n <= 60; n++) pages.push(buildLinesWith(profile.decodeSpanText)(await pdf.readPage(n)));
    } finally {
      await pdf.close();
    }
    const items = profile.buildItems!(pages);
    const figures = hallidayFigures(pages, items);
    const graph = figures.find((figure) => figure.key === "FIGURE:p19:388:108");
    expect(graph?.ownerKey).toBe("RESOLUTION:2:2");
    expect(graph?.letter).toBe("c");
    expect(figures.filter((figure) => figure.pageNumber >= 5 && figure.ownerKey === null)).toEqual([]);
    expect(new Set(figures.map((figure) => figure.key)).size).toBe(figures.length);
  });
});
