import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { captureProfile } from "@modules/scan/domain/capture-profile";
import { buildLinesWith, type PageModel, type RawPage } from "@modules/scan/domain/page";
import "@modules/scan/domain/profiles";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * As seis apostilas em português da biblioteca "Equações Diferenciais": Bueno et al. (Cálculo III e IV, `book-edo-kroton-v1`),
 * Patrícia Nunes da Silva (`book-edo-patricia-v1`), Medeiros e Oliveira (`book-edo-medeiros-v1`), Yartey e Ribeiro
 * (`book-edo-yartey-v1`) e Alexandre Motta (`book-edo-motta-v1`), mais as respostas do fim de Patrícia e de Motta (ADR 0017).
 *
 * As páginas das fixtures são recortes **reais** dos PDFs, lidos pelo leitor do pdf.js (`fixtures/scan/edo-*.json`). Cada uma tem
 * grupos de páginas (`abertura`, `lista`, `exemplos`…), e os grupos não são contíguos: os testes olham a chave e o tipo, não a
 * numeração de uma seção que a fixture não traz inteira.
 */

const load = (book: string, profileId: string) => {
  const profile = captureProfile(profileId)!;
  const fixture = JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/edo-${book}.json`), "utf8")) as Record<string, RawPage[]>;
  const pagesOf = (...names: string[]): PageModel[] => names.flatMap((name) => fixture[name]!.map((raw) => buildLinesWith(profile.decodeSpanText)(raw)));
  return { itemsOf: (...names: string[]) => buildProposal(pagesOf(...names), profile).items };
};

const questions = (items: readonly { kind: string; number: string | null }[]) => items.filter((item) => item.kind === "QUESTION").map((item) => item.number);

describe("Bueno et al. — Cálculo Diferencial e Integral III (Kroton)", () => {
  const { itemsOf } = load("kroton-1045", "book-edo-kroton-v1");

  it("a Unidade é o capítulo, com o título da linha de baixo, e a Seção traz o título nas linhas seguintes", () => {
    const items = itemsOf("abertura");
    const chapter = items.find((item) => item.kind === "CHAPTER")!;
    expect(chapter.key).toBe("CHAPTER:1");
    expect(chapter.title).toBe("Integrais múltiplas");
    const section = items.find((item) => item.kind === "SECTION")!;
    expect(section.key).toBe("SECTION:1.1");
    expect(section.title).toBe("Equações do plano e plano tangente");
  });

  it("\"Faça valer a pena\" é a lista da seção e cada \"N.\" em MuseoSans-900 é uma questão, na ordem", () => {
    const items = itemsOf("abertura", "lista");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1");
    expect(questions(items)).toEqual(["1", "2", "3"]);
    expect(items.find((item) => item.kind === "QUESTION")!.key).toBe("QUESTION:1.1:1");
  });

  it("Exemplificando e Faça você mesmo são exemplos; Assimile e Lembre-se, teoria; a conta vai à visão", () => {
    const items = itemsOf("abertura", "exemplos");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.length).toBeGreaterThanOrEqual(3);
    expect(examples.some((item) => item.text.startsWith("Exemplificando"))).toBe(true);
    expect(examples.some((item) => item.text.startsWith("Faça você mesmo"))).toBe(true);
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "Assimile")).toBe(true);
    expect(examples.every((item) => item.needsMath || item.text.length > 0)).toBe(true);
    expect(visionPromptFor(examples[0]!.metadata["visionPrompt"] as string, null)).toMatch(/\[EXEMPLO\]/);
  });

  it("a página de Referências da unidade não vira teoria", () => {
    const items = itemsOf("abertura", "referencias");
    expect(items.filter((item) => item.pageNumber === 59 && item.kind === "CONTENT")).toHaveLength(0);
  });
});

describe("Bueno et al. — Cálculo Diferencial e Integral IV (Kroton, tamanho de página menor)", () => {
  const { itemsOf } = load("kroton-1046", "book-edo-kroton-v1");

  it("a Unidade e a Seção valem nos tamanhos do outro volume, e o título da seção cobre as duas linhas", () => {
    const items = itemsOf("abertura");
    expect(items.find((item) => item.kind === "CHAPTER")!.title).toBe("Séries");
    const section = items.find((item) => item.kind === "SECTION")!;
    expect(section.key).toBe("SECTION:1.1");
    expect(section.title).toBe("Séries, séries de potências, séries de Taylor e de MacLaurin");
  });

  it("a lista \"Faça valer a pena\" tem as questões numeradas", () => {
    const items = itemsOf("abertura", "lista");
    expect(items.some((item) => item.kind === "EXERCISE_GROUP")).toBe(true);
    expect(questions(items)).toEqual(expect.arrayContaining(["1"]));
  });
});

describe("Patrícia Nunes da Silva — Equações Diferenciais Ordinárias", () => {
  const { itemsOf } = load("patricia", "book-edo-patricia-v1");

  it("capítulo, seção, definição e exemplo têm a chave do livro", () => {
    const items = itemsOf("abertura");
    expect(items.find((item) => item.kind === "CHAPTER")!.title).toBe("Introdução");
    expect(items.find((item) => item.kind === "SECTION")!.key).toBe("SECTION:1.1");
    expect(items.find((item) => item.kind === "CONTENT" && item.title === "Definição 1")).toBeDefined();
    expect(items.find((item) => item.kind === "EXAMPLE")!.key).toBe("EXAMPLE:1.1:1");
  });

  it("a lista \"2.10 Exercícios\" é a lista 2.10, e os itens saem numerados", () => {
    const items = itemsOf("abertura", "lista");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:2.10");
    expect(questions(items).slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(items.find((item) => item.kind === "QUESTION")!.key).toBe("QUESTION:2.10:1");
    // A questão com conta vai à visão com o prompt de exercício e o número impresso.
    const withMath = items.find((item) => item.kind === "QUESTION" && item.needsMath)!;
    expect(visionPromptFor(withMath.metadata["visionPrompt"] as string, withMath.number)).toMatch(/recorte de UM exercício/);
  });

  it("a página das respostas é lida pela visão, com o aviso de que \"Exercícios N.M\" abre a lista", () => {
    const items = load("patricia", "book-edo-patricia-respostas-v1").itemsOf("respostas");
    expect(items.length).toBeGreaterThanOrEqual(1);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(item.metadata["answersTo"]).toBe("QUESTION");
      expect(visionPromptFor(item.metadata["visionPrompt"] as string, null)).toMatch(/Exercícios N\.M/);
    }
  });
});

describe("Yartey e Ribeiro — Equações Diferenciais", () => {
  const { itemsOf } = load("yartey", "book-edo-yartey-v1");

  it("UNIDADE é o capítulo e \"Aula N.M\" é a seção", () => {
    const items = itemsOf("abertura");
    expect(items.find((item) => item.kind === "CHAPTER")!.number).toBe("1");
    const section = items.find((item) => item.kind === "SECTION")!;
    expect(section.key).toBe("SECTION:1.1");
    expect(section.title).toBe("Introdução às Equações Diferenciais e algumas aplicações");
  });

  it("\"N.M.K Exercícios\" é a lista, e o exemplo e a definição levam o número impresso", () => {
    const items = itemsOf("abertura", "lista");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1.7");
    expect(items.find((item) => item.kind === "QUESTION")!.key).toBe("QUESTION:1.1.7:1");
    expect(items.find((item) => item.kind === "EXAMPLE")!.key).toBe("EXAMPLE:1.1.1");
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "Definição 1.1.1")).toBe(true);
  });
});

describe("Alexandre Motta — Equações Diferenciais: Introdução", () => {
  const { itemsOf } = load("motta", "book-edo-motta-v1");

  it("o capítulo vem do título em caixa alta de 20 pt e do algarismo de 48 pt", () => {
    const chapter = itemsOf("abertura").find((item) => item.kind === "CHAPTER")!;
    expect(chapter.number).toBe("1");
    expect(chapter.title).toBe("Coordenadas Polares");
  });

  it("\"Exercícios N.M\" é a lista e o item \"N.\" é a questão, com as partes a), b)… dentro", () => {
    const items = itemsOf("abertura", "lista");
    expect(items.find((item) => item.kind === "EXERCISE_GROUP")!.key).toBe("GROUP:1.1");
    expect(questions(items)).toEqual(["1", "2", "3", "4", "5"]);
    expect(items.find((item) => item.key === "QUESTION:1.1:1")!.text).toMatch(/\na\) z1 = 6/);
  });

  it("\"Exemplos:\" abre um exemplo, numerado na ordem da seção", () => {
    const items = itemsOf("abertura", "exemplos");
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.length).toBeGreaterThanOrEqual(2);
    expect(examples[0]!.key).toBe("EXAMPLE:2.1:1");
  });

  it("as respostas do fim vão à visão com a dica do fim da apostila", () => {
    const items = load("motta", "book-edo-motta-respostas-v1").itemsOf("respostas");
    expect(items.length).toBeGreaterThanOrEqual(1);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath).toBe(true);
      expect(visionPromptFor(item.metadata["visionPrompt"] as string, null)).toMatch(/Exercícios N\.M/);
    }
  });
});

describe("Medeiros e Oliveira — Equações Diferenciais Ordinárias (só teoria)", () => {
  const { itemsOf } = load("medeiros", "book-edo-medeiros-v1");

  it("o capítulo tem as duas linhas do título e a seção é \"N.M\"", () => {
    const items = itemsOf("abertura");
    expect(items.find((item) => item.kind === "CHAPTER")!.title).toBe("Equações Diferenciais");
    expect(items.filter((item) => item.kind === "SECTION").map((item) => item.key)).toEqual(["SECTION:1.1", "SECTION:1.2", "SECTION:1.3"]);
  });

  it("não há lista nem questão; o teorema abre um bloco rotulado e todo item vai à visão (a camada perde a ligatura \"fi\")", () => {
    const items = itemsOf("abertura", "exemplos");
    expect(items.some((item) => item.kind === "QUESTION" || item.kind === "EXERCISE_GROUP")).toBe(false);
    expect(items.some((item) => item.kind === "CONTENT" && item.title === "Teorema 1")).toBe(true);
    for (const item of items.filter((candidate) => candidate.kind === "CONTENT" || candidate.kind === "EXAMPLE")) {
      expect(item.needsMath).toBe(true);
      expect(item.metadata["visionPrompt"]).toBeTruthy();
    }
    expect(items.some((item) => item.kind === "EXAMPLE")).toBe(true);
  });
});
