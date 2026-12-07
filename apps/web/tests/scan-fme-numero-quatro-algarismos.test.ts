import { describe, expect, it } from "vitest";

import { questionLatex } from "@modules/scan/domain/approval-latex";
import type { PageModel, TextLine, TextSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * Os vols. 9 e 10 do Fundamentos passam do exercício 999 (1000 a 1012 no vol. 9, 1000 a 1150 no
 * vol. 10), e o perfil só lia número de até três algarismos: do 1000 em diante o número em negrito
 * não abria exercício, e o texto dele ficava colado no 999. O vol. 10 ainda imprime "1 001." com
 * espaço e "1" + "000." em dois trechos.
 */

const profile = captureProfile("book-fme-v1")!;

function span(text: string, over: Partial<TextSpan> = {}): TextSpan {
  const size = over.size ?? 10;
  return { text, baseline: size * 0.8, size, fontName: "Franklin", bold: false, italic: false, math: false, x0: 0, y0: 0, x1: 100, y1: size, ...over };
}

function line(spans: readonly TextSpan[], y0: number, x0 = 43): TextLine {
  const text = spans.map((s) => s.text).join("");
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
    x1: x0 + 330,
    y1: y0 + size,
  };
}

const plain = (text: string, y0: number, size = 10) => line([span(text, { size })], y0);
const banner = (y0: number) => line([span("E X E R C Í C I O S", { size: 19, bold: true, fontName: "Eurostile-Demi" })], y0);
/** O exercício: número em negrito no primeiro trecho, o enunciado em seguida. */
const exercise = (label: string, rest: string, y0: number) => line([span(label, { bold: true, fontName: "FranklinGothic-Demi" }), span(rest)], y0);
/** "1000." impresso em dois trechos, o "1" e o "000.". */
const split = (rest: string, y0: number) =>
  line([span("1", { bold: true, fontName: "FranklinGothic-Demi" }), span("000.", { bold: true, fontName: "FranklinGothic-Demi" }), span(rest)], y0);

const page = (pageNumber: number, lines: readonly TextLine[]): PageModel => ({
  pageNumber,
  width: 482,
  height: 680,
  lines: lines.map((l) => ({ ...l, pageNumber })),
  graphics: [],
  scanned: false,
});

const corpo = Array.from({ length: 12 }, (_, i) => plain(`Texto corrido do livro, linha ${i + 1}, em corpo de dez pontos.`, 300 + i * 12));

describe("exercícios de quatro algarismos (vols. 9 e 10)", () => {
  const exercicios = [
    banner(100),
    exercise("998.", "Calcule a área do trapézio.", 140),
    exercise("999.", "Determine o raio da esfera.", 170),
    split("Entre os triângulos de mesma base, qual o de maior área?", 200),
    exercise("1 001.", "Num terreno em forma de triângulo, quais as dimensões?", 230),
    exercise("1002.", "Calcule a área do decágono.", 260),
  ];
  const proposal = buildProposal(
    [page(1, [line([span("CAPÍTULO XIV", { size: 28, bold: true, fontName: "Eurostile-Demi" })], 40), ...exercicios, ...corpo])],
    profile,
  );
  const exercises = proposal.items.filter((item) => item.kind === "EXERCISE");

  it("o 1000 em diante abre exercício, e o 999 não engole o texto dele", () => {
    expect(exercises.map((item) => item.number)).toEqual(["998", "999", "1000", "1001", "1002"]);
    expect(exercises[1]!.text).not.toContain("Entre os triângulos");
    expect(exercises[2]!.text).toContain("qual o de maior área");
  });

  it("o número sai sem o espaço do milhar, e o rótulo guarda o que o livro imprime", () => {
    expect(exercises.map((item) => item.originalLabel)).toEqual(["998.", "999.", "1000.", "1 001.", "1002."]);
  });

  it("o número do começo sai do enunciado, com ou sem o espaço", () => {
    const statement = (item: (typeof exercises)[number]) => {
      const scan = {
        ...item,
        id: item.key,
        latex: null,
        reviewedText: null,
        reviewedLatex: null,
        mathResult: null,
        metadata: {},
        proposed: { kind: item.kind, parentKey: null, title: null, originalLabel: item.originalLabel, number: item.number, regions: item.regions, text: item.text, latex: null, confidence: 0.9 },
      } as unknown as ScanItem;
      return questionLatex(scan, [], false).statementLatex;
    };
    expect(statement(exercises[3]!)).toBe("Num terreno em forma de triângulo, quais as dimensões?");
    expect(statement(exercises[4]!)).toMatch(/^Calcule a área do decágono\./);
  });
});

describe("a seção \"Exercícios gerais\" não tem banner (vol. 10, seção XIII)", () => {
  const section = (text: string, y0: number) => line([span(text, { size: 15, bold: true, fontName: "Rockwell-Bold" })], y0);
  const proposal = buildProposal(
    [
      page(1, [
        line([span("CAPÍTULO XIV", { size: 28, bold: true, fontName: "Eurostile-Demi" })], 40),
        banner(100),
        exercise("1020.", "Determine a área total e o volume do tronco.", 140),
        section("XIII. Exercícios gerais sobre inscrição", 190),
        exercise("1021.", "Determine o volume da pirâmide hexagonal.", 230),
        exercise("1022.", "Exprima, por uma igualdade, o volume.", 260),
        ...corpo,
      ]),
    ],
    profile,
  );

  it("os exercícios numerados logo abaixo do título da seção são exercícios dela", () => {
    const secao = proposal.items.find((item) => item.kind === "SECTION" && item.number === "XIII")!;
    const exercises = proposal.items.filter((item) => item.kind === "EXERCISE");
    expect(exercises.map((item) => item.number)).toEqual(["1020", "1021", "1022"]);
    expect(exercises.slice(1).map((item) => item.parentKey)).toEqual([secao.key, secao.key]);
  });
});

describe("as respostas de quatro algarismos", () => {
  it("\"1000.É o isósceles.\" e \"1 001.16 por 13,5\" abrem a resposta, sem se grudar na 999", () => {
    const start = profile.answerStart!;
    const style = { bodySize: 10 } as never;
    expect(start(plain("999.1 728", 0), style)).toEqual({ number: "999", label: "999." });
    expect(start(plain("1000.É o isósceles.", 0), style)).toEqual({ number: "1000", label: "1000." });
    expect(start(plain("1 001.16 por 13,5", 0), style)).toEqual({ number: "1001", label: "1 001." });
    expect(start(plain("2.5 m", 0), style)).toEqual({ number: "2", label: "2." });
  });
});
