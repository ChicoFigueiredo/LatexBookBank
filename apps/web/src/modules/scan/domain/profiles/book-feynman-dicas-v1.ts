import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildAlglinItems, rectOf, type AlglinContext, type AlglinDialect, type AlglinEvent, type AlglinOpening } from "./alglin-teo-kit";
import type { FigureCaption } from "./digital-figures";
import { renderFeynmanBand } from "./feynman-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-feynman-dicas-v1` — *Dicas de Física* (Feynman, Gottlieb e Leighton; suplemento para a resolução de problemas do
 * *Lectures on Physics*), edição em português (Bookman, 2008), PDF digital de 454 × 652 pt.
 *
 * O livro, como o PDF o entrega:
 *
 *     N / Título                 abertura: o número (40 pt, à direita) e o título (itálico de 20 pt); "REVISÃO LIÇÃO X" em 12 pt
 *     N.M  Título                seção: o número (11 pt) e o título (preto de 11 pt); nos capítulos 1 a 4 é a lição, com os problemas resolvidos
 *     parágrafos                 Times de 10 pt, uma coluna de 50 a 404; a equação em destaque é texto (fração, integral) com "(N.M)" à direita
 *     FIGURA N.M  legenda        Humanist de 8 pt
 *     Exercícios Selecionados    capítulo 5: seções "5.N" e, em duas colunas, os exercícios "* N- M" (de 1 a 3 asteriscos de dificuldade);
 *                                as respostas (`book-feynman-dicas-respostas-v1`) vêm no fim do livro
 *
 * Cada parágrafo é um `CONTENT`; a equação em destaque que a geometria não lê é um `CONTENT` à parte, lido pela visão; o exercício é
 * `QUESTION` dentro do `EXERCISE_GROUP` da seção ("5.N"), e a coluna da direita lê-se depois da coluna da esquerda.
 *
 * **A chave estável** do exercício é a seção + o número: `QUESTION:5.4:2` é o "4-2" impresso; o grupo é `GROUP:5.4`.
 */

const SECTION = /^(\d{1,2})\s*[.\-–]\s*(\d{1,2})\s+(\S.*)$/;
const EQUATION_NUMBER = /^\(\d{1,2}[.–-]\d{1,3}\)$/;
const QUESTION = /^(?:\*\s*){0,3}(\d{1,2})\s*[-–]\s*(\d{1,2})(?=\s|$)/;
const FIGURE_LABEL = /^FIGUR\s?A\s*\d{1,2}\s*[.–-]\s*\d{1,2}/;
/** A divisória das duas colunas dos exercícios. */
const SPLIT_X = 230;

const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();
const isHumanist = (s: TextSpan): boolean => /Humanist/.test(s.fontName);

function openingOf(_page: PageModel, spans: readonly TextSpan[]): AlglinOpening | null {
  const number = spans.find((s) => s.size >= 38 && s.size <= 42 && /^\d{1,2}$/.test(textOf(s)) && s.baseline < 135);
  if (!number) return null;
  const title = spans.filter((s) => s.size >= 19 && s.size <= 21 && s.baseline < 160 && textOf(s) !== "").sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (title.length === 0) return null;
  const text = title.map(textOf).join(" ").replace(/\s+/g, " ").trim();
  // A chamada de nota do título (o "1" itálico de 12 pt ao lado do número): faz parte da abertura, não do corpo.
  const note = spans.filter((s) => s.size >= 11.5 && s.size <= 12.5 && /^\d$/.test(textOf(s)) && s.baseline < 135 && isHumanist(s));
  return { number: textOf(number), title: text, spans: [number, ...title, ...note], rect: rectOf([number, ...title]) };
}

/** A página onde começam as respostas do fim do capítulo 5. */
const startsAnswers = (page: PageModel): boolean => page.lines.some((line) => line.size >= 14 && /^Respostas dos Exerc/.test(line.text.normalize("NFC").trim()));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => openingOf(page, page.lines.flatMap((line) => line.spans)) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]!.pageNumber;
  if (opener.pageNumber > first) zones.push({ label: "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Lições, problemas e exercícios", from: opener.pageNumber });
  const answers = sorted.find((page) => page.pageNumber > opener.pageNumber && startsAnswers(page));
  if (answers) zones.push({ label: "Respostas, créditos e índice", from: answers.pageNumber, skip: true });
  return zones;
}

