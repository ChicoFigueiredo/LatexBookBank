import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { groupKeyOf } from "@modules/scan/domain/answer-approval-plan";
import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { buildItems as buildAnswers } from "@modules/scan/domain/profiles/book-ramalho-fisica-respostas-v1";
import { restampRamalho } from "@modules/scan/domain/profiles/book-ramalho-fisica-v1";
import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os Fundamentos da Física (Ramalho, Nicolau e Toledo, vol. 1): o corpo (`book-ramalho-fisica-v1`) e as respostas do fim
 * (`book-ramalho-fisica-respostas-v1`, ADR 0017).
 *
 * As páginas da fixture são **reais** (pp. 15, 16, 18, 22, 23, 24, 45, 85, 115 e 510 do PDF), lidas pelo leitor do pdf.js
 * (`fixtures/scan/ramalho-fisica.json`).
 */

const profile = captureProfile("book-ramalho-fisica-v1")!;
const answersProfile = captureProfile("book-ramalho-fisica-respostas-v1")!;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/scan/ramalho-fisica.json"), "utf8")) as Record<string, RawPage[]>;
const pagesOf = (decode: typeof profile.decodeSpanText, ...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(decode)(raw)));
const bodyItems = (...names: string[]) => buildProposal(pagesOf(profile.decodeSpanText, ...names), profile).items;

describe("Ramalho — estrutura do corpo", () => {
  it("o capítulo vem da abertura em spread, com número e título", () => {
    const chapter = bodyItems("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Introdução à Física");
  });

  it("a abertura com a etiqueta, o número e o título fundidos numa linha (cap. 6) também abre o capítulo", () => {
    const chapter = bodyItems("abertura6").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("6");
    expect(chapter.title).toBe("Gráficos do MU e do MUV");
  });

  it("a seção tem o número da etiqueta da lateral, e a seção curta de uma linha também", () => {
    const sections = bodyItems("abertura", "secaoCurta").filter((item) => item.kind === "SECTION");
    expect(sections.map((item) => item.number)).toEqual(["1.1", "1.2"]);
    expect(sections[1]!.title).toBe("Física e Matemática");
  });

  it("o exercício resolvido é um exemplo R.n, e a lista tem a chave <capítulo>.R", () => {
    const items = bodyItems("abertura", "secaoCurta", "resolvidos");
    const group = items.find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(group.key).toBe("GROUP:1.R");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.number)).toEqual(["R.1", "R.2", "R.3", "R.4"]);
    expect(examples[0]!.key).toBe("EXAMPLE:1:R.1");
    expect(examples[0]!.text).not.toMatch(/^R\.\s?1/);
  });

  it("o marcador em minúscula (\"r. 11\") também é exemplo", () => {
    const examples = bodyItems("abertura", "secaoCurta", "minuscula").filter((item) => item.kind === "EXAMPLE");
    expect(examples.map((item) => item.number)).toEqual(["R.11", "R.12", "R.13"]);
  });

  it("os exercícios propostos P.n e os testes T.n têm a chave do grupo, e o teste é de múltipla escolha", () => {
    const items = bodyItems("abertura", "secaoCurta", "propostos", "testes");
    const questions = items.filter((item) => item.kind === "QUESTION");
    const p = questions.filter((item) => item.number?.startsWith("P."));
    const t = questions.filter((item) => item.number?.startsWith("T."));
    expect(p.map((item) => item.number)).toEqual(["P.1", "P.2", "P.3", "P.4", "P.5", "P.6", "P.7", "P.8", "P.9", "P.10"]);
    expect(p[0]!.key).toBe("QUESTION:1.P:1");
    expect(t[0]!.key).toBe("QUESTION:1.T:1");
    expect(t.every((item) => item.metadata["questionType"] === "MULTIPLE_CHOICE")).toBe(true);
    expect(p[0]!.parentKey).toBe("GROUP:1.P");
    expect(items.find((item) => item.key === "GROUP:1.T")!.number).toBe("1.T");
  });

  it("os números do rodapé corrente não entram no texto", () => {
    const items = bodyItems("abertura", "secaoCurta", "propostos", "testes");
    expect(items.filter((item) => item.kind !== "FIGURE").some((item) => /Unidade A|Capítulo 1\b/.test(item.text))).toBe(false);
  });

  it("o item com conta vai à visão com o prompt do livro, e o rótulo do livro não entra no pedido de transcrição", () => {
    const items = bodyItems("abertura", "secaoCurta", "propostos");
    const one = items.find((item) => item.key === "QUESTION:1.P:1")!;
    expect(one.needsMath).toBe(true);
    const prompt = visionPromptFor(one.metadata["visionPrompt"] as string, one.number)!;
    expect(prompt).toMatch(/recorte de UM exercício/);
    expect(prompt).toMatch(/\\mathrm\{m\/s\}/);
    expect(prompt).toMatch(/NÃO o transcreva/);
  });

  it("as leituras do Portal (\"teste sua leitura\") formam o grupo L.L do volume, fora do capítulo", () => {
    const items = bodyItems("abertura", "leitura");
    const reading = items.filter((item) => item.kind === "QUESTION");
    expect(reading.map((item) => item.key)).toEqual(["QUESTION:L.L:1", "QUESTION:L.L:2"]);
    expect(reading.every((item) => item.metadata["questionType"] === "MULTIPLE_CHOICE")).toBe(true);
  });
});

