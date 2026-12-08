import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { planAnswerApproval } from "@modules/scan/domain/answer-approval-plan";
import { buildLinesWith, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { readLarsonAnswers } from "@modules/scan/domain/profiles/larson-answers";
import { glueNumbers, plainWords, readLarsonPage } from "@modules/scan/domain/profiles/larson-layout";
import type { ResolvedBook } from "@modules/scan/domain/resolution-approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { buildProposal } from "@modules/scan/domain/structure";
import { isDigitalBook, withoutAxisLabels } from "@modules/scan/domain/digital-capture-guard";
import { guardDigital, modelLatex } from "@modules/scan/domain/approval-latex";
import { withoutModelChatter } from "@modules/scan/domain/recognition-drift";
import { instructionCovers } from "@modules/scan/domain/profiles/book-larson-calculo-v1";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * O *Cálculo* de Larson e Edwards (10ª ed., Tomos I e II) em PDF digital: `book-larson-calculo-v1` (capítulos,
 * seções, teoria e exercícios) e `book-larson-calculo-respuestas-v1` (as respostas dos ímpares do fim do tomo).
 *
 * As páginas da fixture são **reais** (`fixtures/scan/larson-calculo.json`):
 * - `tomo1_exercicios` — pp. 58 (abertura do capítulo 1), 96–97 (os exercícios 1.4, com o marcador "13." partido
 *   em trechos de um caractere) e 260, 280–281 (o capítulo 4; marcadores de 10 pt, e não de 9);
 * - `tomo2_par` — pp. 337–338 do Tomo II: o número impresso da página tem 4 algarismos ("1000");
 * - `tomo1_resp` — pp. 706–707: as respostas do capítulo P;
 * - `tomo2_resp` — p. 500: "Section 14.2" escrito em inglês no título do conjunto.
 */

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/larson-calculo.json"), "utf8")) as Record<string, RawPage[]>;
const book = captureProfile("book-larson-calculo-v1")!;
const answers = captureProfile("book-larson-calculo-respuestas-v1")!;
const pagesOf = (name: string, numbers: readonly number[], profile = book) =>
  fixture[name]!.filter((raw) => numbers.includes(raw.pageNumber)).map(buildLinesWith(profile.decodeSpanText));

describe("os perfis", () => {
  it("existem, com as espécies certas, e o do livro não aceita ANSWER", () => {
    expect(book.version).toBe(1);
    expect(book.kinds).toEqual(expect.arrayContaining(["CHAPTER", "SECTION", "EXERCISE_GROUP", "QUESTION"]));
    expect(book.canContain("EXERCISE_GROUP", "QUESTION")).toBe(true);
    expect(answers.kinds).toEqual(["ANSWER"]);
    expect(answers.canContain(null, "ANSWER")).toBe(true);
    expect(answers.canContain(null, "QUESTION")).toBe(false);
  });

  it("têm os prompts de visão, e o do livro entra na trava do livro digital", () => {
    expect(visionPromptFor("larson-item", "7")).toContain("item de número 7");
    expect(visionPromptFor("larson-respuesta", "7")).toContain("exercício de número 7");
    expect(visionPromptFor("larson-teoria", null)).toContain("parágrafo");
    expect(isDigitalBook({ visionPrompt: "larson-item" })).toBe(true);
  });
});

describe("a leitura da página", () => {
  it("cola o marcador que o PDF parte em um caractere por trecho, e o de dois algarismos", () => {
    const [page] = pagesOf("tomo1_exercicios", [96]);
    const glued = glueNumbers(page!.lines.flatMap((line) => line.spans)).filter((span) => /^\d{1,3}\.$/.test(span.text.trim()));
    expect(glued.map((span) => span.text.trim())).toEqual(expect.arrayContaining(["13.", "14.", "15.", "18."]));
  });

  it("lê o número impresso com 4 algarismos e a página par do Tomo II", () => {
    const [first, second] = pagesOf("tomo2_par", [337, 338]).map(readLarsonPage);
    expect(first!.printed).toBe("1000");
    expect(first!.even).toBe(true);
    expect(first!.setStart?.kind).toBe("exercises");
    expect(second!.printed).toBe("1001");
    expect(second!.even).toBe(false);
  });
});

describe("os exercícios", () => {
  it("numeram do 1 em diante sem saltos, dentro do conjunto da seção (1.4)", () => {
    const proposal = buildProposal(pagesOf("tomo1_exercicios", [58, 96, 97]), book);
    const group = proposal.items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.originalLabel).toBe("1.4");
    const numbers = proposal.items.filter((item) => item.kind === "QUESTION").map((item) => Number(item.number));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, index) => index + 1));
    expect(numbers.length).toBeGreaterThan(80);
    expect(proposal.items.find((item) => item.key === "QUESTION:1.4:13")?.parentKey).toBe(group.key);
  });

  it("aceitam o marcador de 10 pt (capítulo 4) e levam o prompt de visão com a trava do livro digital", () => {
    const proposal = buildProposal(pagesOf("tomo1_exercicios", [260, 280, 281]), book);
    const questions = proposal.items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => Number(item.number))).toEqual(Array.from({ length: questions.length }, (_, index) => index + 1));
    expect(questions.length).toBeGreaterThan(60);
    const sample = questions.find((item) => item.needsMath)!;
    expect(sample.key).toMatch(/^QUESTION:4\.2:\d+$/);
    expect(sample.metadata["visionPrompt"]).toBe("larson-item");
    expect(sample.metadata["digitalGuard"]).toBe(1);
    expect(sample.metadata["answerless"]).toBe(1);
  });
});

