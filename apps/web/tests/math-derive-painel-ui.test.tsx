// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MathEngine } from "@modules/math-derive/domain/engine";
import type { PanelData } from "@modules/math-derive/domain/panel";
import { MathDerivePanel } from "@modules/math-derive/ui/MathDerivePanel";
import { MathDeriveScope } from "@modules/math-derive/ui/MathDeriveScope";
import type { PanelApi } from "@modules/math-derive/ui/panel-client";
import { PreviewBlocks } from "@modules/preview/ui/PreviewBlocks";

const data: PanelData = {
  title: "Livro",
  profile: "pt-BR-escolar",
  convention: { decimal: ",", thousands: "." },
  area: null,
  errata: [{ chave: "cap01-s01.e1#1", bookAnswer: "3x", correctAnswer: "2x", note: "" }],
  cells: [
    {
      chave: "cap01-s01.e1#1",
      nodeId: "q",
      itemKey: "cap01-s01.e1",
      position: 0,
      role: "calculo",
      bookLatex: "x^2 + x^2",
      unicode: "x^2 + x^2",
      latex: "x^2 + x^2",
      expected: { tipo: "valor", valor: "2x^2" },
      suspicion: null,
      storedVerdict: "falhou",
      storedOutput: null,
      parity: null,
      redo: false,
      level: null,
      confirmedBy: null,
      cause: null,
      causeNote: null,
      suggestedCause: null,
      proposal: { cause: "MOTOR", reason: "o motor não soma", fix: {} },
      bookAnswer: "2x^2",
      stale: false,
    },
  ],
};

const engine: MathEngine = {
  version: async () => "0",
  confer: async (_t, _p, cells) =>
    new Map(
      cells.map((c) => [
        c.chave,
        {
          chave: c.chave,
          saida_unicode: `Saída de ${c.tipo === "calculo" ? c.fonte : ""}`,
          veredito: "ok",
        } as never,
      ]),
    ),
  run: async (_t, _p, cells) => ({
    ipynb: "",
    linhas: cells.map(
      (c) =>
        ({ chave: c.tipo === "calculo" ? c.chave : "", natural: c.fonte, erro: null }) as never,
    ),
  }),
};

const fakeApi = (): PanelApi => ({
  load: vi.fn(async () => data),
  confirm: vi.fn(async () => ({ confirmed: 1, notSent: 0, errors: [] })),
  mark: vi.fn(async () => ({ outcomes: [] })),
  save: vi.fn(async () => ({ confirmed: 1, notSent: 0, errors: [] })),
  reconfer: vi.fn(async () => ({ updated: 1, redo: [] })),
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("Painel e Pop-up do Math Derive", () => {
  it("mostra Saída, proposta e Nota de errata; aceita a proposta e confirma dizendo quem", async () => {
    const api = fakeApi();
    render(
      <MathDeriveScope publicationId="p" nodeId="q" engine={engine} api={api}>
        <MathDerivePanel />
      </MathDeriveScope>,
    );
    expect(await screen.findByText(/Saída de x\^2 \+ x\^2/)).toBeTruthy();
    expect(screen.getByText(/o motor não soma/)).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("o certo seria 2x");

    fireEvent.click(screen.getByRole("button", { name: "Confirmar célula" }));
    expect(api.confirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Quem confirma e marca"), { target: { value: "dono" } });
    fireEvent.click(screen.getByRole("button", { name: "Aceitar causa proposta" }));
    await waitFor(() =>
      expect(api.mark).toHaveBeenCalledWith("dono", {
        keys: ["cap01-s01.e1#1"],
        confirmTextChanges: false,
      }),
    );
  });

  it("clicar na fórmula abre a célula dela, e a fonte editada só se guarda depois de comparar", async () => {
    const api = fakeApi();
    window.localStorage.setItem("lbb:math-derive:quem", JSON.stringify("dono"));
    render(
      <MathDeriveScope publicationId="p" nodeId="q" engine={engine} api={api}>
        <PreviewBlocks blocks={[{ kind: "displayMath", latex: "x^2+x^2" }]} />
      </MathDeriveScope>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Abrir no Math Derive/ }));
    const source = await screen.findByLabelText("Fonte (Unicode)");
    fireEvent.change(source, { target: { value: "2x^2" } });
    const keep = screen.getByRole("button", {
      name: "Guardar como Célula Confirmada",
    }) as HTMLButtonElement;
    expect(keep.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Comparar com a resposta" }));
    await waitFor(() => expect(keep.disabled).toBe(false));
    fireEvent.click(keep);
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith("dono", expect.objectContaining({ unicode: "2x^2" })),
    );
  });
});
