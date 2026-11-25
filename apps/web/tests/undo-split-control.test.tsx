// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UndoSplitControl } from "@modules/questions/ui/UndoSplitControl";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const show = (onDone = vi.fn()) => {
  render(<UndoSplitControl publicationId="p1" questionId="q1" onDone={onDone} />);
  return onDone;
};

describe("UndoSplitControl", () => {
  it("confirma num diálogo do app, desfaz pela rota e avisa quem chamou", async () => {
    const confirmSpy = vi.fn();
    vi.stubGlobal("confirm", confirmSpy);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? json(200, { revisionNumber: 3, movedToTrash: 4 }) : json(200, { canUndo: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onDone = show();

    const button = (await screen.findByRole("button", { name: "Desfazer divisão" })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);

    // Nada foi desfeito ainda: o diálogo pede a confirmação.
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    const buttons = screen.getAllByRole("button", { name: "Desfazer divisão" });
    fireEvent.click(buttons[buttons.length - 1]!);

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith("/api/publications/p1/questions/q1/undo-split", { method: "POST" });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("explica por que não dá, e desliga o botão, quando uma filha foi editada", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(200, { canUndo: false, code: "edited_by_user", reason: "Uma subquestão foi editada depois da divisão." })),
    );
    show();

    expect(await screen.findByText(/Uma subquestão foi editada depois da divisão/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Desfazer divisão" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("mostra a recusa do servidor no diálogo e não recarrega", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" ? json(409, { error: "edited_by_user", message: "Editada por pessoa." }) : json(200, { canUndo: true }),
      ),
    );
    const onDone = show();

    const button = (await screen.findByRole("button", { name: "Desfazer divisão" })) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    const buttons = screen.getAllByRole("button", { name: "Desfazer divisão" });
    fireEvent.click(buttons[buttons.length - 1]!);

    expect(await screen.findByText("Editada por pessoa.")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });
});
