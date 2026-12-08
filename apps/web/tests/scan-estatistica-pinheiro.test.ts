import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { itemMath, lineMathReasons } from "@modules/scan/domain/profiles/estat-layout";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * *Probabilidade e Estatística* (Pinheiro e outros): `book-pinheiro-estatistica-v1`.
 *
 * As páginas da fixture são recortes **reais** do PDF, lidos pelo leitor do pdf.js (`fixtures/scan/estat-pinheiro.json`):
 * `abertura` (pp. 16–17: abertura do capítulo 1 e a seção 1.1), `exemplos` (pp. 25–26), `resolvidos` (pp. 42–43: R1.1 a R1.3)
 * e `propostos` (pp. 54–55: P1.1 a P1.4).
 */

const profile = captureProfile("book-pinheiro-estatistica-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/estat-pinheiro.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (name: string): PageModel[] => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw));
/** As páginas de cada recorte, depois da abertura do capítulo 1 (sem ela nada tem onde se encaixar). */
const itemsOf = (name: string) => buildProposal(name === "abertura" ? pagesOf(name) : [pagesOf("abertura")[0]!, ...pagesOf(name)], profile).items;

describe("a abertura e a teoria", () => {
  const items = itemsOf("abertura");

  it("o capítulo tem número, título inteiro e nenhum texto da lista de conceitos", () => {
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("CÁLCULO DE PROBABILIDADES");
    expect(items.filter((item) => item.kind === "CONTENT" && item.pageNumber === chapter.pageNumber)).toHaveLength(0);
  });

  it("a seção \"N.M –\" é uma seção e cada parágrafo recuado é um item de teoria", () => {
    const sections = items.filter((item) => item.kind === "SECTION");
    expect(sections.map((item) => item.number)).toEqual(["1.1", "1.2"]);
    expect(sections[0]!.title).toBe("Modelos determinísticos e modelos probabilísticos");
    const theory = items.filter((item) => item.kind === "CONTENT");
    expect(theory.length).toBeGreaterThanOrEqual(5);
    expect(theory[0]!.text).toMatch(/^Nos cursos de Física/);
  });
});

describe("os exemplos", () => {
  it("\"Exemplo N.M: Título\" é um exemplo com número, e a teoria volta depois do sinal de fim", () => {
    const items = itemsOf("exemplos");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.number)).toEqual(expect.arrayContaining(["1.8", "1.9"]));
    expect(examples.find((item) => item.number === "1.8")!.title).toBe("Compondo o pedido");
    expect(items.some((item) => item.kind === "CONTENT" && item.pageNumber === 26)).toBe(true);
  });
});

describe("os exercícios resolvidos e propostos", () => {
  it("R1.1 é uma questão de chave estável, com a linha \"SOLUÇÃO:\" sozinha para a aprovação cortar", () => {
    const items = itemsOf("resolvidos");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.title).toBe("EXERCÍCIOS RESOLVIDOS");
    const questions = items.filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["R1.1", "R1.2", "R1.3"]);
    expect(questions[0]!.key).toContain("QUESTION");
    expect(questions[0]!.parentKey).toBe(group.key);
    expect(questions[0]!.title).toBe("Manutenção preventiva de computadores");
    expect(questions[0]!.text.split("\n").some((line) => /^SOLUÇÃO:$/.test(line.trim()))).toBe(true);
    expect(questions[0]!.metadata["resolved"]).toBe(1);
  });

  it("P1.1 a P1.4 são propostos, sem resolução", () => {
    const questions = itemsOf("propostos").filter((item) => item.kind === "QUESTION");
    expect(questions.map((item) => item.number)).toEqual(["P1.1", "P1.2", "P1.3", "P1.4"]);
    expect(questions[0]!.metadata["resolved"]).toBeUndefined();
    expect(questions[0]!.text).toMatch(/a\) Sejam A e B/);
  });

  it("o exercício com símbolo trocado (∩ sai \"I\", índice colado) vai à visão com o prompt do livro; a prosa pura não", () => {
    const resolved = itemsOf("resolvidos").filter((item) => item.kind === "QUESTION");
    expect(resolved[0]!.needsMath).toBe(true);
    expect(resolved[0]!.latex).toBeNull();
    expect(resolved[0]!.metadata["visionPrompt"]).toBe("estat-pg-item");
    expect(visionPromptFor("estat-pg-item", "R1.1")).toMatch(/SOLUÇÃO/);
    const prose = itemsOf("abertura").find((item) => item.kind === "CONTENT" && /^Nos cursos de Física/.test(item.text));
    // "v = 2gh" e "cm/seg2" têm expoente e fórmula: este parágrafo também vai à visão; já a prosa sem conta fica na camada.
    expect(prose!.needsMath).toBe(true);
    const plain = itemsOf("abertura").find((item) => item.kind === "CONTENT" && !item.needsMath);
    expect(plain).toBeDefined();
    expect(plain!.latex).not.toBeNull();
  });
});

describe("o critério de visão", () => {
  const lines = pagesOf("resolvidos").flatMap((page) => page.lines);
  it("a linha de prosa não tem motivo; a de conta, tem", () => {
    const prose = lines.find((line) => /^Como os Di/.test(line.text))!;
    expect(lineMathReasons(prose, 11.5)).toEqual([]);
    const formula = lines.find((line) => /P algum defeito|P\(D1 D2/.test(line.text))!;
    expect(itemMath([formula], 11.5).needsMath).toBe(true);
  });

  it("o mesmo livro não liga a trava digital (a camada troca letras)", () => {
    const items = itemsOf("resolvidos").filter((item) => item.kind === "QUESTION");
    expect(items.every((item) => item.metadata["digitalGuard"] === undefined)).toBe(true);
  });
});
