import type { PageModel, TextSpan } from "../page";
import {
  CONTENT_BOTTOM,
  CONTENT_LEFT,
  CONTENT_RIGHT,
  CONTENT_TOP,
  dedupe,
  extentOf,
  isBold,
  readAlgebraPage,
  renderBand,
  type Band,
  type Rect,
  type Rendered,
} from "./algebra-layout";
import { median, type Extent } from "./ocr-kit";

/**
 * As *Respuestas a los ejercicios del texto* da Álgebra de Baldor (PDF digital, pp. 540–577), lidas dos
 * trechos de texto: o que é o rótulo "Ejercicio N.", o que é o marcador de item "k." e o que é a resposta.
 *
 * O livro imprime as respostas num fluxo só, quebrando a linha onde der:
 *
 *     Ejercicio 14.   1. a + b + m.  2. m² + b³ + x⁴.  3. a + 1, a + 2.  4. x − 1, x − 2.  5. y + 2, y +
 *     4, y + 6.  6. $(a + x + m).  …
 *
 * O rótulo é negrito de 9 pt (pendurado à esquerda, na primeira linha do bloco), o marcador é negrito de 8 pt,
 * e a resposta é o que vem depois dele até o marcador seguinte — inclusive na linha de baixo, quando quebra. A
 * resposta tem fração, número misto e expoente, que a camada de texto espalha pela página: quem os junta é
 * `renderBand` (as posições dos glifos), a mesma conta da teoria e dos exercícios.
 *
 * A chave de cada resposta é (exercício N, item k) — a numeração dos itens reinicia em 1 a cada exercício, e é
 * por isso que a aprovação não pode casá-las pelo número do item, como as respostas do *Fundamentos*.
 */

export interface AnswerCell {
  /** O número do "Ejercicio N". */
  readonly exercise: number;
  /** O número do item dentro do exercício. */
  readonly item: number;
  readonly pageNumber: number;
  /** A área da resposta em cada página: a resposta que quebra a linha ocupa duas faixas, e a que passa de página, duas páginas. */
  readonly slices: ReadonlyMap<number, Extent>;
  /** A resposta lida pela geometria (uma só: a que quebra a linha volta a ser uma linha). */
  readonly views: readonly Rendered[];
  /** O texto exato da camada, sem o LaTeX. */
  readonly plain: string;
  /** A resposta em LaTeX, ou `null` quando a geometria não a explica (vai à visão). */
  readonly latex: string | null;
  /** A geometria não explica a conta: a visão lê o recorte. */
  readonly failed: boolean;
  readonly reasons: readonly string[];
}

/** As palavras das respostas que a conta não pode tomar por produto de variáveis ("o" de "ou", as unidades). */
const ANSWER_WORDS = ["o", "km", "kg", "cm", "mm", "hab", "cab", "bs", "cts", "coc", "res", "lat", "long", "exacta", "inexacta"];

const LABEL = /^Ejercicio\s+(\d{1,3})\.?$/;
const MARKER = /^(\d{1,3})\.$/;

const isLabel = (span: TextSpan): boolean => isBold(span) && span.size >= 8.5 && span.size <= 10 && LABEL.test(span.text.trim());
const isMarker = (span: TextSpan): boolean => isBold(span) && span.size >= 7.4 && span.size <= 8.7 && MARKER.test(span.text.trim());

interface Row {
  baseline: number;
  y0: number;
  y1: number;
  spans: TextSpan[];
}

/** O corpo do texto das respostas: abaixo disso é o expoente, o índice ou a ponta de uma fração. */
const MAIN_SIZE = 8.3;
/** O eixo da fração fica ~2,6 pt acima da linha de base do corpo. */
const AXIS = 2.6;

type Bar = ReturnType<typeof readAlgebraPage>["bars"][number];

const gapX = (a: TextSpan, b: TextSpan): number => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
const isThin = (g: Bar): boolean => g.y1 - g.y0 <= 1.6;

/**
 * O PDF desenha duas frações da mesma linha ("x = 1/3, y = 1/4") como um traço só, que vai de uma à outra. A
 * barra volta a ser uma por fração: cada grupo de numeradores e denominadores que se tocam na horizontal, sob o
 * traço, dá a sua.
 */
