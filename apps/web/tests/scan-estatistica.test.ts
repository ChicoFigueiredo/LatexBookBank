import { describe, expect, it } from "vitest";

import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import { splitBands, unshiftRegions } from "@modules/scan/domain/profiles/estat-bands";
import type { PageModel } from "@modules/scan/domain/page";
import type { ProposedRegion } from "@modules/scan/domain/proposal";
import { joinMath, mergeScripts, renderEstat } from "@modules/scan/domain/estat-render";
import { decodeDevoreText, decodeLarsonEstatText } from "@modules/scan/domain/estat-symbols";
import { glyphNameChar, type TextLine, type TextSpan } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { groupOfHeading, readingColumns } from "@modules/scan/domain/profiles/book-larson-estatistica-respostas-v1";
import { normalizeLead, splitNumberedRow } from "@modules/scan/domain/profiles/book-larson-estatistica-v1";
import { isDigitalBook } from "@modules/scan/domain/digital-capture-guard";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";
import { UNREADABLE_SYMBOL } from "@modules/scan/domain/symbol-fonts";

/**
 * Os livros de Estatística (Larson e Farber; Devore): `book-larson-estatistica-v1`, `book-devore-estatistica-v1` e as respostas de
 * cada um. As linhas abaixo são sintéticas, no desenho das páginas reais (fonte, corpo e linha de base medidos nos PDFs).
 */

let x = 50;
function span(text: string, opts: Partial<TextSpan> = {}): TextSpan {
  const size = opts.size ?? 10;
  const x0 = opts.x0 ?? x;
  const width = text.length * size * 0.5;
  x = x0 + width + (opts.x0 === undefined ? 0 : 0);
  return {
    text,
    x0,
    x1: x0 + width,
    y0: 100 - size * 0.8,
    y1: 100 + size * 0.22,
    baseline: 100,
    size,
    fontName: "Times-Roman",
    bold: false,
    italic: false,
    math: false,
    ...opts,
  };
}

function line(spans: readonly TextSpan[]): TextLine {
  return {
    id: "p1-l0",
    pageNumber: 1,
    text: spans.map((s) => s.text).join(" "),
    spans,
    size: 10,
    fontName: spans[0]!.fontName,
    bold: false,
    italic: false,
    mathRatio: 0,
    x0: Math.min(...spans.map((s) => s.x0)),
    x1: Math.max(...spans.map((s) => s.x1)),
    y0: Math.min(...spans.map((s) => s.y0)),
    y1: Math.max(...spans.map((s) => s.y1)),
  };
}

const reset = () => {
  x = 50;
};

describe("o texto dos itens de Estatística", () => {
  it("a variável em itálico e o índice viram fórmula; o texto em volta fica como está", () => {
    reset();
    const rendered = renderEstat([
      line([
        span("Para um conjunto", { x0: 50 }),
        span("x", { italic: true, fontName: "Times-Italic", x0: 160 }),
        span("1", { size: 6.6, x0: 165, baseline: 102 } as Partial<TextSpan>),
        span("de dados.", { x0: 175 }),
      ]),
    ]);
    expect(rendered.needsMath).toBe(false);
    expect(rendered.latex).toContain("$x_{1}$");
    expect(rendered.plain).toContain("x1");
  });

  it("a letra da parte em negrito (\"a.\") vira \"(a)\" e começa linha nova", () => {
    reset();
    const rendered = renderEstat([
      line([span("Responda.", { x0: 50 })]),
      line([span("a.", { bold: true, fontName: "Times-Bold", x0: 50 }), span("Um dado.", { x0: 62 })]),
    ]);
    expect(rendered.plain).toMatch(/Responda\.\s*\n?\(a\) Um dado\./);
  });

  it("o símbolo que a fonte não decodifica manda o item para a visão", () => {
    reset();
    const rendered = renderEstat([line([span("Calcule", { x0: 50 }), span(`a${UNREADABLE_SYMBOL}b`, { fontName: "MathematicalPi-One", x0: 100 })])]);
    expect(rendered.needsMath).toBe(true);
    expect(rendered.reasons.join(" ")).toMatch(/não decodifica/);
  });

  it("o número do exercício é rótulo, e não conta", () => {
    reset();
    const rendered = renderEstat([line([span("25.", { bold: true, fontName: "Times-Bold", x0: 50 }), span("Renda familiar.", { x0: 70 })])]);
    expect(rendered.needsMath).toBe(false);
    expect(rendered.latex.startsWith("25.")).toBe(true);
  });
});

