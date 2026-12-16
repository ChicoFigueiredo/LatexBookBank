import type { Tx } from "@infrastructure/database/sqlite/transaction";

/**
 * Tira da vista a carga ANPEC de um ano para que a transcrição corrigida entre no lugar (`apply-anpec-prova.ts
 * --substituir`), sem apagar nada: o nó ganha `deletedAt` (a lixeira do app) e a questão, que só existe pelo nó, sai
 * junto. Só mexe em nós da **publicação** pedida, e só quando todos são da carga ANPEC daquele ano — estruturais
 * (capítulo, seção, anexo) ou questão cuja chave (`nickname`) começa por `ANPEC:<ano>:`. Se houver uma questão de outra
 * origem na publicação (alguém acrescentou à mão), recusa em vez de adivinhar o que é de quem.
 */
export async function softDeleteAnpecProva(
  tx: Tx,
  publicationId: string,
  ano: number,
  now: Date = new Date(),
): Promise<{ readonly nodes: number }> {
  const prefix = `ANPEC:${ano}:`;
  const live = await tx.documentNode.findMany({
    where: { publicationId, deletedAt: null },
    select: { id: true, kind: true, question: { select: { nickname: true } } },
  });

  const foreign = live.filter((node) => node.question !== null && !(node.question.nickname ?? "").startsWith(prefix));
  if (foreign.length > 0) {
    throw new Error(
      `A publicação tem ${foreign.length} questão(ões) que não são da carga ANPEC ${ano}; o --substituir não as toca. Resolva à mão.`,
    );
  }

  const done = await tx.documentNode.updateMany({
    where: { id: { in: live.map((node) => node.id) } },
    data: { deletedAt: now },
  });
  return { nodes: done.count };
}
