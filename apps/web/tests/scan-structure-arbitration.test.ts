import { describe, expect, it } from "vitest";

import type { ArbitrationCache } from "@modules/recognition/application/arbitrate-structure";
import type { Arbitration } from "@modules/questions/domain/subquestion-arbitration";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import { passesFor } from "@modules/scan/application/scan-pass";
import type { ScanItemChanges, ScanRun } from "@modules/scan/application/scan-store";
import { createStructurePass, type StructureAsker } from "@modules/scan/application/structure-arbitration";
import { doubtfulQuestions, planApproval, type ApprovalStep } from "@modules/scan/domain/approval-plan";
import type { ScanItem } from "@modules/scan/domain/scan-item";
import { structureTally, verdictOf } from "@modules/scan/domain/structure-verdict";

/**
 * A IA de visão resolve, na captura, as listas que o divisor não decidiu pelo texto: a passada
 * pergunta antes da aprovação, guarda o veredito no item, e o plano da aprovação o usa — com o
 * classificador falso, sem rede.
 */

function item(partial: Partial<ScanItem> & Pick<ScanItem, "id" | "key" | "kind">): ScanItem {
  const base = {
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    pageNumber: 1,
    printedPage: null,
    regions: [{ pageNumber: 1, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } }],
    text: "",
    latex: null,
    needsMath: false,
    confidence: 0.9,
    confidenceParts: {},
    evidence: [],
    diagnostic: null,
    metadata: {},
    reviewState: "NEEDS_REVIEW" as const,
    sortOrder: 0,
    reviewedText: null,
    reviewedLatex: null,
    origin: "SCAN" as const,
    aiDecision: null,
    mathResult: null,
    documentNodeId: null,
    approvedAt: null,
  };
  const merged = { ...base, ...partial };
  return { ...merged, proposed: { ...merged, kind: merged.kind } } as ScanItem;
}

/** O exercício com a lista a)–d) que o texto não decide: sem resposta, parece de alternativas. */
function lista(): ScanItem[] {
  const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. (Uneb-BA) O valor de x é:\na) 0\nb) 1\nc) 2\nd) 3" });
  const itens = ["a", "b", "c", "d"].map((letra, index) =>
    item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "E1", number: letra, text: `${letra}) ${index}`, sortOrder: index + 1 }),
  );
  return [exercicio, ...itens];
}

const run = {
  id: "run-1",
  sourceAssetId: "asset-1",
  profileId: "book-fme-v1",
  profileVersion: 4,
  profileSnapshot: null,
  settings: { pageFrom: 1, pageTo: null, useAi: false, recognizeMath: "auto" },
} as unknown as ScanRun;

const profile = { id: "book-fme-v1", version: 4, defaultQuestionType: "DISCURSIVE" } as const;
const plan = (items: readonly ScanItem[]) =>
  planApproval({ items: items.map((i) => ({ ...i, reviewState: "APPROVED" as const })), profile, destinationId: null, includeSuggested: false, existingNodes: [], existingAnchors: [] });
const creates = (steps: readonly ApprovalStep[]) => steps.flatMap((step) => (step.type === "createNode" ? [step] : []));

const answer = (natureza: Arbitration["natureza"], rotulos: string, confianca: number): Arbitration => ({ natureza, rotulos: [...rotulos], confianca });

function memoryCache(): ArbitrationCache & { readonly entries: Map<string, Arbitration> } {
  const entries = new Map<string, Arbitration>();
  return { entries, get: (key) => entries.get(key), set: (key, value) => void entries.set(key, value), save: async () => {} };
}

