import { describe, expect, it } from "vitest";

import {
  composeVariant,
  composeVersions,
  type AssessmentRecord,
} from "@modules/assessments/application/compose-assessment";
import { describeItem } from "@modules/assessments/application/describe-assessment";
import type { AssessmentQuestionContent } from "@modules/assessments/domain/assessment-template";
import type { SubquestionContent } from "@modules/assessments/domain/subquestion-plan";

/**
 * A prova com subquestões: o que a impressão mostra (enunciado do pai, a lista das filhas na ordem
 * da variante com o rótulo exibido, os pontos de cada uma) e o gabarito por filha.
 */

const sub = (
  id: string,
  label: string,
  extra: Partial<SubquestionContent> = {},
): SubquestionContent => ({
  id,
  originalLabel: label,
  boundToParent: false,
  shuffleSubquestions: false,
  instructionsLatex: "",
  statementLatex: `Parte ${id}`,
  solutionLatex: "",
  answerLatex: `Resp ${id}`,
  subquestions: [],
  ...extra,
});

const base: AssessmentQuestionContent = {
  questionId: "q1",
  statementLatex: "Enunciado do pai",
  solutionLatex: "Resolução do pai",
  answerLatex: "",
  options: {},
  correctOptionIds: [],
  hasOptions: false,
  supported: true,
  points: null,
  inTrash: false,
};

const content = (
  subquestions: readonly SubquestionContent[],
  extra: Partial<AssessmentQuestionContent> = {},
): Record<string, AssessmentQuestionContent> => ({
  q1: {
    ...base,
    subquestions,
    shuffleSubquestions: true,
    instructionsLatex: "Responda só o que o professor pedir.",
    ...extra,
  },
});

const prova = (
  subquestions: AssessmentRecord["items"][number]["subquestions"] = undefined,
  points: number | null = 6,
): AssessmentRecord => ({
  id: "a1",
  title: "Prova",
  subtitle: null,
  notes: null,
  items: [
    {
      questionId: "q1",
      points,
      pinnedLastOptionIds: [],
      ...(subquestions === undefined ? {} : { subquestions }),
    },
  ],
});

const spec = { label: "A", seed: 2026, shuffleQuestions: false, shuffleOptions: false };
const letters = [sub("a", "a)"), sub("b", "b)"), sub("c", "c)")];

function versions(
  tree: readonly SubquestionContent[],
  record = prova(),
  withSpec: Partial<typeof spec & { shuffleSubquestions: boolean }> = {},
  showPoints = true,
) {
  const c = content(tree);
  const variant = composeVariant(record, { ...spec, ...withSpec }, c);
  return composeVersions(record, variant, c, { showPoints });
}

