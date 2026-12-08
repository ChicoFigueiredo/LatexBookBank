import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { restampKeys } from "@modules/scan/domain/profiles/estatistica-keys";
import { collapseStretch, polishLatex } from "@modules/scan/domain/profiles/estatistica-kit";
import { decodeMorettinText } from "@modules/scan/domain/profiles/estatistica-symbols";
import { buildProposal } from "@modules/scan/domain/structure";

/**
 * A *Estatística Básica* de Morettin e Bussab: `book-morettin-estatistica-v1` e `book-morettin-estatistica-respostas-v1`.
 *
 * As páginas da fixture são recortes **reais** do PDF digital (`fixtures/scan/estatistica-morettin.json`), lidos pelo
 * mesmo leitor do pdf.js: `problemas` (a abertura do capítulo 1 e as pp. 38–40, com o bloco "Problemas"), `secao`
 * (a abertura e a p. 30, com a tabela de classes "a ⊢ b") e `respostas` (pp. 539 e 541–543, em duas colunas).
 */

const book = captureProfile("book-morettin-estatistica-v1")!;
const answers = captureProfile("book-morettin-estatistica-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estatistica-morettin.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string, profile = book): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
const itemsOf = (name: string, profile = book) => buildProposal(pagesOf(name, profile), profile).items;

describe("os perfis do Morettin e Bussab", () => {
  it("estão registrados, com a chave de um livro e a das respostas", () => {
    expect(book.documentKind).toBe("BOOK");
    expect(answers.kinds).toEqual(["ANSWER"]);
  });
});

describe("os problemas", () => {
  const items = itemsOf("problemas");
  const questions = items.filter((item) => item.kind === "QUESTION");

  it("o bloco de problemas vira um grupo, e cada problema numerado vira questão com chave capítulo.seção + número", () => {
    expect(items.some((item) => item.kind === "EXERCISE_GROUP")).toBe(true);
    expect(questions.map((item) => item.number)).toEqual(["4", "5", "6", "7", "8"]);
    for (const question of questions) expect(question.key).toMatch(/^QUESTION:\d+\.\d+:\d+$/);
  });

  it("as partes (a) e (b) são subquestões com a chave da questão mais a letra", () => {
    const parts = items.filter((item) => item.kind === "ITEM");
    expect(parts.map((item) => item.key.replace(/^QUESTION:\d+\.\d+:/, ""))).toEqual(["4.a", "4.b", "5.a", "5.b", "6.a", "6.b"]);
    for (const part of parts) expect(part.parentKey).toMatch(/^QUESTION:/);
  });

  it("o rótulo fica fora da conta e a prosa não vira matemática", () => {
    const four = questions.find((item) => item.number === "4")!;
    expect(four.latex).toMatch(/^4\. Contou-se o número de erros/);
    expect(four.latex).not.toMatch(/\$-\$/);
    expect(four.needsMath).toBe(false);
  });

  it("a vírgula decimal do português é protegida no modo matemático", () => {
    const six = questions.find((item) => item.number === "6")!;
    expect(six.latex).toContain("3{,}67");
    expect(six.latex).not.toMatch(/\d,\d/);
  });

  it("as chaves são únicas", () => {
    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("o rótulo do grupo é 'Problemas <capítulo>': é por ele que a resposta do fim do livro acha o problema", () => {
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(groupKeyOf(group.metadata["groupLabel"] as string | undefined ?? group.originalLabel)).toBe("1");
  });
});

describe("os números dos problemas que o livro imprime errado ou fora do lugar", () => {
  it("o 17, 18, 19 e 10 do Capítulo 3 voltam a 7, 8, 9 e 10, na chave, no número e no começo do texto", () => {
    const questions = itemsOf("numeros").filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    const seventh = questions.find((item) => item.number === "7")!;
    expect(seventh.key).toMatch(/:7$/);
    expect(seventh.text).toMatch(/^7\./);
  });

  it("o primeiro problema, com recuo menor que o dos outros, ainda é a questão 1", () => {
    const questions = itemsOf("primeiro").filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["1", "2", "3"]);
  });

  it("o grupo \"N.M Problemas e Complementos\" também leva o rótulo \"Problemas <capítulo>\" e não o código da seção", () => {
    const groups = itemsOf("exemplo").filter((item) => item.kind === "EXERCISE_GROUP");
    expect(groups.map((item) => item.originalLabel)).toEqual(["Problemas 1"]);
    expect(groups[0]!.number).toBeNull();
    expect(groups[0]!.key).toBe("GROUP:2.6");
    expect(groupKeyOf(groups[0]!.originalLabel)).toBe("1");
  });

  it("um \"Exemplo\" dentro de um problema é texto dele e não fecha o bloco: os problemas seguintes continuam questões", () => {
    const questions = itemsOf("exemplo").filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19"]);
  });
});

describe("a seção e a tabela", () => {
  const items = itemsOf("secao");

  it("a tabela de classes sai como tabular pela camada de texto, sem visão, com um só ⊢ por intervalo", () => {
    const table = items.find((item) => item.kind === "FIGURE" && (item.latex ?? "").includes("tabular"))!;
    expect(table).toBeDefined();
    expect(table.needsMath).toBe(false);
    expect(table.latex).toMatch(/\\vdash/);
    expect(table.latex).not.toMatch(/vdash\$ \$\\vdash/);
    expect(table.metadata["tableFromLayer"]).toBe(1);
  });

  it("o traço comprido do intervalo de classe vira um ⊢", () => {
    expect(collapseStretch("4,00 —⊢⊢⊢⊢⊢ 8,00")).toBe("4,00 ⊢ 8,00");
    expect(collapseStretch("a ⊢ b")).toBe("a ⊢ b");
    expect(collapseStretch("sem intervalo")).toBe("sem intervalo");
  });
});

describe("as respostas", () => {
  const items = itemsOf("respostas", answers);

  it("cada resposta é um ANSWER do capítulo, com a chave ANSWER:<capítulo>:<número>", () => {
    expect(items.length).toBeGreaterThan(40);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.key).toMatch(/^ANSWER:\d+:\d+$/);
      expect(item.metadata["answersTo"]).toBe("QUESTION");
    }
    expect(items.some((item) => item.key === "ANSWER:3:1")).toBe(true);
    expect(items.some((item) => item.key === "ANSWER:4:21")).toBe(true);
  });

  it("o grupo da resposta casa com o rótulo 'Problemas N' do problema (groupKeyOf)", () => {
    for (const item of items) expect(groupKeyOf(String(item.metadata["answerGroup"]))).toBe(groupKeyOf(`Problemas ${String(item.metadata["answerGroup"])}`));
  });

  it("duas colunas e o título 'Capítulo N' no meio da página não misturam os capítulos", () => {
    const four = items.filter((item) => item.metadata["answerGroup"] === "4").map((item) => Number(item.number));
    const five = items.filter((item) => item.metadata["answerGroup"] === "5").map((item) => Number(item.number));
    expect(four).toEqual([...four].sort((a, b) => a - b));
    expect(five.slice(0, 3)).toEqual([1, 2, 4]);
  });

  it("o negrito falso (o número desenhado várias vezes) não duplica a resposta", () => {
    const first = items.find((item) => item.key === "ANSWER:3:1")!;
    expect(first.text.match(/1\./g)?.length ?? 0).toBe(1);
    expect(first.latex).toContain("0{,}66");
  });

  it("a resposta que é só texto e número fica na camada, e a que tem o traço sobre a letra vai à visão", () => {
    expect(items.find((item) => item.key === "ANSWER:4:21")!.needsMath).toBe(false);
    expect(items.find((item) => item.key === "ANSWER:3:2")!.needsMath).toBe(true);
  });
});

