import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { buildLines, type RawPage } from "@modules/scan/domain/page";
import { captureProfile } from "@modules/scan/domain/profiles";
import { renumberExercises } from "@modules/scan/domain/profiles/book-djairo-edo-v1";
import { buildProposal } from "@modules/scan/domain/structure";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * Os dois livros de Equações Diferenciais escaneados: Zill e Cullen (*Equações Diferenciais* vol. 1, com camada de OCR do ABBYY) e
 * Figueiredo e Neves (*Equações Diferenciais Aplicadas*, só imagem: a camada é a do OCR do app, ADR 0014). A camada serve à
 * estrutura; a matemática vem da visão. A chave é seção + número (`QUESTION:2.4:7`), e é ela que liga a resposta ao problema.
 */

const pagesOf = (name: string) => (JSON.parse(readFileSync(resolve(__dirname, `fixtures/scan/${name}.json`), "utf8")) as { pages: RawPage[] }).pages.map((raw) => buildLines(raw));
const itemsOf = (profileId: string, name: string) => buildProposal(pagesOf(name), captureProfile(profileId)!).items;

describe("Figueiredo e Neves: capítulo, seções pelo sumário, exemplos, listas de exercícios e figuras", () => {
  const items = itemsOf("book-djairo-edo-v1", "edo-djairo");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo (o algarismo no alto) e as seções, achadas pelo título na ordem do sumário", () => {
    expect(byKey.get("CHAPTER:2")?.title).toBe("Equações Diferenciais de Primeira Ordem");
    // A camada leu "24. Equações Diferenciais Lineares…" e "2.2. Equações Separáveis": o número vem do sumário.
    expect(byKey.get("SECTION:2.1")?.parentKey).toBe("CHAPTER:2");
    expect(byKey.get("SECTION:2.2")?.title).toBe("Equações Separáveis");
  });

  it('o exemplo que a camada parte em "Exemplo" e "2: …" é um só, e a referência "Exemplo 1:" no meio da prosa não abre outro', () => {
    const examples = items.filter((item) => item.kind === "EXAMPLE").map((item) => item.key);
    expect(examples).toEqual(["EXAMPLE:2.2:1", "EXAMPLE:2.2:2", "EXAMPLE:2.2:3", "EXAMPLE:2.2:4", "EXAMPLE:2.2:5"]);
    expect(byKey.get("EXAMPLE:2.2:3")?.parentKey).toBe("SECTION:2.2");
  });

  it('a lista "Exercícios" é um grupo, e o número lido de outro jeito ("ft.", "t0.") não desloca os seguintes', () => {
    expect(byKey.get("GROUP:2.4")?.kind).toBe("EXERCISE_GROUP");
    const numbers = items.filter((item) => item.kind === "EXERCISE").map((item) => Number(item.number));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(byKey.get(`QUESTION:2.4:${n}`)?.parentKey, `exercício ${n}`).toBe("GROUP:2.4");
    // O "11) O número de nascimentos…" é um subitem do exercício 6, não o exercício 11.
    expect(byKey.has("QUESTION:2.4:11")).toBe(false);
    expect(byKey.get("QUESTION:2.4:7")?.pageNumber).toBe(38);
  });

  it("as figuras saem das legendas, entre o texto de cima e a legenda", () => {
    const figures = items.filter((item) => item.kind === "FIGURE");
    expect(figures.map((item) => item.title)).toEqual(["Figura 2.1", "Figura 2.2", "Figura 2.3", "Figura 2.4"]);
    for (const figure of figures) {
      expect(figure.needsMath, figure.title ?? "").toBe(false);
      expect(figure.metadata["figureKind"]).toBe("raster");
      expect(figure.regions[0]!.role).toBe("ILLUSTRATION");
      expect(figure.regions[0]!.box.height).toBeGreaterThan(0.2);
    }
    // A Figura 2.4 está no meio da página, depois do texto do Exemplo 4.
    const fig24 = figures.find((item) => item.title === "Figura 2.4")!;
    expect(fig24.regions[0]!.box.y).toBeGreaterThan(0.5);
  });

  it("tudo o que tem texto vai à visão, com o prompt do exercício ou o da teoria", () => {
    for (const item of items.filter((entry) => ["EXERCISE", "EXAMPLE", "CONTENT"].includes(entry.kind))) {
      expect(item.needsMath, item.key).toBe(true);
      expect(item.latex, item.key).toBeNull();
      expect(item.metadata["visionPrompt"], item.key).toBe(item.kind === "EXERCISE" ? "edoesc-item" : "edoesc-teoria");
      expect(visionPromptFor(item.metadata["visionPrompt"], item.number)).toBeTruthy();
    }
  });
});

