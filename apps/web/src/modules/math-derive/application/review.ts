import { isCalc, type MathCell } from "../domain/cell";
import type { MathItem } from "../domain/item";

/**
 * A revisão da transcrição (pedido do dono, 08/12/2026): antes de o motor valer, um revisor (hoje um
 * agente Haiku da assinatura, lançado fora do app; definição em
 * `math-derive/.claude/agents/revisor-transcricao.md`) compara as células que a IA montou com o item do
 * livro. O app só faz as duas pontas: **exporta** os pares (item, células) em lotes e **aplica** o
 * veredito, marcando como Recusadas pela revisão as células que ele reprovou.
 */

export const REVIEW_BLOCKING_TYPES = ["infiel", "unicode_diverge", "esperado_errado", "faltou"] as const;

/** A transcrição de um item: o que a IA leu e o que ela devolveu. */
export interface Transcription {
  readonly item: MathItem;
  readonly cells: readonly MathCell[];
}

export interface ReviewPair {
  readonly item: {
    readonly id: string;
    readonly tipo: string;
    readonly rotulo: string;
    readonly enunciado_geral?: string;
    readonly latex: string;
    readonly resposta?: string;
    readonly resposta_geral?: string;
  };
  /** Cada célula com o `indice` que o revisor devolve em `celula` (a posição na lista, a partir de 0). */
  readonly celulas: readonly ({ readonly indice: number } & MathCell)[];
}

export interface ReviewLot {
  /** `lote-01`, `lote-02`, … */
  readonly name: string;
  readonly pairs: readonly ReviewPair[];
}

export const REVIEW_LOT_SIZE = 20;

export function reviewLots(transcriptions: readonly Transcription[], size: number = REVIEW_LOT_SIZE): ReviewLot[] {
  const pairs: ReviewPair[] = transcriptions.map(({ item, cells }) => ({
    item: {
      id: item.id,
      tipo: item.tipo,
      rotulo: item.rotulo,
      ...(item.enunciado_geral ? { enunciado_geral: item.enunciado_geral } : {}),
      latex: item.latex,
      ...(item.resposta ? { resposta: item.resposta } : {}),
      ...(item.resposta_geral ? { resposta_geral: item.resposta_geral } : {}),
    },
    celulas: cells.map((cell, indice) => ({ indice, ...cell })),
  }));
  const lots: ReviewLot[] = [];
  for (let start = 0; start < pairs.length; start += size) {
    lots.push({ name: `lote-${String(lots.length + 1).padStart(2, "0")}`, pairs: pairs.slice(start, start + size) });
  }
  return lots;
}

export interface ReviewVerdict {
  readonly id: string;
  readonly ok: boolean;
  readonly problemas: readonly { readonly celula: number | null; readonly tipo: string; readonly detalhe: string }[];
}

/** O que o revisor devolveu: um array JSON (com ou sem cerca de código). O que não se lê vira problema. */
export function parseReview(text: string): { verdicts: ReviewVerdict[]; problems: string[] } {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { verdicts: [], problems: ["a revisão não é JSON"] };
  }
  if (!Array.isArray(raw)) return { verdicts: [], problems: ["a revisão não é um array"] };
  const verdicts: ReviewVerdict[] = [];
  const problems: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      problems.push("entrada da revisão que não é objeto");
      continue;
    }
    const e = entry as Record<string, unknown>;
    if (typeof e["id"] !== "string" || typeof e["ok"] !== "boolean") {
      problems.push(`entrada da revisão sem id ou ok: ${JSON.stringify(entry).slice(0, 80)}`);
      continue;
    }
    const list = Array.isArray(e["problemas"]) ? e["problemas"] : [];
    verdicts.push({
      id: e["id"],
      ok: e["ok"],
      problemas: list.flatMap((p) => {
        if (typeof p !== "object" || p === null) return [];
        const q = p as Record<string, unknown>;
        const celula = typeof q["celula"] === "number" ? q["celula"] : null;
        return [{ celula, tipo: String(q["tipo"] ?? ""), detalhe: String(q["detalhe"] ?? "") }];
      }),
    });
  }
  return { verdicts, problems };
}

/**
 * O que recusar num item: as células citadas pelo índice (ou `"*"`, as de cálculo todas) e a foto das
 * células que o revisor viu. Se a transcrição de hoje não é a que ele viu (outro modelo, outras
 * instruções), a recusa fica de fora: o índice apontaria outra célula.
 */
export interface ItemRefusal {
  readonly reasons: ReadonlyMap<number | "*", string>;
  readonly snapshot: string | null;
}
export type ReviewRefusals = ReadonlyMap<string, ItemRefusal>;

/** A foto das células de um item, para saber se ainda são as mesmas que o revisor viu. */
export const snapshotOf = (cells: readonly MathCell[]): string => JSON.stringify(cells);

/** A razão de recusar a célula na posição `position`, ou `null`. */
export function refusalReason(refusal: ItemRefusal | undefined, position: number, cell: MathCell): string | null {
  if (refusal === undefined) return null;
  return refusal.reasons.get(position) ?? (isCalc(cell) ? (refusal.reasons.get("*") ?? null) : null);
}

/**
 * Item com `ok: false`: recusam-se só as células citadas em problemas bloqueantes (`infiel`,
 * `unicode_diverge`, `esperado_errado`, `faltou`). Se o revisor reprova o item sem apontar nenhuma
 * célula (ou a que falta não tem índice), recusam-se todas as de cálculo dele. Item `ok: true` não
 * recusa nada: os problemas que não bloqueiam (`sobrou`, `gabarito_suspeito`, `erro_no_retrato`) são
 * só observação.
 */
export function refusalsFrom(
  verdicts: readonly ReviewVerdict[],
  snapshots: ReadonlyMap<string, string> = new Map(),
): ReviewRefusals {
  const result = new Map<string, ItemRefusal>();
  for (const verdict of verdicts) {
    if (verdict.ok) continue;
    const blocking = verdict.problemas.filter((p) => (REVIEW_BLOCKING_TYPES as readonly string[]).includes(p.tipo));
    const reasons = new Map<number | "*", string>();
    for (const problem of blocking) {
      if (problem.celula === null) continue;
      const text = `${problem.tipo}${problem.detalhe ? ` — ${problem.detalhe}` : ""}`;
      const before = reasons.get(problem.celula);
      reasons.set(problem.celula, before === undefined ? text : `${before}; ${text}`);
    }
    if (reasons.size === 0) {
      const detail = verdict.problemas.map((p) => `${p.tipo}${p.detalhe ? ` — ${p.detalhe}` : ""}`).join("; ");
      reasons.set("*", `item reprovado${detail ? ` (${detail})` : ""}`);
    }
    result.set(verdict.id, { reasons, snapshot: snapshots.get(verdict.id) ?? null });
  }
  return result;
}

/** O texto que fica guardado na célula recusada. */
export const refusalNote = (reason: string): string => `recusada pela revisão: ${reason}`;
