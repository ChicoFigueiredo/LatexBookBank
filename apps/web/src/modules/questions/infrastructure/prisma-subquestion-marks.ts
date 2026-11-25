import { appendQuestionRevision } from "@infrastructure/agent/prisma-question-state";
import type { Tx } from "@infrastructure/database/sqlite/transaction";
import { tagKey } from "@modules/questions/domain/tag";
import type { SubquestionMarks } from "@modules/questions/domain/subquestion-marks";

/**
 * Grava as marcas da divisão em subquestões na questão-pai, dentro da transação de quem dividiu.
 *
 * Três coisas, e as três são o que faz o "Com problema" durar:
 * - as **tags** da biblioteca (`subquestoes-auto`, `subquestoes-revisar`), reaproveitando a tag que
 *   o workspace já tem com a mesma chave — a regra de duplicata é a de `tagKey`;
 * - o **motivo** na história de revisões da questão, com origem de sistema: o Histórico mostra o
 *   que mudou e por quê;
 * - o `INVALID`, que é o que o filtro da árvore lê — e que uma revalidação apaga, por isso as tags.
 *
 * A revisão guarda o estado da questão **neste momento**: quem quer o "antes" (o script, que
 * reescreve uma questão que já existia) chama antes de escrever; a aprovação, que cria a questão,
 * chama depois.
 */
export async function applySubquestionMarks(
  tx: Tx,
  input: {
    readonly workspaceId: string;
    readonly questionId: string;
    readonly marks: SubquestionMarks;
    /** Por que a revisão existe: "Aprovação do scan", "Correção do acervo"… */
    readonly source: string;
  },
): Promise<void> {
  const { marks } = input;

  await appendQuestionRevision(tx, {
    questionId: input.questionId,
    origin: "SYSTEM",
    summary: `${input.source}: ${marks.note}`.slice(0, 500),
  });

  const known = await tx.tag.findMany({ where: { workspaceId: input.workspaceId }, select: { id: true, name: true } });
  for (const name of marks.tags) {
    const found = known.find((tag) => tagKey(tag.name) === tagKey(name));
    const tag = found ?? (await tx.tag.create({ data: { workspaceId: input.workspaceId, name }, select: { id: true, name: true } }));
    if (found === undefined) known.push(tag);
    await tx.questionTag.upsert({
      where: { questionId_tagId: { questionId: input.questionId, tagId: tag.id } },
      create: { questionId: input.questionId, tagId: tag.id },
      update: {},
    });
  }

  if (marks.invalid) {
    // `updateMany` sem tocar o `updatedAt`: é estado derivado, e não uma edição nova da questão.
    const row = await tx.question.findUnique({ where: { id: input.questionId }, select: { updatedAt: true } });
    if (row !== null) {
      await tx.question.update({
        where: { id: input.questionId },
        data: { validationStatus: "INVALID", updatedAt: row.updatedAt },
      });
    }
  }
}
