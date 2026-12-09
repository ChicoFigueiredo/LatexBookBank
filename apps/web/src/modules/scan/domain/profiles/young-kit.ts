import type { DraftItem } from "../capture-profile";
import type { DocLine } from "../document";
import type { Graphic, PageModel, TextLine, TextSpan } from "../page";

/**
 * O que o *University Physics* de Young e Freedman (13ª ed.) pede além do layout comum de `alglin-layout.ts`:
 *
 *  1. **A marca d'água** ("https://www.jamarana.com" em corpo 36, na diagonal, e a linha do rodapé) cola-se às linhas do texto:
 *     sai antes de montar o documento (o mesmo que o Solucionario do Larson faz).
 *  2. **O ruído de margem**: as notas "ActivPhysics 1.1 …", "PhET: …" (Helvetica Condensed 8,5 pt) e as metas do capítulo (Helvetica
 *     Neue Light) não são do livro e se misturariam à coluna.
 *  3. **As faixas da página.** A página de física mistura larguras: o exemplo é uma caixa de duas colunas, o texto vem numa coluna
 *     larga com a margem de notas ao lado, a caixa do problema integrador abre a página inteira. A detecção de colunas é por página
 *     e, com tudo junto, a coluna da direita do exemplo se ligava ao texto de baixo da coluna da esquerda. Cada traço **largo**
 *     (pelo menos 480 pt: a régua verde que fecha o exemplo, a caixa azul do problema integrador, a moldura de uma figura de
 *     largura inteira) corta a página em faixas, lidas uma depois da outra. A régua fina que fecha um exemplo deixa, no fim da
 *     faixa de cima, uma linha-marca (`EXAMPLE_END`), e é ela que encerra o exemplo no percurso.
 *  4. **Motivos de visão próprios**: as fontes de símbolo do livro (`WWDOC08`, `PBB2k`, `Optr2k`, `Accent2k`, `CoreTI`), o negrito-itálico
 *     do vetor, o ">" no lugar da barra ("m>s") e o "*" no lugar do "×".
 */

export const WATERMARK = /jamarana|t\.me\/universitarios/i;
/** A marca d'água é corpo 36; o texto do livro nunca passa de 24 (o algarismo de abertura de capítulo, de 88, não é filtrado por aqui). */
const WATERMARK_SIZE = 30;
const WATERMARK_FONT = /^(?:[A-Z]{6}\+)?Helvetica$/;

export const EXAMPLE_END = "⟦EXAMPLE_END⟧";
const MARKER_FONT = "Young-Marker";

const isWatermark = (span: TextSpan): boolean => WATERMARK.test(span.text) || (span.size >= WATERMARK_SIZE && span.size <= 40 && WATERMARK_FONT.test(span.fontName));

function joinSpans(spans: readonly TextSpan[]): string {
  let text = "";
  let previous: TextSpan | null = null;
  for (const span of spans) {
    if (previous && span.text.trim() !== "") {
      const gap = span.x0 - previous.x1;
      if (gap > span.size * 0.12 && !text.endsWith(" ")) text += " ";
    }
    text += span.text.replace(/\s+/g, " ");
    previous = span;
  }
  return text;
}

/** A linha sem os trechos da marca d'água; o que sobra se parte onde há vão maior que dois corpos e meio. */
function withoutWatermark(line: TextLine): TextLine[] {
  if (!line.spans.some(isWatermark)) return [line];
  const spans = line.spans.filter((span) => !isWatermark(span) && span.text.trim() !== "").sort((a, b) => a.x0 - b.x0);
  const runs: TextSpan[][] = [];
  for (const span of spans) {
    const run = runs.at(-1);
    const previous = run?.at(-1);
    if (run && previous && span.x0 - previous.x1 <= span.size * 2.5) run.push(span);
    else runs.push([span]);
  }
  return runs.map((run, index) => ({
    ...line,
    id: `${line.id}.${index}`,
    spans: run,
    text: joinSpans(run),
    x0: Math.min(...run.map((span) => span.x0)),
    x1: Math.max(...run.map((span) => span.x1)),
    y0: Math.min(...run.map((span) => span.y0)),
    y1: Math.max(...run.map((span) => span.y1)),
    bold: run.every((span) => span.bold),
  }));
}

