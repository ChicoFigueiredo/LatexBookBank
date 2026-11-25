import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { planApproval, type ApprovalInput, type ApprovalStep } from "@modules/scan/domain/approval-plan";
import type { ProposedItem } from "@modules/scan/domain/proposal";
import type { ScanItem } from "@modules/scan/domain/scan-item";

import { createTempDatabase } from "./support/temp-database";
import { seedBookWithSource } from "./support/scan-seed";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A aprovação cria as subquestões (ADR 0012): o exercício com a), b)… vira um nó pai com uma filha
 * por letra, na ordem da letra, a resposta do livro repartida pela mesma letra, e a lista a)–e) com
 * resposta de uma letra vira múltipla escolha. O que o divisor não resolve entra como sempre entrou,
 * marcado "Com problema" (a validação inválida, que é o que o filtro da árvore lê).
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
    reviewState: "APPROVED" as const,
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

/** Pares (letra, texto) tipados: o índice de um array literal vem `string | undefined` neste projeto. */
const pares = (...entries: [string, string][]): [string, string][] => entries;

const plan = (items: readonly ScanItem[], over: Partial<ApprovalInput> = {}) =>
  planApproval({
    items,
    profile: { id: "book-fme-v1", version: 4, defaultQuestionType: "DISCURSIVE" },
    destinationId: null,
    includeSuggested: false,
    existingNodes: [],
    existingAnchors: [],
    ...over,
  });

type CreateNode = Extract<ApprovalStep, { type: "createNode" }>;
const creates = (steps: readonly ApprovalStep[]): CreateNode[] =>
  steps.flatMap((step) => (step.type === "createNode" ? [step] : []));

/** O exercício 1 com os itens na ordem de leitura das colunas do livro: a, d, b, e, c, f. */
function colunas() {
  const box = (y: number) => [{ pageNumber: 1, role: "PRIMARY" as const, box: { x: 0.1, y, width: 0.2, height: 0.03 } }];
  const exercicio = item({
    id: "e1",
    key: "E1",
    kind: "EXERCISE",
    number: "1",
    originalLabel: "1.",
    text: "1. Calcule:\na) item a\nd) item d\nb) item b\ne) item e\nc) item c\nf) item f",
  });
  const itens = ["a", "d", "b", "e", "c", "f"].map((letra, index) =>
    item({
      id: `i${letra}`,
      key: `I:${letra}`,
      kind: "ITEM",
      parentKey: "E1",
      number: letra,
      originalLabel: `${letra})`,
      text: `${letra}) item ${letra}`,
      regions: box(0.2 + index * 0.05),
      sortOrder: index + 1,
    }),
  );
  return { exercicio, itens };
}

