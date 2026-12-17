import type { DraftItem } from "../capture-profile";
import type { ProposedRegion } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import type { DocLine } from "../document";
import type { Graphic, PageModel, TextSpan } from "../page";
import { escapeLatexText, hasUnreadableSymbol } from "@modules/latex/domain/latex-escape";
import { fontTraits } from "../fonts";
import { joinText, plainOf, type Band, type Rendered } from "./algebra-layout";
import { renderStewart, stewartBands, tidyLatex } from "./stewart-layout";

/**
 * O kit dos livros de **Estatística** (Morettin e Bussab, Salsa e outros, Questões ANPEC): a leitura de um item
 * pelo texto da camada, com a conta refeita pela geometria dos glifos, e o critério do que vai à visão.
 *
 * O PDF dos três é digital, mas a fórmula perde marcas no texto da camada: a barra de x̄ vira "⎯x" ou "–x", a
 * fração empilha numerador e denominador em linhas separadas, o índice e o expoente são glifos menores soltos e o
 * somatório perde os limites. O que o motor de geometria (`renderBand`, o mesmo do Stewart e do Baldor) explica,
 * entra como LaTeX exato; o que ele não explica marca o item (`needsMath`) e a visão lê só o recorte.
 *
 * **Critério de visão** (medido nos três livros, ver docs/estatistica-criterio-de-visao.md):
 *
 * 1. Vai à visão o item cuja faixa a geometria não explica (`renderBand` devolve `failed`): fração sem barra
 *    desenhada, expoente ou índice sem base, parêntese que não fecha, `\overline` solto.
 * 2. Vai à visão o item com símbolo que a camada não lê (área privada U+F8FF, U+FFFD): somatório, integral e raiz
 *    de fonte de símbolos, o traço sobre a letra (x̄, p̂) quando a camada o grava como "⎯" ou "¯".
 * 3. Fica na camada o item de prosa, número, índice/expoente com base, fração com barra desenhada e letra grega
 *    escrita em Unicode: a geometria reproduz o LaTeX, e a trava do livro digital (`guardDigital`) confere a
 *    leitura da visão contra a camada.
 * 4. A tabela desenhada cuja grade a camada lê inteira (todas as linhas com todas as colunas, sem símbolo ilegível)
 *    vira `tabular` pelo texto da camada, sem visão: as células são exatas, e a visão trocava célula.
 */

/**
 * A faixa de prosa: todos os trechos no corpo do texto, em fonte de texto, sem expoente, índice, símbolo nem
 * operador. O texto da camada é exato e vale como está; mandá-la ao compositor de contas só a enche de `$`
 * ("Contou-se" virava "Contou $-$ se", e o número "100", "$100$").
 */
const OPERATORS = /[=<>≤≥±×÷√∑∏∫∈⊢∼⎯∞≠≈∪∩⊂→⇒]/u;
export function isProseBand(band: Band, near: readonly Graphic[]): boolean {
  const spans = band.spans.filter((span) => span.text.trim() !== "");
  if (spans.length === 0 || near.length > 0) return false;
  const text = spans.map((span) => span.text).join(" ");
  if (OPERATORS.test(text) || /[\uE000-\uF8FF]/u.test(text)) return false;
  if ((text.match(/\p{L}{3,}/gu) ?? []).length < 2) return false;
  const body = Math.max(...spans.map((span) => span.size));
  return spans.every((span) => span.size >= body * 0.93 && !fontTraits(span.fontName).math && !(span.italic && span.text.trim().length <= 2));
}

/** O traço sobre a letra que a camada grava como caractere: ⎯ (U+23AF), ¯ (macron), ‾ (sobrelinha) e o combinante U+0305. */
const OVERBAR = /[⎯¯‾̅̄]/u;
/** Somatório, integral, produto e raiz: a camada não guarda os limites nem o alcance. */
const BIG_OPERATOR = /[∑∏∫∬∮√]/u;

export interface PageGeometry {
  readonly left: number;
  readonly right: number;
}

