import { describe, expect, it } from "vitest";

import { levelOf, suggestCause } from "@modules/math-derive/domain/cause";
import { parseItemCells } from "@modules/math-derive/domain/cell";
import { buildItems, chapterName, chapterNumber, hashItem, type TreeRow } from "@modules/math-derive/domain/item";
import {
  BRAZILIAN_CONVENTION,
  convertNumbers,
  conventionOf,
  profileOf,
  type NumericConvention,
} from "@modules/math-derive/domain/numeric-convention";

const LARSON: NumericConvention = { decimal: ".", thousands: "," };

describe("a Convenção numérica do livro", () => {
  it("o decimal do livro escolhe o perfil do motor", () => {
    expect(profileOf(BRAZILIAN_CONVENTION)).toBe("pt-BR-escolar");
    expect(profileOf(LARSON)).toBe("en-US-highschool");
  });

  it("livro brasileiro: 2,5 fica, 10.000 vira 10000, 2.125 vira 2125", () => {
    expect(convertNumbers("2,5 + 10.000 + 2.125", BRAZILIAN_CONVENTION).text).toBe("2,5 + 10000 + 2125");
  });

  it("Larson: o ponto decimal fica e 10,000 vira 10000, sem a armadilha do perfil pt-BR", () => {
    expect(convertNumbers("2.5 + 10,000", LARSON).text).toBe("2.5 + 10000");
    expect(convertNumbers("1,234,567.89", LARSON).text).toBe("1234567.89");
  });

  it("o que a convenção não explica é ambíguo e não é mexido", () => {
    expect(convertNumbers("3.14", BRAZILIAN_CONVENTION)).toEqual({ text: "3.14", ambiguous: ["3.14"] });
    expect(convertNumbers("1,5", LARSON)).toEqual({ text: "1,5", ambiguous: ["1,5"] });
    expect(convertNumbers("1.2.3", BRAZILIAN_CONVENTION).ambiguous).toEqual(["1.2.3"]);
  });

  it("livro sem separador de milhar: ponto de milhar é ambíguo", () => {
    expect(convertNumbers("2.125", { decimal: ",", thousands: "" }).ambiguous).toEqual(["2.125"]);
  });

  it("não toca em identificador, inteiro nem lista com espaço", () => {
    expect(convertNumbers("x1.5 + cap01.t1 + {1, 2, 3} + 42", BRAZILIAN_CONVENTION)).toEqual({
      text: "x1.5 + cap01.t1 + {1, 2, 3} + 42",
      ambiguous: [],
    });
  });

  it("LaTeX lê e escreve o decimal como {,}", () => {
    expect(convertNumbers("0{,}34 + 10.000", BRAZILIAN_CONVENTION, { latex: true }).text).toBe("0{,}34 + 10000");
    expect(convertNumbers("2.5", LARSON, { latex: true }).text).toBe("2.5");
  });

  it("valor fora do vocabulário volta ao brasileiro", () => {
    expect(conventionOf("x", ".")).toEqual(BRAZILIAN_CONVENTION);
    expect(conventionOf(",", ",")).toEqual(BRAZILIAN_CONVENTION);
    expect(conventionOf(".", ",")).toEqual(LARSON);
  });
});

