// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChapterReviewData } from "@modules/math-derive/domain/chapter-review";
import type { MathEngine } from "@modules/math-derive/domain/engine";
import type { PanelCell } from "@modules/math-derive/domain/panel";
import { ChapterReview } from "@modules/math-derive/ui/ChapterReview";
import type { ChapterApi } from "@modules/math-derive/ui/panel-client";

const cell = (n: number, over: Partial<PanelCell> = {}): PanelCell => ({
  chave: `cap01-s01.e1#${n}`,
  nodeId: "q",
  itemKey: "cap01-s01.e1",
  position: n,
  role: "calculo",
  bookLatex: "x",
  unicode: "x",
  latex: "x",
  expected: null,
  suspicion: null,
  storedVerdict: "falhou",
  storedOutput: "y",
  parity: null,
  redo: false,
  level: null,
  confirmedBy: null,
  cause: null,
  causeNote: null,
  suggestedCause: null,
  proposal: { cause: "MOTOR", reason: `motivo ${n}`, fix: {} },
  bookAnswer: "x",
  stale: false,
  ...over,
});

const data: ChapterReviewData = {
  title: "Livro",
  profile: "pt-BR-escolar",
  convention: { decimal: ",", thousands: "." },
  area: null,
  errata: [],
  chapters: [{ number: 1, title: "1 Limites" }],
  chapter: 1,
  cells: [cell(1), cell(2, { proposal: null }), cell(3, { storedVerdict: "ok", level: "CONFERIDA", stale: true })],
  divergent: ["cap01-s01.e1#1", "cap01-s01.e1#2"],
  sample: ["cap01-s01.e1#3"],
  board: {
    cells: 3, checked: 1, confirmed: 0, uncaused: 2, proposed: 1, caused: 0, withoutFormula: 0,
    withoutCells: 0, noAnswers: false, outdated: 1, sampleSize: 1, sampleConfirmed: 0, ready: false, missing: ["2 divergência(s) sem causa"],
  },
};

const engine = { confer: async (_t: string, _p: string, cells: { chave: string }[]) => new Map(cells.map((c) => [c.chave, { chave: c.chave, veredito: "ok" }])) } as unknown as MathEngine;

const fakeApi = (): ChapterApi => ({
  load: vi.fn(async () => data),
  node: vi.fn(async () => data),
  crops: vi.fn(async () => ["data:image/png;base64,AA=="]),
  confirm: vi.fn(async () => ({ confirmed: 1, notSent: 0, errors: [] })),
  mark: vi.fn(async () => ({ outcomes: [] })),
  reconfer: vi.fn(async () => ({ updated: 3, redo: [] })),
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("a tela da Revisão de fórmulas", () => {
  // Sem observador, o recorte é pedido na hora.
  vi.stubGlobal("IntersectionObserver", undefined);

  it("filtra, aceita propostas em lote, confirma a amostra e reconfere", async () => {
    const api = fakeApi();
    render(<ChapterReview publicationId="p" initialChapter={1} engine={engine} api={api} />);
    expect(await screen.findByText(/motivo 1/)).toBeTruthy();
    expect(screen.getByText(/ainda não está pronto/)).toBeTruthy();
    expect((await screen.findAllByRole("img", { name: /recorte 1/ })).length).toBe(2);
    fireEvent.change(screen.getByRole("textbox", { name: "Quem confirma e marca" }), { target: { value: "dono" } });

    fireEvent.change(screen.getByRole("combobox", { name: "Filtro" }), { target: { value: "causa:MOTOR" } });
    expect(screen.queryByRole("article", { name: "Célula cap01-s01.e1#2" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Selecionar esta página" }));
    fireEvent.click(screen.getByRole("button", { name: "Aceitar causa proposta" }));
    await waitFor(() =>
      expect(api.mark).toHaveBeenCalledWith(1, "dono", { keys: ["cap01-s01.e1#1"], confirmTextChanges: false }),
    );

    fireEvent.click(screen.getByRole("tab", { name: /Amostra/ }));
    fireEvent.click(screen.getByRole("button", { name: "Selecionar esta página" }));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar selecionadas \(1\)/ }));
    await waitFor(() => expect(api.confirm).toHaveBeenCalledWith(1, "dono", ["cap01-s01.e1#3"]));

    fireEvent.click(screen.getByRole("tab", { name: /Reconferir/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reconferir a questão" }));
    await waitFor(() => expect(api.reconfer).toHaveBeenCalledWith("q", expect.arrayContaining([expect.anything()])));
  });
});
