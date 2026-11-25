import { describe, expect, it } from "vitest";

import { createPrng } from "@modules/assessments/domain/prng";
import {
  allocatePoints,
  assertValidExceptions,
  BoundSubquestionError,
  indexExceptions,
  InvalidSubquestionPointsError,
  onlyExceptions,
  planSubquestionOrder,
  UnknownSubquestionError,
  type SubquestionContent,
  type SubquestionParent,
} from "@modules/assessments/domain/subquestion-plan";
import { buildVariant, fingerprint } from "@modules/assessments/domain/variant";

/**
 * As subquestões numa avaliação (ADR 0012): quem entra, em que ordem, com que rótulo e com
 * quantos pontos.
 */

const sub = (
  id: string,
  label: string | null,
  extra: Partial<SubquestionContent> = {},
): SubquestionContent => ({
  id,
  originalLabel: label,
  boundToParent: false,
  shuffleSubquestions: false,
  instructionsLatex: "",
  statementLatex: `Texto ${id}`,
  solutionLatex: "",
  answerLatex: "",
  subquestions: [],
  ...extra,
});

const parent = (
  subquestions: readonly SubquestionContent[],
  shuffleSubquestions = true,
): SubquestionParent => ({ id: "pai", shuffleSubquestions, subquestions });

const letters = [sub("a", "a)"), sub("b", "b)"), sub("c", "c)"), sub("d", "d)"), sub("e", "e)")];

const ids = (entries: readonly { subquestionId: string }[]) =>
  entries.map((entry) => entry.subquestionId);

