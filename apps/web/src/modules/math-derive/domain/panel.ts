/**
 * O que o Painel e o Pop-up do Math Derive mostram, e as contas puras deles: achar a célula de uma
 * fórmula clicada, montar a entrada do motor para rodar de novo e dizer o que dá para fazer com a
 * seleção. Nada aqui fala com banco, rede ou motor.
 */
import type {
  PreviewBlock,
  PreviewInline,
  PreviewModel,
  PreviewOption,
  PreviewSubquestion,
} from "@modules/preview/domain/preview-model";

import type { Cause, CellLevel } from "./cause";
import type { ProposedFix } from "./cause-proposal";
import type { Expected } from "./cell";
import type { ConferCalcCell, EngineProfile, Verdict } from "./engine";
import { convertNumbers, type NumericConvention } from "./numeric-convention";

export interface PanelCell {
  readonly chave: string;
  readonly nodeId: string;
  readonly itemKey: string;
  readonly position: number;
  /** `calculo`, `grafico`, `venn` ou `flechas`. */
  readonly role: string;
  /** A fórmula como o livro a escreve (a da célula que a IA montou). */
  readonly bookLatex: string;
  /** O que vai ao motor: números já pela Convenção numérica. */
  readonly unicode: string;
  readonly latex: string;
  readonly expected: Expected | null;
  readonly suspicion: string | null;
  readonly storedVerdict: Verdict | null;
  readonly storedOutput: string | null;
  /** Por que o veredito `ok` veio das regras numéricas e não do motor ("bate por arredondamento"). */
  readonly matchedBy?: string | null;
  /** `false`: a escrita em Unicode e a em LaTeX deram Saídas diferentes. */
  readonly parity: boolean | null;
  /** A célula está na fila de refazer. */
  readonly redo: boolean;
  readonly level: CellLevel | null;
  readonly confirmedBy: string | null;
  readonly cause: Cause | null;
  readonly causeNote: string | null;
  readonly suggestedCause: Cause | null;
  readonly proposal: {
    readonly cause: Cause;
    readonly reason: string;
    readonly fix: ProposedFix;
  } | null;
  /** A resposta do livro, como a questão a guarda. */
  readonly bookAnswer: string;
  /** A questão mudou depois que as células foram montadas. */
  readonly stale: boolean;
}

export interface PanelErrata {
  readonly chave: string;
  readonly bookAnswer: string;
  readonly correctAnswer: string;
  readonly note: string;
}

export interface PanelData {
  readonly title: string;
  readonly profile: EngineProfile;
  readonly convention: NumericConvention;
  readonly area: string | null;
  readonly cells: readonly PanelCell[];
  readonly errata: readonly PanelErrata[];
}

export const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  ok: "bate",
  falhou: "diverge",
  sem_gabarito: "sem gabarito",
  gabarito_suspeito: "gabarito suspeito",
  figura: "figura",
};

export const CAUSE_LABELS: Readonly<Record<Cause, string>> = {
  CAPTURA: "captura",
  ERRATA: "errata",
  TRANSCRICAO: "transcrição",
  MOTOR: "motor",
};

export const levelLabel = (level: CellLevel | null): string =>
  level === "CONFIRMADA"
    ? "Célula Confirmada"
    : level === "CONFERIDA"
      ? "Célula Conferida"
      : level === "RECUSADA"
        ? "recusada"
        : "";

export const expectedText = (expected: Expected | null): string =>
  expected === null ? "" : expected.tipo === "nao_proposicao" ? "não é proposição" : expected.valor;

/** A escrita de uma fórmula sem o que é só tipografia, para comparar duas. */
export function normalizeFormula(latex: string): string {
  return latex
    .replace(/\\(?:displaystyle|limits|nolimits)\b/g, "")
    .replace(/\\(?:left|right|bigl?|Bigl?|bigr|Bigr)(?![a-zA-Z])/g, "")
    .replace(/\\[dt]frac\b/g, "\\frac")
    .replace(/\\[,;:! ]|\\q?quad\b|~/g, "")
    .replace(/\{,\}/g, ",")
    .replace(/:=/g, "=")
    .replace(/[\s$]/g, "")
    .replace(/\{([A-Za-z0-9])\}/g, "$1")
    .replace(/[.,;:]+$/, "");
}

/** Abaixo disso, um pedaço contido no outro é coincidência (`x`, `y'`). */
const MIN_PARTIAL = 4;

/**
 * As células que falam desta fórmula, a melhor primeiro: a igual; senão, a que contém a fórmula ou
 * está contida nela (o enunciado diz `f(x) = x^2`, a célula é `x^2`), pela fração coberta.
 */