function setup(responses: (Arbitration | Error)[], cache = memoryCache()) {
  const asked: { crops: number; statementLatex: string }[] = [];
  const renders: number[] = [];
  const asker: StructureAsker = {
    ask: async ({ crops, statementLatex }) => {
      asked.push({ crops: crops.length, statementLatex });
      const next = responses.shift();
      if (next === undefined) throw new Error("sem resposta combinada");
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const pdf = {
    renderRegion: async (page: number) => {
      renders.push(page);
      return new Uint8Array([1]);
    },
  } as unknown as OpenedPdf;
  const pass = createStructurePass({ providerId: "fake", model: "gemma-falso", asker, cache: () => cache });
  /** Roda a passada e devolve os itens como ficaram gravados. */
  const execute = async (items: ScanItem[]) => {
    const saved: ScanItemChanges[] = [];
    const result = await pass.run({
      run,
      items,
      pdf,
      save: async (changes) => {
        saved.push(changes);
      },
      cancelled: async () => false,
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const changes of saved) for (const upsert of changes.upserts) byId.set(upsert.id, upsert);
    return { ...result, items: [...byId.values()], saved };
  };
  return { asked, renders, execute, cache };
}

describe("a passada de estrutura da captura", () => {
  it("a IA diz subquestões: o veredito fica no item e a aprovação divide", async () => {
    const { execute, asked } = setup([answer("subquestoes", "abcd", 0.9)]);
    const done = await execute(lista());

    expect(asked).toHaveLength(1);
    expect(done.calls).toBe(1);
    const exercicio = done.items.find((i) => i.id === "e1")!;
    expect(exercicio.metadata["structureOutcome"]).toBe("resolved");
    expect(structureTally(done.items)).toEqual({ resolved: 1, denied: 0 });

    const { steps, flagged } = plan(done.items);
    const [pai, ...filhas] = creates(steps);
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)", "d)"]);
    expect(pai?.question?.flagged).toBeNull();
    expect(flagged).toEqual([]);
  });

  it("a IA diz alternativas: a lista vira múltipla escolha, para revisar (sem resposta do livro)", async () => {
    const { execute } = setup([answer("alternativas", "abcd", 0.95)]);
    const done = await execute(lista());

    const { steps } = plan(done.items);
    const [pai] = creates(steps);
    expect(pai?.question?.type).toBe("MULTIPLE_CHOICE");
    expect(pai?.question?.options).toHaveLength(4);
    expect(pai?.question?.marks?.tags).toContain("subquestoes-revisar");
  });

  it("confiança abaixo de 0,8: a IA negou, e a questão segue duvidosa com o que ela disse", async () => {
    const { execute } = setup([answer("subquestoes", "abcd", 0.5)]);
    const done = await execute(lista());

    expect(done.items.find((i) => i.id === "e1")?.metadata["structureOutcome"]).toBe("denied");
    expect(structureTally(done.items)).toEqual({ resolved: 0, denied: 1 });
    const { steps, flagged } = plan(done.items);
    expect(creates(steps)).toHaveLength(1);
    expect(flagged).toMatchObject([{ decision: "doubtful", reason: expect.stringContaining("IA:") }]);
  });

  it("rótulos que não casam com os marcadores do texto: negado, nada se divide", async () => {
    const { execute } = setup([answer("subquestoes", "abcde", 0.99)]);
    const done = await execute(lista());

    expect(structureTally(done.items)).toEqual({ resolved: 0, denied: 1 });
    expect(creates(plan(done.items).steps)).toHaveLength(1);
  });

  it("o recorte vai ao modelo por região; o cache dispensa a pergunta e o recorte na execução seguinte", async () => {
    const cache = memoryCache();
    const first = setup([answer("subquestoes", "abcd", 0.9)], cache);
    await first.execute(lista());
    expect(first.renders).toEqual([1]);

    // Outra execução do mesmo livro: a questão está no mesmo lugar, e a resposta já se pagou.
    const second = setup([], cache);
    const done = await second.execute(lista());
    expect(second.asked).toHaveLength(0);
    expect(second.renders).toHaveLength(0);
    expect(done.calls).toBe(0);
    expect(done.items.find((i) => i.id === "e1")?.metadata["structureOutcome"]).toBe("resolved");
  });

  it("quem já tem veredito para o enunciado atual não é perguntado de novo", async () => {
    const first = setup([answer("subquestoes", "abcd", 0.9)]);
    const done = await first.execute(lista());

    const again = setup([]);
    const result = await again.execute(done.items);
    expect(again.asked).toHaveLength(0);
    expect(result.saved).toHaveLength(0);
  });

  it("o enunciado que mudou depois do veredito: ele não vale mais", async () => {
    const { execute } = setup([answer("subquestoes", "abcd", 0.9)]);
    const done = await execute(lista());
    // Trocar o texto de um item na revisão muda o enunciado que a aprovação monta.
    const editado = done.items.map((i) => (i.id === "id" ? { ...i, reviewedText: "d) 4" } : i));

    const antes = plan(done.items);
    expect(antes.flagged).toEqual([]);
    expect(creates(antes.steps)).toHaveLength(5);

    // O veredito era do enunciado antigo: o novo volta a ser duvidoso, e a IA seria perguntada de novo.
    const depois = doubtfulQuestions({ items: editado, profile });
    expect(depois).toHaveLength(1);
    expect(verdictOf(editado[0]!.metadata, depois[0]!.input.statementLatex)).toBeNull();
    expect(plan(editado).flagged).toMatchObject([{ decision: "doubtful" }]);
  });

  it("falha de rede: nada é gravado, vira aviso, e a questão segue duvidosa", async () => {
    const { execute } = setup([new Error("conexão recusada")]);
    const done = await execute(lista());

    expect(done.saved).toHaveLength(0);
    expect(done.warnings).toHaveLength(1);
    expect(done.warnings[0]).toContain("conexão recusada");
    expect(plan(done.items).flagged).toMatchObject([{ decision: "doubtful" }]);
  });

  it("questão que o texto decide sozinho não vai à IA", async () => {
    const certa = item({ id: "q", key: "Q", kind: "EXERCISE", number: "2", text: "2. Calcule a área do triângulo." });
    const { execute, asked } = setup([]);
    await execute([certa]);
    expect(asked).toHaveLength(0);
  });
});

describe("a passada e a opção de reconhecimento", () => {
  const pass = createStructurePass({ providerId: "fake", model: "m", asker: { ask: async () => null }, cache: memoryCache });

  it("`never` não chama IA nenhuma: a passada de estrutura nem entra na lista", () => {
    const never = passesFor({ structure: pass }, { ...run.settings, recognizeMath: "never" }, false);
    expect(never.some((entry) => "state" in entry && entry.state === "CLASSIFYING_STRUCTURE")).toBe(false);
  });

  it("`auto` e `always` a incluem, depois do reconhecimento matemático", () => {
    for (const recognizeMath of ["auto", "always"] as const) {
      const passes = passesFor({ structure: pass }, { ...run.settings, recognizeMath }, false);
      expect(passes.map((entry) => ("state" in entry ? entry.state : "?"))).toEqual(["CLASSIFYING_STRUCTURE"]);
    }
  });
});
