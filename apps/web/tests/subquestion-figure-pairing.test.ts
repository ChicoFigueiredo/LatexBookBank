import { describe, expect, it } from "vitest";

import {
  describePairs,
  figureFileOf,
  figureHashOf,
  figureLayout,
  inlineFigures,
  isCompletePairing,
  pairingSchema,
  parsePairing,
} from "@modules/questions/domain/subquestion-figure-pairing";
import { decideSubquestions } from "@modules/questions/domain/subquestion-split";

/**
 * O emparelhamento das figuras com as letras: só a regra, sem rede. A IA diz qual figura é de qual
 * letra; aqui se confere a resposta e se reescreve o texto com cada figura junto da sua letra.
 */

const figure = (name: string): string => `\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.3\\textwidth]{${name}}\n\\end{figure}`;
const F = (hash: string) => figure(`figura-p99-${hash}.pdf`);

/** As colunas do livro: a, c, b, d, e na ordem do texto, e cinco figuras soltas no fim. */
const colunas = `Determine o conjunto imagem das funções abaixo. a) c) b) d) e)\n\n${[1, 2, 3, 4, 5].map((n) => F(`0000000${n}`)).join("\n\n")}`;

describe("figureLayout", () => {
  it("lê as letras na ordem do texto e as figuras do fim", () => {
    const layout = figureLayout(colunas);
    expect(layout?.letters).toEqual(["a", "c", "b", "d", "e"]);
    expect(layout?.figures.map(figureFileOf)).toEqual([1, 2, 3, 4, 5].map((n) => `figura-p99-0000000${n}.pdf`));
  });

  it("sem figura no fim, ou com letra faltando, não há o que emparelhar", () => {
    expect(figureLayout("Calcule: a) um b) dois")).toBeNull();
    expect(figureLayout(`Calcule: a) c) ${F("aaaaaaaa")} ${F("bbbbbbbb")}`)).toBeNull();
    expect(figureLayout("")).toBeNull();
  });

  it("o hash do arquivo é o começo do sha256 do recorte", () => {
    expect(figureHashOf("figura-p99-a0071ef5.pdf")).toBe("a0071ef5");
    expect(figureHashOf("figura.pdf")).toBeNull();
    expect(figureFileOf(F("a0071ef5"))).toBe("figura-p99-a0071ef5.pdf");
  });
});

describe("o emparelhamento completo", () => {
  const layout = figureLayout(colunas)!;

  it("toda letra com uma figura distinta e toda figura usada", () => {
    const pairs = [
      { letter: "a", figure: 2 },
      { letter: "b", figure: 4 },
      { letter: "c", figure: 1 },
      { letter: "d", figure: 3 },
      { letter: "e", figure: 5 },
    ];
    expect(isCompletePairing(layout, pairs)).toBe(true);
    expect(isCompletePairing(layout, pairs.slice(1))).toBe(false);
    expect(isCompletePairing(layout, [...pairs.slice(1), { letter: "a", figure: 4 }])).toBe(false); // figura repetida
    expect(isCompletePairing(layout, [...pairs.slice(0, 4), { letter: "e", figure: 6 }])).toBe(false); // fora do intervalo
    expect(isCompletePairing(layout, [...pairs.slice(0, 4), { letter: "z", figure: 5 }])).toBe(false); // letra que não existe
  });

  it("número de figuras diferente do de letras nunca fecha", () => {
    const menos = figureLayout(`x a) b) c) ${F("aaaaaaaa")} ${F("bbbbbbbb")}`)!;
    expect(isCompletePairing(menos, [{ letter: "a", figure: 1 }, { letter: "b", figure: 2 }, { letter: "c", figure: 2 }])).toBe(false);
  });

  it("o schema pede um par por letra, com a letra e a figura dentro do que existe", () => {
    const schema = pairingSchema(layout) as { properties: { pares: { minItems: number; maxItems: number; items: { properties: { letra: { enum: string[] }; figura: { maximum: number } } } } } };
    expect(schema.properties.pares.minItems).toBe(5);
    expect(schema.properties.pares.maxItems).toBe(5);
    expect(schema.properties.pares.items.properties.letra.enum).toEqual(["a", "b", "c", "d", "e"]);
    expect(schema.properties.pares.items.properties.figura.maximum).toBe(5);
  });
});

