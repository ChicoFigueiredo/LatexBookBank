// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LibraryScreen, type ShelfBook } from "../app/bibliotecas/[slug]/library-screen";
import { describeHumanReviewWait } from "@modules/publications/domain/human-review";

const refresh = vi.fn();

// O recorte mora na URL: o mock de `useSearchParams` lê `window.location` e acorda quando o teste
// (ou a tela) chama `pushState`, como o roteador do Next faz.
vi.mock("next/navigation", async () => {
  const React = await import("react");
  const subscribe = (notify: () => void) => {
    window.addEventListener("lbb-nav", notify);
    window.addEventListener("popstate", notify);
    return () => {
      window.removeEventListener("lbb-nav", notify);
      window.removeEventListener("popstate", notify);
    };
  };

  return {
    useRouter: () => ({ refresh, push: vi.fn() }),
    useSearchParams: () => {
      const search = React.useSyncExternalStore(
        subscribe,
        () => window.location.search,
        () => "",
      );
      return new URLSearchParams(search);
    },
  };
});
// A casca do app puxa trilho, contagens e busca — nada disto é o que se testa aqui.
vi.mock("../app/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

/**
 * A marca "Pronto Revisão Humana" na estante: chip rosa numa linha só, filtro com contagem e na URL,
 * fila por idade e a ação do menu "..." — otimista, com "Desfazer".
 */

const AGORA = new Date("2026-12-11T15:00:00.000Z");
const espera = (iso: string) => describeHumanReviewWait(new Date(iso), AGORA);

const originalPushState = window.history.pushState.bind(window.history);

beforeEach(() => {
  window.history.pushState = (...args: Parameters<History["pushState"]>) => {
    originalPushState(...args);
    window.dispatchEvent(new Event("lbb-nav"));
  };
  originalPushState(null, "", "/bibliotecas/matematica");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.pushState = originalPushState;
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
  humanReviewWait: null,
  updatedLabel: "agora",
  via: null,
  ...over,
});

const mostrar = (books: readonly ShelfBook[]) =>
  render(
    <LibraryScreen
      library={{ id: "w1", name: "Matemática", slug: "matematica", description: null }}
      books={books}
      questionTotal={books.length * 10}
      lastActivityLabel={null}
      included={[]}
      otherLibraries={[]}
    />,
  );

const ANTIGO = "2026-12-08T12:00:00.000Z";
const RECENTE = "2026-12-10T12:00:00.000Z";

const PRONTO = livro({
  id: "a",
  title: "Livro Pronto",
  state: "a-revisar",
  invalidCount: 3,
  humanReviewWait: espera(RECENTE),
});
const PRONTO_ANTIGO = livro({
  id: "c",
  title: "Livro Antigo",
  humanReviewWait: espera(ANTIGO),
});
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

  it("diz desde quando e há quantos dias, no title e no aria-label", () => {
    mostrar([PRONTO]);

    const frase = "Pronto para o seu parecer desde 10/12/2026 (ontem)";
    const chip = within(linha("Livro Pronto")).getByLabelText(frase);
    expect(chip.getAttribute("title")).toBe(frase);
  });

  it("os dois chips ficam no mesmo contêiner de uma linha só, que quebra só se faltar largura", () => {
    mostrar([PRONTO]);

    const chips = linha("Livro Pronto").querySelector(".lbb-shelf-states");
    expect(chips?.querySelectorAll(".lbb-acervo-pill")).toHaveLength(2);
  });
});

