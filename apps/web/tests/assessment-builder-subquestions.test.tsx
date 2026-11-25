// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssessmentBuilder } from "@modules/assessments/ui/AssessmentBuilder";

/**
 * A tela de montagem com subquestões (ADR 0012): a lista das filhas sob o item, a caixa de inclusão
 * (travada para a presa, com o motivo), os pontos de cada uma, as instruções do pai e a chave
 * "Embaralhar subquestões" da variante.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  depth: 0,
  label,
  excerpt: `Texto ${label}`,
  underExcluded: false,
  bound: false,
  included: true,
  ownPoints: null,
  points: 2,
  ...extra,
});

const detail = (item: Record<string, unknown> = {}) => ({
  id: "a1",
  title: "Prova",
  items: [
    {
      questionId: "q1",
      excerpt: "Enunciado do pai",
      optionCount: 0,
      missingCorrect: false,
      inTrash: false,
      points: 6,
      totalPoints: 6,
      pointsOverridden: false,
      instructionsLatex: "Responda só duas.",
      shuffleSubquestions: true,
      subquestions: [row("s1", "a)"), row("s2", "b)", { bound: true }), row("s3", "c)")],
      ...item,
    },
  ],
});

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** `fetch` que devolve a avaliação no GET e `{}` nos demais, guardando o que foi pedido. */
function stubFetch(payload: unknown = detail()) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const isGet = init === undefined;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve(isGet ? payload : { label: "A", seed: 2026, answers: {}, latex: {} }),
    } as Response);
  });
  return calls;
}

const abrir = async (payload?: unknown) => {
  const calls = stubFetch(payload);
  render(<AssessmentBuilder assessmentId="a1" />);
  await screen.findByTestId("subquestoes-do-item");
  return calls;
};

describe("as subquestões sob o item", () => {
  it("lista as filhas com o rótulo, o trecho e os pontos de cada uma", async () => {
    await abrir();
    const panel = screen.getByTestId("subquestoes-do-item");

    expect(within(panel).getByText("Texto a)")).toBeTruthy();
    expect(within(panel).getByText("Texto c)")).toBeTruthy();
    expect((within(panel).getByLabelText("Pontos de a)") as HTMLInputElement).placeholder).toBe(
      "2",
    );
    expect(within(panel).getByText(/Soma das subquestões: 6 pt/)).toBeTruthy();
  });

  it("mostra as instruções do pai, que não vão para o PDF", async () => {
    await abrir();
    expect(screen.getByText("Responda só duas.")).toBeTruthy();
    expect(screen.getByText(/não vão para o PDF/)).toBeTruthy();
  });

  it("**a presa fica marcada e travada**, com o motivo; a livre se desmarca", async () => {
    await abrir();

    const presa = screen.getByLabelText("Incluir b)") as HTMLInputElement;
    expect(presa.checked).toBe(true);
    expect(presa.disabled).toBe(true);
    expect(screen.getByText(/presa: entra sempre/)).toBeTruthy();

    expect((screen.getByLabelText("Incluir a)") as HTMLInputElement).disabled).toBe(false);
  });

  it("desmarcar a livre grava a lista inteira de exceções", async () => {
    const calls = await abrir();

    fireEvent.click(screen.getByLabelText("Incluir c)"));

    await waitFor(() => expect(calls.some((c) => c.init?.method === "PATCH")).toBe(true));
    const call = calls.find((c) => c.init?.method === "PATCH")!;
    expect(call.url).toBe("/api/assessments/a1/questions");
    expect(JSON.parse(String(call.init?.body))).toEqual({
      questionId: "q1",
      subquestions: [
        { subquestionId: "s1", included: true, points: null },
        { subquestionId: "s2", included: true, points: null },
        { subquestionId: "s3", included: false, points: null },
      ],
    });
  });

  it("pontos próprios: aceita vírgula e grava ao sair do campo", async () => {
    const calls = await abrir();

    const input = screen.getByLabelText("Pontos de a)");
    fireEvent.change(input, { target: { value: "2,5" } });
    fireEvent.blur(input);

    await waitFor(() => expect(calls.some((c) => c.init?.method === "PATCH")).toBe(true));
    const body = JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")?.init?.body));
    expect(body.subquestions[0]).toEqual({ subquestionId: "s1", included: true, points: 2.5 });
  });

  it("texto que não é número volta ao valor e não grava nada", async () => {
    const calls = await abrir();

    const input = screen.getByLabelText("Pontos de a)") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "dois" } });
    fireEvent.blur(input);

    expect(input.value).toBe("");
    expect(calls.some((c) => c.init?.method === "PATCH")).toBe(false);
  });

  it("os pontos do item gravam no item", async () => {
    const calls = await abrir();

    const input = screen.getByLabelText("Pontos da questão");
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);

    await waitFor(() => expect(calls.some((c) => c.init?.method === "PATCH")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.init?.method === "PATCH")?.init?.body))).toEqual({
      questionId: "q1",
      points: 10,
    });
  });

  it("avisa quando o item passa a valer a soma dos pontos próprios", async () => {
    await abrir(
      detail({
        totalPoints: 9,
        pointsOverridden: true,
        subquestions: [
          row("s1", "a)", { ownPoints: 9, points: 9 }),
          row("s3", "c)", { points: 0 }),
        ],
      }),
    );

    expect(screen.getByText("O item passa a valer 9 pt")).toBeTruthy();
    expect(screen.getByText(/não cabem nos 6 pt do item/)).toBeTruthy();
  });

  it("filha de quem saiu não é oferecida", async () => {
    await abrir(
      detail({
        subquestions: [
          row("s1", "a)", { included: false, points: null }),
          row("n1", "i)", { depth: 1, underExcluded: true, points: null }),
        ],
      }),
    );
    expect(screen.queryByLabelText("Incluir i)")).toBeNull();
    expect(screen.getByLabelText("Incluir a)")).toBeTruthy();
  });

  it("item sem subquestões não ganha o painel", async () => {
    stubFetch(detail({ subquestions: [], instructionsLatex: "", shuffleSubquestions: false }));
    render(<AssessmentBuilder assessmentId="a1" />);
    await screen.findByText("Enunciado do pai");
    expect(screen.queryByTestId("subquestoes-do-item")).toBeNull();
  });
});

