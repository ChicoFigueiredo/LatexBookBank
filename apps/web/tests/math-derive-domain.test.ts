import { describe, expect, it } from "vitest";

import { levelOf, suggestCause } from "@modules/math-derive/domain/cause";
import { parseItemCells } from "@modules/math-derive/domain/cell";
import {
  asSource,
  directComparison,
  firstVerdict,
  normalText,
  primitiveVariable,
  secondChance,
  settleSecondChance,
} from "@modules/math-derive/domain/comparison";
import type { EngineLine } from "@modules/math-derive/domain/engine";
import { buildItems, chapterNumber, hashItem, type TreeRow } from "@modules/math-derive/domain/item";
import {
  BRAZILIAN_CONVENTION,
  convertNumbers,
  conventionOf,
  type NumericConvention,
} from "@modules/math-derive/domain/numeric-convention";

const LARSON: NumericConvention = { decimal: ".", thousands: "," };

describe("a Convenção numérica do livro", () => {
  it("livro brasileiro: 2,5 fica, 10.000 vira 10000, 2.125 vira 2125", () => {
    expect(convertNumbers("2,5 + 10.000 + 2.125", BRAZILIAN_CONVENTION).text).toBe("2,5 + 10000 + 2125");
  });

  it("Larson: 2.5 vira 2,5 e 10,000 vira 10000, sem a armadilha do perfil pt-BR", () => {
    expect(convertNumbers("2.5 + 10,000", LARSON).text).toBe("2,5 + 10000");
    expect(convertNumbers("1,234,567.89", LARSON).text).toBe("1234567,89");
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
    expect(convertNumbers("2.5", LARSON, { latex: true }).text).toBe("2{,}5");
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

  it("filtra por capítulo e ignora apresentação e apêndice", () => {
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

const line = (natural: string, selo: "V" | "F" | null = null, erro = false): EngineLine => ({
  chave: "k",
  fonte: "",
  estado: erro ? "inválida" : "atualizada",
  natural,
  latex: "",
  selo,
  erro,
  notas: [],
});

describe("a comparação com a resposta do livro (só pelo motor)", () => {
  it("verdade e não-proposição pelo selo", () => {
    expect(firstVerdict({ tipo: "verdade", valor: "V" }, line("x   [V]", "V"), null)).toEqual({ kind: "final", verdict: "ok" });
    expect(firstVerdict({ tipo: "verdade", valor: "V" }, line("x   [F]", "F"), null)).toEqual({ kind: "final", verdict: "falhou" });
    expect(firstVerdict({ tipo: "nao_proposicao" }, line("x"), null)).toEqual({ kind: "final", verdict: "ok" });
    expect(firstVerdict(null, line("x"), null)).toEqual({ kind: "final", verdict: "sem_gabarito" });
  });

  it("texto normalizado igual é ok sem perguntar ao motor", () => {
    const esperado = { tipo: "valor", valor: "{1; 2; 3}" } as const;
    expect(firstVerdict(esperado, line("{3; 2; 1}"), line("{1; 2; 3}"))).toEqual({ kind: "final", verdict: "ok" });
    expect(firstVerdict({ tipo: "valor", valor: "x = 3" }, line("x = 3"), null)).toEqual({ kind: "final", verdict: "ok" });
  });

  it("textos diferentes vão ao motor; esperado que o motor não lê não se decide", () => {
    const esperado = { tipo: "valor", valor: "(x - 3)/2" } as const;
    expect(firstVerdict(esperado, line("x/2 - 3/2"), line("(x - 3)/2"))).toEqual({ kind: "compare" });
    expect(firstVerdict(esperado, line("x/2 - 3/2"), line("", null, true))).toEqual({ kind: "final", verdict: "sem_gabarito" });
    expect(firstVerdict(esperado, line("", null, true), line("(x - 3)/2"))).toEqual({ kind: "final", verdict: "falhou" });
  });

  it("monta a pergunta ao motor, com a primitiva a menos de constante", () => {
    expect(directComparison("2x + 1", "2x + 1   [V]", "x + x + 1")).toBe("(2x + 1) = (x + x + 1)");
    expect(directComparison("∫ 2x dx", "x²", "x² + 1")).toBe("equivalente(x²; x² + 1; x)");
    expect(primitiveVariable("integral(2x; x)")).toBe("x");
    expect(primitiveVariable("∫_0^1 x² dx")).toBeNull();
  });

  it("a Saída `x = a; x = b` é relida como conjunto", () => {
    expect(asSource("x = 2; x = 3")).toBe("{2; 3}");
    expect(asSource("x, y = (3; 2)")).toBe("x, y = (3; 2)");
    expect(normalText("x = 2; x = 3")).toBe(normalText("x=3;x=2"));
  });

  it("segunda chance: par, ou elemento a elemento entre conjuntos", () => {
    expect(secondChance("x/2", "x · 1/2")).toEqual({ kind: "par", fonte: "equivalentes(x/2; x · 1/2)" });
    const plan = secondChance("{a; b}", "{c; d}");
    expect(plan?.kind).toBe("conjunto");
    if (plan === null || plan.kind !== "conjunto") throw new Error("plano de conjunto esperado");
    const eq = new Set(["0~1", "1~0"]);
    const answer = (key: string): EngineLine | undefined => line(eq.has(key) ? "a ≡ b" : "a ≢ b");
    expect(settleSecondChance(plan, answer)).toBe(true);
    expect(settleSecondChance(plan, (key) => (key === "0~1" ? line("a ≡ b") : line("(inconclusivo)")))).toBe(false);
    // Conjuntos de tamanhos diferentes não chegam a perguntar.
    expect(secondChance("{a; b}", "{c}")).toBeNull();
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
    const base = { verdict: "falhou", comparison: null, ambiguousNumbers: [], line: null } as const;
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
        line: { erro: false, estado: "inválida (…)" },
      })?.cause,
    ).toBe("MOTOR");
  });

  it("não sugere nada para um erro comum, nem para quem passou", () => {
    const base = { comparison: null, ambiguousNumbers: [], line: null, unicode: "1 + 1", output: "3" } as const;
    expect(suggestCause({ ...base, verdict: "falhou", cell: cell({ tipo: "valor", valor: "2" }) })).toBeNull();
    expect(suggestCause({ ...base, verdict: "ok", cell: cell(null) })).toBeNull();
  });
});
