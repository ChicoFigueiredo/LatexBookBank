// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LibraryScreen, type ShelfBook } from "../app/bibliotecas/[slug]/library-screen";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
// A casca do app puxa trilho, contagens e busca — nada disto é o que se testa aqui.
vi.mock("../app/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

/**
 * A marca "Pronto Revisão Humana" na estante: chip rosa antes do chip de estado, filtro próprio e
 * a ação no menu "..." que alterna conforme a marca.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

const livro = (over: Partial<ShelfBook> & Pick<ShelfBook, "id" | "title">): ShelfBook => ({
  subtitle: null,
  nickname: null,
  mark: over.title.charAt(0),
  authors: null,
  edition: null,
  questionCount: 10,
  invalidCount: 0,
  state: "pronto",
  humanReviewReady: false,
  updatedLabel: "agora",
  ...over,
});

const mostrar = (books: readonly ShelfBook[]) =>
  render(
    <LibraryScreen
      library={{ id: "w1", name: "Matemática", slug: "matematica", description: null }}
      books={books}
      questionTotal={books.length * 10}
      lastActivityLabel={null}
    />,
  );

const PRONTO = livro({ id: "a", title: "Livro Pronto", state: "a-revisar", invalidCount: 3, humanReviewReady: true });
const COMUM = livro({ id: "b", title: "Livro Comum" });

const linha = (titulo: string) => screen.getByText(titulo).closest("a") as HTMLElement;

describe("chip Pronto Revisão Humana", () => {
  it("aparece antes do chip de estado, e o 'N a revisar' continua", () => {
    mostrar([PRONTO, COMUM]);

    const chips = [...linha("Livro Pronto").querySelectorAll(".lbb-acervo-pill")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Pronto Revisão Humana", "3 a revisar"]);
    expect(chips[0]?.getAttribute("data-tone")).toBe("pink");

    expect(within(linha("Livro Comum")).queryByText("Pronto Revisão Humana")).toBeNull();
  });
});

describe("filtro Prontos para revisão", () => {
  it("só aparece quando algum livro tem a marca", () => {
    mostrar([COMUM]);
    expect(screen.queryByRole("button", { name: "Prontos para revisão" })).toBeNull();
  });

  it("recorta a lista nos livros marcados", () => {
    mostrar([PRONTO, COMUM]);

    fireEvent.click(screen.getByRole("button", { name: "Prontos para revisão" }));

    expect(screen.getByText("Livro Pronto")).toBeTruthy();
    expect(screen.queryByText("Livro Comum")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Todos" }));
    expect(screen.getByText("Livro Comum")).toBeTruthy();
  });

  it("volta a Todos sozinho quando a última marca sai com o recorte aberto", () => {
    const { rerender } = mostrar([PRONTO, COMUM]);
    fireEvent.click(screen.getByRole("button", { name: "Prontos para revisão" }));

    rerender(
      <LibraryScreen
        library={{ id: "w1", name: "Matemática", slug: "matematica", description: null }}
        books={[{ ...PRONTO, humanReviewReady: false }, COMUM]}
        questionTotal={20}
        lastActivityLabel={null}
      />,
    );

    expect(screen.getByText("Livro Pronto")).toBeTruthy();
    expect(screen.getByText("Livro Comum")).toBeTruthy();
  });
});

describe("menu da linha", () => {
  const stubFetch = (status = 200) => {
    const chamadas: { url: string; method: string | undefined }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      chamadas.push({ url, method: init?.method });
      return Promise.resolve({ ok: status < 400, status });
    });
    return chamadas;
  };

  it("oferece 'Marcar pronto para revisão humana' e chama PUT", async () => {
    const chamadas = stubFetch();
    mostrar([COMUM]);

    fireEvent.click(screen.getByRole("button", { name: "Ações do livro Livro Comum" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Marcar pronto para revisão humana" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(chamadas).toEqual([{ url: "/api/publications/b/human-review-ready", method: "PUT" }]);
  });

  it("oferece 'Tirar a marca de pronto' no livro marcado e chama DELETE", async () => {
    const chamadas = stubFetch();
    mostrar([PRONTO]);

    fireEvent.click(screen.getByRole("button", { name: "Ações do livro Livro Pronto" }));
    expect(screen.queryByRole("menuitem", { name: "Marcar pronto para revisão humana" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Tirar a marca de pronto" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(chamadas).toEqual([{ url: "/api/publications/a/human-review-ready", method: "DELETE" }]);
  });

  it("diz quando a rota falha, e não atualiza a tela", async () => {
    stubFetch(500);
    mostrar([COMUM]);

    fireEvent.click(screen.getByRole("button", { name: "Ações do livro Livro Comum" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Marcar pronto para revisão humana" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});