describe("filtro Prontos para revisão", () => {
  it("só aparece quando algum livro tem a marca", () => {
    mostrar([COMUM]);
    expect(screen.queryByRole("button", { name: /Prontos para revisão/ })).toBeNull();
  });

  it("traz a contagem e recorta a lista nos livros marcados", () => {
    mostrar([PRONTO, PRONTO_ANTIGO, COMUM]);

    fireEvent.click(screen.getByRole("button", { name: "Prontos para revisão · 2" }));

    expect(screen.getByText("Livro Pronto")).toBeTruthy();
    expect(screen.queryByText("Livro Comum")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Todos" }));
    expect(screen.getByText("Livro Comum")).toBeTruthy();
  });

  it("guarda o recorte na URL e volta a Todos limpando o parâmetro", () => {
    mostrar([PRONTO, COMUM]);

    fireEvent.click(screen.getByRole("button", { name: "Prontos para revisão · 1" }));
    expect(window.location.search).toBe("?filtro=prontos");

    fireEvent.click(screen.getByRole("button", { name: "Todos" }));
    expect(window.location.search).toBe("");
  });

  it("abre já recortado quando a URL traz ?filtro=prontos", () => {
    originalPushState(null, "", "/bibliotecas/matematica?filtro=prontos");
    mostrar([PRONTO, COMUM]);

    expect(screen.queryByText("Livro Comum")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Prontos para revisão · 1" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("ignora um recorte desconhecido na URL", () => {
    originalPushState(null, "", "/bibliotecas/matematica?filtro=qualquer");
    mostrar([PRONTO, COMUM]);

    expect(screen.getByText("Livro Comum")).toBeTruthy();
  });

  it("ordena pela data da marca, o mais antigo primeiro, e diz há quanto tempo espera", () => {
    mostrar([PRONTO, PRONTO_ANTIGO]);

    // Fora do recorte vale a ordem do servidor (a recebida).
    const titulos = () =>
      screen.getAllByRole("row").slice(1).map((row) => row.querySelector(".lbb-shelf-title")?.textContent);
    expect(titulos()).toEqual(["Livro Pronto", "Livro Antigo"]);

    fireEvent.click(screen.getByRole("button", { name: "Prontos para revisão · 2" }));
    expect(titulos()).toEqual(["Livro Antigo", "Livro Pronto"]);
    expect(screen.getByText("há 3 dias")).toBeTruthy();
  });

  it("volta a Todos sozinho quando a última marca sai com o recorte aberto", () => {
    originalPushState(null, "", "/bibliotecas/matematica?filtro=prontos");
    const { rerender } = mostrar([PRONTO, COMUM]);

    rerender(
      <LibraryScreen
        library={{ id: "w1", name: "Matemática", slug: "matematica", description: null }}
        books={[{ ...PRONTO, humanReviewWait: null }, COMUM]}
        questionTotal={20}
        lastActivityLabel={null}
        included={[]}
        otherLibraries={[]}
      />,
    );

    expect(screen.getByText("Livro Pronto")).toBeTruthy();
    expect(screen.getByText("Livro Comum")).toBeTruthy();
  });
});

describe("menu da linha", () => {
  const stubFetch = (status = 200) => {
    const chamadas: { url: string; method: string | undefined; body: unknown }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      chamadas.push({
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve({ ok: status < 400, status });
    });
    return chamadas;
  };

  const abrirMenu = async (titulo: string, item: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Ações do livro ${titulo}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  };

  it("marca na hora (chip antes da resposta), chama PUT e oferece Desfazer", async () => {
    const chamadas = stubFetch();
    mostrar([COMUM]);

    await abrirMenu("Livro Comum", "Marcar pronto para revisão humana");

    // Otimista: o chip já está lá, e o servidor ainda não foi nem refeito.
    expect(within(linha("Livro Comum")).getByText("Pronto Revisão Humana")).toBeTruthy();

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(chamadas).toEqual([
      { url: "/api/publications/b/human-review-ready", method: "PUT", body: undefined },
    ]);
    expect(await screen.findByText("“Livro Comum” está pronto para o seu parecer.")).toBeTruthy();

    // Desfazer o "marcar" tira a marca.
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(within(linha("Livro Comum")).queryByText("Pronto Revisão Humana")).toBeNull();
    await waitFor(() => expect(chamadas.at(-1)?.method).toBe("DELETE"));
  });

  it("tira a marca (DELETE) e o Desfazer devolve a data original", async () => {
    const chamadas = stubFetch();
    mostrar([PRONTO]);

    expect(screen.queryByRole("menuitem", { name: "Marcar pronto para revisão humana" })).toBeNull();
    await abrirMenu("Livro Pronto", "Tirar a marca de pronto");

    expect(within(linha("Livro Pronto")).queryByText("Pronto Revisão Humana")).toBeNull();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(chamadas[0]).toMatchObject({ url: "/api/publications/a/human-review-ready", method: "DELETE" });

    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));

    expect(within(linha("Livro Pronto")).getByText("Pronto Revisão Humana")).toBeTruthy();
    await waitFor(() => expect(chamadas).toHaveLength(2));
    expect(chamadas[1]).toEqual({
      url: "/api/publications/a/human-review-ready",
      method: "PUT",
      body: { readyAt: RECENTE },
    });
  });

  it("Ctrl+Z desfaz o último aviso", async () => {
    const chamadas = stubFetch();
    mostrar([PRONTO]);

    await abrirMenu("Livro Pronto", "Tirar a marca de pronto");
    await screen.findByRole("button", { name: "Desfazer" });

    act(() => {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    });

    expect(within(linha("Livro Pronto")).getByText("Pronto Revisão Humana")).toBeTruthy();
    await waitFor(() => expect(chamadas.at(-1)?.method).toBe("PUT"));
  });

  it("o aviso some sozinho em cerca de 6 s", async () => {
    stubFetch();
    mostrar([PRONTO]);
    await abrirMenu("Livro Pronto", "Tirar a marca de pronto");
    await screen.findByRole("button", { name: "Desfazer" });

    await waitFor(() => expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull(), {
      timeout: 7000,
    });
  }, 10_000);

  it("se a rota falha, volta o estado e avisa", async () => {
    stubFetch(500);
    mostrar([COMUM]);

    await abrirMenu("Livro Comum", "Marcar pronto para revisão humana");

    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("Não deu para marcar “Livro Comum”.");
    expect(within(linha("Livro Comum")).queryByText("Pronto Revisão Humana")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("se a rede cai, também volta o estado", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    mostrar([PRONTO]);

    await abrirMenu("Livro Pronto", "Tirar a marca de pronto");

    expect((await screen.findByRole("alert")).textContent).toContain("Não deu para tirar a marca");
    expect(within(linha("Livro Pronto")).getByText("Pronto Revisão Humana")).toBeTruthy();
  });
});