describe("os glifos da fonte de símbolos", () => {
  it("traduz o que foi conferido na página e deixa o resto ilegível", () => {
    expect(decodeMorettinText("MathematicalPi-Six", "\u{F2D6B}")).toBe("⊢");
    expect(decodeMorettinText("MathematicalPi-One", "\u{F2B50}")).toBe("≤");
    expect(decodeMorettinText("MathematicalPi-One", "\u{F2B0D}")).toBe("<");
    expect(decodeMorettinText("MathematicalPi-One", "\u{F2B53}")).toBe("≥");
    expect(decodeMorettinText("MathematicalPi-Three", "\u{F51B1}")).toBe("");
    expect(decodeMorettinText("Times-Roman", "abc")).toBeNull();
  });
});

describe("o acabamento da conta", () => {
  it("a vírgula decimal vira {,} e o rótulo (a) sai do modo matemático", () => {
    expect(polishLatex("$0,66$")).toBe("$0{,}66$");
    expect(polishLatex("$(a) 0,66$ $(b) 0,5$")).toBe("(a) $0{,}66$ (b) $0{,}5$");
    expect(polishLatex("$x_1, x_2$")).toBe("$x_1, x_2$");
  });
});

describe("as chaves estáveis", () => {
  const draft = (key: string, kind: DraftItem["kind"], parentKey: string | null, number: string | null): DraftItem =>
    ({ key, parentKey, kind, number, originalLabel: number, title: null, pageNumber: 1, printedPage: null, regions: [], text: "", latex: null, needsMath: false, confidence: 0, confidenceParts: {}, evidence: [], metadata: {}, lines: [] }) as unknown as DraftItem;

  it("repetida ganha sufixo #n e o filho segue o pai", () => {
    const out = restampKeys(
      [draft("a", "QUESTION", null, "1"), draft("b", "ITEM", "a", "a"), draft("c", "QUESTION", null, "1"), draft("d", "ITEM", "c", "a")],
      (item, at) => (item.kind === "QUESTION" ? `Q:${item.number}` : `${at.parentKey}.${item.number}`),
    );
    expect(out.map((item) => item.key)).toEqual(["Q:1", "Q:1.a", "Q:1#2", "Q:1#2.a"]);
    expect(out[1]!.parentKey).toBe("Q:1");
    expect(out[3]!.parentKey).toBe("Q:1#2");
  });
});