describe("os símbolos das fontes dos dois livros", () => {
  it("Larson: o grego vem no código da latina de mesmo som, e o acento é desconhecido", () => {
    expect(decodeLarsonEstatText("PearsonMATHPRO15", "m s")).toBe("μ σ");
    expect(decodeLarsonEstatText("PearsonMATHPRO20", "^")).toBe(UNREADABLE_SYMBOL);
    expect(decodeLarsonEstatText("PearsonMATHPRO02", "=")).toBe("=");
    expect(decodeLarsonEstatText("Times-Roman", "abc")).toBeNull();
  });

  it("Devore: o nome do glifo decide, e o que a tabela não conhece vira ilegível", () => {
    expect(decodeDevoreText("MathematicalPi-One", glyphNameChar(false, 11350))).toBe("≥");
    expect(decodeDevoreText("MathematicalPi-Three", glyphNameChar(false, 20885))).toBe("Δ");
    expect(decodeDevoreText("MathematicalPi-One", glyphNameChar(false, 99999))).toContain(UNREADABLE_SYMBOL);
    expect(decodeDevoreText("Times-Roman", "abc")).toBeNull();
  });
});

describe("a chave das respostas", () => {
  it("o título do apêndice dá o código do bloco que a lista do livro leva", () => {
    expect(groupOfHeading("Seção 2.1", "2")).toBe("2.1");
    expect(groupOfHeading("Usos e abusos do Capítulo 3", "3")).toBe("3.UA");
    expect(groupOfHeading("Exercícios de revisão do Capítulo 3", "3")).toBe("3.R");
    expect(groupOfHeading("Problemas do capítulo 2", "2")).toBe("2.PR");
    expect(groupOfHeading("Estatísticas reais – Decisões reais do Capítulo 4", "4")).toBe("4.ER");
    expect(groupOfHeading("Revisão acumulada dos capítulos 1–2", "2")).toBe("2.RA");
    expect(groupOfHeading("Revisão acumulada dos capítulos 1 e 2", "2")).toBe("2.RA");
    // A atividade não tem questão no acervo; o apêndice encerra.
    expect(groupOfHeading("Atividade 1.3", "1")).toBeNull();
    expect(groupOfHeading("Qualquer frase", "1")).toBeUndefined();
  });

  it("o plano de respostas reconhece o código do bloco e o rótulo \"Capítulo N\" do Devore", () => {
    for (const code of ["2.1", "2.UA", "2.R", "2.PR", "2.ER", "2.RA"]) expect(groupKeyOf(code)).toBe(code);
    expect(groupKeyOf("2.1 Exercícios")).toBe("2.1");
    expect(groupKeyOf("Capítulo 3")).toBe("3");
  });
});

