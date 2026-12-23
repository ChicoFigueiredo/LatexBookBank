import type { Cause } from "./cause";
import { needsCause } from "./cause-proposal";
import { isCalc, isFigure, type CalcCell, type Expected, type MathCell } from "./cell";
import type { EngineProfile, EngineResult } from "./engine";
import type { BuiltItem, MathItem } from "./item";
import { convertNumbers, type NumericConvention } from "./numeric-convention";

/**
 * O Notebook de Capítulo (ADR 0027): das células guardadas por item sai a entrada da Conferência do
 * Math Derive (formato 4.2.1: a mesma ordem de células do notebook), as questões *sem fórmula* e as
 * que ainda não têm célula. As Saídas e os vereditos são do motor, por uma porta; nada aqui roda conta.
 */

/** O que uma pessoa (ou a revisão) já disse da célula. */
export interface CellReview {
  readonly confirmedBy: string | null;
  readonly confirmedAt: Date | null;
  readonly cause: Cause | null;
  readonly causeNote: string | null;
  /** A causa que o ajudante propôs e ninguém marcou ainda. */
  readonly proposedCause?: Cause | null;
}

/** O veredito que o banco guarda, para quando não há motor. */
export interface StoredOutcome {
  readonly verdict: string | null;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly unicodeSeal: string | null;
  readonly latexSeal: string | null;
  readonly parity: boolean | null;
  readonly notes: readonly string[];
}

export interface SourceCell {
  readonly chave: string;
  readonly cell: MathCell;
  /** A fórmula já com os números pela Convenção numérica; sem isto, converte-se aqui. */
  readonly engine?: { readonly unicode: string; readonly latex: string; readonly expected: Expected | null };
  /** O motivo de a célula não ir ao motor (recusada pela revisão, número ambíguo). */
  readonly refused?: string | null;
  readonly review?: CellReview;
  readonly stored?: StoredOutcome;
}

export interface ItemSource {
  /** O hash do item de quando as células foram montadas; `null` quando a origem não o guarda. */
  readonly itemHash: string | null;
  readonly cells: readonly SourceCell[];
}

export interface NotebookEntry {
  readonly tipo: "texto" | "calculo" | "figura";
  readonly chave: string;
  readonly fonte?: string;
  readonly item?: string;
  readonly latex?: string;
  readonly esperado?: Expected | null;
  readonly suspeita?: string | null;
  readonly livro_suspeito?: boolean;
  readonly recusada?: boolean;
  readonly revisao?: string;
  readonly [campo: string]: unknown;
}

export interface NotebookPlan {
  readonly title: string;
  readonly entries: readonly NotebookEntry[];
  /** As questões transcritas que não têm conta: sem célula, e marcadas *sem fórmula*. */
  readonly withoutFormula: readonly string[];
  /** Itens de exercício sem transcrição, ou com o texto mudado depois dela. */
  readonly pending: readonly string[];
  /** As células transcritas que entraram (formato 2.3), para o `transcricao.json`. */
  readonly transcription: readonly { readonly id: string; readonly celulas: readonly MathCell[] }[];
  readonly reviews: ReadonlyMap<string, CellReview>;
  readonly stored: ReadonlyMap<string, StoredOutcome>;
  /** `false` quando o capítulo não tem conta nenhuma: não se gera notebook. */
  readonly hasFormulas: boolean;
}

/** O LaTeX de prosa do LBB como markdown: o negrito e o itálico; a matemática `$…$` fica como está. */
export function toMarkdown(latex: string): string {
  return latex
    .replace(/\\textbf\{([^{}]*)\}/g, "**$1**")
    .replace(/\\(?:textit|emph)\{([^{}]*)\}/g, "*$1*")
    .trim();
}

function exerciseText(item: MathItem): string {
  const body = [item.enunciado_geral, item.latex].filter(Boolean).map((t) => toMarkdown(t as string)).join("\n\n");
  return `**${item.rotulo}** — ${body}`;
}

