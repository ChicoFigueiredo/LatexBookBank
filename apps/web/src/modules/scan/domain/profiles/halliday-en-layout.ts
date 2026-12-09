import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import type { Rect } from "./algebra-layout";
import { figureSpots, type FigureSpot } from "./digital-figures";

/**
 * A página do *Fundamentals of Physics* (Halliday, Resnick e Walker, 11ª ed. estendida, Wiley 2018) como o PDF a entrega: 666 × 783 pt,
 * texto digital em TimesTen (corpo de 10 pt na teoria, 9 pt nas listas de questões e problemas) e títulos em Helvetica Neue.
 *
 * O que a geometria do livro diz (medido no PDF real, Calibre 1791):
 *
 *  - **Furniture**: o cabeçalho corrente (Helvetica `MdEx`/`Ex` de 8 a 9 pt, y < 48), o número de página (y ≈ 745) e a aba "PROBLEMS" /
 *    "QUESTIONS" são da fonte `…Ex`/`…MdEx` pequena. A linha "KEY IDEA" (10 pt) e "Additional examples, video…" (y ≈ 719) não são.
 *  - **Teoria**: uma coluna só, de largura ~350 pt, com a margem esquerda em 72, 60 ou 246 (figura na margem). O primeiro parágrafo de
 *    cada bloco tem recuo de ~18 pt. A fórmula em destaque é uma linha curta e centrada, com o número `(2-7)` à direita.
 *  - **Sample Problem**: uma caixa clara em duas colunas (x < 335 e x ≥ 335), do título `Sample Problem 2.01 …` (Helvetica Md 11 pt) até
 *    a linha "Additional examples, video, and practice available at WileyPLUS". Pode atravessar a página.
 *  - **Abertura de módulo**: a página abre com o título `2-3 ACCELERATION` (BdCn 18 pt), "Learning Objectives" e "Key Ideas" (Helvetica
 *    Roman de 10 pt, repete a teoria) e uma régua fina de ponta a ponta fecha o bloco.
 *  - **Fim do capítulo**: `Review & Summary`, `Questions` e `Problems` (Helvetica MdEx 14 pt) abrem blocos em duas colunas que valem da
 *    altura do título para baixo, nas duas colunas da página.
 *  - **Listas**: o número do item é um trecho Helvetica Bd de 9 pt na margem da coluna ("••12", "•••23" nos problemas; "4" nas questões).
 */

export const HEAD_BAND = 48;
export const FOOT_BAND = 735;
/** O meio da página: a coluna da esquerda das listas tem o x0 antes disto, a da direita depois. */
export const MID = 333;

export const stripSubset = (font: string): string => font.replace(/^[A-Z]{6}\+/, "");
export const leadFont = (line: TextLine): string => stripSubset(line.spans.find((span) => span.text.trim() !== "")?.fontName ?? line.fontName);
export const centerX = (line: Pick<Rect, "x0" | "x1">): number => (line.x0 + line.x1) / 2;
export const colOf = (line: Pick<Rect, "x0" | "x1">): 0 | 1 => ((line.x0 + line.x1) / 2 < MID ? 0 : 1);

/** O cabeçalho corrente, a aba da seção e o número de página. */
export function isFurniture(line: TextLine): boolean {
  return /^HelveticaNeueLTStd-(MdEx|Ex)$/.test(leadFont(line)) && line.size <= 9.2 && (line.y0 < HEAD_BAND || line.y0 > FOOT_BAND);
}

/** O que a Helvetica de texto corrido e o corpo miúdo são: nota dentro de figura, "Key Ideas", legenda do quadro de problemas. Não é corpo. */
export function isAnnotation(line: TextLine): boolean {
  const font = leadFont(line);
  // O número do item que vem com os pontos de dificuldade num trecho de Helvetica Roman ("••" + "49"): é item, não nota.
  if (/^•{1,3}\s*\d{1,3}\b/.test(line.text.trim())) return false;
  return /^HelveticaNeueLTStd-(Roman|It)$/.test(font) || /^NewBaskerville/.test(font) || (line.size < 7.6 && /Helvetica/.test(font) && !/^•{0,3}\d{1,3}(?:\s|$)/.test(line.text.trim())) || /^TimesLTStd/.test(font);
}

const CHAPTER_LABEL = /^C\s?H\s?A\s?P\s?T\s?E\s?R$/;

export interface Opening {
  readonly number: string;
  readonly title: string;
  readonly rect: Rect;
}