describe("o plano da aprovação divide o exercício", () => {
  it("as filhas saem na ordem da letra (a, d, b, e, c, f → a, b, c, d, e, f), com o rótulo do livro", () => {
    const { exercicio, itens } = colunas();
    const { steps, flagged } = plan([exercicio, ...itens]);

    expect(flagged).toEqual([]);
    const [pai, ...filhas] = creates(steps);
    expect(pai?.question?.statementLatex).toBe("Calcule:");
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)", "f)"]);
    expect(filhas.map((filha) => filha.question?.statementLatex)).toEqual(["item a", "item b", "item c", "item d", "item e", "item f"]);
    expect(filhas.every((filha) => filha.parent.type === "planned" && filha.parent.ref === "e1")).toBe(true);
    expect(filhas.every((filha) => filha.question?.type === "DISCURSIVE" && filha.question.boundToParent === false)).toBe(true);
  });

  it("a âncora da filha é a do ITEM da letra; sem ITEM, herda a do pai", () => {
    const { exercicio, itens } = colunas();
    // O ITEM b, que o scan não soube numerar pela letra, não tem âncora para dar: a filha herda a do pai.
    const semLetra = itens.map((candidate) => (candidate.number === "b" ? { ...candidate, number: "2" } : candidate));
    const filhas = creates(plan([exercicio, ...semLetra]).steps).slice(1);
    const porLetra = new Map(filhas.map((filha) => [filha.originalLabel, filha]));
    expect(porLetra.get("a)")?.anchors).toEqual(itens[0]!.regions);
    expect(porLetra.get("d)")?.anchors).toEqual(itens[1]!.regions);
    expect(porLetra.get("b)")?.anchors).toEqual(exercicio.regions);
  });

  it("a resposta do livro se reparte pela mesma letra, e o prefixo fica no pai", () => {
    const { exercicio, itens } = colunas();
    const resposta = item({
      id: "r1",
      key: "R1",
      kind: "ANSWER",
      number: "1",
      originalLabel: "1.",
      text: "1. a) 1 d) 4\nb) 2 e) 5\nc) 3 f) 6",
      metadata: { answersTo: "EXERCISE" },
      sortOrder: 9,
    });
    const { steps } = plan([exercicio, ...itens, resposta]);

    const answer = steps.find((step) => step.type === "setAnswer");
    expect(answer).toMatchObject({
      type: "setAnswer",
      target: { type: "planned", ref: "e1" },
      parts: [
        { label: "a)", answerLatex: "1" },
        { label: "b)", answerLatex: "2" },
        { label: "c)", answerLatex: "3" },
        { label: "d)", answerLatex: "4" },
        { label: "e)", answerLatex: "5" },
        { label: "f)", answerLatex: "6" },
      ],
      parentAnswerLatex: "",
    });
  });

  it("a lista a)–d) cuja resposta é uma letra vira múltipla escolha, mesmo num exercício discursivo", () => {
    const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. Qual a medida de AD?\na) 1\nb) 2\nc) 3\nd) 4" });
    const itens = ["a", "b", "c", "d"].map((letra, index) =>
      item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "E1", number: letra, text: `${letra}) ${index + 1}`, sortOrder: index + 1 }),
    );
    const resposta = item({ id: "r1", key: "R1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. c", metadata: { answersTo: "EXERCISE" }, sortOrder: 9 });
    const { steps } = plan([exercicio, ...itens, resposta]);

    const [pai, ...filhas] = creates(steps);
    expect(filhas).toEqual([]);
    expect(pai?.question).toMatchObject({ type: "MULTIPLE_CHOICE", statementLatex: "Qual a medida de AD?", options: ["1", "2", "3", "4"] });
    // A letra marca a alternativa — e a Resposta fica vazia, como na questão de vestibular.
    expect(steps.find((step) => step.type === "setAnswer")).toMatchObject({ correctLetter: "c", answerLatex: "" });
  });

  it("a resposta que não se reparte fica inteira no pai, o enunciado se divide e a questão vai para 'Com problema'", () => {
    const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. Quais são verdadeiras?\na) um é um\nb) um é dois\nc) dois é dois" });
    const itens = pares(["a", "um é um"], ["b", "um é dois"], ["c", "dois é dois"]).map(([letra, texto]) =>
      item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "E1", number: letra, text: `${letra}) ${texto}`, sortOrder: 1 }),
    );
    const resposta = item({ id: "r1", key: "R1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. a, c", metadata: { answersTo: "EXERCISE" }, sortOrder: 9 });
    const { steps, flagged } = plan([exercicio, ...itens, resposta]);

    const [pai, ...filhas] = creates(steps);
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)"]);
    expect(pai?.question?.flagged).toContain("cita as letras");
    expect(pai?.question?.statementLatex).toBe("Quais são verdadeiras?");
    // As duas marcas duráveis: reestruturada sozinha, e a revisar.
    expect(pai?.question?.marks?.tags).toEqual(["subquestoes-auto", "subquestoes-revisar"]);
    expect(pai?.question?.marks?.invalid).toBe(true);
    expect(flagged).toEqual([{ itemId: "e1", decision: "problem", reason: expect.stringContaining("cita as letras") }]);
    // E a resposta vai inteira ao pai, sem repartir.
    expect(steps.find((step) => step.type === "setAnswer")).toMatchObject({ answerLatex: "a, c", parts: [] });
  });

  it("a lista com cara de múltipla escolha e sem resposta é dúvida, e fica marcada", () => {
    const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. (Uneb-BA) O valor de x é:\na) 0\nb) 1\nc) 2\nd) 3" });
    const itens = ["a", "b", "c", "d"].map((letra, index) =>
      item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "E1", number: letra, text: `${letra}) ${index}`, sortOrder: index + 1 }),
    );
    const { steps, flagged } = plan([exercicio, ...itens]);

    expect(creates(steps)).toHaveLength(1);
    expect(flagged).toMatchObject([{ decision: "doubtful" }]);
    expect(creates(steps)[0]?.question?.flagged).toContain("dúvida");
    expect(creates(steps)[0]?.question?.marks?.tags).toEqual(["subquestoes-revisar"]);
  });

  it("as afirmações I, II, III que as alternativas citam são subquestões presas", () => {
    const questao = item({
      id: "q1",
      key: "Q1",
      kind: "QUESTION",
      number: "1",
      text: "1. (ITA-SP) Das afirmações:\nI. x maior que 1\nII. x menor que 3\nIII. x igual a 2\nÉ(são) verdadeira(s):\na) apenas I\nb) apenas II\nc) apenas III\nd) I e II\ne) II e III",
      metadata: { questionType: "MULTIPLE_CHOICE" },
    });
    const alternativas = pares(["a", "apenas I"], ["b", "apenas II"], ["c", "apenas III"], ["d", "I e II"], ["e", "II e III"]).map(([letra, texto], index) =>
      item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "Q1", number: letra, text: `${letra}) ${texto}`, sortOrder: index + 1 }),
    );
    const { steps } = plan([questao, ...alternativas]);

    const [pai, ...filhas] = creates(steps);
    expect(pai?.question?.type).toBe("MULTIPLE_CHOICE");
    expect(pai?.question?.options).toHaveLength(5);
    expect(filhas.map((filha) => [filha.originalLabel, filha.question?.boundToParent])).toEqual([["I.", true], ["II.", true], ["III.", true]]);
    expect(pai?.question?.statementLatex).not.toContain("maior que 1");
  });

  it("a questão sem partes não muda: nenhuma filha, nenhuma marca", () => {
    const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. Calcule a área do triângulo." });
    const { steps, flagged } = plan([exercicio]);
    expect(creates(steps)).toHaveLength(1);
    expect(creates(steps)[0]?.question).toMatchObject({ boundToParent: false, flagged: null });
    expect(flagged).toEqual([]);
  });

  it("a figura de 'determine x nos casos: a) b)' vai à filha da letra", () => {
    const exercicio = item({ id: "e1", key: "E1", kind: "EXERCISE", number: "1", text: "1. Determine x nos casos:\na)\nb)" });
    const itens = ["a", "b"].map((letra, index) =>
      item({ id: `i${letra}`, key: `I:${letra}`, kind: "ITEM", parentKey: "E1", number: letra, text: `${letra})`, sortOrder: index + 1 }),
    );
    const figuras = [1, 2].map((n) =>
      item({
        id: `f${n}`,
        key: `F:${n}`,
        kind: "FIGURE",
        parentKey: "E1",
        sortOrder: 10 + n,
        metadata: { figureLatexName: `fig${n}.pdf`, figureAsset: `asset${n}`, widthFraction: 0.3 },
      }),
    );
    const { steps } = plan([exercicio, ...itens, ...figuras]);

    const [pai, ...filhas] = creates(steps);
    expect(pai?.question?.statementLatex).toBe("Determine x nos casos:");
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)"]);
    // Cada figura entra no enunciado da filha, uma vez, e o arquivo é do pai (que compõe as filhas).
    const appended = steps.flatMap((step) => (step.type === "appendStatement" ? [step] : []));
    expect(appended.map((step) => [step.target, step.assetsTo])).toEqual([
      [{ type: "planned", ref: "e1#0" }, { type: "planned", ref: "e1" }],
      [{ type: "planned", ref: "e1#1" }, { type: "planned", ref: "e1" }],
    ]);
    expect(appended[0]?.latex).toContain("fig1.pdf");
  });
});

