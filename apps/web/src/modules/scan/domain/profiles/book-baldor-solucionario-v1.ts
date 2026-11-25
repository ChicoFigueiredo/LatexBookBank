import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { assembleDocument, positionOf, type DocLine, type Position, type ScanDocument } from "../document";
import { detectColumns } from "../layout";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { segmentsBetween, segmentsOfLines, type Segment } from "../regions";
import { composeMath, type MathBar, type MathSpan } from "../spatial-math";
import { stripAccents } from "../text";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-baldor-solucionario-v1` — o *Solucionario de Aritmética de Baldor* (Leonardo F. Apala Tito,
 * La Paz, 2018): o livro de resoluções da *Aritmética* de Baldor (ADR 0013), de chave de dois níveis.
 *
 * O livro resolve os 363 exercícios do original, com a mesma numeração. Cada "EJERCICIO N" traz os
 * itens "-1.", "-2.", … ; cada item reproduz o enunciado e dá a solução, quase sempre depois de um
 * "R.". A aprovação (`resolution-approval-plan.ts`) procura a questão "k" dentro do grupo "N" do livro
 * resolvido: por isso cada resolução carrega `metadata.resolutionGroup` (o N) e `number` (o k).
 *
 * É um perfil de `buildItems`, e não de `classifyLine`, por quatro razões medidas no PDF real:
 *
 * 1. **A página é diagramada em colunas que mudam de página para página** — três no corpo, duas ou
 *    uma nas páginas de figuras —, e a calha não basta para a detecção: o x onde os itens e os
 *    cabeçalhos começam diz onde cada coluna começa (D77), e a detecção da página completa o resto.
 * 2. **O livro reproduz o enunciado.** O que o acervo guarda é só a solução: do "R." em diante, e,
 *    sem "R.", tudo depois do primeiro parágrafo. Isto não cabe numa âncora de uma linha.
 * 3. **A equação do Word sai da camada de texto sem a estrutura.** O numerador e o denominador vêm em
 *    linhas de base distintas, a barra e o teto da raiz são desenhos, o expoente é um trecho menor
 *    (`spatial-math.ts`). Montada a geometria, a fração vira `\frac`; o que ela não explica liga
 *    `needsMath`, e a visão lê só o recorte da solução.
 * 4. **Há páginas que são uma imagem** (a raiz pelo algoritmo, o esquema de misturas): o recorte da
 *    solução é a figura, e o texto da camada vem vazio.
 */

/** O primeiro item de cada exercício, e os demais — "-1.", "-2." — na margem da coluna. */
const ITEM_STRICT = /^-\s?(\d{1,3})\.(?=\s|$)\s*/;
/** "-1.Decir", "-7 Escribir": o autor esquece o ponto ou o espaço, e só vale na ordem. */
const ITEM_LOOSE = /^-\s?(\d{1,3})(?:\.\s?(?=\S)|\s+(?=[\p{L}(¿¡]))/u;
/** "EJERCICIO 35", "EJERCICIO 6.", e os erros de digitação do autor: EJECICIO, EJERICICIO, EJERCICIOS. */
const EXERCISE_HEADING = /^([A-Za-zÁ-Úá-ú]{5,11})\s+(\d{1,3})\s*\.?$/;
const CHAPTER = /^CAP[IÍ]TULO\s+([IVXLCl]+)\b/i;
/** O "R." que abre a solução. */
const SOLUTION_MARK = /^R\s*[.:](?=\s|\S)/;
const LETTER = /^\(?([a-z])\)(?=\s|$)/;

/** A distância de edição entre duas palavras, para reconhecer "EJERICICIO" como "EJERCICIO". */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

const fold = (line: TextLine): string => stripAccents(line.text).replace(/\s+/g, " ").trim();

/** "EJERCICIO N" (e o EJECICIO N do autor): o grupo que os itens seguintes resolvem. */
function exerciseOf(line: TextLine): number | null {
  if (!line.bold) return null;
  const match = EXERCISE_HEADING.exec(fold(line));
  if (!match || distance(match[1]!.toUpperCase(), "EJERCICIO") > 3) return null;
  return Number.parseInt(match[2]!, 10);
}

const isChapter = (line: TextLine): boolean => line.bold && CHAPTER.test(fold(line));

/** Um título em negrito e caixa-alta ("MISCELANEA", "NUMEROS PRIMOS"): não é solução de ninguém. */
const isSectionTitle = (line: TextLine): boolean => {
  if (!line.bold) return false;
  const text = fold(line).replace(/[^A-Za-z]/g, "");
  return text.length >= 4 && text === text.toUpperCase() && !ITEM_STRICT.test(line.text.trim());
};

/** Prosa é Calibri e companhia; a equação é Cambria Math. */
const isMathSpan = (fontName: string): boolean => /cambria|math/i.test(fontName);

/* ------------------------------------------------------------------------------------------------
 * Colunas
 * ---------------------------------------------------------------------------------------------- */

const CLUSTER = 12;

/**
 * Os divisores de coluna de uma página: onde começam os itens e os títulos, e o que a detecção
 * achou. Sem os dois, uma página de figuras com dois itens por coluna virava uma coluna só e os
 * itens saíam misturados por altura.
 */
function dividers(lines: readonly TextLine[]): readonly number[] {
  const starts = lines
    .filter((line) => ITEM_STRICT.test(line.text.trim()) || exerciseOf(line) !== null || isChapter(line))
    .map((line) => line.x0)
    .sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of starts) {
    const group = groups.at(-1);
    if (group && x - group[group.length - 1]! <= CLUSTER) group.push(x);
    else groups.push([x]);
  }
  const all = groups.map((group) => group[0]! - 3).slice(1);
  for (const column of detectColumns(lines).slice(1)) {
    if (!all.some((x) => Math.abs(x - column.x0) < 20)) all.push(column.x0);
  }
  return all.sort((a, b) => a - b);
}

/* ------------------------------------------------------------------------------------------------
 * Faixas e parágrafos
 * ---------------------------------------------------------------------------------------------- */

/** Uma faixa: as linhas que se tocam na vertical — a conta inteira, com a fração e o expoente. */
interface Band {
  readonly lines: readonly DocLine[];
  readonly slot: number;
  readonly y0: number;
  readonly y1: number;
  readonly x0: number;
  readonly x1: number;
  /** Só há Cambria Math: é uma equação sozinha na linha. */
  readonly pure: boolean;
}

/**
 * A barra de fração liga a linha do numerador à do denominador: uma tem texto logo acima dela, a
 * outra logo abaixo, os dois sob o mesmo trecho da barra. Só "logo": a barra do cálculo de baixo, que
 * fica a duas linhas de distância do numerador da conta de cima, não une as duas contas.
 */
function linkedByBar(a: DocLine, b: DocLine, doc: ScanDocument): boolean {
  const bars = doc.graphics.filter((graphic) => graphic.pageNumber === a.pageNumber && isBar(graphic) && graphic.y1 >= Math.min(a.y0, b.y0) - 2 && graphic.y0 <= Math.max(a.y1, b.y1) + 2);
  const touches = (line: DocLine, bar: { x0: number; x1: number; y0: number; y1: number }, side: "above" | "below"): boolean => {
    const y = (bar.y0 + bar.y1) / 2;
    return line.spans.some((span) => {
      if (span.text.trim() === "") return false;
      const centre = (span.x0 + span.x1) / 2;
      if (centre < bar.x0 - 0.8 || centre > bar.x1 + 0.8) return false;
      return side === "above"
        ? span.baseline <= y + 0.1 * span.size && span.baseline > y - 1.6 * span.size
        : span.baseline > y + 0.6 * span.size && span.baseline < y + 1.6 * span.size;
    });
  };
  return bars.some((bar) => (touches(a, bar, "above") && touches(b, bar, "below")) || (touches(b, bar, "above") && touches(a, bar, "below")));
}

function bandsOf(lines: readonly DocLine[], doc: ScanDocument): Band[] {
  const bands: Band[] = [];
  let current: DocLine[] = [];
  let y0 = 0;
  let y1 = 0;
  const flush = () => {
    if (current.length === 0) return;
    const spans = current.flatMap((line) => line.spans).filter((span) => span.text.trim() !== "");
    bands.push({
      lines: current,
      slot: current[0]!.slot,
      y0,
      y1,
      x0: Math.min(...current.map((line) => line.x0)),
      x1: Math.max(...current.map((line) => line.x1)),
      pure: spans.length > 0 && spans.every((span) => isMathSpan(span.fontName)),
    });
    current = [];
  };
  for (const line of lines) {
    // Duas linhas são da mesma conta quando se sobrepõem de verdade: a fração toda tem a altura de
    // duas linhas, e a linha de baixo de uma conta que quebrou só roça na de cima.
    const sameBand =
      current.length > 0 &&
      current[0]!.slot === line.slot &&
      (Math.min(y1, line.y1) - Math.max(y0, line.y0) >= 0.25 * Math.min(y1 - y0, line.y1 - line.y0) ||
        current.some((member) => linkedByBar(member, line, doc)));
    if (!sameBand) flush();
    if (current.length === 0) {
      y0 = line.y0;
      y1 = line.y1;
    } else {
      y0 = Math.min(y0, line.y0);
      y1 = Math.max(y1, line.y1);
    }
    current.push(line);
  }
  flush();
  return bands;
}

/** O traço desenhado que a conta usa: fino, comprido o bastante para ser fração ou raiz. */
const isBar = (graphic: { kind: string; x0: number; x1: number; y0: number; y1: number }): boolean =>
  graphic.kind === "drawing" && graphic.y1 - graphic.y0 <= 1.2 && graphic.x1 - graphic.x0 >= 2;

/** Um desenho grande ou uma imagem: figura, que a camada de texto não lê. */
const isPicture = (graphic: { kind: string; x0: number; x1: number; y0: number; y1: number }): boolean =>
  graphic.kind === "image" ? graphic.x1 - graphic.x0 >= 15 && graphic.y1 - graphic.y0 >= 15 : graphic.y1 - graphic.y0 >= 12;

interface Rendered {
  readonly latex: string;
  readonly plain: string;
  readonly onlyMath: boolean;
  /** A geometria da equação não se explicou: a visão precisa ler o recorte. */
  readonly failed: boolean;
}

/** O texto de uma faixa, em LaTeX e em texto simples. */
function renderBand(band: Band, doc: ScanDocument): Rendered {
  const plain = band.lines.map((line) => line.text).join(" ").replace(/\s+/g, " ").trim();
  const mixed = band.lines.some((line) => line.spans.some((span) => isMathSpan(span.fontName)));
  if (!mixed) return { latex: escapeLatexText(plain), plain, onlyMath: false, failed: false };

  const page = band.lines[0]!.pageNumber;
  const slot = doc.slots[band.slot];
  const spans: MathSpan[] = band.lines
    .flatMap((line) => line.spans)
    .filter((span) => span.text.trim() !== "")
    .map((span) => ({
      text: span.text,
      x0: span.x0,
      x1: span.x1,
      baseline: span.baseline,
      size: span.size,
      prose: !isMathSpan(span.fontName),
    }));
  const bars: MathBar[] = doc.graphics
    .filter(
      (graphic) =>
        graphic.pageNumber === page &&
        isBar(graphic) &&
        graphic.y0 >= band.y0 - 4 &&
        graphic.y1 <= band.y1 + 4 &&
        graphic.x1 >= band.x0 - 2 &&
        graphic.x0 <= band.x1 + 2 &&
        (!slot || (graphic.x0 + graphic.x1) / 2 >= slot.column.x0 - 3),
    )
    .map((graphic) => ({ x0: graphic.x0, x1: graphic.x1, y: (graphic.y0 + graphic.y1) / 2 }));
  const composed = composeMath(spans, bars);
  if (composed === null) return { latex: escapeLatexText(plain), plain, onlyMath: false, failed: true };
  return { latex: composed.latex, plain: composed.plain, onlyMath: composed.onlyMath, failed: false };
}

interface Paragraph {
  readonly bands: readonly Band[];
  readonly lines: readonly DocLine[];
  readonly plain: string;
  readonly latex: string;
  readonly onlyMath: boolean;
  readonly failed: boolean;
  /** Uma pilha de linhas de equação coladas (a chave, a matriz): a geometria não é de uma conta só. */
  readonly stacked: boolean;
}

const LINE_STEP = 4.8;
const INDENT = 4.5;

/** Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha. */
function joinText(pieces: readonly string[]): string {
  let text = "";
  for (const piece of pieces.map((p) => p.trim()).filter((p) => p !== "")) {
    if (text.endsWith("-") && /^\p{Ll}/u.test(piece)) text = text.slice(0, -1) + piece;
    else text = text === "" ? piece : `${text} ${piece}`;
  }
  return text;
}

function paragraphsOf(bands: readonly Band[], doc: ScanDocument): Paragraph[] {
  const groups: Band[][] = [];
  for (const band of bands) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    const continues =
      group !== undefined &&
      previous !== undefined &&
      previous.slot === band.slot &&
      !previous.pure &&
      !band.pure &&
      band.y0 - previous.y1 <= LINE_STEP &&
      Math.abs(band.x0 - previous.x0) <= INDENT;
    if (continues) group.push(band);
    else groups.push([band]);
  }

  const paragraphs = groups.map((group): Paragraph => {
    const rendered = group.map((band) => renderBand(band, doc));
    const stacked = group.some((band, index) => {
      const previous = bands[bands.indexOf(band) - 1];
      return (
        index === 0 &&
        previous !== undefined &&
        band.pure &&
        previous.pure &&
        previous.slot === band.slot &&
        band.y0 - previous.y1 < 2.2 &&
        Math.abs(band.x0 - previous.x0) < 2
      );
    });
    return {
      bands: group,
      lines: group.flatMap((band) => band.lines),
      plain: joinText(rendered.map((r) => r.plain)),
      latex: joinText(rendered.map((r) => r.latex)),
      onlyMath: rendered.length === 1 && rendered[0]!.onlyMath,
      failed: rendered.some((r) => r.failed),
      stacked,
    };
  });

  // A frase que atravessa a coluna ou a página: a última linha vai até a margem direita, e a
  // seguinte abre a coluna seguinte sem ser um "R." nem um item.
  const merged: Paragraph[] = [];
  for (const paragraph of paragraphs) {
    const previous = merged.at(-1);
    const slotOf = (p: Paragraph) => p.bands[0]!.slot;
    const last = previous?.bands.at(-1);
    const slot = last ? doc.slots[last.slot] : undefined;
    const next = doc.slots[slotOf(paragraph)];
    const full = last !== undefined && slot !== undefined && last.x1 >= slot.column.x1 - 10 && !last.pure;
    const atTop = next !== undefined && paragraph.bands[0]!.y0 <= next.top + 8;
    const opens =
      SOLUTION_MARK.test(paragraph.plain) || LETTER.test(paragraph.plain) || ITEM_LOOSE.test(paragraph.plain) || paragraph.bands[0]!.pure;
    if (previous && full && atTop && !opens && slotOf(paragraph) === slotOf(previous) + 1 && !previous.onlyMath) {
      merged[merged.length - 1] = {
        bands: [...previous.bands, ...paragraph.bands],
        lines: [...previous.lines, ...paragraph.lines],
        plain: joinText([previous.plain, paragraph.plain]),
        latex: joinText([previous.latex, paragraph.latex]),
        onlyMath: false,
        failed: previous.failed || paragraph.failed,
        stacked: previous.stacked || paragraph.stacked,
      };
    } else merged.push(paragraph);
  }
  return merged;
}

/* ------------------------------------------------------------------------------------------------
 * Enunciado e solução
 * ---------------------------------------------------------------------------------------------- */

type Role = "R" | "letter" | "other";
const roleOf = (paragraph: Paragraph): Role =>
  SOLUTION_MARK.test(paragraph.plain) ? "R" : LETTER.test(paragraph.plain) ? "letter" : "other";

interface Kept {
  readonly paragraph: Paragraph;
  /** A letra do enunciado, quando o enunciado dela foi cortado e só a letra ficou: "a)". */
  readonly letter: string | null;
}

/**
 * O que fica de um item: a solução.
 *
 * Com "R." em algum parágrafo, tudo antes do primeiro é enunciado; depois dele, o parágrafo que abre
 * uma letra e é seguido por um "R." (antes da próxima letra) é o enunciado dessa letra, e só o rótulo
 * dela fica, para a aprovação repartir pelas subquestões. Sem "R.", o primeiro parágrafo é o
 * enunciado e todo o resto é solução.
 */
function solutionOf(paragraphs: readonly Paragraph[]): { kept: Kept[]; hasMark: boolean } {
  const roles = paragraphs.map(roleOf);
  const hasMark = roles.includes("R");
  const kept: Kept[] = [];
  if (!hasMark) {
    paragraphs.slice(1).forEach((paragraph) => kept.push({ paragraph, letter: null }));
    return { kept, hasMark };
  }

  const followedByMark = (index: number): boolean => {
    for (let j = index + 1; j < paragraphs.length; j++) {
      if (roles[j] === "R") return true;
      if (roles[j] === "letter") return false;
    }
    return false;
  };

  let solving = false;
  paragraphs.forEach((paragraph, index) => {
    const role = roles[index]!;
    if (index === 0 && role !== "R") return;
    if (role === "R") {
      solving = true;
      kept.push({ paragraph, letter: null });
    } else if (role === "letter" && followedByMark(index)) {
      // O enunciado da letra: só o rótulo fica.
      solving = false;
      kept.push({ paragraph, letter: `${LETTER.exec(paragraph.plain)![1]!})` });
    } else if (solving) kept.push({ paragraph, letter: null });
  });
  return { kept, hasMark };
}

/* ------------------------------------------------------------------------------------------------
 * O item
 * ---------------------------------------------------------------------------------------------- */

interface RawItem {
  readonly exercise: number;
  readonly number: number;
  readonly lines: DocLine[];
  readonly strict: boolean;
  /** O item abre o exercício, ou segue o anterior na ordem. */
  readonly continuity: number;
}

/** O "-3." do começo do item, que a solução não leva. */
const LABEL = /^-\s?\d{1,3}\.?\s*/;

/**
 * A mobília do livro: o autor no pé, o título no alto e o número da página.
 *
 * O motor detecta o que se repete nas faixas de cima e de baixo, mas aqui o cabeçalho é um quadro do
 * Word (Algerian) que a detecção por faixa não pega em todas as páginas: o rodapé entrava no texto
 * do item que atravessa a página.
 */
const isFurniture = (line: TextLine, page: PageModel): boolean => {
  const text = stripAccents(line.text).trim().toUpperCase();
  if (text === "LEONARDO F. APALA TITO" || text === "SOLUCIONARIO DE ARITMETICA DE BALDOR") return true;
  return /^\d{1,3}$/.test(text) && line.y0 > page.height * 0.9;
};

function buildItems(source: readonly PageModel[]): readonly DraftItem[] {
  const pages = source.map((page) => ({ ...page, lines: page.lines.filter((line) => !isFurniture(line, page)) }));
  const doc = assembleDocument(pages, {
    protect: (line) => ITEM_STRICT.test(line.text.trim()) || exerciseOf(line) !== null || isChapter(line),
    pageDividers: (lines) => dividers(lines),
  });

  // 1. Cada linha é do item aberto, do preâmbulo do exercício (descartado) ou de um título.
  const raws: RawItem[] = [];
  let exercise = 0;
  let last = 0;
  let current: RawItem | null = null;
  let waiting = true;
  for (const line of doc.lines) {
    const heading = exerciseOf(line);
    if (heading !== null) {
      current = null;
      waiting = true;
      exercise = heading;
      last = 0;
      continue;
    }
    if (isChapter(line) || isSectionTitle(line)) {
      current = null;
      waiting = true;
      continue;
    }
    if (exercise === 0) continue;

    const text = line.text.trim();
    const strict = ITEM_STRICT.exec(text);
    const loose = strict ? null : ITEM_LOOSE.exec(text);
    const column = doc.slots[line.slot]?.column.x0 ?? line.x0;
    const atMargin = line.x0 <= column + 8;
    const number = strict ? Number.parseInt(strict[1]!, 10) : loose ? Number.parseInt(loose[1]!, 10) : null;
    // O item frouxo ("-7 Escribir") só vale na ordem e na margem: "-3 + 5 = 2" não abre nada.
    const opens = number !== null && (strict ? true : atMargin && number === last + 1);
    if (opens) {
      current = { exercise, number: number!, lines: [line], strict: strict !== null, continuity: number === last + 1 ? 0.95 : 0.5 };
      raws.push(current);
      last = number!;
      waiting = false;
      continue;
    }
    if (waiting || !current) continue;
    current.lines.push(line);
  }

  // 2. Cada item vira uma resolução.
  const items: DraftItem[] = [];
  const usedKeys = new Set<string>();
  const nextAfter = (item: RawItem): DocLine | undefined => doc.lines[item.lines.at(-1)!.order + 1];

  for (const raw of raws) {
    const bands = bandsOf(raw.lines, doc);
    const paragraphs = paragraphsOf(bands, doc);
    if (paragraphs.length === 0) continue;
    const solved = solutionOf(paragraphs);
    const { hasMark } = solved;
    const head = paragraphs[0]!;
    /*
      O enunciado e a solução na mesma linha ("-1. √2^6 = 2^3 = 8"): não há o que separar, e a linha
      inteira, sem o número do item, é a solução. Só vale com um "=": o item que traz apenas o
      enunciado, sem conta, não tem solução.
    */
    const inline = solved.kept.length === 0 && paragraphs.length === 1 && /=/.test(head.plain.replace(LABEL, ""));
    const kept: Kept[] = inline ? [{ paragraph: head, letter: null }] : solved.kept;

    const stopLine = nextAfter(raw);
    const stop: Position | null = stopLine ? positionOf(stopLine) : null;
    const segments: Segment[] = [];

    /*
      As regiões da solução: uma por trecho contínuo de parágrafos que ficam. Entre o enunciado de
      uma letra e a solução dela há texto que sai; o recorte não o inclui, senão a visão leria o
      enunciado de volta.
    */
    const keptSet = new Set(kept.map((entry) => entry.paragraph));
    const runs: Paragraph[][] = [];
    for (const paragraph of paragraphs) {
      if (keptSet.has(paragraph) && kept.find((entry) => entry.paragraph === paragraph)?.letter === null) {
        const run = runs.at(-1);
        const previous = run?.at(-1);
        if (run && previous && paragraphs.indexOf(previous) === paragraphs.indexOf(paragraph) - 1) run.push(paragraph);
        else runs.push([paragraph]);
      }
    }
    const linesBySlot = new Map<number, DocLine[]>();
    for (const line of doc.lines) {
      const list = linesBySlot.get(line.slot) ?? [];
      list.push(line);
      linesBySlot.set(line.slot, list);
    }
    for (const run of runs) {
      const first = run[0]!.lines[0]!;
      const end = run.at(-1)!.lines.at(-1)!;
      const after = doc.lines[end.order + 1];
      const runStop = after && (stop === null || after.order <= stopLine!.order) ? positionOf(after) : stop;
      const runLines = run.flatMap((p) => p.lines);
      const found = segmentsBetween(doc, positionOf(first), runStop, linesBySlot, new Set(runLines.map((line) => line.id)));
      // Uma linha só, colada na seguinte, não abre faixa: o recorte é o da própria linha.
      segments.push(...(found.length > 0 ? found : segmentsOfLines(doc, runLines, linesBySlot)));
    }

    // Sem texto de solução, o que sobra pode ser só figura: o desenho do algoritmo da raiz.
    let pictureOnly = false;
    if (kept.length === 0) {
      const start: Position = { slot: head.lines.at(-1)!.slot, y: head.lines.at(-1)!.y1 + 1 };
      const found = segmentsBetween(doc, start, stop, linesBySlot, new Set(head.lines.map((line) => line.id)));
      segments.push(...found);
      pictureOnly = found.length > 0;
    }
    if (segments.length === 0 && kept.length === 0) continue;

    const pageSize = new Map(doc.pages.map((page) => [page.pageNumber, page]));
    const regions: ProposedRegion[] = segments.flatMap((segment, index) => {
      const page = pageSize.get(segment.pageNumber);
      if (!page) return [];
      return [
        {
          pageNumber: segment.pageNumber,
          box: {
            x: Math.max(0, segment.rect.x0 / page.width),
            y: Math.max(0, segment.rect.y0 / page.height),
            width: Math.min(1, (segment.rect.x1 - segment.rect.x0) / page.width),
            height: Math.min(1, (segment.rect.y1 - segment.rect.y0) / page.height),
          },
          role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const),
        },
      ];
    });

    const hasPicture = segments.some((segment) =>
      doc.graphics.some(
        (graphic) =>
          graphic.pageNumber === segment.pageNumber &&
          isPicture(graphic) &&
          graphic.y0 >= segment.rect.y0 - 2 &&
          graphic.y1 <= segment.rect.y1 + 2 &&
          (graphic.x0 + graphic.x1) / 2 >= segment.rect.x0 &&
          (graphic.x0 + graphic.x1) / 2 <= segment.rect.x1,
      ),
    );
    const stacked = kept.some((entry) => entry.paragraph.stacked);
    const failed = kept.some((entry) => entry.paragraph.failed);
    const needsMath = hasPicture || pictureOnly || stacked || failed;

    // A letra cujo enunciado saiu fica como rótulo, na frente da solução que vem depois.
    const plainParts: string[] = [];
    const latexParts: string[] = [];
    let pendingLetter: string | null = null;
    for (const entry of kept) {
      if (entry.letter !== null) {
        pendingLetter = entry.letter;
        continue;
      }
      const plain = entry.paragraph === head ? entry.paragraph.plain.replace(LABEL, "") : entry.paragraph.plain;
      const body = entry.paragraph === head ? entry.paragraph.latex.replace(LABEL, "") : entry.paragraph.latex;
      const latex = entry.paragraph.onlyMath ? `\\[ ${body} \\]` : body;
      plainParts.push(pendingLetter ? `${pendingLetter} ${plain}` : plain);
      latexParts.push(pendingLetter ? `${pendingLetter} ${latex}` : latex);
      pendingLetter = null;
    }
    // Sem nada que abra a solução e com um parágrafo só, o enunciado é a própria solução
    // ("-3. 2 unidades de primer orden en el sistema binario: 2 = 10₂").
    const text = plainParts.join("\n");
    const baseKey = `RESOLUTION:${raw.exercise}:${raw.number}`;
    let key = baseKey;
    for (let n = 2; usedKeys.has(key); n++) key = `${baseKey}#${n}`;
    usedKeys.add(key);

    items.push({
      key,
      parentKey: null,
      kind: "RESOLUTION",
      originalLabel: `-${raw.number}.`,
      number: String(raw.number),
      title: null,
      pageNumber: raw.lines[0]!.pageNumber,
      printedPage: null,
      regions,
      text: pictureOnly ? "" : text,
      latex: needsMath ? null : latexParts.join("\n\n"),
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: raw.strict ? 0.92 : 0.8, typography: 0.9, continuity: raw.continuity },
      evidence: [
        `Ejercicio ${raw.exercise}, item ${raw.number}`,
        hasMark ? 'solução a partir do "R."' : inline ? "enunciado e solução na mesma linha" : "sem \"R.\": tudo depois do enunciado",
        ...(needsMath ? [hasPicture || pictureOnly ? "a solução é (ou tem) figura" : "a equação precisa da visão"] : []),
      ],
      metadata: { resolutionGroup: String(raw.exercise), exercise: raw.exercise },
      lines: raw.lines,
    });
  }
  return items;
}

