import { NextResponse } from "next/server";

import { describeItem, describeVariant } from "@modules/assessments/application/describe-assessment";
import { deleteAssessment } from "@modules/assessments/application/manage-assessments";
import {
  contentFor,
  findAssessment,
  PrismaAssessmentStore,
  storedVariantsOf,
} from "@modules/assessments/infrastructure/prisma-assessment-repository";

import { toErrorResponse } from "../../http";

/**
 * A avaliação com suas questões.
 *
 * O enunciado vai junto, cortado: a tela precisa dizer **qual** questão está na prova, e um id
 * não diz. O corte é aqui e não no cliente porque enunciado de matemática tem LaTeX inteiro
 * dentro, e mandar tudo para mostrar oitenta caracteres é pagar o acervo por linha de lista.
 *
 * Ver spec §20 · issue #143.
 */
export const dynamic = "force-dynamic";

const EXCERPT = 160;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ assessmentId: string }> },
) {
  const { assessmentId } = await params;

  try {
    const assessment = await findAssessment(assessmentId);
    if (assessment === null) {
      return NextResponse.json(
        { error: "not_found", message: "Esta avaliação não existe." },
        { status: 404 },
      );
    }

    const content = await contentFor(assessment.items.map((item) => item.questionId));

    const items = assessment.items.map((item) => ({
      item,
      description: describeItem(item, content[item.questionId]),
    }));
    const byQuestion = new Map(items.map((entry) => [entry.item.questionId, entry.description]));
    // A ordem impressa das subquestões de cada variante já sorteada (só leitura).
    const variants = (await storedVariantsOf(assessmentId)).map((variant) =>
      describeVariant(variant, byQuestion),
    );

    return NextResponse.json({
      id: assessment.id,
      title: assessment.title,
      subtitle: assessment.subtitle,
      notes: assessment.notes,
      variants,
      items: assessment.items.map((item) => {
        const question = content[item.questionId];

        return {
          questionId: item.questionId,
          excerpt: (question?.statementLatex ?? "").slice(0, EXCERPT),
          optionCount: Object.keys(question?.options ?? {}).length,
          // Sem correta marcada, a prova sai — mas o gabarito daquela questão fica em branco, e
          // quem monta precisa ver isso **antes** de imprimir. Só vale para tipo com alternativas:
          // pedir a correta de uma discursiva é mandar fazer algo impossível (#262).
          missingCorrect:
            question !== undefined && question.hasOptions && question.correctOptionIds.length === 0,
          // Na lixeira, a variante não sai: a tela precisa dizer qual é antes de alguém tentar.
          inTrash: question?.inTrash === true,
          // As subquestões com a caixa de inclusão e os pontos, e o que o item vale de fato
          // (ADR 0012). A conta é a da impressão: a tela não recalcula.
          ...describeItem(item, question),
        };
      }),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * Apaga a avaliação.
 *
 * Existia o gesto de criar e não o de apagar, então toda prova montada — inclusive as de teste —
 * ficava na lista para sempre. Em desenvolvimento isso é lixo; num acervo de verdade é pior, porque
 * a lista deixa de dizer quais provas importam.
 *
 * **Variante sorteada exige confirmação explícita.** O mapa de letras de uma variante *é* o
 * gabarito de uma prova que pode já ter sido impressa e entregue à turma; apagá-lo destrói a única
 * cópia de como aquela prova foi embaralhada, e a seed sozinha não a reconstrói — ela reproduz a
 * permutação apenas enquanto a questão tiver exatamente as mesmas alternativas (§17).
 *
 * Por isso a recusa vem com **409 e a lista das variantes**, não com um 400 genérico: o pedido é
 * válido, é o estado que exige alguém dizer sim sabendo o que perde. A trava é do caso de uso
 * (`deleteAssessment`), e o 409 é do tradutor de erros.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ assessmentId: string }> },
) {
  const { assessmentId } = await params;

  try {
    const confirmVariants = new URL(request.url).searchParams.get("confirmVariants") === "1";
    const result = await deleteAssessment(new PrismaAssessmentStore(), assessmentId, {
      confirmVariants,
    });

    return NextResponse.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}
