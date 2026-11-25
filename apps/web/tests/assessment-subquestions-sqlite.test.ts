import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { jsonRequest, paramsOf, seedLibrary } from "./support/assessment-seed";
import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A avaliação com subquestões contra um banco de verdade (ADR 0012): a lista de candidatas, a
 * recusa de tirar a presa, a pontuação lida pela tela e a ordem embaralhada gravada na variante.
 */

let dispose: () => Promise<void>;

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});

afterAll(async () => {
  await dispose();
});

async function routes() {
  return {
    list: await import("../app/api/assessments/route"),
    detail: await import("../app/api/assessments/[assessmentId]/route"),
    questions: await import("../app/api/assessments/[assessmentId]/questions/route"),
    variants: await import("../app/api/assessments/[assessmentId]/variants/route"),
  };
}

type Library = Awaited<ReturnType<typeof seedLibrary>>;

/** Uma questão-pai com `a)`, `b)` (presa), `c)`, `d)` e uma neta `i)` sob a `c)`. */
async function pai(library: Library, shuffleSubquestions = true) {
  const { prisma } = library;
  const parent = await library.question({ type: "DISCURSIVE", statement: "Pai" });
  await prisma.question.update({
    where: { id: parent.questionId },
    data: { shuffleSubquestions, instructionsLatex: "Justifique cada item." },
  });

  const child = async (
    parentNodeId: string,
    sortKey: string,
    label: string,
    extra: { boundToParent?: boolean; answer?: string } = {},
  ) => {
    const question = await prisma.question.create({
      data: {
        type: "DISCURSIVE",
        statementLatex: `Filha ${label}`,
        answerLatex: extra.answer ?? `Resp ${label}`,
        boundToParent: extra.boundToParent ?? false,
      },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: library.publication.id,
        parentId: parentNodeId,
        kind: "QUESTION",
        sortKey,
        originalLabel: label,
        questionId: question.id,
      },
    });
    return { questionId: question.id, nodeId: node.id };
  };

  const a = await child(parent.nodeId, "a0", "a)");
  const b = await child(parent.nodeId, "a1", "b)", { boundToParent: true });
  const c = await child(parent.nodeId, "a2", "c)");
  const d = await child(parent.nodeId, "a3", "d)");
  const neta = await child(c.nodeId, "a0", "i)");
  return { parent, a, b, c, d, neta };
}

async function novaProva(workspaceId: string): Promise<string> {
  const { list } = await routes();
  const response = await list.POST(jsonRequest("POST", { workspaceId, title: "Prova" }));
  return ((await response.json()) as { id: string }).id;
}

const acrescentar = async (assessmentId: string, questionId: string) =>
  (await routes()).questions.POST(jsonRequest("POST", { questionId }), paramsOf({ assessmentId }));

const patch = async (assessmentId: string, body: unknown) =>
  (await routes()).questions.PATCH(jsonRequest("PATCH", body), paramsOf({ assessmentId }));

async function detalhe(assessmentId: string) {
  const { detail } = await routes();
  const response = await detail.GET(jsonRequest("GET"), paramsOf({ assessmentId }));
  return (await response.json()) as {
    items: {
      questionId: string;
      points: number | null;
      totalPoints: number | null;
      pointsOverridden: boolean;
      instructionsLatex: string;
      shuffleSubquestions: boolean;
      subquestions: {
        id: string;
        label: string;
        bound: boolean;
        included: boolean;
        points: number | null;
        ownPoints: number | null;
        underExcluded: boolean;
      }[];
    }[];
  };
}

describe("quem a prova oferece", () => {
  it("**não oferece subquestão avulsa**; a questão-pai e a comum, sim", async () => {
    const library = await seedLibrary("sub-candidatas");
    const { parent, a, neta } = await pai(library);
    const comum = await library.question({ type: "DISCURSIVE", statement: "Comum" });
    const assessmentId = await novaProva(library.workspace.id);

    const { listCandidateQuestions } =
      await import("@modules/assessments/infrastructure/prisma-assessment-repository");
    const ids = (await listCandidateQuestions(assessmentId)).map((candidate) => candidate.id);

    expect(ids).toContain(parent.questionId);
    expect(ids).toContain(comum.questionId);
    expect(ids).not.toContain(a.questionId);
    expect(ids).not.toContain(neta.questionId);
  });

  it("e a rota recusa a subquestão avulsa, para a aba aberta antes", async () => {
    const library = await seedLibrary("sub-recusa-avulsa");
    const { a } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);

    const response = await acrescentar(assessmentId, a.questionId);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe("question_is_subquestion");
  });
});