function expectedNote(expected: Expected | null): string {
  if (expected === null) return "";
  if (expected.tipo === "nao_proposicao") return "gabarito: **não é proposição**";
  return `gabarito: **${expected.valor}**`;
}

function prepare(source: SourceCell, cell: CalcCell, convention: NumericConvention) {
  if (source.engine) return { ...source.engine, ambiguous: [] as readonly string[] };
  const unicode = convertNumbers(cell.unicode, convention);
  const latex = convertNumbers(cell.latex, convention, { latex: true });
  let expected = cell.esperado;
  const ambiguous = [...unicode.ambiguous, ...latex.ambiguous];
  if (expected && (expected.tipo === "valor" || expected.tipo === "expressao")) {
    const value = convertNumbers(expected.valor, convention);
    const written = expected.latex ? convertNumbers(expected.latex, convention, { latex: true }) : null;
    ambiguous.push(...value.ambiguous, ...(written?.ambiguous ?? []));
    expected = { tipo: expected.tipo, valor: value.text, ...(written ? { latex: written.text } : {}) };
  }
  return { unicode: unicode.text, latex: latex.text, expected, ambiguous: [...new Set(ambiguous)] };
}

export interface PlanInput {
  readonly title: string;
  readonly items: readonly BuiltItem[];
  /** Por nó do livro. */
  readonly sources: ReadonlyMap<string, ItemSource>;
  readonly convention: NumericConvention;
}

export function planNotebook({ title, items, sources, convention }: PlanInput): NotebookPlan {
  const entries: NotebookEntry[] = [{ tipo: "texto", chave: "titulo", fonte: `# ${title}` }];
  const withoutFormula: string[] = [];
  const pending: string[] = [];
  const transcription: { id: string; celulas: MathCell[] }[] = [];
  const reviews = new Map<string, CellReview>();
  const stored = new Map<string, StoredOutcome>();
  let formulas = 0;

  const text = (chave: string, fonte: string): void => void entries.push({ tipo: "texto", chave, fonte });
  /** A última célula de texto que vai para o notebook, se ela for a última célula. */
  const appendNote = (chave: string, note: string): void => {
    let last = entries.length - 1;
    while (entries[last]?.recusada) last -= 1;
    const previous = entries[last] as NotebookEntry;
    if (previous.tipo === "texto" && previous.chave !== "titulo") {
      if (!previous.fonte?.includes("gabarito:")) entries[last] = { ...previous, fonte: `${previous.fonte} — ${note}` };
    } else text(`${chave}-gabarito`, note);
  };

  for (const { nodeId, item } of items) {
    const source = sources.get(nodeId);
    const current = source !== undefined && (source.itemHash === null || source.itemHash === item.hash);
    const cells = current ? source.cells : [];
    const exercise = item.tipo === "exercicio";
    const hasMath = cells.some((c) => isCalc(c.cell) || isFigure(c.cell));
    if (exercise && !hasMath) {
      (current ? withoutFormula : pending).push(item.id);
      continue;
    }
    if (current) transcription.push({ id: item.id, celulas: cells.map((c) => c.cell) });
    if (cells[0]?.cell.papel !== "texto") {
      // Teoria sem célula de texto (ou nem transcrita) entra com o texto do livro.
      if (exercise) text(`${item.id}#enunciado`, exerciseText(item));
      else if (!cells.some((c) => c.cell.papel === "texto")) text(`${item.id}#teoria`, toMarkdown(item.latex));
    }

    for (const source of cells) {
      const { cell, chave } = source;
      if (cell.papel === "texto") {
        text(chave, cell.markdown);
        continue;
      }
      if (source.review) reviews.set(chave, source.review);
      if (source.stored) stored.set(chave, source.stored);
      if (isFigure(cell)) {
        formulas += 1;
        entries.push({ ...cell, tipo: "figura", chave, item: item.id });
        continue;
      }
      const ready = prepare(source, cell as CalcCell, convention);
      const refused =
        source.refused ??
        (ready.ambiguous.length > 0 ? `número que a Convenção numérica não explica: ${ready.ambiguous.join(", ")}` : null);
      const entry: NotebookEntry = {
        tipo: "calculo",
        chave,
        item: item.id,
        fonte: ready.unicode,
        latex: ready.latex,
        esperado: ready.expected,
        suspeita: (cell as CalcCell).suspeita ?? null,
        livro_suspeito: (cell as CalcCell).suspeita !== undefined,
        ...(refused !== null ? { recusada: true, revisao: refused } : {}),
      };
      formulas += 1;
      const note = expectedNote(ready.expected);
      if (refused === null && exercise && note) appendNote(chave, note);
      entries.push(entry);
    }
  }

  return {
    title,
    entries,
    withoutFormula,
    pending,
    transcription,
    reviews,
    stored,
    hasFormulas: formulas > 0,
  };
}