/** A margem esquerda e a direita do corpo da página, medidas nas linhas longas (as que enchem a coluna). */
export function bodyBounds(page: PageModel | undefined): PageGeometry {
  const lines = (page?.lines ?? []).filter((line) => line.text.length >= 40);
  if (lines.length === 0) return { left: 40, right: (page?.width ?? 476) - 40 };
  const lefts = lines.map((line) => line.x0).sort((a, b) => a - b);
  const rights = lines.map((line) => line.x1).sort((a, b) => a - b);
  return { left: lefts[Math.floor(lefts.length * 0.1)]!, right: rights[Math.floor(rights.length * 0.9)]! };
}

export interface Reading {
  /** O texto exato da camada. */
  readonly plain: string;
  /** O LaTeX do item, ou `null` quando a geometria não o explica. */
  readonly latex: string | null;
  readonly failed: boolean;
  /** Por que foi à visão (um motivo por faixa que falhou). */
  readonly reasons: readonly string[];
  /** Quantas faixas o item tem e quantas têm conta (para a medição). */
  readonly bands: number;
  readonly mathBands: number;
}

export interface ReadOptions {
  /** As margens do corpo por página: decide a conta em destaque (centrada) e o recuo do parágrafo. */
  readonly bounds: (pageNumber: number) => PageGeometry;
  /** Os traços desenhados da página (`page.pieces`). */
  readonly bars: (pageNumber: number) => readonly Graphic[];
  /** O tamanho da página, para o recorte normalizado. */
  readonly size: (pageNumber: number) => { readonly width: number; readonly height: number };
  /** Os trechos que não entram na leitura (cabeçalho corrido, rodapé de gráfica). */
  readonly drop?: (span: TextSpan) => boolean;
}

/** Uma faixa lida: o que a geometria disse dela e onde ela está. */
export interface BandView {
  readonly pageNumber: number;
  readonly band: Band;
  readonly view: Rendered;
  readonly failed: boolean;
  readonly reason: string | null;
  /** A conta em destaque (centrada, sozinha na linha). */
  readonly display: boolean;
  /** O parágrafo começa aqui (recuo depois de linha curta). */
  readonly paragraph: boolean;
}

/** Lê as faixas de um conjunto de linhas, página por página. */
export function viewBands(lines: readonly DocLine[], options: ReadOptions): BandView[] {
  const pages = [...new Set(lines.map((line) => line.pageNumber))].sort((a, b) => a - b);
  const out: BandView[] = [];
  for (const pageNumber of pages) {
    const spans = lines
      .filter((line) => line.pageNumber === pageNumber)
      .flatMap((line) => line.spans)
      .filter((span) => (options.drop ? !options.drop(span) : true));
    const spansClean = withoutStretch(spans);
    const bars = options.bars(pageNumber);
    const { left, right } = options.bounds(pageNumber);
    const bands = stewartBands(spansClean, bars).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    let previous: Band | null = null;
    for (const band of bands) {
      const near = bars.filter((g) => g.x1 >= band.x0 - 3 && g.x0 <= band.x1 + 3 && g.y1 >= band.y0 - 3 && g.y0 <= band.y1 + 3);
      const view: Rendered = isProseBand(band, near)
        ? { plain: plainOf(band.spans), latex: escapeLatexText(plainOf(band.spans)), onlyMath: false, failed: false, result: false }
        : renderStewart(band, bars);
      const unreadable = hasUnreadableSymbol(view.plain) || /\uFFFD/u.test(view.plain);
      const overbar = OVERBAR.test(view.plain) || (view.latex?.includes("\\overline") ?? false);
      const operator = BIG_OPERATOR.test(view.plain) && view.latex !== null && !/\\(?:sum|int|prod|sqrt)/.test(view.latex);
      const failed = view.failed || unreadable || overbar || operator;
      const reason = !failed ? null : view.failed ? `geometria não explica a faixa (${view.reason ?? "ilegível"})` : unreadable ? "símbolo ilegível na camada" : overbar ? "traço sobre a letra" : "operador sem alcance (somatório, integral, raiz)";
      const display = view.onlyMath && view.bare !== undefined && band.x0 >= left + 28 && band.x1 <= right - 30;
      const paragraph = previous !== null && !display && previous.x1 < right - 22 && band.x0 >= left + 8;
      out.push({ pageNumber, band, view, failed, reason, display, paragraph });
      previous = band;
    }
  }
  return out;
}

