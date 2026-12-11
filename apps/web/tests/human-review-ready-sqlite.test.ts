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
    expect(antes).toMatchObject({ id: publication.id, humanReviewReadyAt: null });

    await PUT(jsonRequest("PUT"), paramsOf({ id: publication.id }));

    const depois = (await readLibraryShelf(workspace.id)).books[0];
    expect(depois).toMatchObject({ humanReviewReadyAt: expect.any(Date), state: antes?.state });
  });

  it("PUT com { readyAt } devolve a marca à data de antes (o Desfazer do 'tirar')", async () => {
    const { prisma, publication } = await seedLibrary("marca-restaurada");
    const { PUT, DELETE } = await rota();
    const params = paramsOf({ id: publication.id });
    const antes = "2026-12-01T08:00:00.000Z";

    await PUT(jsonRequest("PUT", { readyAt: antes }), params);
    expect(
      (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } }))
        .humanReviewReadyAt?.toISOString(),
    ).toBe(antes);

    // Já marcado: um corpo novo não move a data.
    await PUT(jsonRequest("PUT", { readyAt: "2026-12-05T08:00:00.000Z" }), params);
    expect(
      (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } }))
        .humanReviewReadyAt?.toISOString(),
    ).toBe(antes);

    await DELETE(jsonRequest("DELETE"), params);

    // Data no futuro ou lixo no corpo: marca agora, em vez de empurrar o livro para o fim da fila.
    for (const corpo of [{ readyAt: "2999-01-01T00:00:00.000Z" }, { readyAt: "nao-e-data" }]) {
      await PUT(jsonRequest("PUT", corpo), params);
      const gravada = (await prisma.publication.findUniqueOrThrow({ where: { id: publication.id } }))
        .humanReviewReadyAt;
      expect(gravada && gravada.getTime() <= Date.now()).toBe(true);
      await DELETE(jsonRequest("DELETE"), params);
    }
  });

  it("a fila lê os livros marcados de todas as bibliotecas, do mais antigo ao mais novo", async () => {
    const um = await seedLibrary("fila-a");
    const dois = await seedLibrary("fila-b");
    const { readHumanReviewQueue } = await import(
      "@modules/publications/infrastructure/prisma-human-review-queue"
    );
    const { PUT } = await rota();

    await PUT(jsonRequest("PUT", { readyAt: "2026-12-05T08:00:00.000Z" }), paramsOf({ id: um.publication.id }));
    await PUT(jsonRequest("PUT", { readyAt: "2026-12-02T08:00:00.000Z" }), paramsOf({ id: dois.publication.id }));

    const fila = (await readHumanReviewQueue()).filter((item) =>
      [um.publication.id, dois.publication.id].includes(item.id),
    );
    expect(fila.map((item) => item.id)).toEqual([dois.publication.id, um.publication.id]);
    expect(fila[0]).toMatchObject({
      libraryName: dois.workspace.name,
      librarySlug: dois.workspace.slug,
      invalidCount: 0,
    });
  });

  it("a lista de bibliotecas e o rail contam os marcados", async () => {
    const { workspace, publication } = await seedLibrary("contagem-marcados");
    const { PrismaLibraryRepository } = await import(
      "@modules/workspaces/infrastructure/prisma-library-repository"
    );
    const { readRailSummary } = await import("@modules/workspaces/infrastructure/prisma-rail-summary");
    const { PUT, DELETE } = await rota();
    const doLivro = async () =>
      (await new PrismaLibraryRepository().findById(workspace.id))?.humanReviewReadyCount;

    const railAntes = (await readRailSummary()).humanReview;
    expect(await doLivro()).toBe(0);

    await PUT(jsonRequest("PUT"), paramsOf({ id: publication.id }));
    expect(await doLivro()).toBe(1);
    expect((await readRailSummary()).humanReview).toBe(railAntes + 1);

    await DELETE(jsonRequest("DELETE"), paramsOf({ id: publication.id }));
    expect(await doLivro()).toBe(0);
    expect((await readRailSummary()).humanReview).toBe(railAntes);
  });
});