describe("o que o item diz das subquestões", () => {
  it("lê as filhas em qualquer profundidade, a presa travada e as instruções do pai", async () => {
    const library = await seedLibrary("sub-detalhe");
    const { parent, a, b, c, d, neta } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);
    await patch(assessmentId, { questionId: parent.questionId, points: 8 });

    const { items } = await detalhe(assessmentId);
    const item = items[0]!;

    expect(item.instructionsLatex).toBe("Justifique cada item.");
    expect(item.shuffleSubquestions).toBe(true);
    expect(item.subquestions.map((row) => [row.id, row.label, row.bound, row.included])).toEqual([
      [a.questionId, "a)", false, true],
      [b.questionId, "b)", true, true],
      [c.questionId, "c)", false, true],
      [neta.questionId, "i)", false, true],
      [d.questionId, "d)", false, true],
    ]);
    // 8 pt / 4 filhas diretas; a neta é a única da `c)` e fica com os 2 dela.
    expect(item.subquestions.map((row) => row.points)).toEqual([2, 2, 2, 2, 2]);
    expect(item.totalPoints).toBe(8);
    expect(item.pointsOverridden).toBe(false);
  });

  it("**tirar a presa é recusado** (409) e nada é gravado; tirar a livre vale", async () => {
    const library = await seedLibrary("sub-presa");
    const { parent, b, c } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    const recusa = await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [
        { subquestionId: c.questionId, included: false },
        { subquestionId: b.questionId, included: false },
      ],
    });
    expect(recusa.status).toBe(409);
    expect(((await recusa.json()) as { error: string }).error).toBe("subquestion_bound");
    expect(await library.prisma.assessmentItemSubquestion.count()).toBe(0);

    const ok = await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [{ subquestionId: c.questionId, included: false }],
    });
    expect(ok.status).toBe(200);

    const row = (await detalhe(assessmentId)).items[0]!.subquestions;
    expect(row.find((r) => r.id === c.questionId)?.included).toBe(false);
    // A neta sai junto com a filha, e a tela não a oferece.
    expect(row.find((r) => r.label === "i)")?.underExcluded).toBe(true);
  });

  it("recusa subquestão de outra questão (400) e pontos negativos (400)", async () => {
    const library = await seedLibrary("sub-alheia");
    const { parent } = await pai(library);
    const outra = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    const alheia = await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [{ subquestionId: outra.a.questionId, included: false }],
    });
    expect(alheia.status).toBe(400);

    const negativo = await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [
        { subquestionId: (await detalhe(assessmentId)).items[0]!.subquestions[0]!.id, points: -1 },
      ],
    });
    expect(negativo.status).toBe(400);
  });

  it("pontos próprios: o resto se divide, e se não cabem o item passa a valer a soma", async () => {
    const library = await seedLibrary("sub-pontos");
    const { parent, a, b } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);
    await patch(assessmentId, { questionId: parent.questionId, points: 8 });

    await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [{ subquestionId: a.questionId, points: 5 }],
    });
    let item = (await detalhe(assessmentId)).items[0]!;
    // 8 − 5 = 3, para as três outras diretas (b, c, d).
    expect(item.subquestions.find((r) => r.id === a.questionId)?.points).toBe(5);
    expect(item.subquestions.find((r) => r.id === b.questionId)?.points).toBe(1);
    expect(item.totalPoints).toBe(8);
    expect(item.pointsOverridden).toBe(false);

    await patch(assessmentId, {
      questionId: parent.questionId,
      subquestions: [{ subquestionId: a.questionId, points: 12 }],
    });
    item = (await detalhe(assessmentId)).items[0]!;
    expect(item.totalPoints).toBe(12);
    expect(item.pointsOverridden).toBe(true);
    expect(item.points).toBe(8);
  });

  it("a questão que não está na prova é 404", async () => {
    const library = await seedLibrary("sub-fora");
    const { parent } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);

    const response = await patch(assessmentId, { questionId: parent.questionId, points: 3 });
    expect(response.status).toBe(404);
  });
});

