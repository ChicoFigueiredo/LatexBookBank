import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { Tx } from "@infrastructure/database/sqlite/transaction";
import type { QuestionValidation } from "@modules/questions/application/validate-question";
import type { QuestionForPlugin } from "@modules/questions/domain/question-type-plugin";
import { isQuestionType, type ValidationStatus } from "@modules/questions/domain/question-type";

/**
 * Grava o resultado da validação, e lê o que ela precisa avaliar.
 *
 * Existe porque o estado **não tinha produtor**: `validateAndPersist` estava escrito e testado
 * desde a Fase 7 e nunca era chamado, então as 16 questões do banco estavam `UNVALIDATED` e o
 * indicador da árvore nunca acenderia. Regra sem produtor é regra que não vale.
 *
 * Ver spec §4.1 · issue #147.
 */
export class PrismaValidationWriter implements QuestionValidation {
  questionForValidation(questionId: string): Promise<QuestionForPlugin | null> {
    return questionForValidation(questionId);
  }

  async setValidationStatus(
    questionId: string,
    status: ValidationStatus,
    keepVersion?: Date,
  ): Promise<void> {
    // Sem `keepVersion` — o botão "Validar questão" —, a versão é a de agora. Valer **sempre**, e
    // não só no caminho do salvamento, é a correção da #259: o botão fica dentro do editor aberto,
    // e o autosave seguinte batia em 409 sem que ninguém tivesse editado nada.
    const version =
      keepVersion ??
      (await prisma.question.findUnique({ where: { id: questionId }, select: { updatedAt: true } }))
        ?.updatedAt;
    if (version === undefined) return;

    // `updateMany` e não `update`: a questão pode ter sido apagada entre o salvamento e a
    // validação, e derrubar o salvamento por causa disso seria trocar um dado bom por um erro.
    await prisma.question.updateMany({
      where: {
        id: questionId,
        // Condicional pela versão: se alguém editou entre a leitura e a validação, o veredito
        // que está sendo gravado é sobre um texto que já não existe. Não gravar é o certo — a
        // edição nova vai disparar a própria validação.
        updatedAt: version,
      },
      data: {
        validationStatus: status,
        // **`updatedAt` escrito de propósito, com o mesmo valor** (#166).
        //
        // Sem isto, o `@updatedAt` do Prisma avança o relógio, e `updatedAt` é o token de
        // concorrência da questão. O efeito era o pior possível para quem escreve: salvar
        // deixava o editor com a versão vencida — a resposta do `PATCH` já tinha saído com a
        // versão de antes —, e o **salvamento seguinte** batia em 409. Na tela: digite, espere
        // salvar, continue digitando, e a barra diz "conflito · recarregue".
        //
        // A validação é estado **derivado** do texto. Derivado não é uma versão nova da questão,
        // e não pode se passar por uma.
        updatedAt: version,
      },
    });
  }
}

/** O agregado como o plugin quer ver. `null` quando a questão sumiu ou tem tipo desconhecido. */
export async function questionForValidation(
  questionId: string,
  client: Tx = prisma,
): Promise<QuestionForPlugin | null> {
  const row = await client.question.findUnique({
    where: { id: questionId },
    select: {
      type: true,
      statementLatex: true,
      solutionLatex: true,
      answerLatex: true,
      complementLatex: true,
      options: {
        orderBy: { sortKey: "asc" },
        select: { id: true, statementLatex: true, isCorrect: true },
      },
      node: { select: { id: true } },
    },
  });

  // Tipo fora do vocabulário vira `null`, e o caso de uso trata como "não sei avaliar" —
  // `UNVALIDATED`, não `INVALID`. Dizer que a questão está errada seria mentira: o que falta é
  // o produto saber avaliá-la.
  if (row === null || !isQuestionType(row.type)) return null;

  // Subquestão é nó QUESTION filho do nó da questão (ADR 0012): a questão-pai pode ter o enunciado
  // vazio, e a validação precisa saber que o texto está nas filhas.
  const children =
    row.node === null
      ? 0
      : await client.documentNode.count({
          where: { parentId: row.node.id, kind: "QUESTION", deletedAt: null },
        });

  return {
    type: row.type,
    statementLatex: row.statementLatex,
    solutionLatex: row.solutionLatex,
    answerLatex: row.answerLatex,
    complementLatex: row.complementLatex,
    options: row.options,
    ...(children > 0 ? { hasSubquestions: true } : {}),
  };
}
