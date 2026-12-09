import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf, splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { answerPagesOfVolume, converterRespostas } from "@modules/scan/domain/profiles/book-halliday-fundamentos-respostas-v1";
import { lettersOf } from "@modules/scan/domain/profiles/book-halliday-fundamentos-v1";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * *Fundamentos de Física* (Halliday e Resnick, 9ª ed. brasileira): os volumes são PDFs escaneados com camada de OCR, que sai com
 * ruído (número do problema partido, "1O" no lugar de "10", título lido como "111111"). As páginas dos fixtures são as da camada.
 *
 * A chave é capítulo + número do livro (`QUESTION:2:12`; as perguntas `2.P`, os testes `2.T`), e é ela que liga a resolução e a
 * resposta do fim do volume à questão: se ela mudar, a aprovação grava na questão errada.
 */

const pagesOf = (name: string) => (JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${name}.json`), "utf8")) as { pages: RawPage[] }).pages.map((raw) => buildLines(raw));
const itemsOf = (profileId: string, name: string) => buildProposal(pagesOf(name), captureProfile(profileId)!).items;

describe("Fundamentos de Física, vol. 1: capítulo, seção, exemplo, testes, perguntas e problemas", () => {
  const items = itemsOf("book-halliday-fundamentos-v1", "halliday-vol1");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo e as seções abrem a árvore, com o número do livro inteiro", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("Movimento Retilíneo");
    expect(byKey.get("SECTION:2-2")?.parentKey).toBe("CHAPTER:2");
    expect(byKey.get("SECTION:2-4")?.kind).toBe("SECTION");
  });

  it("o exemplo e o teste têm chave por capítulo", () => {
    expect(byKey.get("EXAMPLE:2:1")?.kind).toBe("EXAMPLE");
    expect(byKey.get("GROUP:2.T")?.kind).toBe("EXERCISE_GROUP");
    expect(byKey.get("QUESTION:2.T:1")?.parentKey).toBe("GROUP:2.T");
  });

  it("as perguntas e os problemas recomeçam em 1 e não colidem: 2.P:n e 2:n", () => {
    expect(byKey.get("GROUP:2.P")?.parentKey).toBe("CHAPTER:2");
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(byKey.get(`QUESTION:2.P:${n}`)?.parentKey, `pergunta ${n}`).toBe("GROUP:2.P");
    expect(byKey.get("GROUP:2")?.kind).toBe("EXERCISE_GROUP");
    for (const n of [1, 2, 3, 7, 8, 9, 14, 17]) expect(byKey.get(`QUESTION:2:${n}`)?.parentKey, `problema ${n}`).toBe("GROUP:2");
  });

  it('o número que o OCR partiu ou leu com letra ("1 O", "1 1", "1 8") volta a ser o do livro', () => {
    for (const n of [10, 11, 12, 13, 18]) expect(byKey.has(`QUESTION:2:${n}`), `problema ${n}`).toBe(true);
    const numbers = items.filter((item) => item.key.startsWith("QUESTION:2:")).map((item) => Number(item.number));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("o rótulo de cada lista é o código que as respostas do fim usam", () => {
    expect(byKey.get("GROUP:2")?.originalLabel).toBe("2");
    expect(byKey.get("GROUP:2.P")?.originalLabel).toBe("2.P");
    expect(byKey.get("GROUP:2.T")?.originalLabel).toBe("2.T");
    for (const label of ["2", "2.P", "2.T"]) expect(groupKeyOf(label)).toBe(label);
  });

  it("exercícios e exemplos vão sempre à visão, e a teoria só quando tem sinal de fórmula, cada um com o seu prompt", () => {
    for (const item of items.filter((entry) => ["EXERCISE", "EXAMPLE"].includes(entry.kind))) {
      expect(item.needsMath, item.key).toBe(true);
      expect(item.latex, item.key).toBeNull();
      expect(item.metadata["visionPrompt"], item.key).toBe(item.kind === "EXERCISE" ? "halliday-pt-item" : "halliday-pt-exemplo");
      expect(visionPromptFor(item.metadata["visionPrompt"], item.number), item.key).toBeTruthy();
    }
    const theory = items.filter((entry) => entry.kind === "CONTENT");
    expect(theory.some((item) => item.needsMath)).toBe(true);
    for (const item of theory.filter((entry) => entry.needsMath)) expect(item.metadata["visionPrompt"], item.key).toBe("halliday-pt-teoria");
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Fundamentos de Física, vol. 3: camada ruim", () => {
  const items = itemsOf("book-halliday-fundamentos-v1", "halliday-vol3");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o título do capítulo e as seções saem da camada, e o capítulo é o 21 (a numeração continua do vol. 2)", () => {
    expect(byKey.get("CHAPTER:21")?.kind).toBe("CHAPTER");
    expect(byKey.get("SECTION:21-2")?.parentKey).toBe("CHAPTER:21");
  });

  it('as perguntas que dividem a página com o título dos problemas ("111111 1111111") continuam perguntas', () => {
    for (const n of [8, 9, 10]) expect(byKey.get(`QUESTION:21.P:${n}`)?.parentKey, `pergunta ${n}`).toBe("GROUP:21.P");
    expect(byKey.get("QUESTION:21.P:10")?.number).toBe("10");
  });

  it("o problema cujo número a camada trocou por rabisco ocupa o lugar dele na sequência", () => {
    for (const n of [1, 3, 4, 5, 6, 7, 8]) expect(byKey.get(`QUESTION:21:${n}`)?.parentKey, `problema ${n}`).toBe("GROUP:21");
    expect(byKey.get("QUESTION:21:7")?.text).toMatch(/^••7 /);
    // A nota "Informações adicionais disponíveis em…" também começa com rabisco, e não é problema.
    expect([...byKey.values()].some((item) => /Informações adicionais/.test(item.text) && item.kind === "EXERCISE")).toBe(false);
  });
});

describe("Fundamentos de Física: as respostas do fim do volume", () => {
  const pages = pagesOf("halliday-vol1-respostas");
  const items = itemsOf("book-halliday-fundamentos-respostas-v1", "halliday-vol1-respostas");

  it("acha as páginas das respostas pelo título e para antes do índice", () => {
    expect([...answerPagesOfVolume(pages)].sort((a, b) => a - b)).toEqual([349, 350, 351, 352]);
  });

  it("cada página vira recortes de coluna (de cima para baixo, esquerda e depois direita), lidos pela visão com o prompt das respostas", () => {
    const keys = items.map((item) => item.key);
    expect(keys.length).toBeGreaterThan(20);
    expect(keys[0]).toBe("ANSWERS:349:1.1");
    expect(keys.filter((key) => key.startsWith("ANSWERS:349:1.")).length).toBeGreaterThan(1);
    expect(keys.some((key) => key.startsWith("ANSWERS:353"))).toBe(false);
    // Na página, a coluna 1 vem inteira antes da 2.
    const page349 = keys.filter((key) => key.startsWith("ANSWERS:349:"));
    expect(page349.findIndex((key) => key.startsWith("ANSWERS:349:2."))).toBeGreaterThan(page349.map((key) => key.startsWith("ANSWERS:349:1.")).lastIndexOf(true));
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.metadata["answerBlock"]).toBe(1);
      expect(item.metadata["visionPrompt"]).toBe("halliday-pt-resposta");
    }
    expect(visionPromptFor("halliday-pt-resposta", null)).toMatch(/Lista T/);
  });

  it("Capítulo N e Lista T|P|PR viram o código da lista, e o capítulo passa de um recorte ao seguinte", () => {
    const first = converterRespostas("Capítulo 5\nLista T\n1. $b$\nLista P\n1. (a) 2\nLista PR\n1. $2{,}9\\,\\mathrm{m/s^2}$", null);
    expect(first.text).toBe("1. $b$\n".replace(/^/, "Exercícios 5.T\n") + "Exercícios 5.P\n1. (a) 2\nExercícios 5\n1. $2{,}9\\,\\mathrm{m/s^2}$");
    expect(first.chapter).toBe("5");
    // O recorte seguinte abre no meio do capítulo 5 e muda para o 6 no fim.
    const next = converterRespostas("21. $3\\,\\mathrm{N}$\nCapítulo 6\nLista T 1. c", first.chapter);
    expect(next.text).toBe("21. $3\\,\\mathrm{N}$\nExercícios 6.T\n1. c");
    expect(next.chapter).toBe("6");
    // Repetir não muda nada.
    expect(converterRespostas(next.text, "6").text).toBe(next.text);
  });

  it("a leitura da visão se reparte pela lista (testes, perguntas, problemas) e pelo número, e a lista continua na página seguinte", () => {
    const first = splitAnswerBlock(
      ["Exercícios 5.T", "1. $e$, $d$ e $e$", "2. (a) $e$ e (b) $2\\ \\mathrm{N}$, para a esquerda", "Exercícios 5.P", "1. (a) 2, 3, 4", "3. aumentar", "Exercícios 5", "1. $2{,}9\\ \\mathrm{m/s^2}$", "3. (a) $1{,}88\\ \\mathrm{N}$;", "(b) $0{,}684\\ \\mathrm{N}$"].join("\n"),
      null,
    );
    expect(first.answers.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["5.T:1", "5.T:2", "5.P:1", "5.P:3", "5:1", "5:3"]);
    expect(first.answers.at(-1)?.text).toContain("0{,}684");
    const next = splitAnswerBlock("5. $1{,}2\\ \\mathrm{m}$\n7. $3\\ \\mathrm{s}$", first.section);
    expect(next.answers.map((answer) => `${answer.group}:${answer.number}`)).toEqual(["5:5", "5:7"]);
  });
});

describe("o texto sem acento nem espaço do título", () => {
  it("o OCR espaça as letras e perde o til", () => {
    expect(lettersOf("M O V I M E N TO R ET I L I N E O")).toBe("MOVIMENTORETILINEO");
    expect(lettersOf("O QUE É FÍSICA?")).toBe("OQUEEFISICA");
  });
});