/**
 * O acabamento próprio da Estatística: a vírgula decimal do português vira `{,}` (no modo matemático "0,66" sairia
 * "0, 66", com espaço depois da vírgula), e o rótulo "(a)" que a faixa de conta pôs dentro do `$…$` volta para fora.
 */
export function polishLatex(latex: string): string {
  return latex
    .replace(/(\d),(?=\d)/g, "$1{,}")
    .replace(/\$\(([a-z])\)\$/g, "($1)")
    .replace(/\$\(([a-z])\)\s+(?![=+\-−<>*×÷/^_])/g, "($1) $");
}

/** Junta as faixas em parágrafos: recuo depois de linha curta abre parágrafo novo; a conta centrada vai em `\[ \]`. */
export function composeViews(views: readonly BandView[]): { readonly plain: string; readonly latex: string } {
  const plainParts: string[] = [];
  const latexParts: string[] = [];
  let run: string[] = [];
  let plainRun: string[] = [];
  const close = () => {
    if (plainRun.length > 0) {
      plainParts.push(joinText(plainRun));
      latexParts.push(joinText(run));
    }
    plainRun = [];
    run = [];
  };
  for (const entry of views) {
    if (entry.paragraph && plainRun.length > 0) {
      close();
      plainParts.push("");
      latexParts.push("");
    }
    if (entry.display) {
      close();
      plainParts.push(entry.view.plain);
      latexParts.push(`\\[ ${entry.view.bare} \\]`);
    } else {
      plainRun.push(entry.view.plain);
      run.push(entry.view.latex ?? entry.view.plain);
    }
  }
  close();
  return {
    plain: plainParts.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    latex: polishLatex(tidyLatex(latexParts.join("\n").replace(/\n{3,}/g, "\n\n"))).trim(),
  };
}

export function readLines(lines: readonly DocLine[], options: ReadOptions): Reading {
  const views = viewBands(lines, options);
  const composed = composeViews(views);
  const failed = views.some((entry) => entry.failed);
  return {
    plain: composed.plain,
    latex: failed ? null : composed.latex,
    failed,
    reasons: [...new Set(views.flatMap((entry) => (entry.reason === null ? [] : [entry.reason])))],
    bands: views.length,
    mathBands: views.filter((entry) => entry.view.latex?.includes("$") || entry.view.bare !== undefined).length,
  };
}

/**
 * Tira o rótulo impresso ("10.", "(a)", "Exemplo 2.1.") da frente do item: ele fica como texto simples na frente do
 * LaTeX, e não dentro da conta — a aprovação reconhece o rótulo pelo texto (`$10.$` não casa com "10.").
 */
export function withoutLabel(lines: readonly DocLine[], label: string | null): readonly DocLine[] {
  if (label === null || lines.length === 0) return lines;
  const wanted = [...label.replace(/\s+/g, "")];
  const first = lines[0]!;
  const ordered = [...first.spans].sort((a, b) => a.x0 - b.x0);
  const gone = new Map<TextSpan, string>();
  let at = 0;
  for (const span of ordered) {
    if (at >= wanted.length) break;
    let text = span.text;
    let consumed = 0;
    for (const char of text) {
      if (char.trim() === "") {
        consumed += char.length;
        continue;
      }
      if (at < wanted.length && char === wanted[at]) {
        at++;
        consumed += char.length;
      } else break;
    }
    // O ponto final do rótulo ("Exemplo 2.1." / "10.") também sai.
    if (at >= wanted.length && text.slice(consumed).startsWith(".")) consumed++;
    text = text.slice(consumed);
    gone.set(span, text);
    if (text !== "") break;
  }
  if (at < wanted.length) return lines;
  return [{ ...first, spans: first.spans.map((span) => (gone.has(span) ? { ...span, text: gone.get(span)! } : span)).filter((span) => span.text.trim() !== "") }, ...lines.slice(1)];
}

