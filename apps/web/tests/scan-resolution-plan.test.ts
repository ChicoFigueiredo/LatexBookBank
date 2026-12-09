import { describe, expect, it } from "vitest";

import {
  planResolutionApproval,
  type ResolvableQuestion,
  type ResolvedBook,
} from "@modules/scan/domain/resolution-approval-plan";
import {
  RESOLUTION_MARK,
  joinResolution,
  planResolutionRevert,
  withoutResolution,
} from "@modules/scan/domain/resolution-write";
import type { ScanItem } from "@modules/scan/domain/scan-item";

/**
 * A aprovação cruzada do livro de resoluções (ADR 0013), no plano puro: qual questão recebe cada
 * resolução, o que vai para o pai e o que vai para cada subquestão, e o que não se escreve.
 */

const region = { pageNumber: 8, role: "PRIMARY" as const, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } };

const base = {
  parentKey: null,
  originalLabel: null,
  title: null,
  pageNumber: 8,
  printedPage: null,
  regions: [region],
  latex: null,
  needsMath: false,
  confidence: 0.9,
  confidenceParts: {},
  evidence: [],
  diagnostic: null,
  metadata: {},
  sortOrder: 0,
  reviewedText: null,
  reviewedLatex: null,
  origin: "SCAN" as const,
  aiDecision: null,
  mathResult: null,
  documentNodeId: null,
  approvedAt: null,
  reviewState: "APPROVED" as const,
};

let counter = 0;
function item(over: Partial<ScanItem> & Pick<ScanItem, "kind" | "text">): ScanItem {
  counter++;
  return {
    ...base,
    id: `i${counter}`,
    key: `k${counter}`,
    number: null,
    sortOrder: counter,
    proposed: { kind: over.kind, parentKey: null, title: null, originalLabel: null, number: null, regions: [region], text: over.text, latex: null, confidence: 0.9 },
    ...over,
  } as ScanItem;
}

const resolution = (number: string, text: string, over: Partial<ScanItem> = {}) =>
  item({ kind: "RESOLUTION", number, originalLabel: `${number}.`, text: `${number}.\n${text}`, metadata: { chapter: "II" }, ...over });

const question = (label: string, over: Partial<ResolvableQuestion> = {}): ResolvableQuestion => ({
  nodeId: `n${label}`,
  questionId: `q${label}`,
  label,
  chapter: "II",
  inExercises: true,
  solutionLatex: "",
  children: [],
  ...over,
});

const child = (parent: string, letter: string, solutionLatex = "") => ({
  nodeId: `n${parent}${letter}`,
  questionId: `q${parent}${letter}`,
  label: `${letter})`,
  solutionLatex,
});

const book = (...questions: ResolvableQuestion[]): ResolvedBook => ({ publicationId: "pub-original", title: "Vol. 1", questions });

const plan = (items: readonly ScanItem[], resolved: ResolvedBook | null, includeSuggested = false) =>
  planResolutionApproval({ items, includeSuggested, resolved });

describe("a junção na Resolução", () => {
  it("vazia, grava o texto sob a marca; com resolução, junta depois dela", () => {
    expect(joinResolution("", "texto")).toBe(`${RESOLUTION_MARK}\n\ntexto`);
    expect(joinResolution("A conta é 2 + 2.", "texto")).toBe(`A conta é 2 + 2.\n\n${RESOLUTION_MARK}\n\ntexto`);
  });

  it("não duplica: onde a marca já está, nada entra", () => {
    const feita = joinResolution("antes", "texto");
    expect(joinResolution(feita, "outro")).toBe(feita);
  });

  it("retirar volta ao que havia — a vazia, a vazio", () => {
    expect(withoutResolution(joinResolution("antes", "texto"))).toBe("antes");
    expect(withoutResolution(joinResolution("", "texto"))).toBe("");
    expect(withoutResolution("sem marca")).toBe("sem marca");
  });
});

