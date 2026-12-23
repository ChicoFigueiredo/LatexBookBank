/** O placar do capítulo na Revisão de fórmulas, e se ele já pode ir ao Math Derive. */
import { needsCause } from "./cause-proposal";
import type { BuiltItem } from "./item";
import type { PanelCell, PanelData } from "./panel";

export interface ChapterBoard {
  /** Células de cálculo. */
  readonly cells: number;
  readonly checked: number;
  readonly confirmed: number;
  readonly uncaused: number;
  readonly proposed: number;
  /** Divergentes que já têm causa marcada. */
  readonly caused: number;
  /** Nenhuma célula tem resposta do livro: o motor calculou, e nada foi comparado. */
  readonly noAnswers: boolean;
  /** Questões transcritas sem conta nenhuma. */
  readonly withoutFormula: number;
  /** Questões que ainda não passaram pela transcrição. */
  readonly withoutCells: number;
  /** Células de questão que mudou depois da Conferência, ou na fila de refazer. */
  readonly outdated: number;
  readonly sampleSize: number;
  readonly sampleConfirmed: number;
  readonly ready: boolean;
  /** O que falta para o capítulo ficar pronto para enviar. */
  readonly missing: readonly string[];
}

export interface ChapterReviewData extends PanelData {
  readonly chapters: readonly { readonly number: number; readonly title: string }[];
  readonly chapter: number | null;
  /** As chaves da amostra de 5% e as das divergências sem causa. */
  readonly sample: readonly string[];
  readonly divergent: readonly string[];
  readonly board: ChapterBoard;
}

/** Entra na lista do que falta decidir (ou entraria, sem a causa que já tem). */
export const toDecide = (cell: PanelCell, cause: PanelCell["cause"] = cell.cause): boolean =>
  needsCause({
    verdict: cell.storedVerdict,
    parity: cell.parity,
    level: cell.level,
    cause,
    proposed: cell.proposal !== null,
    output: cell.storedOutput,
    suspected: cell.suspicion !== null,
  });

export function chapterBoard(
  items: readonly BuiltItem[],
  /** Nó transcrito → o hash do item de quando foi transcrito. */
  transcribed: ReadonlyMap<string, string>,
  cells: readonly PanelCell[],
  sample: readonly string[],
): ChapterBoard {
  const calc = cells.filter((cell) => cell.role === "calculo");
  const withMath = new Set(cells.map((cell) => cell.nodeId));
  const exercises = items.filter((item) => item.item.tipo === "exercicio");
  const drawn = new Set(sample);
  const uncaused = cells.filter((c) => toDecide(c));
  const outdated = calc.filter((c) => c.stale || c.redo).length;
  const sampleConfirmed = calc.filter((c) => drawn.has(c.chave) && c.level === "CONFIRMADA").length;
  const missing = [
    ...(calc.length === 0 ? ["o capítulo não tem célula de conta"] : []),
    ...(uncaused.length > 0 ? [`${uncaused.length} célula(s) a decidir, sem causa`] : []),
    ...(sampleConfirmed < drawn.size ? [`${drawn.size - sampleConfirmed} célula(s) da amostra sem confirmar`] : []),
    ...(outdated > 0 ? [`${outdated} célula(s) a reconferir ou refazer`] : []),
  ];
  return {
    cells: calc.length,
    checked: calc.filter((c) => c.level === "CONFERIDA").length,
    confirmed: calc.filter((c) => c.level === "CONFIRMADA").length,
    uncaused: uncaused.length,
    proposed: uncaused.filter((c) => c.proposal !== null).length,
    caused: cells.filter((c) => c.cause !== null).length,
    noAnswers: calc.length > 0 && calc.every((c) => c.expected === null && c.storedVerdict !== "ok"),
    withoutFormula: exercises.filter((e) => transcribed.get(e.nodeId) === e.item.hash && !withMath.has(e.nodeId)).length,
    withoutCells: exercises.filter((e) => !transcribed.has(e.nodeId)).length,
    outdated,
    sampleSize: drawn.size,
    sampleConfirmed,
    ready: missing.length === 0,
    missing,
  };
}