/** Os rótulos de página (`bounds`, `bars`) de um conjunto de páginas do modelo. */
export function pageTools(pages: readonly PageModel[]): ReadOptions {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const cache = new Map<number, PageGeometry>();
  return {
    bounds: (pageNumber) => {
      const known = cache.get(pageNumber);
      if (known) return known;
      const bounds = bodyBounds(byNumber.get(pageNumber));
      cache.set(pageNumber, bounds);
      return bounds;
    },
    bars: (pageNumber) => byNumber.get(pageNumber)?.pieces ?? [],
    size: (pageNumber) => ({ width: byNumber.get(pageNumber)?.width ?? 476, height: byNumber.get(pageNumber)?.height ?? 675 }),
  };
}

/** O motivo que a medição conta: a primeira causa de cada item que foi à visão. */
export const visionCause = (reasons: readonly string[]): string => reasons[0]?.replace(/\(.*\)$/, "").trim() ?? "";

const BRACKET_PIECES = /[\u239B-\u23B3\u23D0]/u;

/**
 * Refaz o texto de um rascunho pela leitura geométrica: o item que a geometria explica ganha o LaTeX exato e deixa
 * de ir à visão; o que não explica continua (ou passa a ser) `needsMath`, com o motivo na evidência.
 */
export function relatex(draft: DraftItem, tools: ReadOptions, drop?: ReadOptions["drop"], mathToVision = false): DraftItem {
  if (draft.lines.length === 0) return draft;
  const labelled = draft.kind === "QUESTION" || draft.kind === "ITEM" || draft.kind === "EXAMPLE";
  const source = labelled ? withoutLabel(draft.lines, draft.originalLabel) : draft.lines;
  const stripped = labelled && source !== draft.lines;
  const label = stripped ? (draft.kind === "EXAMPLE" ? `${draft.originalLabel}.` : draft.originalLabel!) : "";
  const read = readLines(source, drop ? { ...tools, drop } : tools);
  // As peças de colchete, parêntese e chave grandes (U+239B a U+23B3) e o traço de ⎯x que sobram na camada não são LaTeX:
  // o pdflatex as recusa, e quem as vê é a visão, no recorte.
  const leftovers = BRACKET_PIECES.test(read.plain) || BRACKET_PIECES.test(read.latex ?? "");
  const reading = leftovers ? { ...read, failed: true, reasons: [...read.reasons, "peças de colchete na camada"] } : read;
  const evidence = [
    ...draft.evidence,
    reading.failed ? `visão: ${reading.reasons.join("; ")}` : reading.mathBands > 0 ? "texto da camada e conta refeita pela geometria dos glifos" : "texto da camada",
  ];
  return {
    ...draft,
    text: reading.plain === "" ? draft.text : `${label} ${reading.plain}`.trim(),
    latex: reading.failed ? null : reading.latex === "" ? escapeLatexText(draft.text) : `${label} ${reading.latex}`.trim(),
    // `mathToVision`: a conta que a camada só refaz pela geometria dos glifos (letra grega em outra fonte, fração) também vai à visão;
    // o LaTeX da camada fica de reserva se a leitura da visão não passar nas travas.
    needsMath: reading.failed || (mathToVision && reading.mathBands > 0),
    evidence,
    metadata: { ...draft.metadata, digitalGuard: 1, ...(reading.failed ? { captureNeedsVision: 1, visionCause: visionCause(reading.reasons) } : mathToVision && reading.mathBands > 0 ? { captureNeedsVision: 1, visionCause: "conta refeita pela geometria dos glifos: a visão confere" } : {}) },
  };
}