export const bookBaldorSolucionarioV1: CaptureProfile = {
  id: "book-baldor-solucionario-v1",
  version: 1,
  label: "Solucionario de Aritmética de Baldor",
  documentKind: "BOOK",
  description:
    "O Solucionario de Aritmética de Baldor (Apala Tito, 2018): o livro de resoluções dos 363 exercícios da Aritmética. Cada resolução leva o número do exercício e o do item; a aprovação escreve a solução na questão k do exercício N do livro resolvido.",
  kinds: ["RESOLUTION"],
  singleColumn: false,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let exercicios = 0;
    let itens = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (/SOLUCIONARIO DE ARITMETICA/i.test(stripAccents(line.text))) titulos++;
        if (exerciseOf(line) !== null) exercicios++;
        if (ITEM_STRICT.test(line.text.trim())) itens++;
      }
    }
    const sinais = Math.min(titulos, paginas) * 2 + Math.min(exercicios, paginas) + Math.min(itens, paginas * 4) / 4;
    return {
      score: Math.min(1, sinais / (paginas * 3)),
      evidence: `${titulos} páginas com o cabeçalho do Solucionario, ${exercicios} títulos "EJERCICIO N" e ${itens} itens "-k." em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o Solucionario de Aritmética de Baldor: uma lista de resoluções, cada uma com o número do exercício e do item.",
    ),
};