describe("os perfis de Estatística", () => {
  it("estão registrados, e as respostas só aceitam item de resposta", () => {
    for (const id of ["book-larson-estatistica-v1", "book-larson-estatistica-respostas-v1", "book-devore-estatistica-v1", "book-devore-estatistica-respostas-v1"]) {
      expect(captureProfile(id), id).toBeDefined();
    }
    const answers = captureProfile("book-devore-estatistica-respostas-v1")!;
    expect(answers.canContain(null, "ANSWER")).toBe(true);
    expect(answers.canContain(null, "QUESTION")).toBe(false);
  });

  it("a hierarquia do livro: capítulo, seção, lista, exercício, e a figura em qualquer um", () => {
    for (const id of ["book-larson-estatistica-v1", "book-devore-estatistica-v1"]) {
      const profile = captureProfile(id)!;
      expect(profile.canContain(null, "CHAPTER")).toBe(true);
      expect(profile.canContain("CHAPTER", "SECTION")).toBe(true);
      expect(profile.canContain("EXERCISE_GROUP", "QUESTION")).toBe(true);
      expect(profile.canContain("QUESTION", "FIGURE")).toBe(true);
    }
  });

  it("os prompts de visão existem e são os do PDF digital (a trava da leitura os conhece)", () => {
    for (const name of ["estat-item", "estat-teoria", "estat-resposta"]) {
      expect(visionPromptFor(name, "5")).toMatch(/estatística/i);
      expect(isDigitalBook({ visionPrompt: name })).toBe(true);
    }
    expect(visionPromptFor("estat-item", "7")).toContain("7");
  });

  it("dois expoentes ou dois índices seguidos viram um só (o LaTeX recusa o duplo)", () => {
    expect(mergeScripts("p^{x}")).toBe("p^{x}");
    expect(mergeScripts("n^{-}^{x}")).toBe("n^{-x}");
    expect(mergeScripts("x_{4}_{j}")).toBe("x_{4j}");
    expect(mergeScripts("A_{17}_{{,}}_{3}")).toBe("A_{17{,}3}");
    expect(mergeScripts("x_{a}^{2}_{b}")).toBe("x_{a}^{2}_{b}");
  });

  it("comando seguido de letra ganha espaço ao juntar os pedaços da fórmula", () => {
    expect(joinMath(["\\sigma", "n"])).toBe("\\sigma n");
    expect(joinMath(["\\sigma", "_{n}"])).toBe("\\sigma_{n}");
    expect(joinMath(["x", "y"])).toBe("xy");
  });

  it("a página que começa em uma coluna e termina em duas é cortada em faixas, e o recorte volta ao lugar", () => {
    const at = (x0: number, x1: number, y0: number): TextLine => ({ ...line([span("texto", { x0, size: 10 })]), id: `l${x0}-${y0}`, x0, x1, y0, y1: y0 + 10 });
    const lines: TextLine[] = [];
    for (let i = 0; i < 8; i++) lines.push(at(50, 550, 60 + i * 12));
    for (let i = 0; i < 14; i++) lines.push(at(50, 280, 300 + i * 12), at(320, 550, 300 + i * 12));
    const page = { pageNumber: 1, width: 600, height: 800, lines, graphics: [], scanned: false } as PageModel;
    const out = splitBands(page);
    expect(out.lines.filter((l) => l.x0 >= 600)).toHaveLength(14);
    expect(out.lines.filter((l) => l.x0 < 600)).toHaveLength(8 + 14);
    // a página que já se divide, ou que não tem faixa de duas colunas, sai como entrou
    expect(splitBands({ ...page, lines: lines.slice(0, 8) })).toEqual({ ...page, lines: lines.slice(0, 8) });
    const draft = { regions: [{ pageNumber: 1, role: "TEXT", box: { x: 1.53, y: 0.4, width: 0.4, height: 0.1 } }] };
    expect(unshiftRegions(draft as { regions: ProposedRegion[] }).regions[0]!.box.x).toBeCloseTo(0.53, 5);
  });

  const at = (x0: number, x1: number, y0: number, text = "texto", fontName = "Times-Roman", size = 10): TextLine => ({
    ...line([span(text, { x0, size, fontName })]),
    id: `l${x0}-${y0}`,
    text,
    size,
    x0,
    x1,
    y0,
    y1: y0 + 10,
  });

  it("a página que começa em duas colunas e termina em largura inteira lê a esquerda, a direita e só então o que vem embaixo", () => {
    const lines: TextLine[] = [];
    for (let i = 0; i < 14; i++) lines.push(at(50, 280, 60 + i * 12), at(320, 550, 60 + i * 12));
    for (let i = 0; i < 6; i++) lines.push(at(50, 550, 300 + i * 12));
    const out = splitBands({ pageNumber: 1, width: 600, height: 800, lines, graphics: [], scanned: false } as PageModel);
    expect(out.lines.filter((l) => l.x0 < 600)).toHaveLength(14);
    expect(out.lines.filter((l) => l.x0 >= 600 && l.x0 < 1200)).toHaveLength(14);
    expect(out.lines.filter((l) => l.x0 >= 1200)).toHaveLength(6);
  });

  it("o título de faixa na coluna da esquerda, com o fim da lista ainda na direita acima dele, abre uma faixa nova", () => {
    const lines: TextLine[] = [];
    for (let i = 0; i < 10; i++) lines.push(at(50, 280, 60 + i * 12), at(320, 550, 60 + i * 12));
    lines.push(at(50, 150, 300, "Bibliografia", "ABCDEF+Frutiger-Black", 12));
    for (let i = 0; i < 10; i++) lines.push(at(50, 280, 330 + i * 12), at(320, 550, 330 + i * 12));
    const out = splitBands({ pageNumber: 1, width: 600, height: 800, lines, graphics: [], scanned: false } as PageModel);
    const band = (from: number, to: number) => out.lines.filter((l) => l.x0 >= from && l.x0 < to).length;
    expect(band(0, 600)).toBe(10);
    expect(band(600, 1200)).toBe(10);
    expect(band(1200, 1800)).toBe(11);
    expect(band(1800, 2400)).toBe(10);
  });
});

describe("a chave dos exercícios do Devore", () => {
  const at = (x0: number, x1: number, y0: number, text = "texto", fontName = "Times-Roman", size = 10): TextLine => ({
    ...line([span(text, { x0, size, fontName })]),
    id: `l${x0}-${y0}`,
    text,
    size,
    x0,
    x1,
    y0,
    y1: y0 + 10,
  });
  it("o número e a letra \"a.\" na mesma peça em negrito ainda abrem o exercício", () => {
    const profile = captureProfile("book-devore-estatistica-v1")!;
    const group = { kind: "EXERCISE_GROUP", number: "3", anchor: at(50, 200, 10), metadata: { firstNumber: 85, lastNumber: 89 } };
    const context = (l: TextLine) => ({ line: l, open: [group], peek: () => undefined, lastSibling: () => undefined }) as never;
    expect(profile.classifyLine(context(line([span("89. a.", { x0: 301, fontName: "ABCDEF+Times-Bold" }), span("Em um processo", { x0: 330 })])))?.number).toBe("89");
  });

  it("\"Exercícios suplementares\" em Frutiger Light, com \"s\" minúsculo, abre a lista do capítulo", () => {
    const profile = captureProfile("book-devore-estatistica-v1")!;
    const chapter = { kind: "CHAPTER", number: "3", anchor: at(50, 200, 10), metadata: {} };
    const heading = line([span("Exercícios suplementares (90–116)", { x0: 134, size: 12, fontName: "ABCDEF+Frutiger-Light" })]);
    const match = profile.classifyLine({ line: { ...heading, size: 12 }, open: [chapter], peek: () => undefined, lastSibling: () => undefined } as never);
    expect(match?.kind).toBe("EXERCISE_GROUP");
    expect(match?.metadata).toMatchObject({ exercise: "3.S", firstNumber: 90, lastNumber: 116 });
  });
});

