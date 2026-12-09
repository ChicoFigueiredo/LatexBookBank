import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { splitAnswerBlock } from "@modules/scan/domain/answer-approval-plan";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os dois livros de Álgebra Linear escaneados SEM camada de texto: Steinbruch e Winterle (*Introdução à Álgebra Linear*) e
 * Boldrini et al. (*Álgebra Linear*). A camada é a do OCR do app (ADR 0014, `ocrmypdf`) e serve só à estrutura; as páginas
 * do fixture são as do reconhecimento, com o ruído dele ("1)" lido como "D", a matemática em pedaços).
 *
 * A chave é bloco + número (`QUESTION:1.11:5`), e é ela que liga a resposta do fim do capítulo ao problema: se ela mudar, a
 * aprovação grava na questão errada.
 */

const pagesOf = (name: string) => (JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${name}.json`), "utf8")) as { pages: RawPage[] }).pages.map((raw) => buildLines(raw));
const itemsOf = (profileId: string, name: string) => buildProposal(pagesOf(name), captureProfile(profileId)!).items;

describe("Steinbruch: capítulo, seção, exemplos, problemas resolvidos e propostos", () => {
  const items = itemsOf("book-steinbruch-v1", "alglin-steinbruch");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo, a seção e as subseções abrem a árvore", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("ESPAÇOS VETORIAIS");
    expect(byKey.get("SECTION:1.1")?.parentKey).toBe("CHAPTER:1");
    expect(byKey.get("SUBSECTION:1.10.2")?.title).toBe("Problemas Resolvidos");
    expect(byKey.get("CHAPTER:2")?.title).toBe("ESPAÇOS VETORIAIS EUCLIDIANOS");
  });

  it('o "1)" de "Exemplos" e de "Problemas Resolvidos" vira exemplo, com a chave da seção ou da subseção', () => {
    expect(byKey.get("EXAMPLE:1.1:1")?.kind).toBe("EXAMPLE");
    expect(byKey.get("EXAMPLE:1.10.2:1")?.kind).toBe("EXAMPLE");
    expect(byKey.get("EXAMPLE:1.10.2:6")?.parentKey).toBe("SUBSECTION:1.10.2");
  });

  it('o bloco "Problemas Propostos" é um grupo, e cada problema tem a chave bloco:número', () => {
    const group = byKey.get("GROUP:1.11")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    const numbers = items.filter((item) => item.kind === "EXERCISE").map((item) => Number(item.number));
    // A lista de problemas volta à ordem numérica, mesmo com as duas colunas (1, 3, 2, 4) e o 7 que o OCR não leu.
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    for (const n of [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 20, 27]) expect(byKey.has(`QUESTION:1.11:${n}`), `problema ${n}`).toBe(true);
    expect(byKey.get("QUESTION:1.11:5")?.parentKey).toBe("GROUP:1.11");
  });

  it("as duas colunas: o recorte do problema da direita fica na coluna dele", () => {
    const left = byKey.get("QUESTION:1.11:1")!.regions[0]!.box;
    const right = byKey.get("QUESTION:1.11:6")!.regions[0]!.box;
    expect(left.x).toBeLessThan(0.15);
    expect(left.width).toBeLessThan(0.5);
    expect(right.x).toBeGreaterThan(0.4);
    // A altura é a de verdade na página, e não a que a coluna da direita ganhou na reordenação.
    expect(right.y).toBeLessThan(0.6);
  });

  it("tudo o que tem texto vai à visão, com o prompt do exercício ou o da teoria", () => {
    for (const item of items.filter((entry) => ["EXERCISE", "EXAMPLE", "CONTENT"].includes(entry.kind))) {
      expect(item.needsMath, item.key).toBe(true);
      expect(item.latex, item.key).toBeNull();
      expect(item.metadata["visionPrompt"], item.key).toBe(item.kind === "EXERCISE" ? "alglin-escan-item" : "alglin-escan-teoria");
      expect(visionPromptFor(item.metadata["visionPrompt"], item.number)).toBeTruthy();
    }
  });

  it("o que vem sob o título de respostas não é capturado aqui", () => {
    expect(items.some((item) => /^QUESTION:1.11:/.test(item.key) && item.pageNumber >= 54)).toBe(false);
    expect(items.every((item) => item.pageNumber !== 54)).toBe(true);
  });

  it("nenhuma chave se repete", () => {
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Steinbruch: as respostas do fim do capítulo, uma página por bloco", () => {
  const items = itemsOf("book-steinbruch-respostas-v1", "alglin-steinbruch");

  it("só as páginas das respostas (a do título e a seguinte), lidas inteiras pela visão", () => {
    expect(items.map((item) => item.pageNumber)).toEqual([53, 54]);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answerBlock"]).toBeDefined();
      expect(item.metadata["visionPrompt"]).toBe("alglin-resposta-steinbruch:1.11");
    }
  });

  it("o prompt manda escrever Exercícios N.M e uma resposta por linha, em ordem numérica", () => {
    const prompt = visionPromptFor("alglin-resposta-steinbruch", null)!;
    expect(prompt).toContain("Exercícios");
    expect(visionPromptFor("alglin-resposta-steinbruch:1.11", null)).toContain("Exercícios 1.11");
    expect(prompt).toContain("ORDEM NUMÉRICA");
  });

  it("a leitura reformatada se reparte por bloco, número e letra", () => {
    const split = splitAnswerBlock("Exercícios 1.11\n1. O conjunto é um espaço vetorial.\n2. Não é espaço vetorial.\n13. a) $G(A)$\nb) $v$\n14. Reta", null);
    expect(split.answers.map((answer) => `${answer.group}-${answer.number}`)).toEqual(["1.11-1", "1.11-2", "1.11-13", "1.11-14"]);
    expect(split.answers[2]!.text).toContain("b)");
  });
});

describe("Boldrini: capítulo, seção, exemplos e exercícios", () => {
  const items = itemsOf("book-boldrini-v1", "alglin-boldrini");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o título em corpo grande abre o capítulo, com o número da seção N.1 que vem logo abaixo", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("SISTEMAS DE EQUAÇÕES LINEARES");
    expect(byKey.get("SECTION:2.1")?.parentKey).toBe("CHAPTER:2");
  });

  it("o bloco de exercícios do fim da seção 1.6 tem os cinco exercícios, mesmo com o número que o OCR não leu", () => {
    const group = byKey.get("GROUP:1.6")!;
    expect(group.kind).toBe("EXERCISE_GROUP");
    for (const n of [1, 2, 3, 4, 5]) expect(byKey.get(`QUESTION:1.6:${n}`)?.parentKey, `exercício ${n}`).toBe("GROUP:1.6");
  });

  it("o que vem sob 'Respostas' não é capturado aqui, e nenhuma chave se repete", () => {
    expect(items.every((item) => item.pageNumber !== 38)).toBe(true);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("Boldrini: as respostas do fim do capítulo", () => {
  const items = itemsOf("book-boldrini-respostas-v1", "alglin-boldrini");

  it("a página das respostas (e só ela) vai inteira à visão", () => {
    expect(items.map((item) => item.pageNumber)).toEqual([38]);
    expect(items[0]!.metadata["visionPrompt"]).toBe("alglin-resposta-boldrini");
  });

  it("o prompt traduz 'N.M.K Respostas de N.J' em 'Exercícios N.J'", () => {
    const prompt = visionPromptFor("alglin-resposta-boldrini", null)!;
    expect(prompt).toContain("Exercícios 1.4");
    expect(prompt).toContain("Leituras Sugeridas");
  });
});
