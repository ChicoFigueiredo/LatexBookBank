import type { CalcCell } from "./cell";
import type { EngineLine } from "./engine";
import type { Verdict } from "./comparison";

/**
 * A Causa da divergência (CONTEXT.md): o motivo, marcado por uma pessoa, de uma célula não bater com
 * a resposta do livro. O app só **sugere** a causa quando a divergência é uma das lacunas já
 * conhecidas do motor (ou um número ambíguo); quem a marca é sempre uma pessoa, uma a uma ou em lote.
 */
export const CAUSES = ["CAPTURA", "ERRATA", "TRANSCRICAO", "MOTOR"] as const;
export type Cause = (typeof CAUSES)[number];

export const isCause = (value: string): value is Cause => (CAUSES as readonly string[]).includes(value);

/** A Célula Conferida (a Saída bateu, ninguém olhou) e a Confirmada (uma pessoa aceitou). */
export type CellLevel = "CONFERIDA" | "CONFIRMADA";

/**
 * O nível de uma célula. Só há nível quando a Saída bateu (`ok`) ou quando uma pessoa a aceitou, com
 * ou sem causa marcada: o `confirmado_por` do Math Derive separa as duas contagens.
 */
export function levelOf(verdict: Verdict | null, confirmedBy: string | null): CellLevel | null {
  if (confirmedBy) return "CONFIRMADA";
  return verdict === "ok" ? "CONFERIDA" : null;
}

export interface SuggestionInput {
  readonly verdict: Verdict;
  readonly cell: CalcCell;
  readonly unicode: string;
  /** A Saída do motor. */
  readonly output: string;
  /** A comparação `equivalentes(…)` que o motor devolveu, quando houve. */
  readonly comparison: string | null;
  readonly ambiguousNumbers: readonly string[];
  readonly line: Pick<EngineLine, "erro" | "estado"> | null;
}

export interface Suggestion {
  readonly cause: Cause;
  readonly note: string;
}

/** Dízima periódica (`0,777…`, `0,\overline{3}`): o motor ainda não a lê. */
const REPEATING_DECIMAL = /\d[,.]\d*(?:…|\.\.\.|\\ldots|\\overline|\\dots)/;
/** A constante de integração com nome que o motor não usa: `C`, `K`, `c` soltos. */
const OTHER_CONSTANT = /(?<![\p{L}\d_])[CKck](?![\p{L}\d_])/u;
const MOTOR_CONSTANT = /\bC\d\b/;

/**
 * As lacunas conhecidas do Math Derive (ADR 0018): EDO com a constante de outro nome (`C` × `C1`),
 * `equivalentes` com integral dentro (o motor responde `(inconclusivo)`) e a dízima periódica. O
 * número ambíguo é do app: a convenção do livro não o explica, e a célula não foi ao motor.
 */
export function suggestCause(input: SuggestionInput): Suggestion | null {
  if (input.verdict !== "falhou" && input.verdict !== "gabarito_suspeito") return null;

  if (input.ambiguousNumbers.length > 0) {
    return {
      cause: "TRANSCRICAO",
      note: `número que a Convenção numérica do livro não explica: ${input.ambiguousNumbers.join(", ")}`,
    };
  }

  const hasIntegral = /∫|\\int\b|integral\(/.test(input.unicode) || /∫|\\int\b|integral\(/.test(input.output);
  if (input.comparison !== null && input.comparison.includes("inconclusivo") && hasIntegral) {
    return { cause: "MOTOR", note: "equivalentes com integral dentro: o motor responde (inconclusivo)" };
  }

  const expected = input.cell.esperado;
  const expectedText = expected && "valor" in expected ? expected.valor : "";
  const isOde = /resolver\(.*(y'|dy\/dx|\\frac\{dy\}\{dx\})/s.test(input.unicode);
  if (isOde && MOTOR_CONSTANT.test(input.output) && OTHER_CONSTANT.test(expectedText) && !MOTOR_CONSTANT.test(expectedText)) {
    return { cause: "MOTOR", note: "EDO: a constante do livro tem outro nome (C × C1)" };
  }

  if (REPEATING_DECIMAL.test(input.unicode) && (input.line === null || input.line.erro || input.line.estado.startsWith("inválida"))) {
    return { cause: "MOTOR", note: "o motor ainda não lê dízima periódica" };
  }
  return null;
}