function classify(context: AlglinContext): AlglinEvent | null {
  const { band, plain, first, mode, group, lastQuestion, chapter } = context;
  // A seção: "1.1" em romano de 11 pt e o título em preto.
  if (isHumanist(first) && first.size >= 10.5 && first.size <= 11.5) {
    const head = band.spans.filter((s) => s.size >= 10 && textOf(s) !== "").sort((a, b) => a.x0 - b.x0);
    const text = head.map(textOf).join(" ").replace(/\s+/g, " ").trim();
    const m = SECTION.exec(text.normalize("NFC"));
    if (m && /^\d/.test(textOf(first))) {
      const number = `${m[1]}.${m[2]}`;
      // No capítulo dos exercícios cada seção abre o grupo dos exercícios dela.
      return { t: "section", level: "SECTION", number, title: m[3]!, ...(chapter?.number === "5" ? { thenExercises: number } : {}) };
    }
  }
  if (mode !== "exercises") return null;
  const m = QUESTION.exec(plain.replace(/\s+/g, " "));
  if (!m || group === null) return null;
  const section = group.split(".")[1];
  if (m[1] !== section) return null;
  const n = Number.parseInt(m[2]!, 10);
  if ((lastQuestion === null && n <= 2) || (lastQuestion !== null && n > lastQuestion && n <= lastQuestion + 2)) return { t: "question", number: String(n), label: `${m[1]}-${m[2]}` };
  return null;
}

/** "FIGURA 4.14" (letras espaçadas) e a legenda: Humanist de 8 pt. */
function captionsOf(_page: PageModel, spans: readonly TextSpan[]): FigureCaption[] {
  const small = spans.filter((s) => isHumanist(s) && s.size <= 9.6 && textOf(s) !== "");
  const out: FigureCaption[] = [];
  for (const label of small) {
    const collapsed = textOf(label).replace(/\s+/g, "");
    if (!/^F?I?G?U?R?A?\d{1,2}[.–-]\d{1,2}/i.test(collapsed) && !FIGURE_LABEL.test(textOf(label))) continue;
    if (!/^FIGUR/i.test(collapsed)) continue;
    const text: TextSpan[] = [];
    let baseline = label.baseline;
    for (let guard = 0; guard < 6; guard++) {
      const row = small.filter((s) => s !== label && !text.includes(s) && Math.abs(s.baseline - baseline) <= 1.5 && s.x0 >= label.x0 - 2 && s.x0 <= label.x0 + 330);
      text.push(...row);
      const next = small.find((s) => s.baseline > baseline + 6 && s.baseline <= baseline + 12 && Math.abs(s.x0 - label.x0) <= 4 && !text.includes(s));
      if (!next) break;
      baseline = next.baseline;
    }
    const name = collapsed.replace(/^FIGURA/i, "").replace(/^(\d+)[.–-](\d+).*$/, "$1.$2");
    out.push({ label: `Figura ${name}`, text: text.length === 0 ? null : text.sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0).map(textOf).join(" ").replace(/\s+/g, " ").trim(), rect: rectOf([label, ...text]) });
  }
  return out;
}

/** O que nunca é corpo: os rótulos e legendas da figura (Humanist miúdo), as notas de rodapé; o número do exercício fica. */
const isSide = (s: TextSpan): boolean => {
  if (isHumanist(s) && s.size <= 9.6) return !/^(?:\*\s*){0,3}\d{1,2}\s*[-–]\s*\d{1,2}$/.test(textOf(s)) && !(s.bold && s.size >= 9);
  if (s.size <= 8.3 && /Times/.test(s.fontName) && s.baseline >= 540) return true;
  // O asterisco de dificuldade do exercício (fora do número): não é enunciado.
  return false;
};

export const DICAS: AlglinDialect = {
  code: "feynman-dicas",
  lang: { words: [], linking: "" },
  headerBaseline: 60,
  left: 50,
  right: 404,
  indent: 12,
  geometry: true,
  zones: zonesOf,
  opening: openingOf,
  isSide,
  classify,
  equationImages: { maxHeight: 0, label: EQUATION_NUMBER },
  equationBands: true,
  renderBand: renderFeynmanBand,
  captionsOf,
  spansParagraphs: () => false,
  prompts: { item: "feynman-item", teoria: "feynman-teoria", exemplo: "feynman-teoria", equacao: "feynman-equacao" },
  digitalGuard: false,
  figure: { minWidth: 30, minHeight: 24, maxWidth: 330 },
  answerless: true,
};

/**
 * A página de exercícios em duas colunas: cada seção é um bloco (o título de seção atravessa a página inteira, e os exercícios dela
 * correm em duas colunas embaixo dele). Cada bloco vira duas páginas, de mesmo número: a coluna da esquerda e depois a da direita.
 */