describe("a prova impressa", () => {
  it("mostra o enunciado do pai, a lista das filhas com o rótulo e os pontos de cada uma", () => {
    const { latexByAudience } = versions(letters);
    const student = latexByAudience.STUDENT;

    expect(student).toContain("Enunciado do pai");
    expect(student).toContain("\\item[{a)}] Parte a");
    expect(student).toContain("\\item[{b)}] Parte b");
    expect(student).toContain("\\item[{c)}] Parte c");
    // 6 pt divididos por igual entre as três.
    expect(student.match(/\(2 pt\)/g)).toHaveLength(3);
    // O item continua com o total dele.
    expect(student).toContain("(6 pt)");
  });

  it("**não imprime as instruções** — são de quem monta a prova", () => {
    const { latexByAudience } = versions(letters);

    for (const audience of ["STUDENT", "TEACHER", "ANSWER_KEY"] as const) {
      expect(latexByAudience[audience]).not.toContain("Responda só o que o professor pedir");
    }
  });

  it("a lista vem logo depois do enunciado e antes das alternativas do pai", () => {
    const c = content(letters, {
      hasOptions: true,
      options: { o1: "um", o2: "dois" },
      correctOptionIds: ["o2"],
    });
    const record = prova();
    const variant = composeVariant(record, spec, c);
    const student = composeVersions(record, variant, c).latexByAudience.STUDENT;

    const statementAt = student.indexOf("Enunciado do pai");
    const listAt = student.indexOf("\\item[{a)}]");
    const optionsAt = student.indexOf("label=\\alph*)");
    expect(statementAt).toBeLessThan(listAt);
    expect(listAt).toBeLessThan(optionsAt);
  });

  it("a lista entra no lugar da marca `% [subquestoes]`: abertura, lista, fechamento, alternativas", () => {
    const c = content(letters, {
      statementLatex: "Abertura do pai.\n\n% [subquestoes]\n\nFechamento do pai.",
      hasOptions: true,
      options: { o1: "um", o2: "dois" },
      correctOptionIds: ["o2"],
    });
    const record = prova();
    const variant = composeVariant(record, spec, c);
    const student = composeVersions(record, variant, c).latexByAudience.STUDENT;

    expect(student).not.toContain("subquestoes");
    const order = ["Abertura do pai.", "\\item[{a)}]", "\\item[{c)}]", "Fechamento do pai.", "label=\\alph*)"].map((text) => student.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("sem pontos na prova, a filha sai sem pontos", () => {
    const { latexByAudience } = versions(letters, prova(undefined, null), {}, false);
    expect(latexByAudience.STUDENT).not.toContain(" pt)");
  });

  it("a filha que ficou de fora não sai, e as outras dividem os pontos", () => {
    const { latexByAudience } = versions(
      letters,
      prova([{ subquestionId: "b", included: false, points: null }]),
    );
    const student = latexByAudience.STUDENT;

    expect(student).not.toContain("Parte b");
    expect(student).toContain("\\item[{a)}] Parte a");
    // `c` vira a segunda impressa: a letra é projeção da ordem.
    expect(student).toContain("\\item[{b)}] Parte c");
    expect(student.match(/\(3 pt\)/g)).toHaveLength(2);
  });

  it("com pontos próprios que passam do item, o item imprime a soma", () => {
    const { latexByAudience } = versions(
      letters,
      prova([{ subquestionId: "a", included: true, points: 8 }], 6),
    );
    expect(latexByAudience.STUDENT).toContain("(8 pt)");
  });

  it("na prova embaralhada sai a), b), c) **na nova ordem**, e o gabarito a segue", () => {
    const record = prova();
    const c = content(letters);
    let reordered = false;

    for (let seed = 1; seed <= 20 && !reordered; seed += 1) {
      const variant = composeVariant(record, { ...spec, seed, shuffleSubquestions: true }, c);
      const order = variant.questions[0]?.subquestions.map((entry) => entry.subquestionId) ?? [];
      if (order.join("") === "abc") continue;
      reordered = true;

      const out = composeVersions(record, variant, c, { showPoints: true }).latexByAudience;
      const printed = [...out.STUDENT.matchAll(/\\item\[\{([a-c]\))\}\] Parte (\w)/g)].map((m) => [
        m[1],
        m[2],
      ]);
      expect(printed).toEqual([
        ["a)", order[0]],
        ["b)", order[1]],
        ["c)", order[2]],
      ]);
      // O gabarito cita a mesma letra para a mesma resposta.
      for (const [letter, id] of printed) {
        expect(out.ANSWER_KEY).toContain(`1~${letter} & Resp ${id}`);
      }
    }
    expect(reordered).toBe(true);
  });

  it("sem a chave da variante, a ordem é a do livro mesmo com o pai embaralhável", () => {
    const record = prova();
    const variant = composeVariant(record, { ...spec, seed: 5 }, content(letters));
    expect(variant.questions[0]?.subquestions.map((entry) => entry.subquestionId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("a presa fica no lugar do livro mesmo embaralhando", () => {
    const tree = [
      sub("a", "a)"),
      sub("b", "b)", { boundToParent: true }),
      sub("c", "c)"),
      sub("d", "d)"),
    ];
    const record = prova();
    for (let seed = 1; seed <= 15; seed += 1) {
      const variant = composeVariant(
        record,
        { ...spec, seed, shuffleSubquestions: true },
        content(tree),
      );
      expect(variant.questions[0]?.subquestions[1]?.subquestionId).toBe("b");
    }
  });
});

describe("o gabarito e a versão do professor", () => {
  it("o gabarito mostra a resposta de cada subquestão sob o rótulo exibido", () => {
    const { latexByAudience } = versions(letters);
    const key = latexByAudience.ANSWER_KEY;

    expect(key).toContain("1~a) & Resp a");
    expect(key).toContain("1~b) & Resp b");
    expect(key).toContain("1~c) & Resp c");
    // O pai discursivo sem resposta própria não ganha uma linha de traço sozinha.
    expect(key).not.toContain("1 & ---");
    expect(key).toContain("p{0.75\\linewidth}");
  });

  it("neta sai sob o caminho `b) i)`", () => {
    const tree = [sub("a", "a)"), sub("b", "b)", { subquestions: [sub("n", "i)")] })];
    const key = versions(tree).latexByAudience.ANSWER_KEY;
    expect(key).toContain("1~b) i) & Resp n");
  });

  it("subquestão sem resposta é traço numa discursiva e some na múltipla escolha", () => {
    const empty = [sub("a", "a)", { answerLatex: "" })];
    expect(versions(empty).latexByAudience.ANSWER_KEY).toContain("1~a) & ---");

    const c = content([sub("I", "I.", { boundToParent: true, answerLatex: "" })], {
      hasOptions: true,
      options: { o1: "só I" },
      correctOptionIds: ["o1"],
    });
    const record = prova();
    const variant = composeVariant(record, spec, c);
    const key = composeVersions(record, variant, c).latexByAudience.ANSWER_KEY;
    expect(key).toContain("1 & a");
    expect(key).not.toContain("1~I.");
  });

  it("a versão do professor traz a resolução de cada filha sob o rótulo", () => {
    const tree = [sub("a", "a)", { solutionLatex: "Passo da a" }), sub("b", "b)")];
    const teacher = versions(tree).latexByAudience.TEACHER;
    expect(teacher).toContain("Resolução a)");
    expect(teacher).toContain("Passo da a");
  });
});

describe("a tela de montagem lê a mesma conta", () => {
  it("lista as filhas com a caixa, a presa travada e o que cada uma vale", () => {
    const tree = [
      sub("a", "a)"),
      sub("b", "b)", { boundToParent: true }),
      sub("c", "c)", { subquestions: [sub("n", "i)")] }),
    ];
    const record = prova([
      { subquestionId: "a", included: false, points: null },
      { subquestionId: "b", included: true, points: 2 },
    ]);
    const described = describeItem(record.items[0]!, content(tree)["q1"]);

    expect(
      described.subquestions.map((row) => [row.id, row.included, row.bound, row.points]),
    ).toEqual([
      ["a", false, false, null],
      ["b", true, true, 2],
      ["c", true, false, 4],
      ["n", true, false, 4],
    ]);
    expect(described.totalPoints).toBe(6);
    expect(described.pointsOverridden).toBe(false);
    expect(described.instructionsLatex).toBe("Responda só o que o professor pedir.");
    expect(described.shuffleSubquestions).toBe(true);
  });

  it("avisa quando o item passa a valer a soma", () => {
    const record = prova([{ subquestionId: "a", included: true, points: 9 }], 6);
    const described = describeItem(record.items[0]!, content(letters)["q1"]);

    expect(described.totalPoints).toBe(9);
    expect(described.pointsOverridden).toBe(true);
  });

  it("questão sem filhas devolve o item como era", () => {
    const record = prova(undefined, 4);
    const described = describeItem(record.items[0]!, { ...base });
    expect(described.subquestions).toEqual([]);
    expect(described.totalPoints).toBe(4);
    expect(described.pointsOverridden).toBe(false);
  });
});
