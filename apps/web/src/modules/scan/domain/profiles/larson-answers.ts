import type { PageModel, TextSpan } from "../page";
import { bandsOf, isBold, joinText, type Band, type Rect } from "./algebra-layout";
import { BODY_BOTTOM, COLUMN_STEP, hasUnreadable, isMathFont, isUniversBold, linesOf, readLarsonPage, renderLarsonBand } from "./larson-layout";

/**
 * As *Respuestas a los problemas con numeración impar* do *Cálculo* de Larson e Edwards: duas colunas, em
 * 9 pt, com o título de cada conjunto em Univers negrito de 11 pt —
 *
 *     Sección 1.1 (página 47)                  o conjunto de exercícios "1.1"
 *     1. (a) 5  (b) 0                          "N." em negrito e a resposta, até o próximo número
 *     87–91. Demostraciones                    faixa: o texto vale para os exercícios 87 a 91
 *     Ejercicios de repaso para el capítulo 1 (página 91)     a revisão do capítulo ("1.R")
 *     Solución de problemas (página 93)        os problemas do fim do capítulo ("1.S")
 *
 * Cada exercício reinicia a numeração; a chave é **o conjunto + o número** — a mesma `capítulo.seção-número` das
 * questões do livro (`book-larson-calculo-v1`).
 *
 * A camada de texto perde símbolos da conta, e a resposta é quase toda conta: o que a geometria não confirma
 * vai à visão, no recorte da própria resposta. A resposta que é um gráfico (só imagem) não tem texto e não é
 * emitida: a Resposta fica vazia, sem aviso falso.
 */

export interface AnswerCell {
  readonly group: string;
  readonly number: number;
  /** O número veio de uma faixa "87–91.": a mesma resposta vale para todos. */
  readonly ranged: boolean;
  readonly pageNumber: number;
  readonly pieces: readonly { readonly pageNumber: number; readonly rect: Rect }[];
  readonly plain: string;
  readonly latex: string | null;
  readonly failed: boolean;
  readonly reasons: readonly string[];
  /** A sequência do conjunto avançou sem salto grande. */
  readonly follows: boolean;
}

interface Heading {
  readonly col: number;
  readonly y: number;
  readonly label: string;
}

interface Marker {
  readonly span: TextSpan;
  readonly numbers: readonly number[];
  readonly col: number;
  readonly baseline: number;
  readonly x0: number;
  readonly reach: number;
  readonly group: string;
  readonly rest: string;
}

const MARKER = /^(\d{1,3})(?:\s*[–-]\s*(\d{1,3}))?\.(?=\s|$)\s*(.*)$/s;

export interface AnswerOptions {
  /**
   * A *Álgebra Lineal* (Larson, 7ª ed.): o título do conjunto ("Sección 1.1 (página 10)") é Univers comum de 12 pt, o
   * número da resposta nem sempre é negrito (a prosa "1. Lineal" vem inteira em TimesLTStd) e o capítulo tem o título "Capítulo N".
   */
  readonly algebra?: boolean;
}