describe("planResolutionApproval", () => {
  it("casa o número com a questão do exercício e escreve a resolução sob a marca", () => {
    const resolved = book(question("48"), question("49"));
    const result = plan([resolution("48", "Então n(A) = 12.")], resolved);

    expect(result.skipped).toEqual([]);
    expect(result.steps).toHaveLength(1);
    const step = result.steps[0]!;
    expect(step.nodeId).toBe("n48");
    expect(step.parts).toHaveLength(1);
    expect(step.parts[0]).toMatchObject({ nodeId: "n48", questionId: "q48", label: "48" });
    // Sem o número do livro, e com a marca na frente.
    expect(step.parts[0]!.piece).toBe("Então n(A) = 12.");
    expect(step.parts[0]!.solutionLatex).toBe(`${RESOLUTION_MARK}\n\nEntão n(A) = 12.`);
    expect(step.flagged).toBeNull();
    // A âncora é de papel SOLUTION: nasce na página do livro de resoluções.
    expect(step.parts[0]!.anchors.map((anchor) => anchor.role)).toEqual(["SOLUTION"]);
  });

  it("junta à resolução que a questão já tinha", () => {
    const result = plan([resolution("48", "texto novo")], book(question("48", { solutionLatex: "a do livro" })));
    expect(result.steps[0]!.parts[0]!.solutionLatex).toBe(`a do livro\n\n${RESOLUTION_MARK}\n\ntexto novo`);
  });

  it("idempotente: a questão que já tem a marca não recebe de novo", () => {
    const feita = joinResolution("", "texto");
    const result = plan([resolution("48", "texto")], book(question("48", { solutionLatex: feita })));
    expect(result.steps).toEqual([]);
    expect(result.skipped).toEqual([{ itemId: expect.any(String), reason: expect.stringContaining("já tem") }]);
  });

  it("o número de vestibular não é o do exercício: só a zona de exercícios casa", () => {
    // O vol. 1 tem o exercício 48 e a questão de vestibular 48.
    const resolved = book(question("48", { inExercises: false, nodeId: "vest" }), question("48", { nodeId: "ex", questionId: "qex" }));
    const result = plan([resolution("48", "texto")], resolved);
    expect(result.steps[0]!.nodeId).toBe("ex");

    const soVestibular = plan([resolution("48", "texto")], book(question("48", { inExercises: false })));
    expect(soVestibular.steps).toEqual([]);
    expect(soVestibular.skipped[0]!.reason).toMatch(/vestibular/);
  });

  it("o capítulo desempata quando o número se repete", () => {
    const resolved = book(
      question("6", { nodeId: "a", questionId: "qa", chapter: "I" }),
      question("6", { nodeId: "b", questionId: "qb", chapter: "II" }),
    );
    const result = plan([resolution("6", "texto", { metadata: { chapter: "II" } })], resolved);
    expect(result.steps[0]!.nodeId).toBe("b");

    const semCapitulo = plan([resolution("6", "texto", { metadata: {} })], resolved);
    expect(semCapitulo.steps).toEqual([]);
    expect(semCapitulo.skipped[0]!.reason).toMatch(/2 exercícios 6/);
  });

  it("resolução sem questão de mesmo número não escreve nada e diz por quê", () => {
    const result = plan([resolution("700", "texto")], book(question("48")));
    expect(result.steps).toEqual([]);
    expect(result.skipped).toEqual([{ itemId: expect.any(String), reason: expect.stringContaining("não há exercício 700") }]);
  });

  it("o mesmo número lido duas vezes não escreve nenhum dos dois", () => {
    const result = plan([resolution("48", "um"), resolution("48", "dois")], book(question("48")));
    expect(result.steps).toEqual([]);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped[0]!.reason).toMatch(/mais de uma resolução 48/);
  });

  it("sem livro resolvido, recusa tudo: a publicação não diz qual livro resolve", () => {
    const result = plan([resolution("48", "texto")], null);
    expect(result.steps).toEqual([]);
    expect(result.skipped[0]!.reason).toMatch(/não diz qual livro resolve/);
  });

  it("só entra o que foi aceito — e o sugerido, em lote", () => {
    const resolved = book(question("48"), question("49"));
    const items = [
      resolution("48", "um", { reviewState: "NEEDS_REVIEW" }),
      resolution("49", "dois", { reviewState: "AUTO_ACCEPTABLE" }),
    ];
    expect(plan(items, resolved).steps).toEqual([]);
    expect(plan(items, resolved, true).steps.map((step) => step.number)).toEqual(["49"]);
  });

  it("o rótulo impresso capítulo.número (Young e Freedman) casa pelo número, dentro do grupo do capítulo", () => {
    // As três listas do capítulo (Exercises, Problems, Challenge) levam o mesmo grupo "2", e a numeração é contínua.
    const resolved = book(
      question("2.15", { group: "2", inExercises: false }),
      question("2.16.", { group: "2", inExercises: false }),
      question("3.15", { group: "3", inExercises: false }),
    );
    const items = [
      resolution("15", "do capítulo 2", { originalLabel: "2.15.", metadata: { resolutionGroup: "2", chapter: "2" } }),
      resolution("15", "do capítulo 3", { originalLabel: "3.15.", key: "RESOLUTION:3:15", metadata: { resolutionGroup: "3", chapter: "3" } }),
      resolution("99", "sem questão", { originalLabel: "2.99.", key: "RESOLUTION:2:99", metadata: { resolutionGroup: "2", chapter: "2" } }),
    ];
    const result = plan(items, resolved);
    expect(result.steps.map((step) => [step.number, step.nodeId])).toEqual([
      ["2-15", "n2.15"],
      ["3-15", "n3.15"],
    ]);
    expect(result.skipped.map((entry) => entry.reason)).toEqual([expect.stringMatching(/não tem o item 99/)]);
  });

  describe("as letras", () => {
    const texto = "Antes das letras.\n\na) 12\n\nb) 34\n\nc) 56";

    it("a letra vai à subquestão do mesmo rótulo; o que vem antes fica no pai", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b"), child("60", "c")] }));
      const result = plan([resolution("60", texto)], resolved);

      expect(result.flagged).toEqual([]);
      const parts = result.steps[0]!.parts;
      expect(parts.map((part) => [part.nodeId, part.piece])).toEqual([
        ["n60", "Antes das letras."],
        ["n60a", "12"],
        ["n60b", "34"],
        ["n60c", "56"],
      ]);
      expect(parts.map((part) => part.label)).toEqual(["60", "60 a)", "60 b)", "60 c)"]);
    });

    it("resolução só de letras: o pai não recebe nada", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b")] }));
      const result = plan([resolution("60", "a) 12\n\nb) 34")], resolved);
      expect(result.steps[0]!.parts.map((part) => part.nodeId)).toEqual(["n60a", "n60b"]);
    });

    it("a letra que a resolução não traz fica como está", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b"), child("60", "c")] }));
      const result = plan([resolution("60", "a) 12\n\nb) 34")], resolved);
      expect(result.flagged).toEqual([]);
      expect(result.steps[0]!.parts.map((part) => part.nodeId)).toEqual(["n60a", "n60b"]);
    });

    it("a letra que a questão não tem: o texto fica inteiro no pai e a questão vai para Com problema", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b")] }));
      const result = plan([resolution("60", "a) 12\n\nb) 34\n\nc) 56")], resolved);

      const step = result.steps[0]!;
      expect(step.parts.map((part) => part.nodeId)).toEqual(["n60"]);
      expect(step.parts[0]!.piece).toContain("c) 56");
      expect(step.flagged).toMatch(/letra c/);
      expect(result.flagged).toEqual([{ itemId: step.itemIds[0], decision: "problem", reason: step.flagged }]);
    });

    it("a questão tem letras e a resolução não: texto inteiro no pai, Com problema", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b")] }));
      const result = plan([resolution("60", "Como x = 2, a conta fecha.")], resolved);
      expect(result.steps[0]!.parts.map((part) => part.nodeId)).toEqual(["n60"]);
      expect(result.steps[0]!.flagged).toMatch(/não traz as letras/);
    });

    it("a questão sem subquestões leva o texto com as letras dentro, sem problema", () => {
      const result = plan([resolution("60", texto)], book(question("60")));
      expect(result.steps[0]!.parts).toHaveLength(1);
      expect(result.steps[0]!.parts[0]!.piece).toContain("b) 34");
      expect(result.steps[0]!.flagged).toBeNull();
    });

    it("a subquestão que já tem a marca é pulada, e as outras entram", () => {
      const feita = joinResolution("", "12");
      const resolved = book(question("60", { children: [child("60", "a", feita), child("60", "b")] }));
      const result = plan([resolution("60", "a) 12\n\nb) 34")], resolved);
      expect(result.steps[0]!.parts.map((part) => part.nodeId)).toEqual(["n60b"]);
      expect(result.steps[0]!.notes.join(" ")).toMatch(/60 a\) já tem/);
    });

    it("a âncora da letra é a do subitem que o scan achou, e a figura vai ao pai", () => {
      const resolved = book(question("60", { children: [child("60", "a"), child("60", "b")] }));
      const main = resolution("60", "a) 12\n\nb) 34");
      const itemA = item({
        kind: "ITEM",
        number: "a",
        originalLabel: "a)",
        parentKey: main.key,
        text: "a) 12",
        regions: [{ pageNumber: 9, role: "PRIMARY", box: { x: 0.2, y: 0.5, width: 0.3, height: 0.05 } }],
      });
      const figure = item({ kind: "FIGURE", parentKey: main.key, text: "", metadata: { figureAsset: "asset-1" } });
      const result = plan([main, itemA, figure], resolved);
      const step = result.steps[0]!;
      expect(step.parts[0]!.anchors[0]).toMatchObject({ pageNumber: 9, role: "SOLUTION" });
      expect(step.parts[1]!.anchors[0]).toMatchObject({ pageNumber: 8, role: "SOLUTION" });
      expect(step.cropAssetIds).toEqual(["asset-1"]);
      expect(step.ownerQuestionId).toBe("q60");
      expect(step.itemIds).toEqual([main.id, itemA.id, figure.id]);
    });
  });
});