describe("renumberExercises: o número lido é evidência, não a verdade", () => {
  const draft = (printed: number, index: number) =>
    ({ key: `E${index}`, parentKey: "G", kind: "EXERCISE", number: String(printed || index + 1), originalLabel: null, metadata: { printedNumber: printed } }) as unknown as DraftItem;
  const numbersOf = (printed: number[]) => renumberExercises(printed.map(draft)).map((item) => item.number);

  it('um "3" lido como "4" não empurra os seguintes', () => {
    expect(numbersOf([1, 2, 4, 4, 5, 6])).toEqual(["1", "2", "3", "4", "5", "6"]);
  });

  it("um exercício que a camada perdeu deixa o buraco, quando o seguinte confirma o salto", () => {
    expect(numbersOf([1, 2, 3, 5, 6, 7])).toEqual(["1", "2", "3", "5", "6", "7"]);
  });

  it("sem número lido, conta como o seguinte", () => {
    expect(numbersOf([1, 0, 0, 4])).toEqual(["1", "2", "3", "4"]);
  });
});

describe("Zill e Cullen: capítulo, seção, exemplos, exercícios em duas colunas e figuras", () => {
  const items = itemsOf("book-zill-edo-v1", "edo-zill");
  const byKey = new Map(items.map((item) => [item.key, item]));

  it("o capítulo e a seção (com o título de letras partidas) abrem a árvore", () => {
    expect(byKey.get("CHAPTER:1")?.title).toBe("Introdução às Equações Diferenciais");
    expect(byKey.get("SECTION:1.1")?.parentKey).toBe("CHAPTER:1");
    expect(byKey.get("SECTION:1.1")?.title).toBe("Terminologia e Definições Básicas");
  });

  it('o "EXEMPLO N" é exemplo da seção', () => {
    const examples = items.filter((item) => item.kind === "EXAMPLE");
    expect(examples.length).toBeGreaterThanOrEqual(3);
    expect(examples.every((item) => item.parentKey === "SECTION:1.1")).toBe(true);
  });

  it("o bloco de exercícios tem as duas colunas pareadas, e cada problema a chave seção:número", () => {
    expect(byKey.get("GROUP:1.1")?.kind).toBe("EXERCISE_GROUP");
    // A lista volta à ordem numérica, mesmo com as colunas (1, 3, 5 à esquerda e 2, 4, 6 à direita).
    const numbers = items.filter((item) => item.kind === "EXERCISE").map((item) => Number(item.number));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    for (const n of [1, 3, 4, 6, 9, 10, 20, 30, 40, 50]) expect(byKey.has(`QUESTION:1.1:${n}`), `problema ${n}`).toBe(true);
    const left = byKey.get("QUESTION:1.1:3")!.regions[0]!.box;
    const right = byKey.get("QUESTION:1.1:4")!.regions[0]!.box;
    expect(left.x).toBeLessThan(0.2);
    expect(left.width).toBeLessThan(0.5);
    expect(right.x).toBeGreaterThan(0.4);
  });

  it("as figuras lado a lado repartem a largura, e cada uma tem a sua legenda", () => {
    const side = items.filter((item) => item.kind === "FIGURE" && item.pageNumber === 24);
    expect(side).toHaveLength(2);
    const [a, b] = side.map((item) => item.regions[0]!.box);
    expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 0.001);
  });

  it("tudo o que tem texto vai à visão", () => {
    for (const item of items.filter((entry) => ["EXERCISE", "EXAMPLE", "CONTENT"].includes(entry.kind))) {
      expect(item.needsMath, item.key).toBe(true);
      expect(item.metadata["visionPrompt"], item.key).toBe(item.kind === "EXERCISE" ? "edoesc-item" : "edoesc-teoria");
    }
  });
});

describe("Zill e Cullen: as respostas dos ímpares, por coluna", () => {
  const items = itemsOf("book-zill-edo-respostas-v1", "edo-zill-respostas");

  it("cada coluna ou bloco com título é uma resposta, lida pela visão com o prompt de respostas", () => {
    expect(items.length).toBeGreaterThanOrEqual(8);
    for (const item of items) {
      expect(item.kind).toBe("ANSWER");
      expect(item.needsMath, item.key).toBe(true);
      expect(String(item.metadata["visionPrompt"]).startsWith("edoesc-resposta"), item.key).toBe(true);
    }
  });

  it("o prompt de respostas pede o título reformatado e o número de cada resposta", () => {
    const prompt = visionPromptFor("edoesc-resposta", null) ?? "";
    expect(prompt).toContain("Exercícios N.M");
    expect(prompt).toContain("RESPOSTAS");
  });
});