/**
 * O intervalo de classe "a ⊢ b" é desenhado com um traço comprido feito de vários glifos ("a —⊢⊢⊢⊢⊢ b"): um só ⊢
 * basta.
 */
export const collapseStretch = (text: string): string => text.replace(/\s*[—−-]?\s*⊢(?:\s*[⊢—−-])*\s*/gu, " ⊢ ").replace(/ {2,}/g, " ").trim();

/** Os trechos do traço comprido ficam num só ⊢ (o primeiro); os outros e o travessão colado a eles saem. */
function withoutStretch(spans: readonly TextSpan[]): TextSpan[] {
  const mark = (span: TextSpan): boolean => /⊢/u.test(span.text);
  const dash = (span: TextSpan): boolean => /^[—−-]+$/u.test(span.text.trim());
  const runs = spans.filter(mark);
  if (runs.length < 2 && !runs.some((span) => /⊢[⊢—]/u.test(span.text))) return [...spans];
  const dropped = new Set<TextSpan>();
  for (const span of runs) {
    if (dropped.has(span)) continue;
    const same = runs.filter((other) => other !== span && Math.abs(other.baseline - span.baseline) < 2 && other.x0 >= span.x0 - 1 && other.x0 - span.x1 < 6);
    let edge = span.x1;
    for (const other of [...same].sort((a, b) => a.x0 - b.x0)) {
      if (other.x0 - edge < 6) {
        dropped.add(other);
        edge = Math.max(edge, other.x1);
      }
    }
    for (const near of spans.filter((other) => dash(other) && Math.abs(other.baseline - span.baseline) < 3 && other.x1 > span.x0 - 8 && other.x0 < edge + 2)) dropped.add(near);
  }
  return spans.filter((span) => !dropped.has(span)).map((span) => (mark(span) ? { ...span, text: collapseStretch(span.text).trim() } : span));
}

/** `tabular` de uma grade lida da camada: o cabeçalho (linhas incompletas no alto) separado por um fio. */
export function tabularOf(rows: readonly (readonly string[])[]): string | null {
  const width = rows[0]?.length ?? 0;
  if (width === 0 || rows.some((row) => row.length !== width)) return null;
  const head = rows.findIndex((row) => row.every((cell) => cell !== ""));
  const line = (cells: readonly string[]) => `${cells.map((cell) => escapeLatexText(cell)).join(" & ")} \\\\`;
  return [
    "\\begin{center}",
    `\\begin{tabular}{|${Array.from({ length: width }, () => "c").join("|")}|}`,
    "\\hline",
    ...rows.slice(0, Math.max(0, head)).map(line),
    ...(head > 0 ? ["\\hline"] : []),
    ...rows.slice(Math.max(0, head)).map(line),
    "\\hline",
    "\\end{tabular}",
    "\\end{center}",
  ].join("\n");
}

/**
 * A tabela cuja grade a camada lê inteira vira `tabular` sem visão (critério 4). Devolve o rascunho como está
 * quando a grade tem célula vazia no corpo, símbolo ilegível ou índice/expoente nas células.
 */
export function tableFromLayer(draft: DraftItem): DraftItem {
  const rows = draft.metadata["tableRows"];
  if (draft.kind !== "FIGURE" || !Array.isArray(rows) || rows.length === 0) return draft;
  const grid = rows.map((row) => String(row).split("\t").map(collapseStretch));
  if (grid.some((row) => row.some((cell) => hasUnreadableSymbol(cell) || OVERBAR.test(cell) || BIG_OPERATOR.test(cell)))) return draft;
  const body = grid.filter((row) => row.every((cell) => cell !== ""));
  // A grade com muita célula vazia (cabeçalho em vários níveis, colunas mescladas) fica com a visão.
  if (body.length < Math.ceil(grid.length * 0.6)) return draft;
  const tabular = tabularOf(grid);
  if (tabular === null) return draft;
  return {
    ...draft,
    latex: tabular,
    needsMath: false,
    evidence: [...draft.evidence, "tabela lida pela camada de texto: todas as células, sem visão"],
    metadata: { ...draft.metadata, tableFromLayer: 1 },
  };
}