describe("o item (formato 2.2)", () => {
  it("o hash é o do fatiar.py do Math Derive", () => {
    expect(
      hashItem({
        latex: "$5 \\cdot 4 = 20$",
        enunciado_geral: "Quais das sentenças abaixo são proposições? No caso das proposições, quais são verdadeiras?",
        resposta_geral: "São proposições: a, b, c, d, e, f, g.\n\nSão verdadeiras: a, c, d, e, g.",
      }),
    ).toBe("7909a7a8c4e55355");
    expect(
      hashItem({
        latex: "$3 \\cdot 2 + 1 > 4$",
        enunciado_geral: "Qual é a negação de cada uma das seguintes proposições? Que negações são verdadeiras?",
        resposta: "$3 \\cdot 2 + 1 \\leq 4$ (F)",
      }),
    ).toBe("d0ca08c57cfea0f9");
  });

  const row = (
    id: string,
    parentId: string | null,
    kind: string,
    sortKey: string,
    extra: Partial<TreeRow> = {},
  ): TreeRow => ({ id, parentId, kind, title: null, originalLabel: null, bodyLatex: "", sortKey, question: null, ...extra });
  const question = (statement: string, answer = ""): TreeRow["question"] => ({
    statementLatex: statement,
    answerLatex: answer,
    solutionLatex: "",
    correctOptions: [],
  });

  const tree: TreeRow[] = [
    row("apres", null, "CHAPTER", "a0", { originalLabel: "" }),
    row("cap1", null, "CHAPTER", "a1", { originalLabel: "I" }),
    row("s1", "cap1", "SECTION", "a0", { originalLabel: "I", bodyLatex: "Intro da seção" }),
    row("t1", "s1", "SUBSECTION", "a0", { originalLabel: "1", title: "Proposição", bodyLatex: "Chama-se proposição…" }),
    row("grp", "s1", "QUESTION_GROUP", "a1"),
    row("q1", "grp", "QUESTION", "a0", { originalLabel: "1", question: question("Classifique", "V, F") }),
    row("q1a", "q1", "QUESTION", "a0", { originalLabel: "a)", question: question("$1 > 0$") }),
    row("q1b", "q1", "QUESTION", "a1", { originalLabel: "b)", question: question("$1 < 0$", "F") }),
    row("q2", "grp", "QUESTION", "a1", { originalLabel: "2", question: question("$2 + 2$", "4") }),
    row("s2", "cap1", "SECTION", "a1", { originalLabel: "II" }),
    row("cap2", null, "CHAPTER", "a2", { originalLabel: "II" }),
    row("s3", "cap2", "SECTION", "a0", { originalLabel: "I" }),
    row("q3", "s3", "QUESTION", "a0", { originalLabel: "1", question: question("$3$", "3") }),
  ];

  it("numera como o Math Derive e leva o pai junto da alínea", () => {
    const built = buildItems(tree);
    expect(built.map((b) => b.item.id)).toEqual([
      "cap01-s01.intro",
      "cap01-s01.t1",
      "cap01-s01.e1a",
      "cap01-s01.e1b",
      "cap01-s01.e2",
      "cap02-s01.e1",
    ]);
    const a = built[2]?.item;
    expect(a).toMatchObject({ tipo: "exercicio", rotulo: "Exercício 1a", enunciado_geral: "Classifique", resposta_geral: "V, F", latex: "$1 > 0$" });
    expect(a?.resposta).toBeUndefined();
    expect(built[3]?.item.resposta).toBe("F");
    expect(built[4]?.item.rotulo).toBe("Exercício 2");
  });

  it("o hash muda quando a questão muda", () => {
    const before = buildItems(tree)[2]?.item.hash;
    const changed = tree.map((r) => (r.id === "q1a" ? { ...r, question: question("$1 > 1$") } : r));
    expect(buildItems(changed)[2]?.item.hash).not.toBe(before);
  });

  it("trecho sem seções: exercícios direto no capítulo, e o grupo solto antes do primeiro é o fim do anterior", () => {
    const row = (id: string, parentId: string | null, kind: string, originalLabel: string, sortKey: string): TreeRow => ({
      id,
      parentId,
      kind,
      title: null,
      originalLabel,
      bodyLatex: "",
      sortKey,
      question: kind === "QUESTION" ? { statementLatex: id, answerLatex: "", solutionLatex: "", correctOptions: [] } : null,
    });
    const book = [
      row("g13", null, "QUESTION_GROUP", "13", "a0"),
      row("q1", "g13", "QUESTION", "13.1", "a0"),
      row("q2", "g13", "QUESTION", "13.2", "a1"),
      row("q2a", "q2", "QUESTION", "(a)", "a0"),
      row("c14", null, "CHAPTER", "14", "a1"),
      row("g14", "c14", "QUESTION_GROUP", "14", "a0"),
      row("q3", "g14", "QUESTION", "14.1", "a0"),
    ];
    expect(buildItems(book).map((b) => b.item.id)).toEqual(["cap13-s00.e13.1", "cap13-s00.e13.2a", "cap14-s00.e14.1"]);
    expect(buildItems(book)[1]?.item.rotulo).toBe("Exercício 13.2(a)");
  });

  it("subtítulo sem rótulo ganha a ordem na seção, e nenhum id se repete (o motor recusa chave repetida)", () => {
    const stewart: TreeRow[] = [
      row("c1", null, "CHAPTER", "a0", { originalLabel: "1" }),
      row("s1", "c1", "SECTION", "a0", { originalLabel: "1.1" }),
      row("u1", "s1", "SUBSECTION", "a0", { title: "Funções", bodyLatex: "Uma função…" }),
      row("u2", "s1", "SUBSECTION", "a1", { title: "Gráficos", bodyLatex: "O gráfico…" }),
      row("u3", "s1", "SUBSECTION", "a2", { originalLabel: "2", title: "Rotulado", bodyLatex: "…" }),
      row("qa", "s1", "QUESTION", "a3", { originalLabel: "5", question: question("$x$", "1") }),
      row("qb", "s1", "QUESTION", "a4", { originalLabel: "5", question: question("$y$", "2") }),
    ];
    const ids = buildItems(stewart).map((b) => b.item.id);
    expect(ids).toEqual(["cap01-s01.ts1", "cap01-s01.ts2", "cap01-s01.t2", "cap01-s01.e5", "cap01-s01.e5~2"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("o exemplo resolvido e a abertura do capítulo também são teoria, sem mexer na numeração do resto", () => {
    const line = (id: string, parentId: string | null, kind: string, originalLabel: string, sortKey: string, bodyLatex: string): TreeRow => ({
      id, parentId, kind, title: null, originalLabel, bodyLatex, sortKey, question: null,
    });
    const items = buildItems([
      line("c5", null, "CHAPTER", "5", "a", "Abertura $x$"),
      line("solto", "c5", "EXAMPLE", "1", "a", "$1 + 1 = 2$"),
      line("s4", "c5", "SECTION", "5.4", "b", "Matriz inversa $A$"),
      line("e3", "s4", "EXAMPLE", "5.4:3", "a", "$B^{-1}$"),
      line("t1", "s4", "SUBSECTION", "", "b", "Regra de Cramer"),
      line("r26", "t1", "EXAMPLE", "R.26", "a", "$v = 3$"),
      line("sem", "t1", "EXAMPLE", "", "b", "$w = 4$"),
      line("vazio", "t1", "EXAMPLE", "9", "c", " "),
    ]);
    expect(items.map((i) => [i.nodeId, i.item.id, i.item.tipo, i.item.rotulo])).toEqual([
      ["c5", "cap05-s00.intro", "teoria", "Capítulo 5"],
      ["solto", "cap05-s00.x1", "teoria", "Exemplo 1"],
      ["s4", "cap05-s01.intro", "teoria", "Seção 5.4"],
      ["e3", "cap05-s01.x3", "teoria", "Exemplo 3"],
      ["t1", "cap05-s01.ts1", "teoria", "Item "],
      ["r26", "cap05-s01.xR.26", "teoria", "Exemplo R.26"],
      ["sem", "cap05-s01.xs1", "teoria", "Exemplo"],
    ]);
  });

  it("o capítulo sem número próprio ganha um: 901… no livro numerado, 1… no que não tem nenhum", () => {
    const q = (id: string, parentId: string): TreeRow => row(id, parentId, "QUESTION", "a0", { originalLabel: "1", question: question("$1$", "1") });
    const appendices: TreeRow[] = [
      row("c1", null, "CHAPTER", "a0", { originalLabel: "XL" }), q("q1", "c1"),
      row("a", null, "CHAPTER", "a1", { originalLabel: "A", title: "Matrizes", bodyLatex: "$A$" }), q("qa", "a"),
      row("b", null, "CHAPTER", "a2", { title: "Questões de vestibulares" }), q("qb", "b"),
    ];
    expect(buildItems(appendices).map((b) => [b.item.id, b.item.rotulo])).toEqual([
      ["cap40-s00.e1", "Exercício 1"],
      ["cap901-s00.intro", "Apêndice A Matrizes"],
      ["cap901-s00.e1", "Exercício 1"],
      ["cap902-s00.e1", "Exercício 1"],
    ]);
    const exam: TreeRow[] = [
      row("m", null, "CHAPTER", "a0", { title: "Macroeconomia" }), q("qm", "m"),
      row("e", null, "CHAPTER", "a1", { title: "Estatística" }), q("qe", "e"),
    ];
    expect(buildItems(exam, { onlyChapter: 2 }).map((b) => b.item.id)).toEqual(["cap02-s00.e1"]);
    expect(exam.filter((r) => r.kind === "CHAPTER").map(chapterName)).toEqual(["Macroeconomia", "Estatística"]);
  });

  it("filtra por capítulo", () => {
    expect(buildItems(tree, { onlyChapter: 2 }).map((b) => b.item.id)).toEqual(["cap02-s01.e1"]);
    expect(chapterNumber("APÊNDICE I")).toBeNull();
    expect(chapterNumber("VII")).toBe(7);
    expect(chapterNumber("3")).toBe(3);
  });
});

describe("as células que a IA devolve (formato 2.3)", () => {
  it("lê o array, com cerca e tudo", () => {
    const text =
      "```json\n" +
      JSON.stringify([
        {
          id: "x.e1",
          celulas: [
            { papel: "texto", markdown: "**Exercício 1** — oi" },
            { papel: "calculo", latex: "1 + 1", unicode: "1 + 1", esperado: { tipo: "valor", valor: "2" }, origem: "resposta" },
            { papel: "grafico", camadas: [] },
          ],
        },
      ]) +
      "\n```";
    const parsed = parseItemCells(text, ["x.e1"]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.items[0]?.celulas.map((c) => c.papel)).toEqual(["texto", "calculo", "grafico"]);
  });

  it("o que falta ou sobra é problema, não exceção", () => {
    const parsed = parseItemCells(
      JSON.stringify([{ id: "intruso", celulas: [] }, { id: "a", celulas: [{ papel: "calculo", esperado: null }, { papel: "?" }] }]),
      ["a", "b"],
    );
    expect(parsed.items).toHaveLength(1);
    expect(parsed.problems).toEqual(
      expect.arrayContaining([
        "intruso: item que ninguém pediu",
        "a: célula de cálculo sem fórmula",
        "a: papel desconhecido: ?",
        "b: a IA não devolveu o item",
      ]),
    );
    expect(parseItemCells("não é json", ["a"]).problems).toEqual(["a resposta não é JSON"]);
  });

  it("esperado de verdade só com V ou F", () => {
    const parsed = parseItemCells(
      JSON.stringify([{ id: "a", celulas: [{ papel: "calculo", latex: "1", unicode: "1", esperado: { tipo: "verdade", valor: "talvez" } }] }]),
      ["a"],
    );
    expect(parsed.problems[0]).toMatch(/esperado inválido/);
  });
});

describe("a causa da divergência", () => {
  const cell = (esperado: { tipo: "valor"; valor: string } | null, unicode = "1") =>
    ({ papel: "calculo", latex: unicode, unicode, esperado, origem: "" }) as const;

  it("nível: Conferida bate sem ninguém olhar, Confirmada tem quem aceitou", () => {
    expect(levelOf("ok", null)).toBe("CONFERIDA");
    expect(levelOf("ok", "ana@x")).toBe("CONFIRMADA");
    expect(levelOf("falhou", "ana@x")).toBe("CONFIRMADA");
    expect(levelOf("falhou", null)).toBeNull();
  });

  it("sugere motor nas lacunas conhecidas e transcrição no número ambíguo", () => {
    const base = { verdict: "falhou", comparison: null, ambiguousNumbers: [], unreadable: false } as const;
    expect(
      suggestCause({ ...base, cell: cell(null), unicode: "1", output: "", ambiguousNumbers: ["3.14"] })?.cause,
    ).toBe("TRANSCRICAO");
    expect(
      suggestCause({
        ...base,
        cell: cell({ tipo: "valor", valor: "C·exp(x)" }, "resolver(y' = y; y)"),
        unicode: "resolver(y' = y; y)",
        output: "y(x) = C1·exp(x)",
      })?.cause,
    ).toBe("MOTOR");
    expect(
      suggestCause({
        ...base,
        cell: cell({ tipo: "valor", valor: "x²" }),
        unicode: "∫ 2x dx",
        output: "x²",
        comparison: "x² ≡ x² (inconclusivo)",
      })?.cause,
    ).toBe("MOTOR");
    expect(
      suggestCause({
        ...base,
        cell: cell({ tipo: "valor", valor: "7/9" }, "0,777…"),
        unicode: "0,777…",
        output: "0,777…",
        unreadable: true,
      })?.cause,
    ).toBe("MOTOR");
  });

  it("não sugere nada para um erro comum, nem para quem passou", () => {
    const base = { comparison: null, ambiguousNumbers: [], unreadable: false, unicode: "1 + 1", output: "3" } as const;
    expect(suggestCause({ ...base, verdict: "falhou", cell: cell({ tipo: "valor", valor: "2" }) })).toBeNull();
    expect(suggestCause({ ...base, verdict: "ok", cell: cell(null) })).toBeNull();
  });
});