export function readLarsonAnswers(pages: readonly PageModel[], options: AnswerOptions = {}): AnswerCell[] {
  const algebra = options.algebra === true;
  const cells: AnswerCell[] = [];
  let chapter = "";
  let group: string | null = null;
  let carry: { cell: Pending } | null = null;

  interface Pending {
    readonly group: string;
    readonly number: number;
    readonly ranged: boolean;
    readonly pageNumber: number;
    readonly byPage: Map<number, TextSpan[]>;
    readonly pieces: { pageNumber: number; col: number; rect: Rect }[];
    follows: boolean;
    /** Quantos trechos da resposta ficam fora de qualquer figura: sem nenhum, a resposta é só um gráfico. */
    outside: number;
    marker: TextSpan;
    rest: string;
  }
  const pendings: Pending[] = [];
  const lastIn = new Map<string, number>();

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const read = readLarsonPage(page);
    const split = read.leftX + COLUMN_STEP - 12;
    const colOf = (x: number): number => (x < split ? 0 : 1);
    const leftOf = (col: number): number => read.leftX + col * COLUMN_STEP;
    const inFigure = (s: TextSpan): boolean => s.size <= 8.6 && read.figures.some((f) => (s.x0 + s.x1) / 2 >= f.x0 && (s.x0 + s.x1) / 2 <= f.x1 && s.y0 >= f.y0 - 1 && s.y1 <= f.y1 + 1);

    // Os títulos dos conjuntos.
    const headings: Heading[] = [];
    const headSpans = new Set<TextSpan>();
    const headLines = linesOf(
      read.body.filter((s) => (algebra ? /^Univers/i.test(s.fontName) && s.size >= 10.4 && s.size <= 14.5 : isUniversBold(s) && s.size >= 10.4 && s.size <= 12)),
    );
    for (const line of headLines) {
      const text = line.text.replace(/\s+/g, " ").trim();
      const chapterHead = algebra ? /^Cap[ií]tulo\s+(\d{1,2})$/.exec(text) : null;
      if (chapterHead) {
        chapter = chapterHead[1]!;
        for (const s of line.spans) headSpans.add(s);
        continue;
      }
      const section = /^(?:Secci[oó]n|Section)\s*(P|\d{1,2})\s*\.\s*(\d{1,2})/.exec(text);
      const review = /^Ejercicios de repaso/i.test(text);
      const problems = /^Soluci[oó]n de problemas/i.test(text);
      let label: string | null = null;
      if (section) {
        chapter = section[1]!;
        label = `${section[1]}.${section[2]}`;
      } else if (review) {
        const explicit = /cap[ií]tulo\s+(P|\d{1,2})/i.exec(text)?.[1];
        label = `${explicit ?? chapter}.R`;
      } else if (problems) label = `${chapter}.S`;
      if (label === null) continue;
      for (const s of line.spans) headSpans.add(s);
      headings.push({ col: colOf(line.x0), y: line.y0, label });
    }
    const after = (fromHeadings: readonly Heading[], col: number, baseline: number): string | null =>
      fromHeadings
        .filter((h) => h.col < col || (h.col === col && h.y <= baseline + 2))
        .sort((a, b) => a.col - b.col || a.y - b.y)
        .at(-1)?.label ?? null;

    // As respostas: "N." em negrito (ou a faixa "N–M.") que abre o trecho.
    const spans = read.body.filter((s) => !headSpans.has(s) && !inFigure(s) && !/^(?:\(página|\(pagina)/.test(s.text.trim()));
    const raw: Marker[] = [];
    for (const s of [...spans].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)) {
      if ((!isBold(s) && !(algebra && /Times/i.test(s.fontName))) || s.size < 8.4 || s.size > 10.2) continue;
      const m = MARKER.exec(s.text.trim());
      if (!m) continue;
      const col = colOf(s.x0);
      if (s.x0 < leftOf(col) - 8) continue;
      const from = Number(m[1]);
      const to = m[2] === undefined ? from : Number(m[2]);
      if (to < from || to - from > 60) continue;
      const g = after(headings, col, s.baseline) ?? group;
      if (g === null) continue;
      raw.push({ span: s, numbers: Array.from({ length: to - from + 1 }, (_, i) => from + i), col, baseline: s.baseline, x0: s.x0, reach: 0, group: g, rest: (m[3] ?? "").trim() });
    }
    // A leitura: coluna da esquerda de cima para baixo e depois a da direita; na grade, a ordem é a do x.
    raw.sort((a, b) => a.col - b.col || a.baseline - b.baseline || a.x0 - b.x0);
    const rows: Marker[][] = [];
    for (const marker of raw) {
      const row = rows.at(-1);
      if (row && row[0]!.col === marker.col && Math.abs(row[0]!.baseline - marker.baseline) <= 3) row.push(marker);
      else rows.push([marker]);
    }
    const ordered = rows.flatMap((row) => row.sort((a, b) => a.x0 - b.x0));
    // A numeração do conjunto avança: o número que recua é texto da resposta anterior.
    const accepted: Marker[] = [];
    const seen = new Map<string, number>(lastIn);
    for (const marker of ordered) {
      const last = seen.get(marker.group) ?? 0;
      if (marker.numbers[0]! > last && marker.numbers[0]! <= last + 120) {
        accepted.push(marker);
        seen.set(marker.group, marker.numbers.at(-1)!);
      }
    }
    const reaches = accepted.map((marker): Marker => {
      const right = accepted.filter((m) => m !== marker && m.col === marker.col && m.x0 > marker.x0 + 40 && Math.abs(m.baseline - marker.baseline) <= 3).sort((a, b) => a.x0 - b.x0)[0];
      return { ...marker, reach: right ? right.x0 - 6 : marker.col === 0 ? read.leftX + COLUMN_STEP - 8 : read.width };
    });

    const pendingOf = new Map<Marker, Pending[]>();
    for (const marker of reaches) {
      const list = marker.numbers.map((number, index): Pending => {
        const pending: Pending = {
          group: marker.group,
          number,
          ranged: marker.numbers.length > 1,
          pageNumber: read.pageNumber,
          byPage: new Map(),
          pieces: [],
          follows: number === (lastIn.get(marker.group) ?? 0) + (index === 0 ? 2 : 1) || number === (lastIn.get(marker.group) ?? 0) + 1,
          outside: 0,
          marker: marker.span,
          rest: marker.rest,
        };
        return pending;
      });
      pendingOf.set(marker, list);
      for (const pending of list) pendings.push(pending);
      lastIn.set(marker.group, marker.numbers.at(-1)!);
      group = marker.group;
    }

    const insideFigure = (s: TextSpan): boolean =>
      read.figures.some((f) => (s.x0 + s.x1) / 2 >= f.x0 - 3 && (s.x0 + s.x1) / 2 <= f.x1 + 3 && (s.y0 + s.y1) / 2 >= f.y0 - 3 && (s.y0 + s.y1) / 2 <= f.y1 + 3);
    const attach = (list: readonly Pending[], s: TextSpan) => {
      const outside = insideFigure(s) ? 0 : 1;
      for (const pending of list) {
        pending.outside += outside;
        pending.byPage.set(read.pageNumber, [...(pending.byPage.get(read.pageNumber) ?? []), s]);
        const col = colOf(s.x0) + 1;
        const found = pending.pieces.find((p) => p.pageNumber === read.pageNumber && p.col === col);
        if (found) found.rect = { x0: Math.min(found.rect.x0, s.x0), y0: Math.min(found.rect.y0, s.y0), x1: Math.max(found.rect.x1, s.x1), y1: Math.max(found.rect.y1, s.y1) };
        else pending.pieces.push({ pageNumber: read.pageNumber, col, rect: { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1 } });
      }
    };
    const lastOfColumn = (col: number): Marker | null => reaches.filter((m) => m.col === col).at(-1) ?? null;
    const markerSpans = new Set(reaches.map((m) => m.span));
    const live = spans.filter((s) => !markerSpans.has(s) && s.size >= 5 && !(s.size < 7.5 && !isMathFont(s) && s.text.trim().length > 3));
    for (const s of live) {
      const col = colOf(s.x0);
      const bar = read.bars.find((b) => b.y0 > s.baseline - 1 && b.y0 - s.baseline <= 14 && s.x0 >= b.x0 - 3 && s.x1 <= b.x1 + 3);
      const at = bar ? bar.y0 : s.baseline;
      const slack = bar ? 6 : 2.8;
      const owner = reaches
        .filter((m) => m.col === col && m.x0 - 8 <= s.x0 && s.x0 <= m.reach && m.baseline - slack <= at)
        .sort((a, b) => b.baseline - a.baseline || b.x0 - a.x0)[0];
      if (owner) {
        attach(pendingOf.get(owner)!, s);
        continue;
      }
      // Antes do primeiro número da coluna: continua a resposta que veio da coluna ou da página de antes.
      const previous = col === 0 ? carry?.cell : pendingOf.get(lastOfColumn(0)!) ?.at(-1) ?? carry?.cell;
      if (previous && s.size >= 8.4 && !(s.baseline < 60)) attach([previous], s);
    }
    const lastMarker = reaches.at(-1);
    const lastList = lastMarker ? pendingOf.get(lastMarker) : undefined;
    if (lastList && lastList.length > 0) carry = { cell: lastList.at(-1)! };
  }

  // Monta cada resposta: tira o "N." do começo, refaz a conta pela geometria e vê se a camada tem buraco.
  const bandPage = new Map<Band, number>();
  const unique = new Set<string>();
  for (const pending of pendings) {
    const bands: Band[] = [];
    for (const [pageNumber, list] of [...pending.byPage.entries()].sort((a, b) => a[0] - b[0])) {
      const page = pages.find((p) => p.pageNumber === pageNumber)!;
      const bars = readLarsonPage(page).bars;
      for (const band of bandsOf(list, bars)) {
        bandPage.set(band, pageNumber);
        bands.push(band);
      }
    }
    const rest = pending.rest;
    const views = bands.map((band) => {
      const page = pages.find((p) => p.pageNumber === (bandPage.get(band) ?? 0))!;
      return renderLarsonBand(band, readLarsonPage(page).bars);
    });
    const plainBands = views.map((v) => v.plain).filter((t) => t.trim() !== "");
    const plain = joinText([rest, ...plainBands].filter((t) => t !== ""));
    const hasMath = [...pending.byPage.values()].flat().some(isMathFont) || /[-]/u.test(plain);
    const hasContent = plain.replace(/[\s.]/g, "") !== "";
    // A resposta que é só um gráfico (os rótulos dos eixos e dos pontos ficam dentro da figura): não há o que transcrever.
    const axisLabelsOnly = /^(?:[xyzt]\s*)+$/i.test(plain.replace(/[\s.]/g, " ").trim());
    if (!hasContent || axisLabelsOnly || (pending.outside === 0 && pending.rest === "")) continue;
    const failed = views.some((v) => v.failed || hasUnreadable(v.plain)) || hasUnreadable(plain) || (hasMath && views.length === 0);
    const latex = failed ? null : joinText([rest === "" ? "" : rest, ...views.map((v) => v.latex ?? v.plain)].filter((t) => t !== ""));
    const key = `${pending.group}|${pending.number}`;
    if (unique.has(key)) continue;
    unique.add(key);
    // O recorte: a caixa do texto da resposta, e o número ("N.") na frente.
    const pieces = pending.pieces.map((p) => ({ pageNumber: p.pageNumber, rect: p.rect }));
    const m = pending.marker;
    if (pieces.length === 0) pieces.push({ pageNumber: pending.pageNumber, rect: { x0: m.x0, y0: m.y0, x1: m.x1, y1: m.y1 } });
    else {
      const first = pieces[0]!;
      first.rect = { x0: Math.min(first.rect.x0, m.x0), y0: Math.min(first.rect.y0, m.y0), x1: Math.max(first.rect.x1, m.x1), y1: Math.max(first.rect.y1, m.y1) };
    }
    cells.push({
      group: pending.group,
      number: pending.number,
      ranged: pending.ranged,
      pageNumber: pending.pageNumber,
      pieces,
      plain,
      latex,
      failed,
      reasons: views.map((v) => v.reason).filter((r): r is string => !!r),
      follows: pending.follows,
    });
  }
  void carry;
  void BODY_BOTTOM;
  return cells;
}