describe("a ordem impressa das subquestões", () => {
  it("sem a chave da variante, é a ordem do livro com os rótulos do livro", () => {
    const plan = planSubquestionOrder(parent(letters), indexExceptions([]), false, createPrng(1));

    expect(ids(plan)).toEqual(["a", "b", "c", "d", "e"]);
    expect(plan.map((entry) => entry.displayedLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
    expect(plan.map((entry) => entry.position)).toEqual([1, 2, 3, 4, 5]);
  });

  it("só embaralha quando o pai permite, mesmo com a chave da variante ligada", () => {
    const plan = planSubquestionOrder(
      parent(letters, false),
      indexExceptions([]),
      true,
      createPrng(7),
    );
    expect(ids(plan)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("embaralha com o pai e a variante, e **o rótulo é a projeção da nova ordem**", () => {
    const plan = planSubquestionOrder(parent(letters), indexExceptions([]), true, createPrng(7));

    expect(ids(plan)).not.toEqual(["a", "b", "c", "d", "e"]);
    expect([...ids(plan)].sort()).toEqual(["a", "b", "c", "d", "e"]);
    // O `c)` do livro pode ser o primeiro da prova, e então sai `a)`.
    expect(plan.map((entry) => entry.displayedLabel)).toEqual(["a)", "b)", "c)", "d)", "e)"]);
  });

  it("a mesma seed dá a mesma ordem; outra seed pode dar outra", () => {
    const run = (seed: number) =>
      ids(planSubquestionOrder(parent(letters), indexExceptions([]), true, createPrng(seed)));

    expect(run(99)).toEqual(run(99));
    const outras = new Set([1, 2, 3, 4, 5, 6].map((seed) => run(seed).join("")));
    expect(outras.size).toBeGreaterThan(1);
  });

  it("**as presas ficam na posição do livro**; as livres se embaralham entre as que sobram", () => {
    const children = [
      sub("a", "a)"),
      sub("b", "b)", { boundToParent: true }),
      sub("c", "c)"),
      sub("d", "d)"),
      sub("e", "e)", { boundToParent: true }),
    ];

    for (let seed = 1; seed <= 25; seed += 1) {
      const order = ids(
        planSubquestionOrder(parent(children), indexExceptions([]), true, createPrng(seed)),
      );
      expect(order[1]).toBe("b");
      expect(order[4]).toBe("e");
      expect([order[0], order[2], order[3]].sort()).toEqual(["a", "c", "d"]);
    }
  });

  it("estilo romano do livro: `III.` projeta `I.`, `II.` na nova ordem", () => {
    const romanos = [sub("i", "I."), sub("ii", "II."), sub("iii", "III.")];
    const plan = planSubquestionOrder(parent(romanos), indexExceptions([]), true, createPrng(3));

    expect(plan.map((entry) => entry.displayedLabel)).toEqual(["I.", "II.", "III."]);
  });

  it("a livre que sai não ocupa posição nem gasta letra", () => {
    const plan = planSubquestionOrder(
      parent(letters),
      indexExceptions([{ subquestionId: "b", included: false, points: null }]),
      false,
      createPrng(1),
    );

    expect(ids(plan)).toEqual(["a", "c", "d", "e"]);
    expect(plan.map((entry) => entry.displayedLabel)).toEqual(["a)", "b)", "c)", "d)"]);
  });

  it("a presa **não sai** nem se a exceção disser que sim (defesa em profundidade)", () => {
    const children = [sub("a", "a)", { boundToParent: true }), sub("b", "b)")];
    const plan = planSubquestionOrder(
      parent(children),
      indexExceptions([{ subquestionId: "a", included: false, points: null }]),
      false,
      createPrng(1),
    );
    expect(ids(plan)).toEqual(["a", "b"]);
  });

  it("vale em qualquer profundidade, cada pai com a sua ordem e o seu sinal", () => {
    const neta = [sub("n1", "i)"), sub("n2", "ii)"), sub("n3", "iii)")];
    const filhas = [
      sub("f1", "a)", { shuffleSubquestions: true, subquestions: neta }),
      sub("f2", "b)"),
    ];
    const plan = planSubquestionOrder(
      parent(filhas, false),
      indexExceptions([]),
      true,
      createPrng(5),
    );

    expect(
      plan.filter((entry) => entry.parentQuestionId === "pai").map((e) => e.subquestionId),
    ).toEqual(["f1", "f2"]);
    const daF1 = plan.filter((entry) => entry.parentQuestionId === "f1");
    expect(daF1).toHaveLength(3);
    expect(daF1.map((entry) => entry.displayedLabel)).toEqual(["i)", "ii)", "iii)"]);
  });

  it("sem nada a embaralhar, **nenhum número é sorteado**", () => {
    const prng = createPrng(11);
    const first = prng.nextUint32();
    const again = createPrng(11);
    planSubquestionOrder(parent(letters, false), indexExceptions([]), true, again);
    expect(again.nextUint32()).toBe(first);
  });
});

describe("a variante guarda a ordem", () => {
  const input = (shuffleSubquestions: boolean) =>
    buildVariant({
      label: "A",
      seed: 2026,
      shuffleQuestions: true,
      shuffleSubquestions,
      questions: [
        { questionId: "q1", optionIds: ["x", "y", "z"] },
        {
          questionId: "q2",
          optionIds: [],
          subquestions: { parent: { ...parent(letters), id: "q2" } },
        },
        { questionId: "q3", optionIds: ["u", "v"] },
      ],
    });

  it("a chave não muda a ordem das questões nem das alternativas da mesma seed", () => {
    const without = input(false);
    const withKey = input(true);

    expect(withKey.questions.map((q) => q.questionId)).toEqual(
      without.questions.map((q) => q.questionId),
    );
    expect(withKey.questions.map((q) => q.optionIds)).toEqual(
      without.questions.map((q) => q.optionIds),
    );
  });

  it("é determinística e a impressão digital inclui a ordem das subquestões", () => {
    expect(fingerprint(input(true))).toBe(fingerprint(input(true)));
    const q2 = input(true).questions.find((q) => q.questionId === "q2");
    expect(q2?.subquestions).toHaveLength(5);
    expect(fingerprint(input(true))).toContain("q2/");
  });

  it("variante sem subquestões tem a impressão digital de sempre", () => {
    const variant = buildVariant({
      label: "A",
      seed: 1,
      questions: [{ questionId: "q1", optionIds: ["x"] }],
    });
    expect(fingerprint(variant)).not.toContain("subquestions");
    expect(variant.questions[0]?.subquestions).toEqual([]);
  });
});

describe("os pontos do item", () => {
  const three = [sub("a", "a)"), sub("b", "b)"), sub("c", "c)")];
  const alloc = (
    item: number | null,
    exceptions: { id: string; included?: boolean; points?: number | null }[],
    children = three,
  ) =>
    allocatePoints(
      { subquestions: children },
      item,
      indexExceptions(
        exceptions.map((e) => ({
          subquestionId: e.id,
          included: e.included ?? true,
          points: e.points ?? null,
        })),
      ),
    );

  it("divide por igual, e a soma é a do item", () => {
    const result = alloc(6, []);
    expect(result.byId).toEqual({ a: 2, b: 2, c: 2 });
    expect(result.total).toBe(6);
  });

  it("a que sai da prova não recebe, e as outras dividem o item", () => {
    const result = alloc(6, [{ id: "b", included: false }]);
    expect(result.byId).toEqual({ a: 3, c: 3 });
    expect(result.total).toBe(6);
  });

  it("pontos próprios ficam, e o que sobra do item se divide entre as demais", () => {
    const result = alloc(6, [{ id: "a", points: 4 }]);
    expect(result.byId).toEqual({ a: 4, b: 1, c: 1 });
    expect(result.total).toBe(6);
  });

  it("o resto não divide exato: a soma volta ao item sem deriva", () => {
    const result = alloc(10, []);
    expect(result.byId["a"]).toBeCloseTo(3.333333, 5);
    expect(result.total).toBe(10);
  });

  it("**todas com pontos próprios: o item passa a valer a soma**", () => {
    const result = alloc(6, [
      { id: "a", points: 1 },
      { id: "b", points: 1 },
      { id: "c", points: 1 },
    ]);
    expect(result.total).toBe(3);
  });

  it("pontos próprios que passam do item: o item vale a soma, e as sem pontos ficam com zero", () => {
    const result = alloc(6, [
      { id: "a", points: 5 },
      { id: "b", points: 3 },
    ]);
    expect(result.byId).toEqual({ a: 5, b: 3, c: 0 });
    expect(result.total).toBe(8);
  });

  it("item sem pontos: só valem os próprios, se houver", () => {
    expect(alloc(null, []).total).toBeNull();
    expect(alloc(null, []).byId).toEqual({ a: null, b: null, c: null });

    const result = alloc(null, [{ id: "a", points: 2 }]);
    expect(result.byId).toEqual({ a: 2, b: null, c: null });
    expect(result.total).toBe(2);
  });

  it("a subquestão com filhas reparte o que recebeu entre as dela", () => {
    const filhas = [
      sub("f1", "a)", { subquestions: [sub("n1", "i)"), sub("n2", "ii)")] }),
      sub("f2", "b)"),
    ];
    const result = alloc(10, [], filhas);
    expect(result.byId).toEqual({ f1: 5, n1: 2.5, n2: 2.5, f2: 5 });
    expect(result.total).toBe(10);
  });
});

describe("o que o item pode dizer", () => {
  const children = [
    sub("livre", "a)"),
    sub("presa", "b)", { boundToParent: true, subquestions: [sub("neta", "i)")] }),
  ];
  const root = { subquestions: children };
  const ex = (subquestionId: string, included: boolean, points: number | null = null) => ({
    subquestionId,
    included,
    points,
  });

  it("desmarcar a livre é aceito", () => {
    expect(() => assertValidExceptions(root, [ex("livre", false)])).not.toThrow();
  });

  it("**desmarcar a presa é recusado**, com o id dela", () => {
    expect(() => assertValidExceptions(root, [ex("presa", false)])).toThrow(BoundSubquestionError);
    try {
      assertValidExceptions(root, [ex("presa", false)]);
    } catch (error) {
      expect((error as BoundSubquestionError).subquestionIds).toEqual(["presa"]);
      expect((error as Error).message).toMatch(/presa/);
    }
  });

  it("dar pontos à presa é aceito: ela entra, só não sai", () => {
    expect(() => assertValidExceptions(root, [ex("presa", true, 2)])).not.toThrow();
  });

  it("subquestão de outra questão e pontos inválidos são recusados", () => {
    expect(() => assertValidExceptions(root, [ex("alheia", false)])).toThrow(
      UnknownSubquestionError,
    );
    expect(() => assertValidExceptions(root, [ex("livre", true, -1)])).toThrow(
      InvalidSubquestionPointsError,
    );
    expect(() => assertValidExceptions(root, [ex("livre", true, Number.NaN)])).toThrow(
      InvalidSubquestionPointsError,
    );
  });

  it("só a exceção é guardada", () => {
    expect(
      onlyExceptions([ex("a", true), ex("b", false), ex("c", true, 2)]).map((e) => e.subquestionId),
    ).toEqual(["b", "c"]);
  });
});