export function cellsForFormula(latex: string, cells: readonly PanelCell[]): PanelCell[] {
  const target = normalizeFormula(latex);
  if (!target) return [];
  const score = (cell: PanelCell): number =>
    Math.max(
      0,
      ...[cell.bookLatex, cell.latex, cell.unicode].map((written) => {
        const own = normalizeFormula(written);
        if (own === target) return 2;
        const [short, long] = own.length < target.length ? [own, target] : [target, own];
        return short.length >= MIN_PARTIAL && long.includes(short) ? short.length / long.length : 0;
      }),
    );
  return cells
    .map((cell) => ({ cell, at: cell.role === "calculo" ? score(cell) : 0 }))
    .filter((entry) => entry.at > 0)
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.cell);
}

/** As fórmulas de uma questão (ou de um corpo de teoria), na ordem da leitura e sem repetir. */
export function formulasOf(model: PreviewModel): string[] {
  const found = new Set<string>();
  const inlines = (list: readonly PreviewInline[]): void => {
    for (const inline of list) {
      if (inline.kind === "math") found.add(inline.latex);
      if (inline.kind === "styled") inlines(inline.inlines);
    }
  };
  const blocks = (list: readonly PreviewBlock[]): void => {
    for (const block of list) {
      if (block.kind === "paragraph") inlines(block.inlines);
      if (block.kind === "displayMath") found.add(block.latex);
      if (block.kind === "box") blocks(block.blocks);
      if (block.kind === "list") for (const item of block.items) blocks(item.blocks);
    }
  };
  const options = (list: readonly PreviewOption[]): void =>
    list.forEach((option) => blocks(option.blocks));
  const subquestions = (list: readonly PreviewSubquestion[]): void => {
    for (const sub of list) {
      blocks(sub.statement);
      options(sub.options);
      blocks(sub.solution);
      blocks(sub.answer);
      blocks(sub.complement);
      subquestions(sub.subquestions ?? []);
    }
  };
  blocks(model.statement);
  subquestions(model.subquestions ?? []);
  blocks(model.statementClosing ?? []);
  options(model.options);
  blocks(model.solution);
  blocks(model.answer);
  blocks(model.complement);
  return [...found];
}

export interface CellEdit {
  readonly unicode: string;
  readonly latex: string;
}

export interface EnginePlan {
  readonly cells: readonly ConferCalcCell[];
  /** Os números que a convenção do livro não explica: com eles, não se roda. */
  readonly ambiguous: readonly string[];
}

/** O texto editado, com os números pela Convenção numérica do livro. */
export function editedSource(
  edit: CellEdit,
  convention: NumericConvention,
): CellEdit & { readonly ambiguous: readonly string[] } {
  const unicode = convertNumbers(edit.unicode.trim(), convention);
  const latex = convertNumbers(edit.latex.trim(), convention, { latex: true });
  return {
    unicode: unicode.text || latex.text,
    latex: latex.text || unicode.text,
    ambiguous: [...unicode.ambiguous, ...latex.ambiguous],
  };
}

/**
 * A entrada da Conferência para um **item** (uma sessão do motor): todas as células de cálculo dele,
 * em ordem, porque uma definição vale para as seguintes. `edit` troca a fonte de uma delas.
 */
export function enginePlan(
  data: Pick<PanelData, "cells" | "convention">,
  itemKey: string,
  edit?: { readonly chave: string } & CellEdit,
): EnginePlan {
  const ambiguous: string[] = [];
  const cells = data.cells
    .filter((cell) => cell.itemKey === itemKey && cell.role === "calculo")
    .sort((a, b) => a.position - b.position)
    .map((cell): ConferCalcCell => {
      let source: CellEdit = cell;
      if (edit?.chave === cell.chave) {
        const edited = editedSource(edit, data.convention);
        ambiguous.push(...edited.ambiguous);
        source = edited;
      }
      return {
        tipo: "calculo",
        chave: cell.chave,
        item: cell.itemKey,
        fonte: source.unicode,
        latex: source.latex,
        esperado: cell.expected,
        livro_suspeito: cell.suspicion !== null,
        suspeita: cell.suspicion,
      };
    });
  return { cells, ambiguous };
}

export const OPERATIONS = [
  { id: "simplificar", label: "Simplificar" },
  { id: "derivar", label: "Derivar" },
  { id: "resolver", label: "Resolver" },
] as const;
export type Operation = (typeof OPERATIONS)[number]["id"];

export const applyOperation = (operation: Operation | null, source: string): string =>
  operation === null ? source : `${operation}(${source})`;
