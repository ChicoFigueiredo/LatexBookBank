import { describe, expect, it } from "vitest";

import {
  cleanAnswer999,
  figureBlocksOf,
  linkToExisting,
  selectAdditive,
  withoutForeignFigures,
  type AdditiveItem,
} from "@modules/scan/domain/additive-capture";

const region = (pageNumber: number, y: number, height = 0.05, x = 0.1, width = 0.8) => ({ pageNumber, box: { x, y, width, height }, role: "PRIMARY" as const });

const item = (key: string, kind: string, parentKey: string | null, number: string | null, page: number, y: number): AdditiveItem => ({
  key,
  kind,
  parentKey,
  number,
  regions: [region(page, y)],
});

describe("a seleção do que entra por captura aditiva", () => {
  const items: AdditiveItem[] = [
    item("CH", "CHAPTER", null, "XIV", 300, 0.2),
    item("SEC", "SECTION", "CH", "X", 320, 0.5),
    item("G1", "EXERCISE_GROUP", "SEC", null, 321, 0.55),
    item("E998", "EXERCISE", "G1", "998", 323, 0.65),
    item("E999", "EXERCISE", "G1", "999", 323, 0.72),
    item("E1000", "EXERCISE", "G1", "1000", 323, 0.80),
    item("I1000a", "ITEM", "E1000", "a", 323, 0.82),
    item("F1000", "FIGURE", "E1000", null, 323, 0.84),
    item("SUB", "SUBSECTION", "SEC", "266", 324, 0.13),
    item("G2", "EXERCISE_GROUP", "SUB", null, 324, 0.67),
    item("E1002", "EXERCISE", "G2", "1002", 324, 0.7),
    item("A998", "ANSWER", null, "998", 399, 0.3),
    item("A999", "ANSWER", null, "999", 399, 0.375),
    item("A1000", "ANSWER", null, "1000", 399, 0.41),
    item("AF1000", "FIGURE", "A1000", null, 399, 0.44),
    item("A1002", "ANSWER", null, "1002", 399, 0.48),
  ];

  it("fica só o exercício de 1000 em diante, com o que é dele, e a resposta do mesmo número", () => {
    const selection = selectAdditive(items, { rootKind: "EXERCISE", answerKind: "ANSWER", from: 1000, existing: new Set() });
    expect([...selection.keep].sort()).toEqual(["A1000", "A1002", "AF1000", "E1000", "E1002", "F1000", "I1000a"]);
    // A estrutura que leva até eles é achada no acervo, e não criada de novo.
    expect([...selection.ancestors].sort()).toEqual(["CH", "G1", "G2", "SEC", "SUB"]);
  });

  it("o que o acervo já tem não entra de novo, nem a resposta dele", () => {
    const selection = selectAdditive(items, { rootKind: "EXERCISE", answerKind: "ANSWER", from: 1000, existing: new Set(["1000"]) });
    expect([...selection.keep].sort()).toEqual(["A1002", "E1002"]);
    expect([...selection.ancestors].sort()).toEqual(["CH", "G2", "SEC", "SUB"]);
  });

  it("a resolução: 999 em diante, sem resposta", () => {
    const res: AdditiveItem[] = [
      item("C", "CHAPTER", null, "XIV", 120, 0.1),
      item("R998", "RESOLUTION", "C", "998", 120, 0.2),
      item("R999", "RESOLUTION", "C", "999", 120, 0.4),
      item("RF", "FIGURE", "R999", null, 121, 0.1),
      item("R1000", "RESOLUTION", "C", "1000", 121, 0.3),
    ];
    const selection = selectAdditive(res, { rootKind: "RESOLUTION", answerKind: null, from: 999, existing: new Set() });
    expect([...selection.keep].sort()).toEqual(["R1000", "R999", "RF"]);
  });
});