/** Na abertura de capítulo o algarismo de 88 pt às vezes cai na mesma linha do título (mesmo y): separa os dois, o algarismo numa linha só. */
function withoutOpenerDigit(line: TextLine): TextLine[] {
  const isDigit = (span: TextSpan): boolean => span.size >= 80 && /^\d{1,2}$/.test(span.text.trim());
  if (line.spans.length < 2 || !line.spans.some(isDigit)) return [line];
  const parts = [line.spans.filter(isDigit), line.spans.filter((span) => !isDigit(span))].filter((run) => run.length > 0);
  return parts.map((run, index) => ({
    ...line,
    id: `${line.id}.d${index}`,
    spans: run,
    text: joinSpans(run),
    x0: Math.min(...run.map((span) => span.x0)),
    x1: Math.max(...run.map((span) => span.x1)),
    y0: Math.min(...run.map((span) => span.y0)),
    y1: Math.max(...run.map((span) => span.y1)),
    size: Math.max(...run.map((span) => span.size)) >= 80 ? Math.max(...run.map((span) => span.size)) : run[0]!.size,
    fontName: run[0]!.fontName,
    bold: run.every((span) => span.bold),
  }));
}

/** A nota de margem de mídia (ActivPhysics, PhET, MasteringPhysics) e as metas do capítulo: não são texto do livro. */
const NOISE_FONT = /HelveticaNeue|Helvetica-?Condensed|HelveticaNeue-Light/i;
const isNoise = (line: TextLine): boolean => NOISE_FONT.test(line.spans[0]?.fontName ?? line.fontName) && line.size <= 9.5;

/** Um traço largo da página: de borda a borda, fino (a régua) ou alto (a caixa). */
const WIDE = 480;
const isWide = (graphic: Graphic): boolean => graphic.x1 - graphic.x0 >= WIDE;
const isRule = (graphic: Graphic): boolean => isWide(graphic) && graphic.y1 - graphic.y0 <= 3;

function markerLine(page: PageModel, y: number, id: string): TextLine {
  const x1 = page.width - 40;
  const x0 = x1 - 60;
  const span: TextSpan = { text: EXAMPLE_END, x0, x1, y0: y - 9, y1: y - 1, baseline: y - 3, size: 9, fontName: MARKER_FONT, bold: false, italic: false, math: false };
  return { id, pageNumber: page.pageNumber, text: EXAMPLE_END, spans: [span], x0, x1, y0: y - 9, y1: y - 1, size: 9, fontName: MARKER_FONT, bold: false, italic: false, mathRatio: 0 };
}

export const isExampleEnd = (line: TextLine): boolean => line.fontName === MARKER_FONT;

/**
 * A página limpa e cortada em faixas. A mobília (cabeçalho e rodapé corrente) fica com a primeira faixa.
 */