describe("parsePairing", () => {
  const layout = figureLayout(colunas)!;
  const good = {
    pares: [
      { letra: "a", figura: 2 },
      { letra: "b", figura: 4 },
      { letra: "c", figura: 1 },
      { letra: "d", figura: 3 },
      { letra: "e", figura: 5 },
    ],
    confianca: 0.9,
  };

  it("aceita o JSON certo, com ou sem cerca de código, e põe na ordem da letra", () => {
    const parsed = parsePairing(JSON.stringify({ ...good, pares: [...good.pares].reverse() }), layout);
    expect(parsed?.confidence).toBe(0.9);
    expect(describePairs(parsed?.pairs ?? [])).toBe("a→2, b→4, c→1, d→3, e→5");
    expect(parsePairing("```json\n" + JSON.stringify(good) + "\n```", layout)).not.toBeNull();
  });

  it("a letra sai em minúscula e sem pontuação", () => {
    const parsed = parsePairing({ pares: good.pares.map((par) => ({ ...par, letra: `${par.letra.toUpperCase()})` })), confianca: 1 }, layout);
    expect(parsed?.pairs.map((pair) => pair.letter)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it.each([
    ["lixo", "não sei"],
    ["sem pares", { confianca: 1 }],
    ["sem confiança", { pares: good.pares }],
    ["confiança fora de 0 a 1", { ...good, confianca: 1.5 }],
    ["par faltando", { ...good, pares: good.pares.slice(1) }],
    ["figura repetida", { ...good, pares: [...good.pares.slice(1), { letra: "a", figura: 4 }] }],
    ["figura fora do intervalo", { ...good, pares: [...good.pares.slice(1), { letra: "a", figura: 9 }] }],
    ["figura em texto", { ...good, pares: [...good.pares.slice(1), { letra: "a", figura: "2" }] }],
  ])("recusa: %s", (_name, raw) => {
    expect(parsePairing(raw, layout)).toBeNull();
  });
});

describe("inlineFigures", () => {
  it("põe cada figura junto da sua letra, e o divisor passa a dividir (as colunas, fora de ordem)", () => {
    // Sem o emparelhamento, o divisor não sabe qual figura é de qual letra.
    const before = decideSubquestions({ type: "DISCURSIVE", statementLatex: colunas, answerLatex: "", solutionLatex: "", options: [] });
    expect(before).toMatchObject({ kind: "doubtful" });

    const pairs = [
      { letter: "a", figure: 2 },
      { letter: "b", figure: 4 },
      { letter: "c", figure: 1 },
      { letter: "d", figure: 3 },
      { letter: "e", figure: 5 },
    ];
    const rewritten = inlineFigures(colunas, pairs);
    expect(rewritten).not.toBeNull();

    const after = decideSubquestions({ type: "DISCURSIVE", statementLatex: rewritten ?? "", answerLatex: "", solutionLatex: "", options: [] });
    expect(after.kind).toBe("split");
    if (after.kind !== "split") return;
    expect(after.statementLatex).toBe("Determine o conjunto imagem das funções abaixo.");
    expect(after.parts.map((part) => part.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
    // A figura da letra é o texto da subquestão: a→2, b→4, c→1, d→3, e→5.
    expect(after.parts.map((part) => figureHashOf(figureFileOf(part.statementLatex) ?? ""))).toEqual(["00000002", "00000004", "00000001", "00000003", "00000005"]);
  });

  it("o item que já tem texto o mantém, e a figura do último vem antes do texto dele", () => {
    const text = `Se $DE \\parallel BC$, determine $x$ nos casos:\n\na)\n\nb) $x = AD$\n\n${F("aaaaaaaa")}\n\n${F("bbbbbbbb")}`;
    const rewritten = inlineFigures(text, [{ letter: "a", figure: 1 }, { letter: "b", figure: 2 }]);
    const after = decideSubquestions({ type: "DISCURSIVE", statementLatex: rewritten ?? "", answerLatex: "", solutionLatex: "", options: [] });
    expect(after.kind).toBe("split");
    if (after.kind !== "split") return;
    expect(figureFileOf(after.parts[0]?.statementLatex ?? "")).toBe("figura-p99-aaaaaaaa.pdf");
    expect(figureFileOf(after.parts[1]?.statementLatex ?? "")).toBe("figura-p99-bbbbbbbb.pdf");
    expect(after.parts[1]?.statementLatex).toContain("$x = AD$");
    // Nada sobra no pai: nenhuma figura ficou solta.
    expect(after.statementLatex).not.toContain("includegraphics");
  });

  it("a resposta com as letras sem texto e as figuras no fim se reparte pela letra", () => {
    const answer = `a)\n\nc)\n\nb)\n\n${F("aaaaaaaa")}\n\n${F("bbbbbbbb")}\n\n${F("cccccccc")}`;
    const before = decideSubquestions({ type: "DISCURSIVE", statementLatex: "Esboce:\n\na) um\n\nb) dois\n\nc) três", answerLatex: answer, solutionLatex: "", options: [] });
    expect(before).toMatchObject({ kind: "problem" });

    const rewritten = inlineFigures(answer, [{ letter: "a", figure: 1 }, { letter: "b", figure: 3 }, { letter: "c", figure: 2 }]);
    const after = decideSubquestions({ type: "DISCURSIVE", statementLatex: "Esboce:\n\na) um\n\nb) dois\n\nc) três", answerLatex: rewritten ?? "", solutionLatex: "", options: [] });
    expect(after.kind).toBe("split");
    if (after.kind !== "split") return;
    expect(after.parts.map((part) => figureFileOf(part.answerLatex ?? ""))).toEqual(["figura-p99-aaaaaaaa.pdf", "figura-p99-cccccccc.pdf", "figura-p99-bbbbbbbb.pdf"]);
    expect(after.answerLatex).toBe("");
  });

  it("recusa o emparelhamento que não fecha", () => {
    expect(inlineFigures(colunas, [{ letter: "a", figure: 1 }])).toBeNull();
    expect(inlineFigures("sem figura a) b)", [])).toBeNull();
  });
});