describe("a subquestão no acervo", () => {
  let dispose: () => Promise<void>;
  beforeAll(async () => {
    dispose = (await createTempDatabase()).dispose;
  });
  afterAll(async () => {
    await dispose();
  });

  async function approveItems(slug: string, build: (proposed: (over: Partial<ProposedItem> & Pick<ProposedItem, "key" | "kind" | "text">) => ProposedItem) => ProposedItem[]) {
    const { prisma, publication } = await seedBookWithSource("book-a.pdf", slug);
    const { PrismaScanStore } = await import("@modules/scan/infrastructure/prisma-scan-store");
    const { PrismaScanApproval } = await import("@modules/scan/infrastructure/prisma-scan-approval");
    const { approveScan } = await import("@modules/scan/application/approve-scan");
    const store = new PrismaScanStore();
    const source = await prisma.asset.findFirstOrThrow({ where: { publicationId: publication.id } });
    const run = await store.createRun({
      workspaceId: publication.workspaceId,
      publicationId: publication.id,
      sourceAssetId: source.id,
      profileId: "book-fme-v1",
      profileVersion: 4,
      profileSnapshot: null,
      engineVersion: "teste",
      settings: { pageFrom: 1, pageTo: 2, recognizeMath: "never" } as never,
      runKey: slug,
      inheritedFromRunId: null,
      pageFrom: 1,
      pageTo: 2,
    });
    await store.updateRun(run.id, { state: "READY_FOR_REVIEW" });

    let row = 0;
    const proposed = (over: Partial<ProposedItem> & Pick<ProposedItem, "key" | "kind" | "text">): ProposedItem => ({
      parentKey: null,
      originalLabel: null,
      number: null,
      title: null,
      pageNumber: 1,
      printedPage: null,
      regions: [{ pageNumber: 1, role: "PRIMARY", box: { x: 0.1, y: 0.05 + 0.04 * row++, width: 0.5, height: 0.03 } }],
      latex: null,
      needsMath: false,
      confidence: 0.9,
      confidenceParts: {},
      evidence: [],
      diagnostic: null,
      metadata: {},
      reviewState: "AUTO_ACCEPTABLE",
      ...over,
    });
    await store.replaceItems(run.id, build(proposed));
    const result = await approveScan({ store, writer: new PrismaScanApproval() }, { runId: run.id, destinationId: null, includeSuggested: true });
    return { prisma, publication, ...result };
  }

  const childrenOf = (prisma: Awaited<ReturnType<typeof approveItems>>["prisma"], publicationId: string, label: string) =>
    prisma.documentNode.findFirstOrThrow({ where: { publicationId, kind: "QUESTION", originalLabel: label, parentId: null }, select: { id: true } }).then((parent) =>
      prisma.documentNode.findMany({
        where: { parentId: parent.id, kind: "QUESTION" },
        orderBy: { sortKey: "asc" },
        select: {
          originalLabel: true,
          createdByScanRunId: true,
          anchors: { select: { sourceAnchor: { select: { yNormalized: true } } } },
          question: { select: { statementLatex: true, answerLatex: true, solutionLatex: true, boundToParent: true, validationStatus: true, status: true } },
        },
      }),
    );

  it("o exercício vira pai e filhas na ordem da letra, com a resposta repartida e a âncora do ITEM", async () => {
    const { prisma, publication, summary, skipped, flagged } = await approveItems("subquestoes-colunas", (proposed) => [
      proposed({ key: "E:1", kind: "EXERCISE", number: "1", originalLabel: "1.", text: "1. Calcule:\na) item a\nd) item d\nb) item b\ne) item e\nc) item c\nf) item f" }),
      ...["a", "d", "b", "e", "c", "f"].map((letra) =>
        proposed({ key: `I:${letra}`, kind: "ITEM", parentKey: "E:1", number: letra, originalLabel: `${letra})`, text: `${letra}) item ${letra}` }),
      ),
      proposed({ key: "A:1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. a) 1 d) 4\nb) 2 e) 5\nc) 3 f) 6", pageNumber: 2, metadata: { answersTo: "EXERCISE" } }),
    ]);

    expect(skipped).toEqual([]);
    expect(flagged).toEqual([]);
    expect(summary).toMatchObject({ createdNodes: 7, createdQuestions: 7, subquestions: 6, answers: 1, flaggedQuestions: 0 });

    const filhas = await childrenOf(prisma, publication.id, "1");
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)", "d)", "e)", "f)"]);
    expect(filhas.map((filha) => filha.question?.answerLatex)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(filhas.map((filha) => filha.question?.statementLatex)).toEqual(["item a", "item b", "item c", "item d", "item e", "item f"]);
    expect(filhas.every((filha) => filha.question?.status === "DRAFT" && filha.question.boundToParent === false)).toBe(true);
    expect(filhas.every((filha) => filha.createdByScanRunId !== null)).toBe(true);
    // Cada filha tem a âncora do seu ITEM, e não a do pai: seis posições diferentes.
    expect(filhas.every((filha) => filha.anchors.length === 1)).toBe(true);
    expect(new Set(filhas.map((filha) => filha.anchors[0]?.sourceAnchor.yNormalized)).size).toBe(6);

    const pai = await prisma.question.findFirstOrThrow({ where: { node: { publicationId: publication.id, originalLabel: "1", parentId: null } } });
    expect(pai.statementLatex).toBe("Calcule:");
    expect(pai.answerLatex).toBe("");
    expect(pai.validationStatus).toBe("UNVALIDATED");
  });

  it("a lista a)–d) com resposta de uma letra nasce múltipla escolha, com a alternativa marcada", async () => {
    const { prisma, publication } = await approveItems("subquestoes-alternativas", (proposed) => [
      proposed({ key: "E:1", kind: "EXERCISE", number: "1", originalLabel: "1.", text: "1. Qual a medida de AD?\na) 1\nb) 2\nc) 3\nd) 4" }),
      ...["a", "b", "c", "d"].map((letra, index) =>
        proposed({ key: `I:${letra}`, kind: "ITEM", parentKey: "E:1", number: letra, originalLabel: `${letra})`, text: `${letra}) ${index + 1}` }),
      ),
      proposed({ key: "A:1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. c", pageNumber: 2, metadata: { answersTo: "EXERCISE" } }),
    ]);

    const questao = await prisma.question.findFirstOrThrow({
      where: { node: { publicationId: publication.id, originalLabel: "1" } },
      select: { type: true, statementLatex: true, answerLatex: true, options: { orderBy: { sortKey: "asc" }, select: { statementLatex: true, isCorrect: true } } },
    });
    expect(questao.type).toBe("MULTIPLE_CHOICE");
    expect(questao.statementLatex).toBe("Qual a medida de AD?");
    expect(questao.answerLatex).toBe("");
    expect(questao.options.map((option) => [option.statementLatex, option.isCorrect])).toEqual([
      ["1", false],
      ["2", false],
      ["3", true],
      ["4", false],
    ]);
  });

  it("a que o divisor só separa pela metade divide o enunciado, guarda a resposta inteira no pai e deixa marcas duráveis", async () => {
    const { prisma, publication, summary, flagged } = await approveItems("subquestoes-problema", (proposed) => [
      proposed({ key: "E:1", kind: "EXERCISE", number: "1", originalLabel: "1.", text: "1. Quais são verdadeiras?\na) um é um\nb) um é dois\nc) dois é dois" }),
      ...pares(["a", "um é um"], ["b", "um é dois"], ["c", "dois é dois"]).map(([letra, texto]) =>
        proposed({ key: `I:${letra}`, kind: "ITEM", parentKey: "E:1", number: letra, originalLabel: `${letra})`, text: `${letra}) ${texto}` }),
      ),
      proposed({ key: "A:1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. a, c", pageNumber: 2, metadata: { answersTo: "EXERCISE" } }),
    ]);

    expect(summary).toMatchObject({ createdNodes: 4, subquestions: 3, flaggedQuestions: 1 });
    expect(flagged).toMatchObject([{ decision: "problem" }]);
    const questao = await prisma.question.findFirstOrThrow({
      where: { node: { publicationId: publication.id, originalLabel: "1", parentId: null } },
      include: { tags: { select: { tag: { select: { name: true } } } } },
    });
    // `hasProblem` da árvore: `validationStatus === "INVALID"`.
    expect(questao.validationStatus).toBe("INVALID");
    expect(questao.statementLatex).toBe("Quais são verdadeiras?");
    expect(questao.answerLatex).toBe("a, c");
    expect(questao.tags.map((link) => link.tag.name).sort()).toEqual(["subquestoes-auto", "subquestoes-revisar"]);

    // O motivo fica na história da questão, com origem de sistema.
    const revisoes = await prisma.revision.findMany({ where: { entityType: "QUESTION", entityId: questao.id } });
    expect(revisoes).toHaveLength(1);
    expect(revisoes[0]).toMatchObject({ origin: "SYSTEM" });
    expect(revisoes[0]?.summary).toContain("cita as letras");
    expect(revisoes[0]?.summary).toContain("Aprovação do scan");

    const filhas = await childrenOf(prisma, publication.id, "1");
    expect(filhas.map((filha) => filha.originalLabel)).toEqual(["a)", "b)", "c)"]);
  });

  it("a questão-pai que começa direto na primeira letra não dá 'sem enunciado'", async () => {
    const { prisma, publication } = await approveItems("subquestoes-pai-vazio", (proposed) => [
      proposed({ key: "E:1", kind: "EXERCISE", number: "1", originalLabel: "1.", text: "1.\na) item a\nb) item b" }),
      ...["a", "b"].map((letra) =>
        proposed({ key: `I:${letra}`, kind: "ITEM", parentKey: "E:1", number: letra, originalLabel: `${letra})`, text: `${letra}) item ${letra}` }),
      ),
    ]);

    const pai = await prisma.question.findFirstOrThrow({ where: { node: { publicationId: publication.id, originalLabel: "1", parentId: null } } });
    expect(pai.statementLatex).toBe("");
    const { questionForValidation } = await import("@modules/questions/infrastructure/prisma-validation-writer");
    const { evaluateQuestion } = await import("@modules/questions/application/validate-question");
    const forPlugin = await questionForValidation(pai.id);
    expect(forPlugin?.hasSubquestions).toBe(true);
    expect(evaluateQuestion(forPlugin!).issues.map((issue) => issue.code)).not.toContain("statement_empty");
  });

  it("as afirmações citadas pelas alternativas nascem presas, na ordem do livro", async () => {
    const { prisma, publication } = await approveItems("subquestoes-presas", (proposed) => [
      proposed({
        key: "Q:1",
        kind: "QUESTION",
        number: "1",
        originalLabel: "1.",
        text: "1. (ITA-SP) Das afirmações:\nI. x maior que 1\nII. x menor que 3\nIII. x igual a 2\nÉ(são) verdadeira(s):\na) apenas I\nb) apenas II\nc) apenas III\nd) I e II\ne) II e III",
        metadata: { questionType: "MULTIPLE_CHOICE" },
      }),
      ...pares(["a", "apenas I"], ["b", "apenas II"], ["c", "apenas III"], ["d", "I e II"], ["e", "II e III"]).map(([letra, texto]) =>
        proposed({ key: `I:${letra}`, kind: "ITEM", parentKey: "Q:1", number: letra, originalLabel: `${letra})`, text: `${letra}) ${texto}` }),
      ),
      proposed({ key: "A:1", kind: "ANSWER", number: "1", originalLabel: "1.", text: "1. d", pageNumber: 2, metadata: { answersTo: "QUESTION" } }),
    ]);

    const filhas = await childrenOf(prisma, publication.id, "1");
    expect(filhas.map((filha) => [filha.originalLabel, filha.question?.boundToParent])).toEqual([["I.", true], ["II.", true], ["III.", true]]);
    const pai = await prisma.question.findFirstOrThrow({
      where: { node: { publicationId: publication.id, originalLabel: "1", parentId: null } },
      select: { options: { orderBy: { sortKey: "asc" }, select: { isCorrect: true } } },
    });
    expect(pai.options.map((option) => option.isCorrect)).toEqual([false, false, false, true, false]);
  });
});