function splitBars(bars: readonly Bar[], spans: readonly TextSpan[]): Bar[] {
  const out: Bar[] = [];
  for (const bar of bars) {
    if (!isThin(bar) || bar.x1 - bar.x0 <= 9) {
      out.push(bar);
      continue;
    }
    const pieces = spans
      .filter((s) => s.size < MAIN_SIZE && s.baseline >= bar.y0 - 9 && s.baseline <= bar.y0 + 11 && s.x1 >= bar.x0 - 1 && s.x0 <= bar.x1 + 1)
      .sort((a, b) => a.x0 - b.x0);
    const groups: { x0: number; x1: number }[] = [];
    for (const piece of pieces) {
      const last = groups.at(-1);
      if (last && piece.x0 - last.x1 <= 2.5) last.x1 = Math.max(last.x1, piece.x1);
      else groups.push({ x0: piece.x0, x1: piece.x1 });
    }
    if (groups.length < 2) out.push(bar);
    else for (const group of groups) out.push({ ...bar, x0: Math.max(bar.x0, group.x0 - 0.4), x1: Math.min(bar.x1, Math.max(group.x1 + 0.4, group.x0 + 3.6)) });
  }
  return out;
}

/**
 * Expoente fracionário sem barra ("a" com "3" sobre "2" em corpo 3): os dois algarismos são um
 * expoente só, "3/2". Lidos em separado a geometria os junta como "32", e a resposta sai errada sem aviso.
 */
function stackedExponents(spans: readonly TextSpan[]): TextSpan[] {
  const used = new Set<TextSpan>();
  const merged: TextSpan[] = [];
  const tiny = spans.filter((s) => s.size <= 4.6 && /^\d+$/.test(s.text.trim()));
  for (const top of tiny) {
    if (used.has(top)) continue;
    const bottom = tiny.find(
      (b) => b !== top && !used.has(b) && Math.abs(b.x0 - top.x0) < 0.9 && b.baseline - top.baseline > 1.5 && b.baseline - top.baseline < 6.5,
    );
    if (!bottom) continue;
    used.add(top);
    used.add(bottom);
    merged.push({ ...top, text: `${top.text.trim()}/${bottom.text.trim()}`, x1: Math.max(top.x1, bottom.x1), baseline: (top.baseline + bottom.baseline) / 2 });
  }
  return [...spans.filter((s) => !used.has(s)), ...merged];
}

/**
 * As linhas da página de respostas.
 *
 * As respostas são coladas — 12 pt de entrelinha, com o número misto e a fração alta no meio —, e a faixa
 * genérica (`bandsOf`) funde duas linhas quando a fração de uma toca a outra. Aqui a linha é definida pelo que
 * não tem dúvida: o rótulo, o marcador e o texto de corpo cheio que não está sobre uma barra de fração. Cada
 * trecho pequeno (numerador, denominador, expoente, índice) vai então para a linha de que é parte: a que a
 * barra que o toca diz (o eixo da fração fica 2,6 pt acima da base), ou, sem barra, a que o expoente ou o
 * índice explica.
 */
