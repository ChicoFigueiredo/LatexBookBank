import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { DocLine } from "../document";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { decodeMorettinText } from "./estatistica-symbols";
import { pageTools, relatex, withoutLabel, type ReadOptions } from "./estatistica-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-morettin-estatistica-respostas-v1` — as "Respostas dos problemas" da *Estatística Básica* (pp. 539–552 do PDF,
 * impressas 523–536), por capítulo, em **duas colunas** (ADR 0017).
 *
 * O perfil do livro (`book-morettin-estatistica-v1`) pula essas páginas: o problema "1." existe em todo capítulo, e a
 * resposta só se liga ao problema pelo **capítulo + número**. Aqui o título "Capítulo N" (e "CAPÍTULO N" no cabeçalho
 * das primeiras páginas) abre o grupo, e cada resposta é um `ANSWER` com `metadata.answerGroup = N` e a chave
 * `ANSWER:<capítulo>:<número>`; a aprovação grava a resposta no problema de rótulo "Problemas N" do mesmo livro.
 *
 * A resposta é o trecho da coluna do número "N." até o número seguinte (ou o fim da coluna). A parte da resposta que
 * é gráfico (histograma, ramo-e-folhas desenhado, dispersão) não tem texto: o recorte guarda a imagem, e o item leva
 * `hasFigure` para a Conferência olhar. O texto é exato da camada e a conta vem da geometria dos glifos; o que ela
 * não explica vai à visão, no recorte.
 */

const PAD_X = 2;
const PAD_Y = 1.5;
/** O cabeçalho corrido e o rodapé de gráfica ("cap20b_RESPOSTA.P65 523 21/9/2009, 15:48"). */
const furnitureLine = (line: TextLine, page: PageModel): boolean => line.y1 < 52 || line.y0 > page.height - 40 || /\.p65\b/i.test(line.text) || /\bESTAT[ÍI]STICA B[ÁA]SICA\b/.test(line.text.replace(/\s+/g, " "));
const furnitureSpan = (span: TextSpan): boolean => span.baseline < 45 || span.baseline > 640 || /\.p65\b/i.test(span.text);

/** O título do capítulo, em maiúsculas espaçadas ("C A P Í T U L O 1 5") ou comum ("Capítulo 5"). */
const headingOf = (text: string): string | null => {
  const flat = /^(?:\S ){3,}\S/.test(text) ? text.replace(/ (?=\S)/g, "") : text;
  return /^cap[íi]tulo\s*(\d{1,2})$/i.exec(flat.replace(/\s+/g, " ").trim())?.[1] ?? null;
};
const isTitle = (text: string): boolean => /^(?:R E S P O S T A S|RESPOSTAS)$/.test(text.replace(/\s+/g, " ").trim());
/** "12." ou "1 ." (o livro põe um espaço fino antes do ponto nos números de um dígito). */
const ENTRY = /^(\d{1,2})\s?\.(?!\d)\s*/;

interface Piece {
  readonly line: TextLine;
  readonly column: 0 | 1;
}

/** O negrito falso do livro desenha o mesmo trecho várias vezes no mesmo lugar; fica uma cópia de cada. */
function withoutCopies(line: TextLine): TextLine {
  const kept: TextSpan[] = [];
  for (const span of line.spans) {
    if (!kept.some((other) => other.text === span.text && Math.abs(other.x0 - span.x0) < 1.5 && Math.abs(other.baseline - span.baseline) < 1.5)) kept.push(span);
  }
  if (kept.length === line.spans.length) return line;
  const ordered = [...kept].sort((a, b) => a.x0 - b.x0);
  return { ...line, spans: kept, text: ordered.map((span) => span.text).join(" ").replace(/\s+/g, " ").trim() };
}

/** O desenho que a página guarda como figura (gráfico, ramo-e-folhas, tabela com fios): largo e alto, e não o fio entre as colunas. */
const isFigure = (g: { x0: number; x1: number; y0: number; y1: number }, page: PageModel): boolean =>
  g.x1 - g.x0 >= 40 && g.y1 - g.y0 >= 25 && g.x1 - g.x0 < page.width * 0.9 && g.y1 - g.y0 < page.height * 0.6;

/** A linha cujo centro cai dentro de um desenho: rótulo de eixo, valor de caixa, célula de tabela. */
const insideFigure = (line: TextLine, page: PageModel): boolean => {
  const cx = (line.x0 + line.x1) / 2;
  const cy = (line.y0 + line.y1) / 2;
  return page.graphics.some((g) => isFigure(g, page) && cx >= g.x0 - 1 && cx <= g.x1 + 1 && cy >= g.y0 - 1 && cy <= g.y1 + 1);
};

/** Um bloco de duas colunas da página, entre dois títulos de capítulo (que ocupam a largura toda). */
interface Block {
  readonly heading: string | null;
  readonly pieces: Piece[];
}

