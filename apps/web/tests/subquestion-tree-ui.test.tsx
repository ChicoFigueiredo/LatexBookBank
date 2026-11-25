// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Tree, type TreeNode } from "@/design-system";
import {
  getPublicationTree,
  type TreeNodeDto,
} from "@modules/document-tree/application/get-publication-tree";
import type {
  TreeNodeRecord,
  TreeQuestionRecord,
} from "@modules/document-tree/domain/document-tree-repository";
import {
  dropIsAllowed,
  parentIdOf,
  previewSubquestionsOf,
  rootQuestionIdOf,
  subquestionPath,
} from "../app/publications/[id]/editor/subquestion-view";
import { buildPreviewModel } from "@modules/preview/domain/build-preview-model";

import { AddMenu } from "../app/publications/[id]/editor/add-menu";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

/** A árvore: Capítulo › Questão 3 (pai) › [a), b) e, dentro de b), uma neta]; e a questão 4. */
const question = (id: string, statement: string): TreeQuestionRecord => ({
  id: `q-${id}`,
  type: "DISCURSIVE",
  updatedAt: new Date("2026-11-25T12:00:00.000Z"),
  statementLatex: statement,
  solutionLatex: "",
  answerLatex: "",
  complementLatex: "",
  difficulty: 5,
  board: null,
  year: null,
  validationStatus: "UNVALIDATED",
  renderJobs: [],
  options: [],
  tags: [],
});

const node = (
  id: string,
  parentId: string | null,
  kind: TreeNodeRecord["kind"],
  sortKey: string,
  extra: Partial<TreeNodeRecord> = {},
): TreeNodeRecord => ({
  id,
  parentId,
  kind,
  title: null,
  sortKey,
  numberingStyle: "ARABIC",
  originalLabel: null,
  question: null,
  ...extra,
});

const RECORDS: readonly TreeNodeRecord[] = [
  node("cap", null, "CHAPTER", "a0", { title: "Capítulo 1" }),
  node("pai", "cap", "QUESTION", "a0", {
    originalLabel: "3",
    question: question("pai", "Julgue:"),
  }),
  node("a", "pai", "QUESTION", "a0", { originalLabel: "I.", question: question("a", "$1 > 0$") }),
  node("b", "pai", "QUESTION", "a1", { originalLabel: "II.", question: question("b", "$2 > 3$") }),
  node("b1", "b", "QUESTION", "a0", { question: question("b1", "Justifique.") }),
  node("q4", "cap", "QUESTION", "a1", { originalLabel: "4", question: question("q4", "Outra.") }),
];

const load = () => getPublicationTree({ listByPublication: () => Promise.resolve(RECORDS) }, "pub");

describe("a árvore rotula a subquestão pela projeção da ordem", () => {
  it("dá a letra da ordem no estilo do livro, e não 'Questão N'", async () => {
    const dtos = await load();
    const byId = new Map(dtos.map((dto) => [dto.id, dto]));

    expect(byId.get("pai")?.title).toBe("Questão 3");
    // `I.` e `II.` dizem o estilo; a ordem diz a posição.
    expect(byId.get("a")).toMatchObject({ subquestionLabel: "I.", title: "I. 1 > 0" });
    expect(byId.get("b")?.subquestionLabel).toBe("II.");
    // A neta tem um conjunto de uma só, sem rótulo original: cai no padrão.
    expect(byId.get("b1")).toMatchObject({ subquestionLabel: "a)", depth: 3 });
    expect(byId.get("q4")?.subquestionLabel).toBeNull();
  });

  it("conta as filhas diretas, e só a questão-pai tem", async () => {
    const dtos = await load();
    const count = (id: string) => dtos.find((dto) => dto.id === id)?.subquestionCount;

    expect([count("pai"), count("b"), count("a"), count("q4"), count("cap")]).toEqual([
      2, 1, 0, 0, 0,
    ]);
  });

  it("reordenar as filhas troca as letras sem renomear nenhuma", async () => {
    const trocadas = RECORDS.map((record) =>
      record.id === "a" ? { ...record, sortKey: "a2" } : record,
    );
    const dtos = await getPublicationTree(
      { listByPublication: () => Promise.resolve(trocadas) },
      "pub",
    );

    expect(dtos.find((dto) => dto.id === "b")?.subquestionLabel).toBe("I.");
    expect(dtos.find((dto) => dto.id === "a")?.subquestionLabel).toBe("II.");
  });

  it("a questão com filhas aparece expansível, com as subquestões dentro", async () => {
    const dtos = await load();
    // Montagem mínima por `depth`, só para a prova de que o DS abre o ramo da questão.
    const pai = dtos.find((dto) => dto.id === "pai") as TreeNodeDto;
    const filhas: TreeNode[] = dtos
      .filter((dto) => dto.depth === pai.depth + 1 && dto.subquestionLabel !== null)
      .map((dto) => ({ id: dto.id, label: dto.title }));

    const { container } = render(
      <Tree nodes={[{ id: pai.id, label: pai.title, children: filhas }]} />,
    );
    expect(screen.queryByText(/^I\./)).toBeNull();

    fireEvent.click(container.querySelector(".lbb-tree-caret") as HTMLElement);
    expect(screen.getByText("I. 1 > 0")).toBeTruthy();
    expect(screen.getByText("II. 2 > 3")).toBeTruthy();
  });
});