/** A abertura de capítulo: "C H A P T E R" + o número e o título de 40 pt. */
export function openingOf(lines: readonly TextLine[]): Opening | null {
  const label = lines.find((line) => CHAPTER_LABEL.test(line.text.trim()) && line.size >= 9.5 && line.size <= 10.5);
  if (!label) return null;
  const num = lines.find((line) => /^\d(?: ?\d)?$/.test(line.text.trim()) && Math.abs(line.y0 - label.y0) < 6 && line.x0 > label.x1 - 2);
  const titles = lines.filter((line) => line.size >= 36 && line.y0 > label.y0).sort((a, b) => a.y0 - b.y0);
  if (!num || titles.length === 0) return null;
  const parts = [label, num, ...titles];
  return {
    number: num.text.replace(/\s+/g, ""),
    title: titles.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " "),
    rect: { x0: Math.min(...parts.map((l) => l.x0)), y0: Math.min(...parts.map((l) => l.y0)), x1: Math.max(...parts.map((l) => l.x1)), y1: Math.max(...parts.map((l) => l.y1)) },
  };
}

export type Mode = "skip" | "theory" | "summary" | "questions" | "problems";

/** O título de fim de capítulo que muda o modo da página (a partir da altura dele). */
export function modeHeading(line: TextLine): Mode | null {
  if (leadFont(line) !== "HelveticaNeueLTStd-MdEx" || line.size < 13.5 || line.size > 14.5) return null;
  const text = line.text.trim();
  if (/^Review & Summary$/.test(text)) return "summary";
  if (/^Questions$/.test(text)) return "questions";
  if (/^Problems$/.test(text)) return "problems";
  return null;
}

export interface Caption {
  readonly label: string;
  readonly kind: "Problem" | "Question" | null;
  readonly owner: string | null;
  readonly text: string;
  readonly rect: Rect;
  readonly lines: readonly TextLine[];
}

const FIGURE_HEAD = /^Figure\s+(\d{1,2}-\d{1,2})\b/;
const OWNED = /^Figure\s+\d{1,2}-\d{1,2}\s+(Problem|Question)s?\s+(\d{1,3})\b/;

const rectOfLines = (lines: readonly TextLine[]): Rect => ({
  x0: Math.min(...lines.map((l) => l.x0)),
  y0: Math.min(...lines.map((l) => l.y0)),
  x1: Math.max(...lines.map((l) => l.x1)),
  y1: Math.max(...lines.map((l) => l.y1)),
});
export { rectOfLines };

/**
 * As legendas "Figure 2-2 …": na teoria o corpo é de 9 pt (o texto é de 10) e a legenda pode ter várias linhas; nas listas é uma linha só em
 * Helvetica BdCn 9 pt ("Figure 2-16 Question 1."), que diz de quem é a figura.
 */
export function extractCaptions(lines: readonly TextLine[]): { captions: Caption[]; rest: TextLine[] } {
  const taken = new Set<TextLine>();
  const captions: Caption[] = [];
  const ordered = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  for (const head of ordered) {
    if (taken.has(head)) continue;
    const m = FIGURE_HEAD.exec(head.text.trim());
    if (!m || head.size > 10.2) continue;
    const owned = OWNED.exec(head.text.trim());
    const single = /BdCn/.test(leadFont(head));
    const members = [head];
    if (!single) {
      let last = head;
      for (const next of ordered) {
        if (taken.has(next) || next === head || next.y0 <= last.y0) continue;
        if (next.y0 - last.y1 > 4.5 || next.size > 9.4 || Math.abs(next.x0 - head.x0) > 6 || FIGURE_HEAD.test(next.text.trim())) continue;
        if (/^HelveticaNeueLTStd-Bd$/.test(leadFont(next))) continue;
        members.push(next);
        last = next;
      }
    }
    members.forEach((line) => taken.add(line));
    captions.push({
      label: `Figure ${m[1]}`,
      kind: owned ? (owned[1] as "Problem" | "Question") : null,
      owner: owned ? owned[2]! : null,
      text: members.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " "),
      rect: rectOfLines(members),
      lines: members,
    });
  }
  return { captions, rest: lines.filter((line) => !taken.has(line)) };
}

export interface FisPage {
  readonly page: PageModel;
  /** As linhas de corpo: sem furniture, sem nota de figura, sem legenda. */
  readonly lines: readonly TextLine[];
  readonly figures: readonly FigureSpot[];
  readonly captions: readonly Caption[];
  /** As réguas finas de ponta a ponta (fecham o bloco "Learning Objectives / Key Ideas"). */
  readonly rules: readonly Rect[];
  readonly opening: Opening | null;
}

