import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { PrismaConferenceStore as Store } from "@modules/math-derive/infrastructure/prisma-conference-store";
import type { ItemRecord } from "@modules/math-derive/application/ports";

import { createTempDatabase } from "./support/temp-database";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * A Conferência contra um SQLite real, com as migrações: lê a árvore do livro (incluindo a
 * Convenção numérica da publicação), grava itens e células, e reconferir substitui as células sem
 * perder a marca de quem confirmou (que o chamador carrega).
 */

let dispose: () => Promise<void>;
let prisma: PrismaClient;
let store: Store;

beforeAll(async () => {
  const db = await createTempDatabase();
  dispose = db.dispose;
  ({ prisma } = await import("@infrastructure/database/sqlite/client"));
  const loaded = await import("@modules/math-derive/infrastructure/prisma-conference-store");
  store = new loaded.PrismaConferenceStore();
});

afterAll(async () => {
  await dispose();
});

describe("a Conferência no banco", () => {
  it("lê a árvore e a Convenção numérica, e grava itens e células", async () => {
    const workspace = await prisma.workspace.create({ data: { name: "Acervo", slug: "acervo" } });
    const publication = await prisma.publication.create({
      data: { workspaceId: workspace.id, title: "Larson", decimalSeparator: ".", thousandsSeparator: "," },
    });
    const chapter = await prisma.documentNode.create({
      data: { publicationId: publication.id, kind: "CHAPTER", sortKey: "a0", originalLabel: "I" },
    });
    const section = await prisma.documentNode.create({
      data: { publicationId: publication.id, parentId: chapter.id, kind: "SECTION", sortKey: "a0", originalLabel: "I" },
    });
    const question = await prisma.question.create({
      data: {
        type: "DISCURSIVE",
        statementLatex: "$2.5 + 1$",
        answerLatex: "$3.5$",
        options: { create: [{ sortKey: "a0", statementLatex: "alternativa", isCorrect: true }] },
      },
    });
    const node = await prisma.documentNode.create({
      data: {
        publicationId: publication.id,
        parentId: section.id,
        kind: "QUESTION",
        sortKey: "a0",
        originalLabel: "1",
        questionId: question.id,
      },
    });

    const loaded = await store.loadPublication(publication.id);
    expect(loaded?.convention).toEqual({ decimal: ".", thousands: "," });
    expect(loaded?.rows).toHaveLength(3);
    expect(loaded?.rows.find((r) => r.id === node.id)?.question).toMatchObject({
      statementLatex: "$2.5 + 1$",
      answerLatex: "$3.5$",
      correctOptions: ["alternativa"],
    });

    const record = (verdict: "ok" | "falhou"): ItemRecord => ({
      publicationId: publication.id,
      nodeId: node.id,
      item: { id: "cap01-s01.e1", tipo: "exercicio", rotulo: "Exercício 1", latex: "$2.5 + 1$", hash: "abc123" },
      aiModel: "gemma3:12b",
      instructionsDigest: "d1",
      engineVersion: "rodada_livro@x",
      cells: [
        {
          position: 0,
          chave: "cap01-s01.e1#t0",
          cell: { papel: "texto", markdown: "**Exercício 1**" },
          engineUnicode: null, engineLatex: null, expectedJson: null, verdict: null,
          unicodeOutput: null, latexOutput: null, unicodeSeal: null, latexSeal: null, parity: null,
          notes: [], suspicion: null, comparison: null, level: null, suggestedCause: null, carried: null,
        },
        {
          position: 1,
          chave: "cap01-s01.e1#1",
          cell: { papel: "calculo", unicode: "2.5 + 1", latex: "2.5 + 1", esperado: { tipo: "valor", valor: "3.5" }, origem: "resposta" },
          engineUnicode: "2,5 + 1", engineLatex: "2{,}5 + 1", expectedJson: '{"tipo":"valor","valor":"3,5"}', verdict,
          unicodeOutput: "3,5", latexOutput: "3,5", unicodeSeal: null, latexSeal: null, parity: true,
          notes: ["nota"], suspicion: null, comparison: null,
          level: verdict === "ok" ? "CONFERIDA" : null, suggestedCause: null,
          carried:
            verdict === "ok"
              ? { confirmedBy: "ana@exemplo", confirmedAt: new Date("2026-12-08T14:00:00Z"), cause: null, causeNote: null, causeBy: null, causeAt: null }
              : null,
        },
      ],
    });

    await store.saveItem(record("ok"));
    await store.saveItem(record("ok"));
    const cells = await prisma.mathDeriveCell.findMany({ orderBy: { position: "asc" } });
    expect(cells).toHaveLength(2);
    expect(cells[1]).toMatchObject({
      verdict: "ok",
      level: "CONFERIDA",
      confirmedBy: "ana@exemplo",
      engineLatex: "2{,}5 + 1",
      notesJson: '["nota"]',
    });
    expect(await prisma.mathDeriveItem.count()).toBe(1);

    const previous = await store.previousItems(publication.id);
    expect(previous.get(node.id)).toMatchObject({ itemHash: "abc123" });
    expect(previous.get(node.id)?.cells[1]).toMatchObject({ confirmedBy: "ana@exemplo" });

    // A causa (#299): proposta, marca e Nota de errata; reconferir a célula igual não perde a proposta.
    const { PrismaCauseStore } = await import("@modules/math-derive/infrastructure/prisma-cause-store");
    const causes = new PrismaCauseStore();
    const [calc] = await causes.loadCells(publication.id, 1);
    expect(calc).toMatchObject({ chave: "cap01-s01.e1#1", questionId: question.id, proposal: null });
    await causes.saveProposal(calc!.id, { cause: "ERRATA", reason: "r", fix: { respostaCerta: "4" }, by: "a" }, new Date());
    await causes.markCause(calc!.id, { cause: "TRANSCRICAO", note: "", by: "Chico", at: new Date(), redo: true });
    const errata = { questionId: question.id, chave: calc!.chave, bookAnswer: "3.5", correctAnswer: "4", note: "n", by: "Chico" };
    await causes.saveErrata(errata);
    await causes.saveErrata(errata);
    expect(await prisma.errataNote.count()).toBe(1);
    const carried = (await store.previousItems(publication.id)).get(node.id)!.cells[1]!;
    expect(carried).toMatchObject({ proposedCause: "ERRATA", cause: "TRANSCRICAO" });
    const again = record("ok");
    await store.saveItem({ ...again, cells: again.cells.map((c) => (c.position === 1 ? { ...c, carried } : c)) });
    expect((await causes.loadCells(publication.id))[0]).toMatchObject({ proposal: { fix: { respostaCerta: "4" } } });
    expect((await prisma.mathDeriveCell.findFirst({ where: { position: 1 } }))?.redoRequestedAt).not.toBeNull();

    // Apagar o livro leva os itens e as células junto.
    await prisma.publication.delete({ where: { id: publication.id } });
    expect(await prisma.mathDeriveItem.count()).toBe(0);
    expect(await prisma.mathDeriveCell.count()).toBe(0);
  });
});