describe("as respostas dos ímpares", () => {
  it("chaveiam por conjunto + número, com o rótulo do conjunto inteiro (P.3), em ordem crescente", () => {
    const cells = readLarsonAnswers(pagesOf("tomo1_resp", [706, 707], answers));
    expect(cells.length).toBeGreaterThan(40);
    expect(new Set(cells.map((cell) => cell.group))).toEqual(new Set(["P.3", "P.4", "P.R"]));
    const first = cells.find((cell) => cell.group === "P.3" && cell.number === 1)!;
    expect(first.plain).toContain("(a)");
    const numbers = cells.filter((cell) => cell.group === "P.3").map((cell) => cell.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  });

  it("entende o título 'Section 14.2' escrito em inglês", () => {
    const cells = readLarsonAnswers(pagesOf("tomo2_resp", [500], answers));
    expect(cells.some((cell) => cell.group === "14.2" && cell.number === 1)).toBe(true);
    expect(cells.find((cell) => cell.group === "14.2" && cell.number === 1)?.plain).toContain("24");
  });

  it("emitem ANSWER com answerGroup e não confundem 1.1 com 1.4 na aprovação", () => {
    const items = buildProposal(pagesOf("tomo2_resp", [500], answers), answers).items;
    const one = items.find((item) => item.key === "ANSWER:14.2:1")!;
    expect(one.kind).toBe("ANSWER");
    expect(one.metadata["answerGroup"]).toBe("14.2");
    expect(one.metadata["visionPrompt"]).toBe("larson-respuesta");

    const scanItem = (answerGroup: string, number: string, text: string): ScanItem =>
      ({
        ...one,
        id: `a-${answerGroup}-${number}`,
        runId: "r",
        sortOrder: 0,
        documentNodeId: null,
        reviewState: "APPROVED",
        reviewedText: null,
        reviewedLatex: null,
        mathResult: null,
        needsMath: false,
        latex: null,
        text,
        number,
        key: `ANSWER:${answerGroup}:${number}`,
        metadata: { answerGroup },
      }) as unknown as ScanItem;
    const question = (group: string) => ({ nodeId: `n-${group}`, questionId: `q-${group}`, label: "1.", group, children: [], answerLatex: "" });
    const book: ResolvedBook = { title: "Cálculo", questions: [question("1.1"), question("1.4")] } as unknown as ResolvedBook;
    const plan = planAnswerApproval({ items: [scanItem("1.4", "1", "1. 24")], includeSuggested: false, book });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.map((step) => step.nodeId)).toEqual(["n-1.4"]);
  });
});

describe("a palavra em itálico", () => {
  it("sai do modo matemático, e a conta e as funções ficam", () => {
    expect(plainWords("simétrica respecto al $eje$ y con el $fin$, $f(x)$ y $x$")).toBe("simétrica respecto al eje y con el fin, $f(x)$ y $x$");
    expect(plainWords("$sen$ y $lím$ y $uso.$")).toBe("$sen$ y $lím$ y uso.");
  });
});