describe("achar no acervo o nó de cada título", () => {
  const nodes = [
    { id: "n-ch", kind: "CHAPTER" },
    { id: "n-sec", kind: "SECTION" },
    { id: "n-g", kind: "QUESTION_GROUP" },
    { id: "n-q", kind: "QUESTION" },
  ] as const;
  const anchors = [
    { nodeId: "n-ch", pageNumber: 300, box: { x: 0.1, y: 0.2, width: 0.8, height: 0.1 }, role: "PRIMARY", cropped: false },
    { nodeId: "n-sec", pageNumber: 320, box: { x: 0.1, y: 0.5, width: 0.8, height: 0.03 }, role: "PRIMARY", cropped: false },
    { nodeId: "n-g", pageNumber: 321, box: { x: 0.1, y: 0.549, width: 0.8, height: 0.339 }, role: "PRIMARY", cropped: false },
    { nodeId: "n-q", pageNumber: 321, box: { x: 0.1, y: 0.549, width: 0.8, height: 0.1 }, role: "PRIMARY", cropped: false },
  ];

  it("pelo tipo do nó e pelo lugar na página", () => {
    const structure: AdditiveItem[] = [
      item("CH", "CHAPTER", null, "XIV", 300, 0.2),
      item("SEC", "SECTION", "CH", "X", 320, 0.502),
      item("G1", "EXERCISE_GROUP", "SEC", null, 321, 0.55),
      item("G9", "EXERCISE_GROUP", "SEC", null, 330, 0.55),
    ];
    const { linked, missing } = linkToExisting(structure, nodes, anchors);
    expect(Object.fromEntries(linked)).toEqual({ CH: "n-ch", SEC: "n-sec", G1: "n-g" });
    // A âncora de uma questão no mesmo lugar não é o bloco de exercícios.
    expect(missing).toEqual(["G9"]);
  });
});

describe("a resposta 999 sem as seguintes", () => {
  it("corta no primeiro 1000. no começo de linha, com ou sem espaço do milhar", () => {
    expect(cleanAnswer999("$\\frac{1728}{13} cm^2$\n1000. É o isósceles.\n1001. 16 por 13,5")).toBe("$\\frac{1728}{13} cm^2$");
    expect(cleanAnswer999("$\\frac{6\\sqrt{3}}{5\\pi}$\n\n1 000. 8\n\n1001. x")).toBe("$\\frac{6\\sqrt{3}}{5\\pi}$");
  });

  it("sem marca de 1000, a resposta fica como está", () => {
    expect(cleanAnswer999("$x = 3$")).toBe("$x = 3$");
  });

  it("os blocos de figura que vêm depois do corte saem junto", () => {
    const text = "$a$\n\n1000. b\n\n\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{figura-p399-b2665a6e.pdf}\n\\end{figure}";
    expect(cleanAnswer999(text)).toBe("$a$");
  });
});

describe("as figuras de outro exercício no enunciado", () => {
  const block = (name: string) => `\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{${name}}\n\\end{figure}`;
  const statement = `Calcule a área.\n\n${block("figura-p359-aaaa1111.pdf")}\n\n${block("figura-p360-bbbb2222.pdf")}`;

  it("lista os nomes dos arquivos na ordem", () => {
    expect(figureBlocksOf(statement).map((b) => b.name)).toEqual(["figura-p359-aaaa1111.pdf", "figura-p360-bbbb2222.pdf"]);
  });

  it("tira só os blocos dos nomes dados, e deixa o resto do texto", () => {
    const cleaned = withoutForeignFigures(statement, new Set(["figura-p359-aaaa1111.pdf", "figura-p360-bbbb2222.pdf"]));
    expect(cleaned).toBe("Calcule a área.");
    const keepsOne = withoutForeignFigures(statement, new Set(["figura-p360-bbbb2222.pdf"]));
    expect(keepsOne).toBe(`Calcule a área.\n\n${block("figura-p359-aaaa1111.pdf")}`);
  });
});
