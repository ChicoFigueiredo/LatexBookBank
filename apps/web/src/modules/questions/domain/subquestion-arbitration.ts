import { marksOfDecision, type SubquestionMarks } from "./subquestion-marks";
import { decideWithVerdict, type SplitInput, type SubquestionDecision } from "./subquestion-split";

/**
 * O árbitro das listas que o texto não decide (`doubtful` do divisor): uma IA de visão olha o
 * recorte da questão no PDF e **classifica a estrutura** — nunca escreve texto. Um recorte faz a
 * visão inventar texto, e o texto da questão vem sempre da camada do PDF.
 *
 * Aqui mora só a regra, sem rede: o que a IA pode responder, o quanto se confia nela e o que cada
 * resposta muda. Ela é conservadora de propósito — na dúvida a questão fica como está, marcada para
 * a revisão de uma pessoa.
 */

export const ARBITRATION_NATURES = ["subquestoes", "alternativas", "nenhuma"] as const;
export type ArbitrationNature = (typeof ARBITRATION_NATURES)[number];

export interface Arbitration {
  readonly natureza: ArbitrationNature;
  /** As letras que a lista tem na página, na ordem: `["a", "b", "c"]`. Vazio quando não há lista. */
  readonly rotulos: readonly string[];
  readonly confianca: number;
}

/** Abaixo disto a resposta da IA não muda nada. */
export const MIN_ARBITRATION_CONFIDENCE = 0.8;

/** O JSON Schema que o endpoint recebe (`response_format`), para a resposta já sair no formato. */
export const ARBITRATION_SCHEMA = {
  type: "object",
  properties: {
    natureza: { type: "string", enum: [...ARBITRATION_NATURES] },
    rotulos: { type: "array", items: { type: "string" } },
    confianca: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["natureza", "rotulos", "confianca"],
  additionalProperties: false,
} as const;

/**
 * Lê a resposta da IA, com rigor: o que não for exatamente o formato é `null`, e `null` não muda
 * nada. Os rótulos saem em minúscula e sem pontuação ("A)" → "a").
 */
export function parseArbitration(raw: unknown): Arbitration | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;

  const natureza = record["natureza"];
  const rotulos = record["rotulos"];
  const confianca = record["confianca"];
  if (typeof natureza !== "string" || !(ARBITRATION_NATURES as readonly string[]).includes(natureza)) return null;
  if (!Array.isArray(rotulos) || !rotulos.every((label) => typeof label === "string")) return null;
  if (typeof confianca !== "number" || !Number.isFinite(confianca) || confianca < 0 || confianca > 1) return null;

  return {
    natureza: natureza as ArbitrationNature,
    rotulos: (rotulos as string[]).map((label) => label.trim().toLowerCase().replace(/[^a-z0-9]/g, "")).filter((label) => label !== ""),
    confianca,
  };
}

export interface ArbitratedDecision {
  readonly decision: SubquestionDecision;
  readonly marks: SubquestionMarks | null;
  /**
   * `resolved`: a IA decidiu e o divisor aceitou; `denied`: ela disse "nenhuma", ou não teve
   * confiança, ou os rótulos não casaram com o texto; `unavailable`: não houve resposta.
   */
  readonly outcome: "resolved" | "denied" | "unavailable";
  /** O que a IA respondeu, em uma linha, para a revisão e o relatório. */
  readonly aiNote: string;
}

const describe = (arbitration: Arbitration): string =>
  `natureza=${arbitration.natureza}, rótulos=${arbitration.rotulos.join("")}, confiança=${arbitration.confianca.toFixed(2)}`;

/**
 * A decisão final de uma questão `doubtful`, dada a resposta da IA (ou `null` sem ela).
 *
 * - `subquestoes` com confiança suficiente e rótulos que casam com os marcadores do texto: divide;
 * - `alternativas` com confiança suficiente: vira múltipla escolha (a certa, pela letra da resposta;
 *   sem resposta, converte e fica para revisão);
 * - qualquer outra coisa: a questão fica como está, marcada para revisão.
 */
export function resolveDoubtful(
  input: SplitInput,
  doubtful: Extract<SubquestionDecision, { kind: "doubtful" }>,
  arbitration: Arbitration | null,
): ArbitratedDecision {
  const kept = (outcome: "denied" | "unavailable", aiNote: string): ArbitratedDecision => {
    const decision: SubquestionDecision = { kind: "doubtful", reason: `${doubtful.reason} (IA: ${aiNote})` };
    return { decision, marks: marksOfDecision(decision), outcome, aiNote };
  };

  if (arbitration === null) return kept("unavailable", "sem resposta");
  const note = describe(arbitration);
  if (arbitration.natureza === "nenhuma") return kept("denied", note);
  if (arbitration.confianca < MIN_ARBITRATION_CONFIDENCE) return kept("denied", `${note}, abaixo de ${MIN_ARBITRATION_CONFIDENCE}`);

  const verdict =
    arbitration.natureza === "subquestoes"
      ? ({ nature: "subquestions", labels: arbitration.rotulos } as const)
      : ({ nature: "alternatives", labels: arbitration.rotulos } as const);
  const { decision, correctUnknown } = decideWithVerdict(input, verdict);
  if (decision.kind === "doubtful" || decision.kind === "none") {
    return kept("denied", `${note}; ${decision.kind === "doubtful" ? decision.reason : "nada a dividir"}`);
  }
  return {
    decision,
    marks: marksOfDecision(decision, { viaAi: note, correctUnknown }),
    outcome: "resolved",
    aiNote: note,
  };
}