describe("a leitura da lista achatada", () => {
  it("monta o caminho 'Questão 3 › II. › a)' e acha a questão que abre a cadeia", async () => {
    const dtos = await load();

    expect(subquestionPath(dtos, "b1")).toEqual(["Questão 3", "II.", "a)"]);
    expect(subquestionPath(dtos, "a")).toEqual(["Questão 3", "I."]);
    expect(subquestionPath(dtos, "pai")).toBeNull();
    expect(rootQuestionIdOf(dtos, "b1")).toBe("pai");
    expect(rootQuestionIdOf(dtos, "q4")).toBe("q4");
    expect(parentIdOf(dtos, "b1")).toBe("b");
    expect(parentIdOf(dtos, "cap")).toBeNull();
  });

  it("entrega as filhas ao preview rápido, em qualquer profundidade", async () => {
    const dtos = await load();
    const filhas = previewSubquestionsOf(dtos, "pai");

    expect(filhas.map((filha) => filha.statementLatex)).toEqual(["$1 > 0$", "$2 > 3$"]);
    expect(filhas[1]?.subquestions?.map((neta) => neta.statementLatex)).toEqual(["Justifique."]);
    expect(previewSubquestionsOf(dtos, "q4")).toEqual([]);

    // E o modelo do preview as projeta: `I.`, `II.` — e `a)` dentro da segunda.
    const modelo = buildPreviewModel({
      statementLatex: "Julgue:",
      solutionLatex: "",
      answerLatex: "",
      complementLatex: "",
      options: [],
      subquestions: filhas,
    });
    expect(modelo.subquestions?.map((filha) => filha.label)).toEqual(["I.", "II."]);
    expect(modelo.subquestions?.[1]?.subquestions?.[0]?.label).toBe("a)");
  });

  it("recusa, antes de largar, o que só viraria 409", async () => {
    const dtos = await load();

    // Capítulo para dentro de questão, e ao lado de subquestão (que também é dentro de questão).
    expect(dropIsAllowed(dtos, "cap", "pai", "child")).toBe(false);
    expect(dropIsAllowed(dtos, "cap", "a", "after")).toBe(false);
    // Questão para dentro de questão vira subquestão; ao lado de questão da raiz do capítulo vale.
    expect(dropIsAllowed(dtos, "q4", "pai", "child")).toBe(true);
    expect(dropIsAllowed(dtos, "a", "b", "before")).toBe(true);
    expect(dropIsAllowed(dtos, "q4", "pai", "after")).toBe(true);
  });
});

describe("Adicionar › Subquestão", () => {
  const show = (props: Partial<Parameters<typeof AddMenu>[0]> = {}) =>
    render(
      <AddMenu onCreateStructure={() => {}} onCreateQuestion={() => {}} open={true} {...props} />,
    );

  it("com uma questão selecionada, oferece a Subquestão e a cria", () => {
    const onCreateSubquestion = vi.fn();
    const onOpenChange = vi.fn();
    show({ onCreateSubquestion, onOpenChange });

    fireEvent.click(screen.getByRole("menuitem", { name: /Subquestão/ }));

    expect(onCreateSubquestion).toHaveBeenCalledTimes(1);
    // Fecha antes de disparar: a árvore recarrega embaixo do menu.
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("sem questão selecionada, a opção nem aparece", () => {
    show();
    expect(screen.queryByRole("menuitem", { name: /Subquestão/ })).toBeNull();
  });
});