export function prepareYoung(rawPages: readonly PageModel[]): PageModel[] {
  return rawPages.flatMap((raw) => {
    const lines = raw.lines.flatMap(withoutWatermark).flatMap(withoutOpenerDigit).filter((line) => !isNoise(line));
    const page: PageModel = { ...raw, lines };
    const rules = page.graphics.filter(isRule);
    const wide = page.graphics.filter(isWide);
    const cuts = [...new Set(wide.flatMap((graphic) => (isRule(graphic) ? [Math.round(graphic.y0)] : [Math.round(graphic.y0), Math.round(graphic.y1)])))]
      .filter((y) => y > 60 && y < page.height - 40)
      .sort((a, b) => a - b);
    // Cortes a menos de 12 pt um do outro são o mesmo corte (a caixa e a sombra dela).
    const edges: number[] = [];
    for (const y of cuts) if (edges.length === 0 || y - edges.at(-1)! >= 12) edges.push(y);
    if (edges.length === 0) return [page];
    // O rótulo azul "Answers" fica logo acima da régua que o separa do texto das respostas: vai para a faixa de baixo, senão
    // o percurso o lê entre as colunas e as questões da coluna da direita (acima dele) caem fora.
    const labelled = page.lines.map((line) => {
      if (line.text.trim() !== "Answers" || line.size < 13.5 || line.size > 14.5) return line;
      const edge = edges.find((y) => y >= line.y0 && y - line.y0 <= 40);
      return edge === undefined ? line : { ...line, y0: edge + 0.5, y1: edge + 14 };
    });
    const furniture = (y0: number): boolean => y0 < 52 || y0 > page.height - 36;
    const bounds = [Number.NEGATIVE_INFINITY, ...edges, Number.POSITIVE_INFINITY];
    const bands = bounds.slice(0, -1).map((top, index) => {
      const bottom = bounds[index + 1]!;
      const inBand = (y0: number): boolean => (index === 0 && furniture(y0)) || (!furniture(y0) && y0 >= top - 1 && y0 < bottom - 1);
      const endRule = rules.find((rule) => Math.abs(Math.round(rule.y0) - bottom) < 12);
      const bandLines = labelled.filter((line) => inBand(line.y0));
      const extra = endRule ? [markerLine(page, bottom, `${page.pageNumber}-end-${index}`)] : [];
      return {
        ...page,
        lines: [...bandLines, ...extra],
        graphics: page.graphics.filter((graphic) => inBand(graphic.y0)),
        ...(page.pieces ? { pieces: page.pieces.filter((piece) => inBand(piece.y0)) } : {}),
      } satisfies PageModel;
    });
    return bands.filter((band, index) => index === 0 || band.lines.length > 0);
  });
}

/** As fontes de símbolo do livro e o negrito-itálico do vetor. */
const MATH_FONT = /WWDOC|PBB2k|Optr2k|Accent2k|CoreTI|Symbol|Mathematica|MT-?Extra|CMSY|CMMI|CMEX|Fences|Pi\d?\b|Euclid|-BoldItalic$|Times-BoldItalic/i;

/** O que a camada de texto não representa na física do livro. */
export function youngReasons(draft: DraftItem): string[] {
  const reasons = new Set<string>();
  const lines = draft.lines as readonly DocLine[];
  for (const line of lines) {
    if (line.spans.some((span) => MATH_FONT.test(span.fontName) && span.text.trim() !== "")) reasons.add("fonte de matemática do livro");
    const text = line.text;
    if (/\d\s*[>*]\s*\d|[A-Za-z)]\s?>\s?[A-Za-z]|\d\s?\*\s?10|\s\*\s/.test(text)) reasons.add("barra ou vezes trocados (> e *)");
    if (/\b10\s+-?\d/.test(text)) reasons.add("potência de dez em pedaços");
    if (/[=∆Δθμπωλφα-ω√∑∫±≤≥≈≠°]/u.test(text)) reasons.add("símbolo de matemática");
  }
  return [...reasons];
}

/**
 * O começo da leitura do exercício: o modelo escreve o número impresso ("2.15") seguido dos pontos de dificuldade e da sigla
 * ("2.15 •• BIO …"); o que sobra do rótulo, dos pontos e da sigla sai, e o rótulo fica como o perfil o guarda (`2.15`). A questão
 * de discussão chega "Q2.1".
 */
export function normalizeYoungLead(latex: string, label: string | null): string {
  if (label === null) return latex;
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lead = new RegExp(`^\\s*(?:\\$\\s*)?${escaped}\\s*\\$?\\.?\\s*(?:(?:\\\\bullet|\\\\cdot|[•·.]|\\$\\\\bullet\\$)\\s*)*(?:(?:BIO|CALC|CP|DATA)\\b\\s*)*`);
  const match = lead.exec(latex);
  if (!match) return latex;
  const rest = latex.slice(match[0].length).trim();
  return rest === "" ? "" : `${label} ${rest}`;
}
