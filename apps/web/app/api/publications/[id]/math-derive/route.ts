import { NextResponse } from "next/server";

import {
  confirmCells,
  markCells,
  saveEditedCell,
  type SaveInput,
} from "@modules/math-derive/application/act-on-panel";
import { loadPanel } from "@modules/math-derive/application/load-panel";
import { reconferQuestion } from "@modules/math-derive/application/reconfer-question";
import { causeOf } from "@modules/math-derive/domain/cause-proposal";
import { panelDeps } from "@modules/math-derive/infrastructure/panel-deps";
import { errataOfNode } from "@modules/math-derive/infrastructure/prisma-panel-store";

import { BadRequestError, readJson, requireId, requireText, toErrorResponse } from "../../../http";
import { optionalText, readResults } from "./body";

/**
 * O Painel e o Pop-up do Math Derive (ADR 0027): `GET ?node=` lê as células da questão; `POST`
 * confirma, marca a causa ou guarda a fonte editada. O motor roda no navegador, não aqui.
 */

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const nodeId = requireId(query.get("node"), "node");
    // Só a Nota de errata, para o editor mostrá-la ao lado da resposta sem ler o livro.
    if (query.get("errata") === "1") {
      return NextResponse.json({ errata: await errataOfNode(id, nodeId) });
    }
    const data = await loadPanel(panelDeps(), id, nodeId);
    if (data === null)
      return NextResponse.json(
        { error: "not_found", message: "Nó que não é deste livro." },
        { status: 404 },
      );
    return NextResponse.json(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const body = await readJson(request);
    const target = {
      publicationId: id,
      nodeId: requireId(body["nodeId"], "nodeId"),
      by: body["action"] === "reconfer" ? "" : requireText(body["by"], "by"),
    };
    const keys = Array.isArray(body["keys"])
      ? body["keys"].map((key) => requireId(key, "keys"))
      : [];

    switch (body["action"]) {
      case "confirm":
        return NextResponse.json(await confirmCells(panelDeps(), target, keys));
      case "mark": {
        const cause = body["cause"] === undefined ? undefined : causeOf(body["cause"]);
        if (cause === null) throw new BadRequestError("Causa desconhecida.");
        const note = optionalText(body["note"]);
        const correctAnswer = optionalText(body["correctAnswer"]);
        const outcomes = await markCells(panelDeps(), target, keys, {
          ...(cause ? { cause } : {}),
          ...(note ? { note } : {}),
          ...(correctAnswer ? { correctAnswer } : {}),
          confirmTextChanges: body["confirmTextChanges"] === true,
        });
        return NextResponse.json({ outcomes });
      }
      case "reconfer": {
        const done = await reconferQuestion(panelDeps(), id, target.nodeId, readResults(body["results"]));
        if (done === null) throw new BadRequestError("Nó que não é deste livro.");
        return NextResponse.json(done);
      }
      case "save":
        return NextResponse.json(await saveEditedCell(panelDeps(), target, body["cell"] as SaveInput));
      default:
        throw new BadRequestError("Ação desconhecida.");
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