describe("o que a revisão do Haiku achou no Larson (2026-12-08)", () => {
  it("a caixa '¿CÓMO LO VE?' com o número da lupa na frente vira o item que falta, e não cola no vizinho", () => {
    const items = buildProposal([...pagesOf("tomo1_exercicios", [58]), ...pagesOf("tomo1_cajas", [131, 132])], book).items;
    const sixtyNine = items.find((item) => item.key === "QUESTION:2.2:69");
    expect(sixtyNine?.text).not.toMatch(/MO LO VE|79\.79/);
    const next = items.find((item) => item.key === "QUESTION:2.2:70");
    expect(next?.text).toMatch(/Utilice la gráfica para responder/);
    expect(next?.metadata["instruction"] ?? "").toBe("");
  });

  it("a instrução de outro grupo não vai para o item que tem título próprio", () => {
    expect(instructionCovers("Encontrar un valorEn los ejercicios 63 a 68, encuentre unak tal que", 69)).toBe(false);
    expect(instructionCovers("En los ejercicios 63 a 68, encuentre k", 65)).toBe(true);
    expect(instructionCovers("En los ejercicios 1 y 2, calcule la pendiente", 2)).toBe(true);
    expect(instructionCovers("En los ejercicios 1 y 2, calcule la pendiente", 3)).toBe(false);
    expect(instructionCovers("Simplifique cada expresión.", 5)).toBe(true);
    const items = buildProposal([...pagesOf("tomo1_exercicios", [58]), ...pagesOf("tomo1_cajas", [131, 132])], book).items;
    expect(String(items.find((item) => item.key === "QUESTION:2.2:69")?.metadata["instruction"] ?? "")).not.toContain("63 a 68");
  });

  it("as colunas não se misturam na instrução (página 369)", () => {
    const items = buildProposal([...pagesOf("tomo1_exercicios", [58]), ...pagesOf("tomo1_cajas", [369])], book).items.filter((item) => item.kind === "QUESTION");
    expect(items.length).toBeGreaterThan(20);
    for (const item of items) expect(String(item.metadata["instruction"] ?? "")).not.toMatch(/En los[A-ZÁÉÍÓÚ]/);
  });

  it("tira a conversa do modelo depois da leitura, e deixa a leitura que é só conversa", () => {
    const read = "72. $y = \\frac{1}{x}$\n\nA imagem fornecida não contém o item de número 72. Por favor, envie a imagem correta.";
    expect(withoutModelChatter(read)).toBe("72. $y = \\frac{1}{x}$");
    expect(withoutModelChatter("44. $x$\n\nSinto muito, mas a imagem fornecida não contém o item.")).toBe("44. $x$");
    const only = "Como a imagem fornecida não contém o item de número 66, não é possível transcrever.";
    expect(withoutModelChatter(only)).toBe(only);
  });

  it("tira os rótulos dos eixos que a camada deixa no fim do enunciado", () => {
    expect(withoutAxisLabels("para determinar el intervalo. y x 2 4 6 8 10 2")).toBe("para determinar el intervalo.");
    expect(withoutAxisLabels("Obtener pendiente y x y 1 2")).toBe("Obtener pendiente");
    expect(withoutAxisLabels("Calcule el límite de f en x 2")).toBe("Calcule el límite de f en x 2");
  });

  it("a resposta com função e símbolo sem cifrão ganha a matemática", () => {
    expect(modelLatex("\\ln|\\sec x + \\tan x| - \\operatorname{sen} x")).toMatch(/^\\\[.*\\\]$/);
    expect(modelLatex("\\mathbf{v} = \\langle 1, 2 \\rangle")).toMatch(/^\\\[/);
    expect(modelLatex("\\arcsen x + \\bar{x}")).toMatch(/^\\\[/);
    expect(modelLatex("Demostraciones")).toBe("Demostraciones");
  });

  it("o colchete duplo da parte inteira sai sem o stmaryrd", () => {
    expect(modelLatex("$\\llbracket x \\rrbracket$")).toBe("$[\\![ x ]\\!]$");
  });

  it("o primo e a derivada parcial da camada viram símbolo, e não a caixa de símbolo perdido", () => {
    expect(escapeLatexText("f′(c) = 0 y ∂f/∂x")).toBe("f$'$(c) = 0 y $\\partial$f/$\\partial$x");
  });

  it("a trava guarda a leitura certa quando só a conversa a derrubava, e o enunciado não leva os eixos", () => {
    const base = { kind: "QUESTION", number: "72", metadata: { digitalGuard: 1 }, reviewedText: null, reviewedLatex: null, latex: null } as unknown as ScanItem;
    const kept = guardDigital({
      ...base,
      text: "72. 2 y cos x, , 2 (1)/(x) 2 2",
      mathResult: { latex: "72. $y = \\frac{1}{x} + \\sqrt{\\cos x}$\n\nA imagem fornecida não contém o item de número 72. Ela mostra apenas partes dos itens 73 e 74." },
    } as unknown as ScanItem);
    expect(kept.item.mathResult).not.toBeNull();
    const fallback = guardDigital({ ...base, text: "1. Obtener pendiente. y x y 1 2", mathResult: null } as unknown as ScanItem);
    expect(fallback.item.text).toBe("1. Obtener pendiente.");
  });
});
