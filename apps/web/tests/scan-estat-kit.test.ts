import { describe, expect, it } from "vitest";

import type { DraftItem } from "@modules/scan/domain/capture-profile";
import { captureProfile } from "@modules/scan/domain/profiles";
import { blockOf } from "@modules/scan/domain/profiles/book-ross-v1";
import { dehyphenate, flowText, mathSignals, rekey, withVisionCriterion } from "@modules/scan/domain/profiles/estat-kit-morgado-ross";
import { visionPromptFor } from "@modules/scan/domain/vision-prompts";

/**
 * O critério de visão dos livros escaneados de Estatística (Morgado e Ross): a camada de OCR acerta as palavras e erra
 * a matemática, então o item só vai à visão quando o texto da camada tem sinal de matemática.
 */

describe("mathSignals: prosa não vai à visão", () => {
  it.each([
    "De quantos modos podemos arrumar 5 pessoas em fila?",
    "Em 1687-1768 viveram os dois matemáticos, que nasceram no 2o semestre.",
    "O comitê tem a sorte de ter a e o presidente.",
  ])("%s", (text) => {
    expect(mathSignals(flowText(text))).toEqual([]);
  });
});

describe("mathSignals: sinal de matemática vai à visão", () => {
  it.each([
    ["relação", "Mostre que x = y para todo par."],
    ["fatorial", "Calcule n! quando n for 5."],
    ["função", "Seja f(x) a probabilidade pedida."],
    ["conta", "Some 3 + 4 e divida o resultado."],
    ["variável solta", "Se P é a probabilidade de A ocorrer, então..."],
    ["lacuna", "A probabilidade de um homem ser canhoto é . Qual é a probabilidade de haver um?"],
  ])("%s", (_nome, text) => {
    expect(mathSignals(flowText(text)).length).toBeGreaterThan(0);
  });
});

describe("dehyphenate e flowText", () => {
  it("junta a palavra quebrada no fim da linha e achata a quebra", () => {
    expect(dehyphenate("proba-\nbilidade")).toBe("probabilidade");
    expect(flowText("uma frase\n  em duas\nlinhas")).toBe("uma frase em duas linhas");
  });
});

const draft = (key: string, parentKey: string | null, extra: Partial<DraftItem> = {}): DraftItem =>
  ({
    key,
    parentKey,
    kind: "EXERCISE",
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 1,
    printedPage: null,
    regions: [],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: {},
    evidence: [],
    metadata: {},
    lines: [],
    ...extra,
  }) as DraftItem;

describe("rekey: a chave estável", () => {
  it("troca a chave pela do livro, leva os filhos junto e dá sufixo à repetida", () => {
    const drafts = [
      draft("a", null, { kind: "EXERCISE_GROUP", number: "3.1" }),
      draft("b", "a", { number: "12" }),
      draft("c", "a", { number: "12" }),
      draft("d", "b", { kind: "ITEM", number: "a" }),
    ];
    const out = rekey(drafts, (item, parent) => {
      if (item.kind === "EXERCISE_GROUP") return `GROUP:${item.number}`;
      if (item.kind === "EXERCISE") return `QUESTION:${parent!.number}:${item.number}`;
      return `${parent!.key}:${item.number}`;
    });
    expect(out.map((item) => item.key)).toEqual(["GROUP:3.1", "QUESTION:3.1:12", "QUESTION:3.1:12#2", "QUESTION:3.1:12:a"]);
    expect(out[1]!.parentKey).toBe("GROUP:3.1");
    expect(out[3]!.parentKey).toBe("QUESTION:3.1:12");
  });
});

describe("withVisionCriterion", () => {
  it("prosa fica com o texto da camada; com sinal pede a visão e o prompt", () => {
    const prosa = withVisionCriterion(draft("p", null, { text: "De quantos modos se arruma a fila?" }), "estat-mr-item");
    expect(prosa.needsMath).toBe(false);
    expect(prosa.latex).toContain("De quantos modos");
    const conta = withVisionCriterion(draft("q", null, { text: "Calcule n! quando n = 5." }), "estat-mr-item");
    expect(conta.needsMath).toBe(true);
    expect(conta.latex).toBeNull();
    expect(conta.metadata["visionPrompt"]).toBe("estat-mr-item");
  });
});

describe("os perfis estão registrados e os prompts existem", () => {
  it.each(["book-morgado-v1", "book-morgado-respostas-v1", "book-morgado-solucoes-v1", "book-ross-v1", "book-ross-respostas-v1", "book-ross-solucoes-v1"])("%s", (id) => {
    expect(captureProfile(id)).toBeDefined();
  });

  it.each(["estat-mr-item", "estat-mr-teoria", "estat-mr-resposta", "estat-mr-resposta-ross", "estat-mr-resolucao"])("prompt %s", (name) => {
    expect(visionPromptFor(name, "3")).toMatch(/\S/);
  });
});

describe("Ross: o bloco de exercícios pelo título", () => {
  it("problemas, exercícios teóricos e autoteste", () => {
    expect(blockOf("PROBLEMAS")).toBe("P");
    expect(blockOf("EXERCICIOS TEORICOS")).toBe("T");
    expect(blockOf("PROBLEMAS DE AUTOTESTE E EXERCICIOS")).toBe("A");
    expect(blockOf("RESUMO")).toBeNull();
  });
});