describe("a variante guarda a ordem das subquestões", () => {
  const sortear = async (assessmentId: string, body: Record<string, unknown>) =>
    (await routes()).variants.POST(jsonRequest("POST", body), paramsOf({ assessmentId }));

  it("**o padrão é não embaralhar**: ordem do livro, gravada com o rótulo exibido", async () => {
    const library = await seedLibrary("sub-variante-padrao");
    const { parent, a, b, c, neta, d } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    const response = await sortear(assessmentId, { label: "A", seed: 7 });
    expect(response.status).toBe(201);

    const variant = await library.prisma.assessmentVariant.findFirstOrThrow({
      where: { assessmentId },
      include: { questions: { include: { subquestions: { orderBy: { position: "asc" } } } } },
    });
    expect(variant.shuffleSubquestions).toBe(false);

    const maps = variant.questions[0]!.subquestions;
    const direct = maps.filter((m) => m.parentQuestionId === parent.questionId);
    expect(direct.map((m) => [m.subquestionId, m.displayedLabel, m.position])).toEqual([
      [a.questionId, "a)", 1],
      [b.questionId, "b)", 2],
      [c.questionId, "c)", 3],
      [d.questionId, "d)", 4],
    ]);
    expect(maps.find((m) => m.subquestionId === neta.questionId)?.parentQuestionId).toBe(
      c.questionId,
    );
  });

  it("com a chave: livres trocam, a presa fica na posição do livro, o rótulo segue a nova ordem", async () => {
    const library = await seedLibrary("sub-variante-embaralha");
    const { parent, b, a, c, d } = await pai(library);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    let mudou = false;
    for (let seed = 1; seed <= 20; seed += 1) {
      const response = await sortear(assessmentId, {
        label: `V${seed}`,
        seed,
        shuffleSubquestions: true,
      });
      const body = (await response.json()) as { latex: { STUDENT: string; ANSWER_KEY: string } };

      const variant = await library.prisma.assessmentVariant.findFirstOrThrow({
        where: { assessmentId, label: `V${seed}` },
        include: { questions: { include: { subquestions: { orderBy: { position: "asc" } } } } },
      });
      expect(variant.shuffleSubquestions).toBe(true);

      const direct = variant.questions[0]!.subquestions.filter(
        (m) => m.parentQuestionId === parent.questionId,
      );
      expect(direct[1]?.subquestionId).toBe(b.questionId);
      expect(direct.map((m) => m.displayedLabel)).toEqual(["a)", "b)", "c)", "d)"]);
      expect(direct.map((m) => m.subquestionId).sort()).toEqual(
        [a, b, c, d].map((x) => x.questionId).sort(),
      );

      // O que saiu impresso é o que ficou gravado, e o gabarito cita a mesma letra.
      const first = direct[0]!;
      const textOf = (id: string) =>
        id === a.questionId ? "a)" : id === b.questionId ? "b)" : id === c.questionId ? "c)" : "d)";
      expect(body.latex.STUDENT).toContain(`\\item[{a)}] Filha ${textOf(first.subquestionId)}`);
      expect(body.latex.ANSWER_KEY).toContain(`1~a) & Resp ${textOf(first.subquestionId)}`);
      if (first.subquestionId !== a.questionId) mudou = true;
    }
    expect(mudou).toBe(true);
  });

  it("a tela lê a ordem gravada: rótulo impresso e o do livro; e a subquestão de alternativas as imprime", async () => {
    const library = await seedLibrary("sub-variante-leitura");
    const { parent, a, c } = await pai(library);
    // A `a)` vira múltipla escolha, com alternativas próprias.
    await library.prisma.question.update({
      where: { id: a.questionId },
      data: { type: "MULTIPLE_CHOICE" },
    });
    await library.prisma.questionOption.createMany({
      data: ["A1", "A2", "A3"].map((text, index) => ({
        questionId: a.questionId,
        sortKey: `a${index}`,
        statementLatex: text,
        isCorrect: index === 1,
      })),
    });
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    let shuffled: { label: string; first: string } | null = null;
    for (let seed = 1; seed <= 20 && shuffled === null; seed += 1) {
      const body = (await (
        await sortear(assessmentId, { label: `V${seed}`, seed, shuffleSubquestions: true })
      ).json()) as { latex: { STUDENT: string; TEACHER: string; ANSWER_KEY: string } };
      const first = await library.prisma.assessmentVariantSubquestionMap.findFirstOrThrow({
        where: { variantQuestion: { variant: { assessmentId, label: `V${seed}` } }, position: 1, parentQuestionId: parent.questionId },
      });
      if (first.subquestionId === c.questionId) shuffled = { label: `V${seed}`, first: first.subquestionId };

      for (const text of ["A1", "A2", "A3"]) expect(body.latex.STUDENT).toContain(`\\item ${text}`);
      expect(body.latex.TEACHER).toContain("\\textbf{[X]} A2");
    }
    expect(shuffled).not.toBeNull();

    // As alternativas da subquestão ficam no mapa de alternativas da variante (letra gravada).
    const maps = await library.prisma.assessmentVariantOptionMap.findMany({
      where: { variantQuestion: { variant: { assessmentId, label: shuffled!.label } } },
    });
    expect(maps).toHaveLength(3);

    const { detail } = await routes();
    const read = (await (
      await detail.GET(jsonRequest("GET"), paramsOf({ assessmentId }))
    ).json()) as {
      variants: {
        label: string;
        questions: { subquestions: { displayedLabel: string; bookLabel: string | null; moved: boolean; depth: number }[] }[];
      }[];
    };
    const variant = read.variants.find((entry) => entry.label === shuffled!.label)!;
    const rows = variant.questions[0]!.subquestions;
    expect(rows[0]).toMatchObject({ displayedLabel: "a)", bookLabel: "c)", moved: true, depth: 0 });
    expect(rows.some((row) => row.depth === 1)).toBe(true);
  });

  it("o pai que não permite não embaralha, mesmo com a chave da variante", async () => {
    const library = await seedLibrary("sub-variante-pai-nao");
    const { parent, a } = await pai(library, false);
    const assessmentId = await novaProva(library.workspace.id);
    await acrescentar(assessmentId, parent.questionId);

    for (let seed = 1; seed <= 6; seed += 1) {
      await sortear(assessmentId, { label: "A", seed, shuffleSubquestions: true });
      const first = await library.prisma.assessmentVariantSubquestionMap.findFirstOrThrow({
        where: {
          variantQuestion: { variant: { assessmentId } },
          position: 1,
          parentQuestionId: parent.questionId,
        },
      });
      expect(first.subquestionId).toBe(a.questionId);
    }
  });
});
