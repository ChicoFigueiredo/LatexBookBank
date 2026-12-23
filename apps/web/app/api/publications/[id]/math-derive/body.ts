import type { EngineResult, Verdict } from "@modules/math-derive/domain/engine";
import { VERDICT_LABELS } from "@modules/math-derive/domain/panel";

import { BadRequestError } from "../../../http";

/** A leitura do corpo que as duas rotas da Revisão de fórmulas dividem. */

export const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** As linhas que o motor do navegador deu ao reconferir. */
export function readResults(value: unknown): EngineResult[] {
  if (!Array.isArray(value)) throw new BadRequestError("`results` precisa ser uma lista.");
  return value.map((entry) => {
    const result = (entry ?? {}) as EngineResult;
    if (typeof result.chave !== "string" || !Object.hasOwn(VERDICT_LABELS, result.veredito as Verdict)) {
      throw new BadRequestError("Resultado do motor mal formado.");
    }
    return result;
  });
}