function splitInColumns(page: PageModel): PageModel[] {
  const spans = page.lines.flatMap((line) => line.spans);
  const isHeadingFont = (s: TextSpan): boolean => isHumanist(s) && s.size >= 10.5 && s.size <= 11.5;
  const tops = spans
    .filter((s) => isHeadingFont(s) && /^\d{1,2}\s*[.\-–]\s*\d{1,2}$/.test(textOf(s)) && s.x0 < 70 && s.baseline > 60)
    .map((s) => s.baseline - 14)
    .sort((a, b) => a - b);
  const edges = [Number.NEGATIVE_INFINITY, ...tops, Number.POSITIVE_INFINITY];
  const centre = (g: { x0: number; x1: number }): number => (g.x1 - g.x0 > 120 ? g.x0 : (g.x0 + g.x1) / 2);
  const out: PageModel[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const from = edges[k]!;
    const to = edges[k + 1]!;
    for (const right of [false, true]) {
      const keep = (g: { x0: number; x1: number }, y: number, heading: boolean): boolean => y >= from && y < to && (heading ? !right : right ? centre(g) >= SPLIT_X : centre(g) < SPLIT_X);
      const lines: TextLine[] = [];
      for (const line of page.lines) {
        const kept = line.spans.filter((s) => keep(s, s.baseline, isHeadingFont(s)));
        if (kept.length === 0) continue;
        lines.push({ ...line, spans: kept, x0: Math.min(...kept.map((s) => s.x0)), x1: Math.max(...kept.map((s) => s.x1)), text: kept.map((s) => s.text).join("") });
      }
      const graphicOk = (g: Graphic): boolean => keep(g, (g.y0 + g.y1) / 2, false) && g.x1 - g.x0 < 0.8 * (404 - 50);
      if (lines.length === 0 && !page.graphics.some(graphicOk)) continue;
      out.push({ ...page, lines, graphics: page.graphics.filter(graphicOk), ...(page.pieces ? { pieces: page.pieces.filter(graphicOk) } : {}) });
    }
  }
  return out.length > 0 ? out : [page];
}

export function buildDicasItems(source: readonly PageModel[]) {
  const sorted = [...source].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener5 = sorted.find((page) => {
    const spans = page.lines.flatMap((line) => line.spans);
    const o = openingOf(page, spans);
    return o !== null && o.number === "5";
  });
  const answers = sorted.find((page) => page.pageNumber > (opener5?.pageNumber ?? Number.POSITIVE_INFINITY) && startsAnswers(page));
  // O asterisco de dificuldade colado ao número ("**2- 1"): sai, o número fica limpo.
  const clean = (page: PageModel): PageModel => ({
    ...page,
    lines: page.lines.map((line) => ({ ...line, spans: line.spans.map((s) => (isHumanist(s) && /^(?:\*\s*)+\d/.test(s.text) ? { ...s, text: s.text.replace(/^(?:\*\s*)+/, "") } : s)), text: line.text.replace(/^(?:\*\s*)+(?=\d)/, "") })),
  });
  const pages = sorted.map(clean).flatMap((page) => (opener5 !== undefined && page.pageNumber > opener5.pageNumber && (answers === undefined || page.pageNumber < answers.pageNumber) ? splitInColumns(page) : [page]));
  return buildAlglinItems(pages, DICAS);
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "FIGURE", "EXERCISE_GROUP"],
  SECTION: ["CONTENT", "FIGURE", "EXERCISE_GROUP"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookFeynmanDicasV1: CaptureProfile = {
  id: "book-feynman-dicas-v1",
  version: 1,
  label: "Feynman — Dicas de Física",
  documentKind: "BOOK",
  description:
    'Dicas de Física (Feynman, Gottlieb e Leighton), em português (Bookman): os quatro capítulos de revisão das lições (seções "N.M", parágrafos, equações em destaque, figuras com legenda) e o capítulo 5, Exercícios Selecionados, em duas colunas ("* N- M", de 1 a 3 asteriscos). As respostas do fim do livro têm o perfil `book-feynman-dicas-respostas-v1`.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let exercicios = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.normalize("NFC").trim();
        const first = line.spans.find((s) => s.text.trim() !== "");
        if (line.size >= 38 && /^\d{1,2}$/.test(text)) aberturas++;
        else if (first && isHumanist(first) && first.size >= 10.5 && first.size <= 11.5 && SECTION.test(text)) secoes++;
        else if (QUESTION.test(text.replace(/\s+/g, " ")) && /\*/.test(text.slice(0, 6))) exercicios++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 4 + secoes * 2 + exercicios) / (paginas * 0.6)),
      evidence: `${aberturas} aberturas de capítulo, ${secoes} seções "N.M" e ${exercicios} exercícios "* N- M" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: buildDicasItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Dicas de Física de Feynman, em português: capítulo (CHAPTER), seção "N.M" (SECTION), teoria (CONTENT), grupo "Exercícios Selecionados" (EXERCISE_GROUP) e exercício "N- M" (QUESTION).',
    ),
};