/** As linhas da página em blocos (um por capítulo), cada um em ordem de leitura: coluna da esquerda, depois a da direita. */
function blocksOf(page: PageModel): Block[] {
  const middle = page.width / 2;
  const visible = page.lines.filter((line) => !furnitureLine(line, page) && !isTitle(line.text) && !insideFigure(line, page)).map(withoutCopies);
  // A linha que é cópia de outra, no mesmo lugar, e não traz mais texto.
  const lines = visible.filter((line, index) =>
    !visible.some((other, at) => other !== line && Math.abs(other.y0 - line.y0) < 2.5 && Math.abs(other.x0 - line.x0) < 1.5 && other.text.startsWith(line.text) && (other.text.length > line.text.length || at < index)),
  );
  const headings = lines.filter((line) => line.size >= 10 && headingOf(line.text) !== null).sort((a, b) => a.y0 - b.y0);
  const rest = lines.filter((line) => !headings.includes(line));
  const order = (a: Piece, b: Piece) => a.line.y0 - b.line.y0 || a.line.x0 - b.line.x0;
  const blockOf = (lineSet: readonly TextLine[], heading: string | null): Block => {
    const pieces = lineSet.map((line): Piece => ({ line, column: line.x0 + (line.x1 - line.x0) / 2 < middle || line.x0 < middle - 20 ? 0 : 1 }));
    return { heading, pieces: [...pieces.filter((piece) => piece.column === 0).sort(order), ...pieces.filter((piece) => piece.column === 1).sort(order)] };
  };
  const blocks: Block[] = [];
  const first = headings[0];
  blocks.push(blockOf(first ? rest.filter((line) => line.y0 < first.y0) : rest, null));
  headings.forEach((heading, index) => {
    const next = headings[index + 1];
    blocks.push(blockOf(rest.filter((line) => line.y0 >= heading.y0 && (!next || line.y0 < next.y0)), headingOf(heading.text)));
  });
  return blocks;
}

/** Um pedaço da resposta numa coluna de uma página (a resposta pode continuar na coluna ou na página seguinte). */
interface Segment {
  readonly pageNumber: number;
  readonly column: 0 | 1;
  readonly lines: TextLine[];
}

interface Entry {
  readonly chapter: string;
  readonly number: number;
  readonly segments: Segment[];
}

export function readAnswerEntries(pages: readonly PageModel[]): Entry[] {
  const entries: Entry[] = [];
  let chapter: string | null = null;
  let current: Entry | null = null;
  /** O último número aberto em cada capítulo: a numeração só cresce, e uma linha que recomeça num número menor é continuação (fração, expoente). */
  const lastNumber = new Map<string, number>();
  for (const page of pages) {
    for (const block of blocksOf(page)) {
      if (block.heading !== null) {
        chapter = String(Number(block.heading));
        current = null;
      }
      // O recuo do número em cada coluna do bloco: o menor x0 das linhas que abrem entrada.
      const margin = new Map<number, number>();
      for (const piece of block.pieces) {
        if (ENTRY.test(piece.line.text.trim())) margin.set(piece.column, Math.min(margin.get(piece.column) ?? Infinity, piece.line.x0));
      }
      const opened = new Set<number>();
      for (const { line, column } of block.pieces) {
        if (chapter === null) continue;
        const text = line.text.replace(/\s+/g, " ").trim();
        const entry = ENTRY.exec(text);
        const at = margin.get(column);
        if (entry && at !== undefined && line.x0 <= at + 6 && Number(entry[1]) > (lastNumber.get(chapter) ?? 0)) {
          opened.add(column);
          lastNumber.set(chapter, Number(entry[1]));
          current = { chapter, number: Number(entry[1]), segments: [{ pageNumber: page.pageNumber, column, lines: [line] }] };
          entries.push(current);
          continue;
        }
        if (!current) continue;
        const tail = current.segments.at(-1)!;
        if (tail.pageNumber === page.pageNumber && tail.column === column) tail.lines.push(line);
        else if (!opened.has(column) && !(tail.pageNumber === page.pageNumber && column < tail.column)) current.segments.push({ pageNumber: page.pageNumber, column, lines: [line] });
      }
    }
  }
  return entries;
}

