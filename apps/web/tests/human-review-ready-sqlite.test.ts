import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { jsonRequest, paramsOf, seedLibrary } from "./support/assessment-seed";
import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/**
 * A marca "Pronto Revisão Humana" contra um SQLite real, pela rota — o caminho que a estante e o
 * script percorrem. O que só o banco prova: a coluna existe na migração, a gravação **não** mexe em
 * `updatedAt` (marcar em lote não pode jogar os livros para o topo da estante nem trocar a "última
 * edição"), e a estante lê a marca.
 */

let dispose: () => Promise<void>;

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});

afterAll(async () => {
  await dispose();
});

const rota = () => import("../app/api/publications/[id]/human-review-ready/route");

type Resposta = { publication: { id: string; title: string; humanReviewReadyAt: string | null } };

describe("a rota da marca Pronto Revisão Humana", () => {
  it("PUT marca, DELETE tira, e os dois são idempotentes", async () => {
    const { prisma, publication } = await seedLibrary("marca-ida-e-volta");
    const { PUT, DELETE } = await rota();
    const params = paramsOf({ id: publication.id });

    const marcou = await PUT(jsonRequest("PUT"), params);
    expect(marcou.status).toBe(200);
    const primeira = ((await marcou.json()) as Resposta).publication;
    expect(primeira.humanReviewReadyAt).toEqual(expect.any(String));

    // Marcar de novo devolve a mesma data: ela diz desde quando o livro espera o dono.
    const denovo = ((await (await PUT(jsonRequest("PUT"), params)).json()) as Resposta).publication;
    expect(denovo.humanReviewReadyAt).toBe(primeira.humanReviewReadyAt);
    const linha = await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(linha.humanReviewReadyAt?.toISOString()).toBe(primeira.humanReviewReadyAt);

    const tirou = await DELETE(jsonRequest("DELETE"), params);
    expect(tirou.status).toBe(200);
    expect(((await tirou.json()) as Resposta).publication.humanReviewReadyAt).toBeNull();
    expect(
      (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } }))
        .humanReviewReadyAt,
    ).toBeNull();

    // Tirar de quem já não tem a marca é só repetir o estado.
    expect((await DELETE(jsonRequest("DELETE"), params)).status).toBe(200);
  });

  it("devolve 404 para o livro que não existe", async () => {
    await seedLibrary("marca-inexistente");
    const { PUT, DELETE } = await rota();

    for (const handler of [PUT, DELETE]) {
      const response = await handler(jsonRequest("PUT"), paramsOf({ id: "nao-existe" }));
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "publication_not_found" });
    }
  });

  it("não conta como edição: updatedAt fica como estava", async () => {
    const { prisma, publication } = await seedLibrary("marca-sem-editar");
    const antes = new Date("2026-01-02T03:04:05.000Z");
    await prisma.publication.update({ where: { id: publication.id }, data: { updatedAt: antes } });
    const { PUT, DELETE } = await rota();
    const params = paramsOf({ id: publication.id });

    await PUT(jsonRequest("PUT"), params);
    expect(
      (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } })).updatedAt,
    ).toEqual(antes);

    await DELETE(jsonRequest("DELETE"), params);
    expect(
      (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } })).updatedAt,
    ).toEqual(antes);
  });

  it("a estante lê a marca, sem trocar o estado do livro", async () => {
    const { workspace, publication } = await seedLibrary("marca-na-estante");
    const { readLibraryShelf } = await import(
      "@modules/publications/infrastructure/prisma-library-shelf"
    );
    const { PUT } = await rota();

    const antes = (await readLibraryShelf(workspace.id)).books[0];
    expect(antes).toMatchObject({ id: publication.id, humanReviewReady: false });

    await PUT(jsonRequest("PUT"), paramsOf({ id: publication.id }));

    const depois = (await readLibraryShelf(workspace.id)).books[0];
    expect(depois).toMatchObject({ humanReviewReady: true, state: antes?.state });
  });
});