export function rowsOf(page: PageModel): { rows: Row[]; bars: Bar[] } {
  const all = dedupe(page.lines.flatMap((line) => line.spans)).filter(
    (s) => s.baseline >= CONTENT_TOP && s.baseline <= CONTENT_BOTTOM && s.x0 >= CONTENT_LEFT - 10 && s.x1 <= CONTENT_RIGHT + 10,
  );
  // O título da zona ("RESPUESTAS A LOS EJERCICIOS DEL TEXTO"), em corpo grande, não é resposta.
  const body = stackedExponents(all.filter((s) => s.size < 12.5 && s.text.trim() !== ""));
  const drawn = splitBars(readAlgebraPage(page).bars, body);
  const bars = drawn.filter((b) => isThin(b));

  const overBar = (s: TextSpan): Bar | undefined =>
    bars.find((bar) => s.x1 >= bar.x0 - 2 && s.x0 <= bar.x1 + 2 && s.baseline >= bar.y0 - 7.5 && s.baseline <= bar.y0 + 11.5 && bar.x1 - bar.x0 >= 3.4);
  const isAnchor = (s: TextSpan): boolean => isLabel(s) || isMarker(s) || (s.size >= MAIN_SIZE && overBar(s) === undefined);

  const rows: Row[] = [];
  for (const s of body.filter(isAnchor).sort((a, b) => a.baseline - b.baseline)) {
    const row = rows.find((r) => Math.abs(r.baseline - s.baseline) < 2.8);
    if (row) row.spans.push(s);
    else rows.push({ baseline: s.baseline, y0: s.y0, y1: s.y1, spans: [s] });
  }
  rows.sort((a, b) => a.baseline - b.baseline);
  const anchors = new Set(body.filter(isAnchor));

  for (const s of body.filter((x) => !anchors.has(x))) {
    if (rows.length === 0) break;
    let target: Row | undefined;
    const bar = overBar(s) ?? bars.find((b) => s.x1 >= b.x0 - 2 && s.x0 <= b.x1 + 2 && Math.abs(b.y0 - s.baseline) <= 11 && b.x1 - b.x0 >= 3.4);
    if (bar) {
      const axis = bar.y0 + AXIS;
      target = [...rows].filter((r) => Math.abs(r.baseline - axis) <= 4.5).sort((a, b) => Math.abs(a.baseline - axis) - Math.abs(b.baseline - axis))[0];
    }
    if (!target) {
      const fit = (r: Row): number => {
        const mains = r.spans.filter((m) => m.size >= MAIN_SIZE);
        const gap = mains.length === 0 ? 99 : Math.min(...mains.map((m) => gapX(m, s)));
        const up = Math.abs(r.baseline - (s.baseline + 0.4 * 9));
        const down = Math.abs(r.baseline - (s.baseline - 0.25 * 9)) + 1;
        return Math.min(up, down) + 0.1 * gap + (gap > 30 ? 50 : 0);
      };
      target = [...rows].filter((r) => Math.abs(r.baseline - s.baseline) <= 9.5).sort((a, b) => fit(a) - fit(b))[0];
    }
    if (target) target.spans.push(s);
    else rows.push({ baseline: s.baseline, y0: s.y0, y1: s.y1, spans: [s] });
  }
  for (const row of rows) {
    row.y0 = Math.min(...row.spans.map((s) => s.y0));
    row.y1 = Math.max(...row.spans.map((s) => s.y1));
  }
  rows.sort((a, b) => a.baseline - b.baseline);
  return { rows, bars: drawn };
}

function bandOf(spans: readonly TextSpan[]): Band {
  const size = Math.max(...spans.map((s) => s.size));
  const main = spans.filter((s) => s.size >= size * 0.9);
  return {
    spans: [...spans].sort((a, b) => a.x0 - b.x0),
    x0: Math.min(...spans.map((s) => s.x0)),
    x1: Math.max(...spans.map((s) => s.x1)),
    y0: Math.min(...spans.map((s) => s.y0)),
    y1: Math.max(...spans.map((s) => s.y1)),
    baseline: median(main.map((s) => s.baseline)),
    size,
  };
}

interface Part {
  readonly pageNumber: number;
  readonly baseline: number;
  readonly spans: TextSpan[];
  readonly bars: readonly Bar[];
}

interface Open {
  exercise: number;
  item: number;
  pageNumber: number;
  /** As partes da resposta: uma por linha em que ela aparece. */
  parts: Part[];
}

const moved = (span: TextSpan, dx: number, dy: number): TextSpan => ({
  ...span,
  x0: span.x0 + dx,
  x1: span.x1 + dx,
  y0: span.y0 + dy,
  y1: span.y1 + dy,
  baseline: span.baseline + dy,
});

/**
 * A resposta que quebra a linha (ou a página) volta a ser uma linha só: cada parte seguinte é posta, rígida, logo
 * depois da anterior e na mesma linha de base — com as barras de fração dela junto. É assim que "(2x +" e
 * "2a + 7y)(…)" se leem como uma conta, e não como dois parênteses abertos.
 */
function joined(parts: readonly Part[]): { band: Band; bars: Bar[] } | null {
  const first = parts[0];
  if (!first) return null;
  const spans: TextSpan[] = [];
  const bars: Bar[] = [];
  let cursor = -Infinity;
  for (const part of parts) {
    const live = part.spans.filter((s) => s.text.trim() !== "").map((s) => (s.text.includes("˚") ? { ...s, text: s.text.replace(/˚/g, "°") } : s));
    if (live.length === 0) continue;
    const left = Math.min(...live.map((s) => s.x0));
    const right = Math.max(...live.map((s) => s.x1));
    const dx = spans.length === 0 ? 0 : cursor + 3 - left;
    const dy = first.baseline - part.baseline;
    spans.push(...live.map((s) => moved(s, dx, dy)));
    const top = Math.min(...live.map((s) => s.y0)) - 3;
    const bottom = Math.max(...live.map((s) => s.y1)) + 3;
    for (const bar of part.bars) {
      if (bar.y0 >= top && bar.y1 <= bottom && bar.x1 >= left - 3 && bar.x0 <= right + 3) {
        bars.push({ ...bar, x0: bar.x0 + dx, x1: bar.x1 + dx, y0: bar.y0 + dy, y1: bar.y1 + dy });
      }
    }
    cursor = right + dx;
  }
  return spans.length === 0 ? null : { band: bandOf(spans), bars };
}