/** O recorte do pedaço: do primeiro ao último texto, e abaixo dele até a linha seguinte da coluna (o gráfico fica entre as linhas). */
function regionOf(segment: Segment, page: PageModel, role: "PRIMARY" | "CONTINUATION"): { region: ProposedRegion; gap: number } {
  const x0 = Math.min(...segment.lines.map((line) => line.x0));
  const x1 = Math.max(...segment.lines.map((line) => line.x1));
  const y0 = Math.min(...segment.lines.map((line) => line.y0));
  const lastBottom = Math.max(...segment.lines.map((line) => line.y1));
  const half = page.width / 2;
  const next = page.lines
    .filter((line) => !furnitureLine(line, page) && line.y0 >= lastBottom - 0.5 && (segment.column === 0 ? line.x0 < half - 20 : line.x0 >= half - 20))
    .sort((a, b) => a.y0 - b.y0)[0];
  // Os desenhos da coluna que ficam entre esta resposta e a linha seguinte (ou acima da primeira linha dela, no mesmo bloco) são dela.
  const limit = next ? next.y0 : page.height - 40;
  const figures = page.graphics.filter((g) => isFigure(g, page) && g.y0 >= y0 - 2 && g.y1 <= limit + 4 && (segment.column === 0 ? (g.x0 + g.x1) / 2 < half : (g.x0 + g.x1) / 2 >= half));
  const y1 = Math.max(lastBottom, ...figures.map((g) => g.y1));
  const rect = {
    x0: Math.min(x0, ...figures.map((g) => g.x0)) - PAD_X,
    x1: Math.max(x1, ...figures.map((g) => g.x1)) + PAD_X,
    y0: y0 - PAD_Y,
    y1: y1 + PAD_Y,
  };
  return { region: { pageNumber: segment.pageNumber, box: toNormalizedBox(rect, { width: page.width, height: page.height }), role }, gap: figures.length };
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const base = pageTools(pages);
  // As duas colunas: nunca é conta em destaque nem parágrafo recuado.
  const tools: ReadOptions = { ...base, bounds: () => ({ left: 1e6, right: -1e6 }) };
  const used = new Set<string>();
  const last = new Map<string, number>();

  return readAnswerEntries(pages).map((entry): DraftItem => {
    const label = `${entry.number}.`;
    const lines = entry.segments.flatMap((segment) => segment.lines).map((line, index): DocLine => ({ ...line, slot: 0, order: index }));
    const stripped = withoutLabel(lines, label);
    const keyBase = `ANSWER:${entry.chapter}:${entry.number}`;
    let key = keyBase;
    for (let n = 2; used.has(key); n++) key = `${keyBase}#${n}`;
    used.add(key);
    const previous = last.get(entry.chapter) ?? 0;
    last.set(entry.chapter, entry.number);
    const pieces = entry.segments.map((segment, index) => regionOf(segment, byNumber.get(segment.pageNumber)!, index === 0 ? "PRIMARY" : "CONTINUATION"));
    const hasFigure = pieces.some((piece) => piece.gap > 0);
    const draft: DraftItem = {
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: String(entry.number),
      title: null,
      pageNumber: entry.segments[0]!.pageNumber,
      printedPage: null,
      regions: pieces.map((piece) => piece.region),
      text: lines.map((line) => line.text).join("\n"),
      latex: null,
      needsMath: false,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: hasFigure ? 0.6 : 0.9, continuity: entry.number > previous ? 0.95 : 0.7 },
      evidence: [
        `Capítulo ${entry.chapter}, resposta ${entry.number}`,
        entry.number > previous ? "numeração cresce dentro do capítulo" : `resposta ${entry.number} depois da ${previous}: confira a ordem`,
        ...(hasFigure ? ["a resposta tem gráfico entre as linhas: o recorte guarda a imagem"] : []),
      ],
      metadata: { answerGroup: entry.chapter, chapter: entry.chapter, answersTo: "QUESTION", ...(hasFigure ? { hasFigure: 1 } : {}) },
      lines: stripped as DocLine[],
    };
    const read = relatex(draft, tools, furnitureSpan);
    return { ...read, text: `${label} ${read.text}`.trim(), latex: read.latex === null ? null : `${label} ${read.latex}`.trim(), lines: [] };
  });
}

export const bookMorettinEstatisticaRespostasV1: CaptureProfile = {
  id: "book-morettin-estatistica-respostas-v1",
  version: 1,
  label: "Morettin e Bussab — Estatística Básica (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respostas dos problemas" da Estatística Básica (pp. 539–552 do PDF digital, em duas colunas): cada resposta é lida pelo capítulo e pelo número do problema e gravada, na aprovação, como a Resposta do problema já aprovado. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  /*
    A nota: o título "RESPOSTAS" e os "Capítulo N" centrados em corpo maior, e as respostas numeradas "N." em Futura
    de 8 pt.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let respostas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (headingOf(text) !== null && line.size >= 10) capitulos++;
        else if (line.size <= 9 && ENTRY.test(text)) respostas++;
      }
    }
    return {
      score: Math.min(1, (Math.min(capitulos, paginas) * 3 + Math.min(respostas, paginas * 10) / 5) / (paginas * 4)),
      evidence: `${capitulos} títulos "Capítulo N" e ${respostas} respostas numeradas em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  decodeSpanText: decodeMorettinText,
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas dos problemas da Estatística Básica: cada resposta (ANSWER) leva o capítulo e o número do problema.'),
};