describe("Ramalho — respostas do fim", () => {
  const items = buildAnswers(pagesOf(answersProfile.decodeSpanText, "respostas"));

  it("cada P., T. e L. é uma resposta com a chave do grupo e o número da série", () => {
    expect(items.every((item) => item.kind === "ANSWER")).toBe(true);
    const keys = items.map((item) => item.key);
    expect(keys.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `ANSWER:1.P:${i + 1}`));
    expect(keys).toContain("ANSWER:1.T:16");
    const six = items.find((item) => item.key === "ANSWER:1.P:6")!;
    expect(six.metadata["answerGroup"]).toBe("1.P");
    expect(six.text).toMatch(/algarismo duvidoso: 1/);
  });

  it("as continuações da resposta ficam na própria entrada, e o título do capítulo seguinte a fecha", () => {
    const seven = items.find((item) => item.key === "ANSWER:1.P:7")!;
    expect(seven.text).toMatch(/^a\).*b\).*c\).*d\)/);
    const eleven = items.find((item) => item.key === "ANSWER:2.P:11")!;
    expect(eleven.text).toMatch(/^Repouso: em relação ao ônibus; movimento: em relação à estrada\.$/);
  });

  it("a resposta P. vai à visão com o prompt de resposta, e a letra do teste sai da camada", () => {
    const answer = items.find((item) => item.key === "ANSWER:1.P:3")!;
    expect(answer.needsMath).toBe(true);
    expect(visionPromptFor(answer.metadata["visionPrompt"] as string, answer.number)).toMatch(/recorte de UMA resposta/);
    const test = items.find((item) => item.key === "ANSWER:1.T:9")!;
    expect(test.needsMath).toBe(false);
    expect(test.text).toBe("c");
  });

  it("o grupo da resposta casa com o do grupo da questão no plano de aprovação", () => {
    const group = bodyItems("abertura", "secaoCurta", "propostos").find((item) => item.kind === "EXERCISE_GROUP")!;
    expect(groupKeyOf(group.number)).toBe(groupKeyOf(items[0]!.metadata["answerGroup"] as string));
  });
});

describe("Ramalho — o exercício que a diagramação deixa sob o cabeçalho de outra lista", () => {
  const draft = (key: string, kind: string, number: string | null, parentKey: string | null) => ({ key, kind, number, parentKey, originalLabel: number }) as unknown as DraftItem;

  it("o P. que aparece depois de \"testes propostos\" volta para a lista de exercícios propostos do capítulo", () => {
    const items = restampRamalho([
      draft("c", "CHAPTER", "3", null),
      draft("gp", "EXERCISE_GROUP", "P", "c"),
      draft("q1", "QUESTION", "P.47", "gp"),
      draft("gt", "EXERCISE_GROUP", "T", "c"),
      draft("q2", "QUESTION", "T.41", "gt"),
      draft("q3", "QUESTION", "P.48", "gt"),
      draft("q4", "QUESTION", "T.43", "gt"),
    ]);
    const byKey = new Map(items.map((item) => [item.key, item]));
    expect(byKey.get("QUESTION:3.P:48")!.parentKey).toBe("GROUP:3.P");
    expect(byKey.get("QUESTION:3.T:41")!.parentKey).toBe("GROUP:3.T");
    expect(byKey.get("QUESTION:3.T:43")!.parentKey).toBe("GROUP:3.T");
  });
});