/**
 * Lê as páginas de respostas, em ordem, e devolve cada resposta com a chave (exercício, item). Uma resposta
 * aberta no fim de uma página continua na seguinte, sem rótulo novo.
 */
export function readAlgebraAnswers(pages: readonly PageModel[]): AnswerCell[] {
  const done: Open[] = [];
  let exercise: number | null = null;
  let open: Open | null = null;
  const close = () => {
    if (open) done.push(open);
    open = null;
  };

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const { rows, bars } = rowsOf(page);
    for (const row of rows) {
      const ordered = [...row.spans].sort((a, b) => a.x0 - b.x0);
      let segment: TextSpan[] = [];
      const flush = () => {
        if (open && segment.length > 0) open.parts.push({ pageNumber: page.pageNumber, baseline: row.baseline, spans: segment, bars });
        segment = [];
      };
      for (const span of ordered) {
        if (isLabel(span)) {
          flush();
          close();
          exercise = Number.parseInt(LABEL.exec(span.text.trim())![1]!, 10);
        } else if (isMarker(span)) {
          flush();
          close();
          if (exercise !== null) {
            open = { exercise, item: Number.parseInt(MARKER.exec(span.text.trim())![1]!, 10), pageNumber: page.pageNumber, parts: [] };
          }
        } else segment.push(span);
      }
      flush();
    }
  }
  close();

  return done.map((entry): AnswerCell => {
    const slices = new Map<number, Extent>();
    for (const part of entry.parts) {
      const live = part.spans.filter((s) => s.text.trim() !== "");
      if (live.length === 0) continue;
      const rect: Rect = {
        x0: Math.min(...live.map((s) => s.x0)),
        x1: Math.max(...live.map((s) => s.x1)),
        y0: Math.min(...live.map((s) => s.y0)),
        y1: Math.max(...live.map((s) => s.y1)),
      };
      const current = slices.get(part.pageNumber);
      slices.set(
        part.pageNumber,
        current
          ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) }
          : extentOf(rect),
      );
    }
    const whole = joined(entry.parts);
    const view = whole ? renderBand(whole.band, whole.bars, ANSWER_WORDS) : null;
    // Dois algarismos separados por espaço fino ("1,02\\,4", "13\\,15") são um número partido ou uma raiz
    // que a geometria não achou: não dá para saber qual, e a diferença muda a resposta. Vai à visão.
    // Uma barra fora de expoente ("\frac{4x^{2}}{3/5}") é o expoente fracionário que caiu no denominador
    // (dois algarismos empilhados que a linha não explica): também vai à visão.
    const spaced = view !== null && !view.failed && (/\d\\,\d/.test(view.latex ?? view.plain) || (view.latex !== null && /\d\/\d/.test(view.latex.replace(/\^\{[^{}]*\}/g, ""))));
    // Resposta sem letra nem algarismo ("$$") é a base que a linha não achou: não é resposta.
    const empty = view !== null && !view.failed && !/[\p{L}\p{N}]/u.test(view.latex ?? view.plain);
    const failed = view === null || view.failed || spaced || empty;
    return {
      exercise: entry.exercise,
      item: entry.item,
      pageNumber: entry.pageNumber,
      slices,
      views: view ? [view] : [],
      plain: view?.plain ?? "",
      latex: failed ? null : withoutFinalStop(view!.latex ?? view!.plain),
      failed,
      reasons: view === null ? ["sem resposta depois do número"] : view.failed ? [view.reason ?? "ilegível"] : (spaced || empty) ? ["algarismos soltos ou empilhados que a geometria não explica"] : [],
    };
  });
}

/** O ponto final da resposta ("2y − 8; 0.") é pontuação do livro, não da resposta. */
export const withoutFinalStop = (latex: string): string => latex.replace(/(?<!\.)\s*\.(\$?)\s*$/, "$1");

/** Resumo para o teste e o relatório: os itens que cada exercício tem, na ordem em que foram lidos. */
export function itemsByExercise(cells: readonly AnswerCell[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const cell of cells) out.set(cell.exercise, [...(out.get(cell.exercise) ?? []), cell.item]);
  return out;
}