const insideRect = (line: TextLine, rect: Rect, slack = 2): boolean => {
  const cx = centerX(line);
  const cy = (line.y0 + line.y1) / 2;
  return cx >= rect.x0 - slack && cx <= rect.x1 + slack && cy >= rect.y0 - slack && cy <= rect.y1 + slack;
};

export function readFisPage(page: PageModel): FisPage {
  const live = page.lines.filter((line) => !isFurniture(line));
  const opening = openingOf(live);
  const spans: TextSpan[] = live.flatMap((line) => [...line.spans]);
  const { captions, rest } = extractCaptions(live.filter((line) => !isAnnotation(line) || /^Figure\s/.test(line.text.trim())));
  const captionSpans = new Set<TextSpan>(captions.flatMap((caption) => caption.lines.flatMap((line) => [...line.spans])));
  const figures = opening
    ? []
    : figureSpots({
        graphics: page.graphics,
        pieces: page.pieces,
        spans,
        minWidth: 36,
        minHeight: 30,
        maxWidth: 680,
        // As chamadas do desenho (Helvetica de texto e NewBaskerville) são parte dele, não prosa que a moldura emoldura.
        ignore: (span) => captionSpans.has(span) || /^(HelveticaNeueLTStd-(Roman|It)|NewBaskerville|UniversLTStd)/.test(stripSubset(span.fontName)),
        maxHeight: 640,
        labelReach: { x: 8, top: 8, bottom: 8 },
        top: HEAD_BAND,
      }).filter((spot) => spot.rect.x1 > 52 && spot.rect.x0 < 612 && !(spot.rect.x1 - spot.rect.x0 > 560 && spot.rect.y1 - spot.rect.y0 > 380));
  // O texto de dentro da figura (rótulo de eixo, chamada) sai; o enunciado que tem a figura ao lado, e a linha do número do item, ficam.
  const isLabel = (line: TextLine): boolean => (line.size < 8.6 || (line.size < 9.8 && !/^TimesTenLTStd-(Roman|Italic)$/.test(leadFont(line)))) && !/^\s*•{0,3}\d{1,3}\b/.test(line.text) && figures.some((figure) => insideRect(line, figure.crop));
  const outside = live.filter((line) => !isAnnotation(line) && !isLabel(line));
  const keep = new Set(outside);
  const body = rest.filter((line) => keep.has(line));
  const rules = page.graphics.filter((g: Graphic) => g.kind === "drawing" && g.y1 - g.y0 <= 1.5 && g.x1 - g.x0 >= 400).map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));
  return { page, lines: body, figures, captions, rules, opening };
}

// ---------------------------------------------------------------------------------------------
// O sinal de matemática: a camada de texto achata expoente, índice, fração e vetor
// ---------------------------------------------------------------------------------------------

const SYMBOL = /[∫∑∏√∞≤≥≠≈≡±∓×÷∂∇∈∝∼∆Δ°′″·⋅→←↔⇒αβγδεζηθικλμνξπρστυφχψωΓΘΛΞΠΣΦΨΩ𝜃𝜙𝛼𝛽𝛾𝛿𝜇𝜆𝜌𝜎𝜏𝜔−�]/u;
const RELATION = /[=<>^_|\\{}]/;
const SLASH_UNIT = /[A-Za-z0-9)]\/[A-Za-z(]/;

/**
 * Os motivos pelos quais a camada de texto das linhas não é a conta: um trecho em corpo menor (expoente ou índice), uma fonte de
 * matemática, uma variável em itálico, um símbolo, uma relação ou uma unidade composta (`m/s`). Vazio quer dizer prosa: o texto da
 * camada vale e a visão não é chamada.
 */
export function mathSignals(lines: readonly TextLine[]): string[] {
  const reasons = new Set<string>();
  for (const line of lines) {
    const top = Math.max(...line.spans.filter((s) => s.text.trim() !== "").map((s) => s.size), 0);
    for (const span of line.spans) {
      const text = span.text.trim();
      if (text === "") continue;
      if (span.size < top * 0.8 && top >= 9) reasons.add("script");
      if (/STIX|Symbol|Mathematical|Cambria/i.test(span.fontName)) reasons.add("math-font");
      if (/Italic/i.test(span.fontName) && text.length <= 3 && /\p{L}/u.test(text)) reasons.add("variable");
    }
    const text = line.text.normalize("NFC");
    if (SYMBOL.test(text)) reasons.add("symbol");
    if (RELATION.test(text)) reasons.add("relation");
    if (SLASH_UNIT.test(text)) reasons.add("unit");
  }
  return [...reasons];
}