const PAD_X = 3;
const PAD_Y = 2;

/** Os recortes de um conjunto de faixas: um por página, do menor retângulo que as contém. */
function regionsOf(views: readonly BandView[], tools: ReadOptions): ProposedRegion[] {
  const pages = [...new Set(views.map((entry) => entry.pageNumber))].sort((a, b) => a - b);
  return pages.map((pageNumber, index) => {
    const mine = views.filter((entry) => entry.pageNumber === pageNumber).map((entry) => entry.band);
    const rect = {
      x0: Math.min(...mine.map((b) => b.x0)) - PAD_X,
      x1: Math.max(...mine.map((b) => b.x1)) + PAD_X,
      y0: Math.min(...mine.map((b) => b.y0)) - PAD_Y,
      y1: Math.max(...mine.map((b) => b.y1)) + PAD_Y,
    };
    return { pageNumber, box: toNormalizedBox(rect, tools.size(pageNumber)), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) };
  });
}

/**
 * O texto que tem uma faixa que a geometria não explica não vai inteiro à visão: ele é partido em trechos, e só o
 * trecho de faixas que falharam vira item de visão, com o recorte apertado. O resto fica com o texto exato da
 * camada. Devolve `null` quando não há o que partir (nada falhou, ou tudo falhou).
 */
export function splitRuns(draft: DraftItem, tools: ReadOptions, drop?: ReadOptions["drop"]): DraftItem[] | null {
  if (draft.lines.length === 0) return null;
  const labelled = draft.kind === "EXAMPLE";
  const source = labelled ? withoutLabel(draft.lines, draft.originalLabel) : draft.lines;
  const views = viewBands(source, drop ? { ...tools, drop } : tools);
  if (views.length < 3 || !views.some((entry) => entry.failed) || views.every((entry) => entry.failed)) return null;

  const runs: BandView[][] = [];
  for (const entry of views) {
    const last = runs.at(-1);
    if (last && last[0]!.failed === entry.failed) last.push(entry);
    else runs.push([entry]);
  }
  return runs.flatMap((run, index): DraftItem[] => {
    const composed = composeViews(run);
    if (composed.plain.replace(/\s+/g, "").length < 2) return [];
    const failed = run[0]!.failed;
    const first = index === 0;
    const prefix = first && labelled ? `${draft.originalLabel}. ` : "";
    const reasons = [...new Set(run.flatMap((entry) => (entry.reason === null ? [] : [entry.reason])))];
    return [
      {
        ...draft,
        kind: first ? draft.kind : "CONTENT",
        originalLabel: first ? draft.originalLabel : null,
        number: first ? draft.number : null,
        title: first ? draft.title : null,
        pageNumber: run[0]!.pageNumber,
        regions: regionsOf(run, tools),
        text: `${prefix}${composed.plain}`,
        latex: failed ? null : `${prefix}${composed.latex}`,
        needsMath: failed,
        lines: [],
        evidence: [...(first ? draft.evidence : ["trecho do mesmo texto, partido onde a geometria deixou de explicar a conta"]), failed ? `visão: ${reasons.join("; ")}` : "texto da camada e conta refeita pela geometria dos glifos"],
        metadata: { ...draft.metadata, digitalGuard: 1, ...(failed ? { captureNeedsVision: 1, visionCause: visionCause(reasons) } : {}) },
      },
    ];
  });
}

