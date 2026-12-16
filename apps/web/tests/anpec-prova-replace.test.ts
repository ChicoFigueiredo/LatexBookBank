import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** `--substituir` do apply-anpec-prova: a carga do ano sai da vista na transação, sem tocar em outra publicação. */

let dispose: () => Promise<void>;

beforeAll(async () => {
  dispose = (await createTempDatabase()).dispose;
});

afterAll(async () => {
  await dispose();
});

async function seed(slug: string, nicknames: (string | null)[]) {
  const { prisma } = await import("@infrastructure/database/sqlite/client");
  const workspace = await prisma.workspace.create({ data: { name: slug, slug } });
  const publication = await prisma.publication.create({ data: { workspaceId: workspace.id, title: `Exame ${slug}` } });
  const ids: string[] = [];
  for (const [index, nickname] of nicknames.entries()) {
    const question = nickname === null ? null : await prisma.question.create({ data: { type: "DISCURSIVE", nickname }, select: { id: true } });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: publication.id,
        kind: question ? "QUESTION" : "CHAPTER",
        sortKey: `a${index}`,
        ...(question ? { questionId: question.id } : { title: "Macroeconomia" }),
      },
      select: { id: true },
    });
    ids.push(node.id);
  }
  return { prisma, publication, ids };
}

describe("softDeleteAnpecProva", () => {
  it("põe na lixeira só os nós da publicação, estruturais e de questão ANPEC do ano, e conta quantos", async () => {
    const { softDeleteAnpecProva } = await import("@modules/scan/infrastructure/prisma-anpec-prova-replace");
    const alvo = await seed("alvo", [null, "ANPEC:2008:macroeconomia:1", "ANPEC:2008:macroeconomia:1:0"]);
    const outra = await seed("outra", [null, "ANPEC:2008:macroeconomia:1"]);

    const now = new Date("2026-12-16T12:00:00Z");
    const result = await alvo.prisma.$transaction((tx) => softDeleteAnpecProva(tx, alvo.publication.id, 2008, now));

    expect(result.nodes).toBe(3);
    const mine = await alvo.prisma.documentNode.findMany({ where: { publicationId: alvo.publication.id }, select: { deletedAt: true } });
    expect(mine.every((node) => node.deletedAt?.getTime() === now.getTime())).toBe(true);
    const theirs = await alvo.prisma.documentNode.findMany({ where: { publicationId: outra.publication.id }, select: { deletedAt: true } });
    expect(theirs.every((node) => node.deletedAt === null)).toBe(true);
  });

  it("recusa, sem alterar nada, quando a publicação tem questão de outra origem ou de outro ano", async () => {
    const { softDeleteAnpecProva } = await import("@modules/scan/infrastructure/prisma-anpec-prova-replace");
    const mista = await seed("mista", [null, "ANPEC:2008:macroeconomia:1", "ENEM:2019:matematica:3"]);

    await expect(mista.prisma.$transaction((tx) => softDeleteAnpecProva(tx, mista.publication.id, 2008))).rejects.toThrow(/não são da carga ANPEC 2008/);
    const rows = await mista.prisma.documentNode.findMany({ where: { publicationId: mista.publication.id }, select: { deletedAt: true } });
    expect(rows.every((node) => node.deletedAt === null)).toBe(true);
  });

  it("não conta de novo o que já estava na lixeira", async () => {
    const { softDeleteAnpecProva } = await import("@modules/scan/infrastructure/prisma-anpec-prova-replace");
    const pub = await seed("repetida", [null, "ANPEC:2010:estatistica:2"]);
    await pub.prisma.$transaction((tx) => softDeleteAnpecProva(tx, pub.publication.id, 2010));
    const again = await pub.prisma.$transaction((tx) => softDeleteAnpecProva(tx, pub.publication.id, 2010));
    expect(again.nodes).toBe(0);
  });
});
