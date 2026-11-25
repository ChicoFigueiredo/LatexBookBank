import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  composeVariant,
  composeVersions,
  type AssessmentRecord,
} from "@modules/assessments/application/compose-assessment";
import type { AssessmentQuestionContent } from "@modules/assessments/domain/assessment-template";
import type { SubquestionContent } from "@modules/assessments/domain/subquestion-plan";
import { fingerprint } from "@modules/assessments/domain/variant";

/** A subquestão que é ela mesma de múltipla escolha: alternativas próprias, letras e gabarito. */

const sub = (id: string, extra: Partial<SubquestionContent> = {}): SubquestionContent => ({
  id,
  originalLabel: id === "s1" ? "a)" : "b)",
  boundToParent: false,
  shuffleSubquestions: false,
  instructionsLatex: "",
  statementLatex: `Parte ${id}`,
  solutionLatex: "",
  answerLatex: "",
  subquestions: [],
  ...extra,
});

const choice = (id: string): Partial<SubquestionContent> => ({
  options: { [`${id}o1`]: "um", [`${id}o2`]: "dois", [`${id}o3`]: "tr\\^es", [`${id}o4`]: "$x^2$" },
  correctOptionIds: [`${id}o3`],
});

const content = (tree: readonly SubquestionContent[]): Record<string, AssessmentQuestionContent> => ({
  q1: {
    questionId: "q1",
    statementLatex: "Enunciado",
    solutionLatex: "",
    answerLatex: "",
    options: {},
    correctOptionIds: [],
    hasOptions: false,
    supported: true,
    points: null,
    inTrash: false,
    subquestions: tree,
    shuffleSubquestions: true,
  },
});

const record: AssessmentRecord = {
  id: "a",
  title: "Prova",
  subtitle: null,
  notes: null,
  items: [{ questionId: "q1", points: 4, pinnedLastOptionIds: [] }],
};

const spec = { label: "A", seed: 7, shuffleQuestions: false, shuffleOptions: true };

describe("subquestão de múltipla escolha na prova", () => {
  const tree = [sub("s1", choice("s1")), sub("s2")];

  it("imprime as alternativas da subquestão e marca a correta só na versão do professor", () => {
    const c = content(tree);
    const v = composeVersions(record, composeVariant(record, spec, c), c);

    for (const audience of ["STUDENT", "TEACHER"] as const) {
      const tex = v.latexByAudience[audience];
      for (const text of ["um", "dois", "tr\\^es", "$x^2$"]) expect(tex).toContain(text);
    }
    expect(v.latexByAudience.STUDENT).not.toContain("[X]");
    expect(v.latexByAudience.TEACHER).toContain("\\textbf{[X]} tr\\^es");
  });

  it("o gabarito usa a letra projetada da correta da subquestão", () => {
    const c = content(tree);
    const variant = composeVariant(record, spec, c);
    const order = variant.questions[0]!.subquestionOptions["s1"]!;
    const expected = order.labelByOptionId["s1o3"]!;

    const key = composeVersions(record, variant, c).latexByAudience.ANSWER_KEY;
    expect(key).toContain(`1~a) & ${expected} \\\\`);
    // A s2 não tem alternativas nem resposta: o traço de sempre.
    expect(key).toContain("1~b) & --- \\\\");
  });

  it("embaralha com a seed (reprodutível) e não embaralha com shuffleOptions desligado", () => {
    const c = content(tree);
    const a = composeVariant(record, spec, c).questions[0]!.subquestionOptions["s1"]!;
    const b = composeVariant(record, spec, c).questions[0]!.subquestionOptions["s1"]!;
    expect(a).toEqual(b);

    const fixed = composeVariant(record, { ...spec, shuffleOptions: false }, c);
    expect(fixed.questions[0]!.subquestionOptions["s1"]!.optionIds).toEqual([
      "s1o1",
      "s1o2",
      "s1o3",
      "s1o4",
    ]);
  });

  it("a variante sem subquestão de múltipla escolha não muda", () => {
    const plain = [sub("s1"), sub("s2")];
    const variant = composeVariant(record, { ...spec, shuffleSubquestions: true }, content(plain));
    expect(variant.questions[0]!.subquestionOptions).toEqual({});
    expect(fingerprint(variant)).not.toContain("subquestionOptions");
  });

  it("o LaTeX compila", () => {
    const dir =
      "/home/chico/.cache/claude-tmp/claude-1000/-mnt-d-Chico-LatexBookBank/8daca3ab-028f-49c3-8e4e-5703d5eb5e78/scratchpad/p4";
    mkdirSync(dir, { recursive: true });
    const c = content(tree);
    const v = composeVersions(record, composeVariant(record, spec, c), c, { showPoints: true });
    for (const [audience, tex] of Object.entries(v.latexByAudience)) {
      writeFileSync(`${dir}/${audience}.tex`, tex);
      execFileSync("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", `${audience}.tex`], {
        cwd: dir,
        stdio: "ignore",
      });
    }
  });
});