/** Recorte de um rascunho refeito pelas suas linhas: um retângulo por página, do menor que as contém. */
export function reboxByLines(draft: DraftItem, tools: ReadOptions): DraftItem {
  if (draft.lines.length === 0) return draft;
  const pages = [...new Set(draft.lines.map((line) => line.pageNumber))].sort((a, b) => a - b);
  const regions = pages.map((pageNumber, index): ProposedRegion => {
    const mine = draft.lines.filter((line) => line.pageNumber === pageNumber);
    const rect = {
      x0: Math.min(...mine.map((l) => l.x0)) - PAD_X,
      x1: Math.max(...mine.map((l) => l.x1)) + PAD_X,
      y0: Math.min(...mine.map((l) => l.y0)) - PAD_Y,
      y1: Math.max(...mine.map((l) => l.y1)) + PAD_Y,
    };
    return { pageNumber, box: toNormalizedBox(rect, tools.size(pageNumber)), role: index === 0 ? "PRIMARY" : "CONTINUATION" };
  });
  return { ...draft, pageNumber: pages[0]!, regions, text: draft.lines.map((line) => line.text).join("\n") };
}

/**
 * O número da questão que o livro desenha na margem, **meio verso abaixo** da primeira linha do enunciado: o
 * percurso lê a linha antes do número, e ela vai parar no item de antes. Devolve os rascunhos com as linhas coladas
 * ao número (até `reach` pontos acima dele, à direita dele) devolvidas à questão que ele abre.
 */
export function pullLinesToMarginNumbers(drafts: readonly DraftItem[], isNumber: (draft: DraftItem) => boolean, tools: ReadOptions, reach = 16): DraftItem[] {
  const out = [...drafts];
  for (let at = 1; at < out.length; at++) {
    const draft = out[at]!;
    const previous = out[at - 1]!;
    const number = draft.lines[0];
    if (!isNumber(draft) || number === undefined || previous.lines.length < 1) continue;
    if (previous.kind === "EXERCISE_GROUP" || previous.kind === "SECTION" || previous.kind === "CHAPTER" || previous.kind === "SUBSECTION") continue;
    const base = number.y0;
    const stolen: DocLine[] = [];
    // O primeiro verso do enunciado fica até `reach` acima do número; os de cima dele, a uma entrelinha (até 20 pt) um do outro.
    let above = base;
    for (let k = previous.lines.length - 1; k >= 0; k--) {
      const line = previous.lines[k]!;
      const lineBase = line.y0;
      const gap = above - lineBase;
      const near = stolen.length === 0 ? gap <= reach : gap <= 20 && base - lineBase <= 3 * reach;
      if (line.pageNumber === number.pageNumber && line.x0 >= number.x0 && gap >= -2 && near) {
        stolen.unshift(line);
        above = Math.min(above, lineBase);
      } else break;
    }
    if (stolen.length === 0 || (stolen.length === previous.lines.length && previous.kind !== "CONTENT")) continue;
    out[at - 1] = reboxByLines({ ...previous, lines: previous.lines.slice(0, previous.lines.length - stolen.length) }, tools);
    // A questão de antes leva as linhas dos itens dela (o item é a subquestão, e o enunciado do pai as guarda): sai delas também.
    const taken = new Set(stolen.map((line) => line.order));
    for (let back = at - 2; back >= 0 && back >= at - 12; back--) {
      const ancestor = out[back]!;
      if (ancestor.kind !== "QUESTION" && ancestor.kind !== "EXAMPLE") continue;
      if (!ancestor.lines.some((line) => taken.has(line.order))) continue;
      out[back] = reboxByLines({ ...ancestor, lines: ancestor.lines.filter((line) => !taken.has(line.order)) }, tools);
      break;
    }
    // O número sai das linhas (o rótulo volta como texto no começo do item): ele tem corpo de 20 pt e a conta o tomaria por expoente.
    const rest = draft.lines.map((line, index) => (index === 0 ? { ...line, spans: line.spans.slice(1), text: line.spans.slice(1).map((span) => span.text).join(" ") } : line)).filter((line) => line.spans.length > 0);
    out[at] = reboxByLines({ ...draft, lines: [...stolen, ...rest], pageNumber: stolen[0]!.pageNumber, metadata: { ...draft.metadata, marginNumber: 1 } }, tools);
  }
  return out.filter((draft) => draft.kind === "FIGURE" || draft.lines.length > 0 || draft.regions.length > 0);
}
