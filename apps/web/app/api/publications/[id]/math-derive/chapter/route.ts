import { NextResponse } from "next/server";

import { confirmChapterCells, markChapterCells } from "@modules/math-derive/application/act-on-panel";
import { loadChapterReview } from "@modules/math-derive/application/chapter-review";
import { causeOf } from "@modules/math-derive/domain/cause-proposal";
import { panelDeps } from "@modules/math-derive/infrastructure/panel-deps";

import { BadRequestError, readJson, requireId, requireText, toErrorResponse } from "../../../../http";
import { optionalText } from "../body";

/**
 * A Revisão de fórmulas de um capítulo (ADR 0027): `GET ?capitulo=` lê o placar, as divergências e a
 * amostra; `POST` confirma ou marca a causa em lote. Reconferir é por questão, na rota de cima.
 */

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const wanted = Number(new URL(request.url).searchParams.get("capitulo") ?? Number.NaN);
    const data = await loadChapterReview(panelDeps(), id, Number.isInteger(wanted) ? wanted : undefined);
    if (data === null)
      return NextResponse.json({ error: "not_found", message: "Livro não encontrado." }, { status: 404 });
    return NextResponse.json(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const body = await readJson(request);
    const chapter = body["chapter"];
    if (typeof chapter !== "number" || !Number.isInteger(chapter)) {
      throw new BadRequestError("`chapter` é obrigatório.");
    }
    const target = { publicationId: id, chapter, by: requireText(body["by"], "by") };
    const keys = Array.isArray(body["keys"]) ? body["keys"].map((key) => requireId(key, "keys")) : [];

    switch (body["action"]) {
      case "confirm":
        return NextResponse.json(await confirmChapterCells(panelDeps(), target, keys));
      case "mark": {
        const cause = body["cause"] === undefined ? undefined : causeOf(body["cause"]);
        if (cause === null) throw new BadRequestError("Causa desconhecida.");
        const note = optionalText(body["note"]);
        const correctAnswer = optionalText(body["correctAnswer"]);
        const outcomes = await markChapterCells(panelDeps(), target, keys, {
          ...(cause ? { cause } : {}),
          ...(note ? { note } : {}),
          ...(correctAnswer ? { correctAnswer } : {}),
          confirmTextChanges: body["confirmTextChanges"] === true,
        });
        return NextResponse.json({ outcomes });
      }
      default:
        throw new BadRequestError("Ação desconhecida.");
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