describe("a chave da variante", () => {
  it("**desligada por padrão**, e o sorteio leva o que a pessoa escolheu", async () => {
    const calls = await abrir();
    const sortear = () => fireEvent.click(screen.getByRole("button", { name: /Sortear e gerar/ }));

    const chave = screen.getByLabelText("Embaralhar subquestões") as HTMLInputElement;
    expect(chave.checked).toBe(false);

    sortear();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/variants"))).toBe(true));
    expect(
      JSON.parse(String(calls.find((c) => c.url.endsWith("/variants"))?.init?.body)),
    ).toMatchObject({
      shuffleSubquestions: false,
    });

    fireEvent.click(chave);
    sortear();
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/variants"))).toHaveLength(2));
    expect(
      JSON.parse(String(calls.filter((c) => c.url.endsWith("/variants"))[1]?.init?.body)),
    ).toMatchObject({ shuffleSubquestions: true });
  });

  it("diz quantas questões deixam as subquestões trocarem de ordem", async () => {
    await abrir();
    expect(screen.getByText(/Só as livres de 1 questão\(ões\) trocam de ordem/)).toBeTruthy();
  });

  it("e quando nenhuma deixa", async () => {
    await abrir(detail({ shuffleSubquestions: false }));
    expect(screen.getByText(/Nenhuma questão da prova deixa/)).toBeTruthy();
  });
});

describe("a ordem impressa das variantes gravadas", () => {
  it("ao abrir uma variante mostra, por questão, o rótulo impresso e o do livro (só leitura)", async () => {
    const payload = {
      ...detail(),
      variants: [
        {
          label: "B",
          seed: 9,
          shuffleSubquestions: true,
          questions: [
            {
              questionId: "q1",
              position: 1,
              subquestions: [
                { subquestionId: "s3", depth: 0, displayedLabel: "a)", bookLabel: "c)", excerpt: "Texto c)", moved: true },
                { subquestionId: "s1", depth: 0, displayedLabel: "c)", bookLabel: "a)", excerpt: "Texto a)", moved: true },
              ],
            },
          ],
        },
      ],
    };
    await abrir(payload);

    const panel = screen.getByTestId("variantes-gravadas");
    expect(within(panel).queryByText(/do livro/)).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: /B · seed 9/ }));

    expect(within(panel).getByText("a) ← c) do livro")).toBeTruthy();
    expect(within(panel).getByText("c) ← a) do livro")).toBeTruthy();
    expect(within(panel).queryByRole("textbox")).toBeNull();
  });
});
