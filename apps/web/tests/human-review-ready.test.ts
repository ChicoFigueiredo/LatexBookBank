import { describe, expect, it } from "vitest";

import {
  clearHumanReviewReady,
  markHumanReviewReady,
  PublicationNotFoundError,
} from "@modules/publications/application/manage-publications";
import type {
  PublicationRepository,
  PublicationSummary,
} from "@modules/publications/domain/publication-repository";

/**
 * A marca manual "Pronto Revisão Humana": o agente declara o livro terminado, o dono a tira depois
 * do parecer.
 *
 * O que estes testes guardam é a **regra**, não a gravação: marcar duas vezes não move a data (ela
 * diz desde quando o livro espera o dono), desmarcar sem marca não grava nada, e livro que não
 * existe é erro — não um sucesso silencioso que faria o script dizer "marcado" sobre um id errado.
 */

const AGORA = new Date("2026-12-11T12:00:00.000Z");
const ANTES = new Date("2026-12-01T08:00:00.000Z");

function fake(inicial: Date | null | "inexistente") {
  const gravacoes: (Date | null)[] = [];
  let atual = inicial === "inexistente" ? null : inicial;

  const publications = {
    findById: async (): Promise<PublicationSummary | null> =>
      inicial === "inexistente"
        ? null
        : {
            id: "p1",
            workspaceId: "w1",
            title: "Fundamentos 1",
            nickname: null,
            publisher: null,
            nodeCount: 0,
            humanReviewReadyAt: atual,
          },
    setHumanReviewReadyAt: async (_id: string, at: Date | null) => {
      gravacoes.push(at);
      atual = at;
      return inicial !== "inexistente";
    },
  } as unknown as PublicationRepository;

  return { deps: { publications }, gravacoes };
}

describe("markHumanReviewReady", () => {
  it("grava a data e devolve o estado novo", async () => {
    const { deps, gravacoes } = fake(null);

    const marca = await markHumanReviewReady(deps, "p1", AGORA);

    expect(marca).toEqual({ id: "p1", title: "Fundamentos 1", humanReviewReadyAt: AGORA });
    expect(gravacoes).toEqual([AGORA]);
  });

  it("é idempotente: marcar de novo não move a data nem grava", async () => {
    const { deps, gravacoes } = fake(ANTES);

    const marca = await markHumanReviewReady(deps, "p1", AGORA);

    expect(marca.humanReviewReadyAt).toEqual(ANTES);
    expect(gravacoes).toEqual([]);
  });

  it("recusa o livro que não existe", async () => {
    const { deps, gravacoes } = fake("inexistente");

    await expect(markHumanReviewReady(deps, "fantasma", AGORA)).rejects.toBeInstanceOf(
      PublicationNotFoundError,
    );
    expect(gravacoes).toEqual([]);
  });
});

describe("clearHumanReviewReady", () => {
  it("volta a data a null", async () => {
    const { deps, gravacoes } = fake(ANTES);

    const marca = await clearHumanReviewReady(deps, "p1");

    expect(marca).toEqual({ id: "p1", title: "Fundamentos 1", humanReviewReadyAt: null });
    expect(gravacoes).toEqual([null]);
  });

  it("é idempotente: sem marca, não grava", async () => {
    const { deps, gravacoes } = fake(null);

    const marca = await clearHumanReviewReady(deps, "p1");

    expect(marca.humanReviewReadyAt).toBeNull();
    expect(gravacoes).toEqual([]);
  });

  it("recusa o livro que não existe", async () => {
    const { deps } = fake("inexistente");

    await expect(clearHumanReviewReady(deps, "fantasma")).rejects.toBeInstanceOf(
      PublicationNotFoundError,
    );
  });
});