describe("as figuras sem dono", () => {
  const chapter = (number: string) =>
    item({ kind: "CHAPTER", number, originalLabel: `CAPÍTULO ${number}`, text: `CAPÍTULO ${number}` });
  const figure = (parentKey: string | null, page: number, over: Partial<ScanItem> = {}) =>
    item({ kind: "FIGURE", parentKey, pageNumber: page, text: "", metadata: { figureAsset: `asset-${page}` }, ...over });

  it("a figura sob o capítulo, sem resolução que a abra, fica de fora e diz por quê", () => {
    const cap = chapter("XV");
    const orphan = figure(cap.key, 126);
    const result = plan([resolution("48", "texto"), cap, orphan], book(question("48")));

    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]!.itemIds).not.toContain(orphan.id);
    expect(result.skipped).toEqual([
      { itemId: orphan.id, reason: expect.stringMatching(/figura da p\. 126.*capítulo XV.*nenhuma resolução/) },
    ]);
  });

  it("a figura de uma resolução que não foi escrita herda o motivo dela", () => {
    const main = resolution("700", "texto");
    const orphan = figure(main.key, 9);
    const result = plan([main, orphan], book(question("48")));

    expect(result.skipped.map((entry) => entry.itemId)).toEqual([main.id, orphan.id]);
    expect(result.skipped[1]!.reason).toMatch(/figura da p\. 9.*resolução 700.*não há exercício 700/);
  });

  it("a figura de uma resolução já aprovada, que não a levou, diz que a resolução já entrou sem ela", () => {
    const main = resolution("48", "texto", { documentNodeId: "n48" });
    const late = figure(main.key, 9);
    const result = plan([main, late], book(question("48")));

    expect(result.steps).toEqual([]);
    expect(result.skipped).toEqual([{ itemId: late.id, reason: expect.stringMatching(/figura da p\. 9.*resolução 48.*já foi aprovada/) }]);
  });

  it("a figura rejeitada, a já aprovada e a que a resolução escrita leva não entram na lista", () => {
    const main = resolution("48", "texto");
    const own = figure(main.key, 8);
    const cap = chapter("II");
    const rejected = figure(cap.key, 9, { reviewState: "REJECTED" });
    const done = figure(cap.key, 10, { documentNodeId: "n-fig" });
    const result = plan([main, own, cap, rejected, done], book(question("48")));

    expect(result.steps).toHaveLength(1);
    expect(result.skipped).toEqual([]);
  });

  it("sem livro resolvido, a figura também é recusada, com o motivo", () => {
    const cap = chapter("XV");
    const orphan = figure(cap.key, 126);
    const result = plan([cap, orphan], null);

    expect(result.skipped).toEqual([{ itemId: orphan.id, reason: expect.stringContaining("figura da p. 126") }]);
  });

  it("a figura solta, sem pai nenhum, também diz que não tem resolução", () => {
    const loose = figure(null, 5);
    const result = plan([resolution("48", "texto"), loose], book(question("48")));

    expect(result.skipped).toEqual([{ itemId: loose.id, reason: expect.stringMatching(/figura da p\. 5.*nenhuma resolução/) }]);
  });
});

describe("planResolutionRevert", () => {
  const written = (label: string, editedAfter: boolean) => ({
    questionId: `q${label}`,
    nodeId: `n${label}`,
    label,
    solutionLatex: joinResolution("antes", "texto"),
    editedAfter,
  });

  it("tira o trecho da questão que ninguém editou e recusa a que foi editada à mão", () => {
    const result = planResolutionRevert([written("48", false), written("49", true)]);
    expect(result.revert).toEqual([{ questionId: "q48", nodeId: "n48", solutionLatex: "antes" }]);
    expect(result.refused).toEqual([
      { questionId: "q49", nodeId: "n49", label: "49", reason: expect.stringContaining("editada à mão") },
    ]);
  });
});