/** A entrada de `conferirCelulas` (e de `rodada_livro --conferir`). */
export interface ConferenceInput {
  readonly formato: 1;
  readonly titulo: string;
  readonly perfil: EngineProfile;
  readonly area?: string;
  readonly letras_coladas?: string;
  readonly celulas: readonly NotebookEntry[];
}

/** Uma linha do `resultados.json` (formato 4.3). */
export interface ResultRow extends Omit<EngineResult, "veredito"> {
  readonly veredito: string | null;
  readonly causa: string | null;
  readonly nota_editor: string | null;
  readonly confirmado_por: string | null;
  readonly confirmado_em?: string;
}

/** Sem motor: o veredito e a Saída que a Conferência anterior gravou. */
export function storedResults(plan: NotebookPlan): EngineResult[] {
  return plan.entries
    .filter((e) => e.tipo !== "texto")
    .map((e) => {
      const kept = plan.stored.get(e.chave);
      return {
        chave: e.chave,
        item: e.item ?? "",
        unicode: e.fonte ?? null,
        latex: e.latex ?? null,
        esperado: e.esperado ?? null,
        gabarito_motor: null,
        selo_unicode: (kept?.unicodeSeal ?? null) as "V" | "F" | null,
        selo_latex: (kept?.latexSeal ?? null) as "V" | "F" | null,
        saida_unicode: kept?.unicodeOutput ?? null,
        saida_latex: kept?.latexOutput ?? null,
        notas: kept?.notes ?? [],
        veredito: (e.recusada ? "recusada_pelo_revisor" : (kept?.verdict ?? null)) as EngineResult["veredito"],
        paridade: kept?.parity ?? null,
        suspeita: e.suspeita ?? null,
      };
    });
}

/** Os resultados do motor com o que a pessoa marcou. */
export function resultRows(plan: NotebookPlan, results: readonly EngineResult[]): ResultRow[] {
  return results.map((result) => {
    const review = plan.reviews.get(result.chave);
    return {
      ...result,
      causa: review?.cause?.toLowerCase() ?? null,
      nota_editor: review?.causeNote ?? null,
      confirmado_por: review?.confirmedBy?.trim() || null,
      ...(review?.confirmedAt ? { confirmado_em: review.confirmedAt.toISOString() } : {}),
    };
  });
}

/** A linha segura o PR: a mesma regra da tela da Revisão de fórmulas (`needsCause`). */
export const isDivergence = (row: ResultRow, review?: CellReview): boolean =>
  needsCause({
    verdict: row.veredito === "recusada_pelo_revisor" ? null : row.veredito,
    parity: row.paridade,
    level: row.veredito === "recusada_pelo_revisor" ? "RECUSADA" : null,
    cause: row.causa,
    proposed: Boolean(review?.proposedCause),
    output: row.saida_unicode,
    suspected: Boolean(row.suspeita),
  });

/** O `falhas.json`, na regra do `rodada.py`. */
export function failures(rows: readonly ResultRow[]): (ResultRow & { motivo: string })[] {
  return rows
    .filter((r) => r.veredito === "falhou" || r.veredito === "gabarito_suspeito" || r.paridade === false)
    .map((r) => ({
      ...r,
      motivo: (r.veredito === "falhou" ? "gabarito" : "") + (r.paridade === false ? " paridade" : ""),
    }));
}