describe("o número dos exercícios do Larson", () => {
  const bold = "ABCDEF+TimesTenLTStd-Bold";
  const spansAt = (specs: readonly [string, string, number][]): TextLine => {
    let cursor = 60;
    return line(
      specs.map(([text, fontName, size]) => {
        const s = span(text, { x0: cursor, size, fontName, bold: /Bold/.test(fontName) });
        cursor = s.x1 + 3;
        return s;
      }),
    );
  };

  it("o \"11\" em negrito com o \".\" em Roman (lista de dados) volta a ser o número \"11.\"", () => {
    const row = spansAt([["11", bold, 9], [".", "ABCDEF+TimesTenLTStd-Roman", 9], ["56 63 51", "ABCDEF+TimesTenLTStd-Roman", 9]]);
    expect(normalizeLead(row).spans.map((s) => s.text)).toEqual(["11.", "56 63 51"]);
  });

  it("o número colado ao título na mesma peça (\"26. Dias de férias\") se separa do título", () => {
    const row = spansAt([["26. Dias de férias", bold, 9], ["O número de dias", "ABCDEF+TimesTenLTStd-Roman", 9]]);
    const spans = normalizeLead(row).spans;
    expect(spans.map((s) => s.text)).toEqual(["26.", "Dias de férias", "O número de dias"]);
    expect(spans[0]!.x1).toBeLessThanOrEqual(spans[1]!.x0 + 0.001);
  });

  it("os exercícios curtos lado a lado na mesma linha viram uma linha por número", () => {
    const row = spansAt([["17.", bold, 9], ["c = 0,88.", "ABCDEF+TimesTenLTStd-Roman", 9], ["18.", bold, 9], ["c = 0,90.", "ABCDEF+TimesTenLTStd-Roman", 9], ["19.", bold, 9], ["c = 0,95.", "ABCDEF+TimesTenLTStd-Roman", 9]]);
    expect(splitNumberedRow(row).map((l) => l.text)).toEqual(["17. c = 0,88.", "18. c = 0,90.", "19. c = 0,95."]);
    // Dois números que não são consecutivos não são uma linha de exercícios curtos.
    const odd = spansAt([["5.", bold, 9], ["x", "ABCDEF+TimesTenLTStd-Roman", 9], ["9.", bold, 9], ["y", "ABCDEF+TimesTenLTStd-Roman", 9]]);
    expect(splitNumberedRow(odd)).toHaveLength(1);
  });
});

describe("a leitura das respostas do Larson em duas colunas", () => {
  const head = (text: string, x0: number, y0: number): TextLine => ({ ...line([span(text, { x0, size: 18, fontName: "ABCDEF+UniversLTStd-BoldCn" })]), text, size: 18, x0, x1: x0 + 100, y0, y1: y0 + 18 });
  const body = (text: string, x0: number, y0: number): TextLine => ({ ...line([span(text, { x0, size: 9, fontName: "ABCDEF+TimesTenLTStd-Roman" })]), text, size: 9, x0, x1: x0 + 100, y0, y1: y0 + 10 });

  it("o \"Capítulo N\" no meio da esquerda, com o fim do anterior ainda na direita acima dele: esquerda de cima, direita de cima, e só depois o capítulo novo", () => {
    const lines = [body("a-esq", 50, 60), body("a-dir", 300, 60), head("Capítulo 2", 50, 250), body("b-esq", 50, 300), body("b-dir", 300, 300)];
    const order = readingColumns(lines, 290).map((column) => column.map((l) => l.text).join(","));
    expect(order).toEqual(["a-esq", "a-dir", "Capítulo 2,b-esq", "b-dir"]);
  });

  it("sem esse título a ordem é a de sempre: esquerda e direita", () => {
    const lines = [body("a-esq", 50, 60), body("a-dir", 300, 60)];
    expect(readingColumns(lines, 290)).toHaveLength(2);
  });
});
