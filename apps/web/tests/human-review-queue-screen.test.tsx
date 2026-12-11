// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HumanReviewScreen, type QueueItem } from "../app/revisao-humana/human-review-screen";
import { BookOverviewScreen } from "../app/publications/[id]/book-overview-screen";
import { describeHumanReviewWait } from "@modules/publications/domain/human-review";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock("../app/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

/**
 * A fila global e a página do livro: onde o dono dá o parecer. As duas tiram a marca com o mesmo
 * gesto da estante (otimista, com Desfazer) — o que muda é onde o gesto está.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

const AGORA = new Date("2026-12-11T15:00:00.000Z");
const espera = (iso: string) => describeHumanReviewWait(new Date(iso), AGORA);

const item = (over: Partial<QueueItem> & Pick<QueueItem, "id" | "title">): QueueItem => ({
  nickname: null,
  subtitle: null,
  libraryName: "Matemática",
  librarySlug: "matematica",
  invalidCount: 0,
  wait: espera("2026-12-10T12:00:00.000Z"),
  ...over,
});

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

describe("fila de revisão humana", () => {
  const ANTIGO = item({
    id: "a",
    title: "Livro Antigo",
    libraryName: "Física",
    invalidCount: 4,
    wait: espera("2026-12-01T12:00:00.000Z"),
  });
  const NOVO = item({ id: "b", title: "Livro Novo" });

  it("lista título, biblioteca, a revisar e desde quando, o mais antigo primeiro", () => {
    render(<HumanReviewScreen items={[ANTIGO, NOVO]} />);

    const linhas = screen.getAllByRole("row").slice(1);
    expect(linhas).toHaveLength(2);

    const primeira = within(linhas[0] as HTMLElement);
    expect(primeira.getByText("Livro Antigo")).toBeTruthy();
    expect(primeira.getByText("Física")).toBeTruthy();
    expect(primeira.getByText("4 a revisar")).toBeTruthy();
    expect(primeira.getByText("há 10 dias")).toBeTruthy();
    expect(primeira.getByText("01/12/2026")).toBeTruthy();

    expect(within(linhas[1] as HTMLElement).getByText("Livro Novo")).toBeTruthy();
  });

  it("clicar no livro abre o resumo dele", () => {
    render(<HumanReviewScreen items={[ANTIGO]} />);

    expect(screen.getByRole("link", { name: /Livro Antigo/ }).getAttribute("href")).toBe(
      "/publications/a",
    );
  });

  it("estado vazio quando nenhum livro espera", () => {
    render(<HumanReviewScreen items={[]} />);

    expect(screen.getByText("Nenhum livro esperando o seu parecer")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("'Parecer dado' tira a linha na hora e o Desfazer a devolve no mesmo lugar, com a data", async () => {
    const chamadas = stubFetch();
    render(<HumanReviewScreen items={[ANTIGO, NOVO]} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Parecer dado — tirar a marca de “Livro Antigo”" }),
    );

    expect(screen.queryByText("Livro Antigo")).toBeNull();
    expect(screen.getByText("Livro Novo")).toBeTruthy();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(chamadas[0]).toMatchObject({ method: "DELETE", url: "/api/publications/a/human-review-ready" });

    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));

    const titulos = screen.getAllByRole("row").slice(1).map((r) => r.querySelector(".lbb-shelf-title")?.textContent);
    expect(titulos).toEqual(["Livro Antigo", "Livro Novo"]);
    await waitFor(() => expect(chamadas).toHaveLength(2));
    expect(chamadas[1]).toMatchObject({ method: "PUT", body: { readyAt: ANTIGO.wait.readyAt } });
  });

  it("tirar a última marca mostra o estado vazio, com o Desfazer à mão", async () => {
    stubFetch();
    render(<HumanReviewScreen items={[NOVO]} />);

    fireEvent.click(screen.getByRole("button", { name: /Parecer dado/ }));

    expect(await screen.findByText("Nenhum livro esperando o seu parecer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desfazer" })).toBeTruthy();
  });
});

describe("página do livro", () => {
  const livro = (humanReviewWait: ReturnType<typeof espera> | null) =>
    ({
      id: "p1",
      title: "Fundamentos 1",
      subtitle: null,
      nickname: null,
      authors: null,
      libraryName: "Matemática",
      librarySlug: "matematica",
      mark: "F",
      meta: [],
      chapters: [{ id: "c", label: "1", title: "Conjuntos", questionCount: 2, invalidCount: 0, reviewedCount: 2, pct: 100 }],
      questionCount: 2,
      invalidCount: 0,
      issues: [],
      source: null,
      previousSources: [],
      capture: null,
      reviewedRange: null,
      isEmpty: false,
      justCreated: false,
      humanReviewWait,
    }) satisfies Parameters<typeof BookOverviewScreen>[0]["book"];

  const mostrar = (wait: ReturnType<typeof espera> | null) =>
    render(<BookOverviewScreen book={livro(wait)} resolution={null} ocr={null} />);

  it("com a marca, abre com a faixa rosa e o botão que encerra a espera", () => {
    mostrar(espera("2026-12-08T12:00:00.000Z"));

    expect(
      screen.getByText("Pronto para o seu parecer desde 08/12/2026 (há 3 dias)"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Parecer dado — tirar a marca" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Marcar pronto para revisão humana" })).toBeNull();
  });

  it("'Parecer dado' some com a faixa, chama DELETE e oferece Desfazer", async () => {
    const chamadas = stubFetch();
    mostrar(espera("2026-12-08T12:00:00.000Z"));

    fireEvent.click(screen.getByRole("button", { name: "Parecer dado — tirar a marca" }));

    expect(screen.queryByRole("region", { name: "Pronto Revisão Humana" })).toBeNull();
    await waitFor(() => expect(chamadas[0]?.method).toBe("DELETE"));

    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    expect(screen.getByRole("region", { name: "Pronto Revisão Humana" })).toBeTruthy();
  });

  it("sem a marca, oferece 'Marcar pronto para revisão humana' nas ações da página", async () => {
    const chamadas = stubFetch();
    mostrar(null);

    expect(screen.queryByRole("region", { name: "Pronto Revisão Humana" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Marcar pronto para revisão humana" }));

    expect(screen.getByRole("region", { name: "Pronto Revisão Humana" })).toBeTruthy();
    await waitFor(() => expect(chamadas[0]?.method).toBe("PUT"));
  });
});
