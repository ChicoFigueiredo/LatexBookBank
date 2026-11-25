import { NextResponse } from "next/server";

import {
  addQuestionToAssessment,
  removeQuestionFromAssessment,
  updateAssessmentItem,
} from "@modules/assessments/application/manage-assessments";
import { PrismaAssessmentStore } from "@modules/assessments/infrastructure/prisma-assessment-repository";

import { BadRequestError, readJson, toErrorResponse } from "../../../http";

/**
 * Acrescenta ou tira uma questão da prova.
 *
 * Referência, nunca cópia: tirar da prova não toca na questão, e corrigir a questão corrige em
 * todas as provas que a usam.
 *
 * Ver spec §20 · issue #143.
 */
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ assessmentId: string }> },
) {
  const { assessmentId } = await params;

  try {
    const body = await readJson(request);
    const questionId = body["questionId"];
    if (typeof questionId !== "string" || questionId === "") {
      throw new BadRequestError("`questionId` é obrigatório.");
    }

    const result = await addQuestionToAssessment(
      new PrismaAssessmentStore(),
      assessmentId,
      questionId,
    );

    if (!result.added && result.reason === "foreign") {
      // 400 e não 200: uma questão de **outra biblioteca** numa prova daqui é engano, e ele custa
      // caro depois — `AssessmentItem → Question` é `onDelete: Restrict`, então a prova passa a
      // travar a exclusão de uma questão que não é dela, num acervo onde ela nem aparece (#177).
      return NextResponse.json(
        {
          error: "question_from_another_workspace",
          message: "Esta questão é de outra biblioteca. Uma prova só monta com o acervo dela.",
        },
        { status: 400 },
      );
    }

    if (!result.added && result.reason === "in_trash") {
      // 409: o pedido é válido, é o estado da questão que o impede. Uma aba aberta antes da
      // exclusão ainda oferece o botão, e a prova sairia impressa com a questão excluída (#263).
      return NextResponse.json(
        {
          error: "question_in_trash",
          message: "Esta questão está na lixeira. Restaure-a antes de pô-la numa prova.",
        },
        { status: 409 },
      );
    }

    if (!result.added && result.reason === "subquestion") {
      // 409: o pedido é válido, é o que a questão é que o impede. A prova leva a questão-pai, e
      // ela traz as filhas (ADR 0012).
      return NextResponse.json(
        {
          error: "question_is_subquestion",
          message:
            "Esta questão é subquestão de outra. Acrescente a questão-pai, que leva as filhas.",
        },
        { status: 409 },
      );
    }

    // `200 added:false` e não erro: clicar duas vezes em "acrescentar" é gesto, não engano, e o
    // schema já garante que a mesma questão não entra duas vezes.
    return NextResponse.json(result, { status: result.added ? 201 : 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * O que o item diz de si: os pontos e, por exceção, as subquestões (ADR 0012).
 *
 * `subquestions` é a lista **inteira** das exceções (substitui as que havia): `{ subquestionId,
 * included, points }`. Tirar a subquestão presa é 409 `subquestion_bound`.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ assessmentId: string }> },
) {
  const { assessmentId } = await params;

  try {
    const body = await readJson(request);
    const questionId = body["questionId"];
    if (typeof questionId !== "string" || questionId === "") {
      throw new BadRequestError("`questionId` é obrigatório.");
    }

    const settings: Parameters<typeof updateAssessmentItem>[3] = {
      ...("points" in body ? { points: readPoints(body["points"]) } : {}),
      ...("subquestions" in body ? { subquestions: readExceptions(body["subquestions"]) } : {}),
    };

    await updateAssessmentItem(new PrismaAssessmentStore(), assessmentId, questionId, settings);
    return NextResponse.json({ updated: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Número de zero para cima, ou `null` para tirar. Texto não vira número em silêncio. */
function readPoints(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BadRequestError("`points` precisa ser um número de zero para cima, ou nulo.");
  }
  return value;
}

function readExceptions(value: unknown) {
  if (!Array.isArray(value)) {
    throw new BadRequestError("`subquestions` precisa ser uma lista.");
  }
  return value.map((entry: unknown) => {
    const row = (typeof entry === "object" && entry !== null ? entry : {}) as Record<
      string,
      unknown
    >;
    const subquestionId = row["subquestionId"];
    if (typeof subquestionId !== "string" || subquestionId === "") {
      throw new BadRequestError("Cada subquestão precisa de `subquestionId`.");
    }
    if (row["included"] !== undefined && typeof row["included"] !== "boolean") {
      throw new BadRequestError("`included` precisa ser verdadeiro ou falso.");
    }
    return {
      subquestionId,
      included: row["included"] !== false,
      points: row["points"] === undefined ? null : readPoints(row["points"]),
    };
  });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ assessmentId: string }> },
) {
  const { assessmentId } = await params;

  try {
    const questionId = new URL(request.url).searchParams.get("questionId");
    if (questionId === null || questionId === "") {
      throw new BadRequestError("`questionId` é obrigatório.");
    }

    await removeQuestionFromAssessment(new PrismaAssessmentStore(), assessmentId, questionId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
