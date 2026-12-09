import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import type { Graphic, PageModel, TextSpan } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { centerX, centerY, figureDraft, placeFigures, type FigureSpot } from "./digital-figures";
import { bandsOf, extentOf, isBold, joinText, plainOf, type Band, type Rect, type Rendered } from "./algebra-layout";
import {
  BODY_BOTTOM,
  COLUMN_STEP,
  decodeLarsonText,
  hasUnreadable,
  isMathFont,
  isProse,
  linesOf,
  readLarsonPage,
  renderLarsonBand,
  type LarsonPage,
  type LarsonTable,
  type SetKind,
} from "./larson-layout";
import { isMarginNote, marginClusters, marginContentDraft, marginLatex } from "./digital-margin";
import { insertAt, tableContentDraft, type Tabular } from "./digital-tables";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-calculo-v1` — o *Cálculo* de Larson e Edwards (10ª ed., Cengage, em espanhol; Tomo I e Tomo II),
 * lido do **PDF digital** (Acrobat Distiller, sem imagem de página, ~1.800 caracteres por página).
 *
 * O livro, como o PDF o entrega:
 *
 *     Capítulo 1  Límites y sus propiedades    abertura: o número em 70 pt (ou "P"), o título em 28 pt
 *     1.1  Una mirada previa al cálculo        seção: "1.1" em 21 pt e o título em 17 pt (Univers negrito)
 *     ¿Qué es el cálculo?                      subseção: GillSans negrito de 13 pt
 *     EJEMPLO 1  Estimar …                     exemplo resolvido: aba "EJEMPLO N" e título em Univers 10/11 pt
 *     1.1 Ejercicios                           faixa do conjunto de exercícios, no fim da seção
 *     Ejercicios de repaso / Solución de problemas   fim do capítulo (cabeçalho corrente da página ímpar)
 *
 * **Convenção numérica do livro: ponto decimal e vírgula de milhar** (2.5; 10,000). O perfil não troca nada, e
 * a Conferência do Math Derive precisa disso: "9.99" é nove vírgula noventa e nove, e "10,000" é dez mil.
 *
 * Decisões, as mesmas da *Álgebra* de Baldor: cada capítulo é um `CHAPTER`; cada seção "N.M" uma `SECTION`; a
 * teoria é o corpo (`CONTENT`), um parágrafo por item, e cada "EJEMPLO" um `EXAMPLE`; cada conjunto de exercícios
 * um `EXERCISE_GROUP` e cada exercício numerado uma `QUESTION`, com as partes "(a) … (b) …" no enunciado — o
 * divisor da aprovação as faz subquestões. A instrução comum ("En los ejercicios 1 a 5, decida si…") vai em
 * `metadata.instruction`.
 *
 * **A chave da questão** (o que o livro de resoluções e as respostas usam para achá-la): o rótulo do grupo
 * — "capítulo.seção" ("1.1"; "1.R" para os "Ejercicios de repaso" do capítulo 1; "1.S" para a "Solución de
 * problemas") — mais o número do exercício, e a letra da subquestão: `1.1-7`, `1.1-7 a)`. É a mesma chave de
 * `QUESTION:<grupo>:<número>` na proposta e de `answerGroup` + número nas respostas (`book-larson-calculo-
 * respuestas-v1`).
 *
 * **O texto é exato; a conta pode ter buraco.** A prosa vem da camada. A conta é refeita pelas posições dos glifos
 * (`composeMath`), mas as fontes de matemática deste PDF perdem símbolos ("=", "−" e parênteses somem do texto):
 * onde há buraco (`holeIn`), o item vai à visão, com o recorte do próprio item.
 *
 * **As figuras** (gráficos, diagramas e tabelas desenhadas) saem como `FIGURE` (ADR 0005): a do exercício liga-se à
 * questão em cuja faixa está; a da teoria, ao título que a contém — ou ao exemplo, quando está no bloco dele —, na
 * posição em que o livro a imprime. Os rótulos de eixo vão no recorte, e não no texto do item.
 *
 * Fora do escopo, declarado: as respostas dos ímpares do fim do volume (varredura própria, ADR 0017), o apêndice e o índice. Zonas `skip`.
 */

const FRONT_LABEL = "Capa e introdução";
const APPENDIX_LABEL = "Apéndices";
const ANSWERS_LABEL = "Respuestas a los problemas con numeración impar";
const INDEX_LABEL = "Índice";

const ANSWERS_HEAD = /^Respuestas a los (?:problemas con numeraci[oó]n impar|ejercicios impares seleccionados)/i;

function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const reads = pages.map((page) => ({ page, read: readLarsonPage(page) }));
  const body = reads.find(({ read }) => read.chapterOpening !== null);
  if (body && body.page.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (body) zones.push({ label: "Texto", from: body.page.pageNumber });
  const after = (test: (page: PageModel, read: LarsonPage) => boolean): number | undefined =>
    reads.find(({ page, read }) => (body ? page.pageNumber > body.page.pageNumber : true) && test(page, read))?.page.pageNumber;
  const spansOf = (page: PageModel) => page.lines.flatMap((line) => line.spans);
  const appendix = after((page, read) => /^Ap[eé]ndice/i.test(read.running) || spansOf(page).some((s) => s.baseline < 150 && /^Ap[eé]ndices$/i.test(s.text.trim())));
  const answers = after((page, read) => ANSWERS_HEAD.test(read.running) || spansOf(page).some((s) => s.size >= 15 && ANSWERS_HEAD.test(s.text.trim())));
  const index = after((page, read) => /^[ÍI]ndice$/i.test(read.running) || spansOf(page).some((s) => s.size >= 20 && /^[ÍI]ndice$/i.test(s.text.trim())));
  if (appendix !== undefined) zones.push({ label: APPENDIX_LABEL, from: appendix, skip: true });
  if (answers !== undefined) zones.push({ label: ANSWERS_LABEL, from: answers, skip: true });
  if (index !== undefined) zones.push({ label: INDEX_LABEL, from: index, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------------------------

const PAD_X = 3;
const PAD_Y = 2;

interface Piece {
  readonly pageNumber: number;
  rect: Rect;
  readonly tag: number;
}
type Pieces = Piece[];

function regionsFrom(pieces: Pieces, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return pieces.flatMap(({ pageNumber, rect }, index) => {
    const page = pages.get(pageNumber);
    if (!page) return [];
    const padded = { x0: rect.x0 - PAD_X, x1: rect.x1 + PAD_X, y0: rect.y0 - PAD_Y, y1: rect.y1 + PAD_Y };
    return [{ pageNumber, box: toNormalizedBox(padded, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
  });
}

function unionRect(target: Pieces, pageNumber: number, rect: Rect, tag: number): void {
  const found = target.find((p) => p.pageNumber === pageNumber && p.tag === tag);
  if (found) {
    found.rect = { x0: Math.min(found.rect.x0, rect.x0), y0: Math.min(found.rect.y0, rect.y0), x1: Math.max(found.rect.x1, rect.x1), y1: Math.max(found.rect.y1, rect.y1) };
  } else {
    target.push({ pageNumber, rect: { x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 }, tag });
  }
}

const sentenceCase = (text: string): string => {
  const lower = text.toLocaleLowerCase("es");
  return lower.charAt(0).toLocaleUpperCase("es") + lower.slice(1);
};

const boldRatio = (spans: readonly TextSpan[]): number => {
  const total = spans.reduce((n, s) => n + s.text.trim().length, 0) || 1;
  return spans.filter((s) => isBold(s) || /Univers/i.test(s.fontName)).reduce((n, s) => n + s.text.trim().length, 0) / total;
};

/** A largura do corpo do texto, para a proporção em que a figura entra no LaTeX. */
const BODY_WIDTH = 520;

const LEAD_MARKER = /^(\d{1,3})\.(?:\s|$)/;
const SUB_MARKER = /^\(?[a-z]\)\s/;
const BOILERPLATE = /^(?:Consulte (?:CalcChat|LarsonCalculus)|con numeraci[oó]n impar|El s[ií]mbolo\b|indica los ejercicios donde|La resoluci[oó]n de los dem[aá]s ejercicios)/i;
const BOX_TITLES = /^(?:¿C[OÓ]MO LO VE\?|DESARROLLO DE CONCEPTOS|PARA INFORMACI[OÓ]N ADICIONAL|PROYECTO DE TRABAJO)/;
/** O número que a lupa da caixa "¿CÓMO LO VE?" imprime antes do título ("79.79. ¿CÓMO LO VE?"): não é marcador. */
const BOX_LEAD_NUMBER = /^(?:\d{1,3}\.?\s*)+/;
const boxText = (line: { readonly text: string }): string => line.text.trim().replace(BOX_LEAD_NUMBER, "");

/**
 * A instrução do grupo vale para o item? "En los ejercicios 63 a 68, …" não vale para o 69: o 69 tem título
 * e instrução próprios. Sem número na instrução, vale (ela é do grupo todo).
 */
export function instructionCovers(instruction: string, number: number): boolean {
  const segment = /ejercicios?\s+([^,.;:]*)/i.exec(instruction)?.[1];
  if (segment === undefined) return true;
  const spans = [...segment.matchAll(/(\d{1,3})\s*(?:a|al|[-–—]|y)\s*(\d{1,3})/gi)];
  const singles = [...segment.matchAll(/\d{1,3}/g)].map((m) => Number(m[0]));
  if (singles.length === 0) return true;
  if (spans.some((m) => Number(m[1]) <= number && number <= Number(m[2]))) return true;
  return singles.includes(number);
}

// ---------------------------------------------------------------------------------------------
// O percurso
// ---------------------------------------------------------------------------------------------

interface ItemAcc {
  readonly number: number;
  readonly col: number;
  readonly marker: TextSpan | null;
  readonly baseline: number;
  readonly x0: number;
  readonly pageNumber: number;
  /** O número não é texto da página (a caixa "¿CÓMO LO VE?" o põe numa imagem): foi inferido da sequência. */
  readonly inferred: boolean;
  readonly spans: TextSpan[];
  /** Os trechos de cada página, para a conta não misturar as páginas. */
  readonly byPage: Map<number, TextSpan[]>;
  readonly pieces: Pieces;
  instruction: string;
  continued: boolean;
  /** Os gráficos do item, na faixa dele (ao lado do número ou abaixo do enunciado). */
  readonly plots: { readonly pageNumber: number; readonly spot: FigureSpot }[];
  /** As tabelas do item, em `tabular`: entram no enunciado onde a página as imprime. */
  readonly tables: { readonly pageNumber: number; readonly table: LarsonTable }[];
  /** A coluna de que o item vai ate o fim (para pegar as figuras do espaço dele). */
  slot: { readonly x0: number; readonly x1: number; readonly y0: number; y1: number } | null;
}

interface SetAcc {
  readonly key: string;
  readonly kind: SetKind;
  readonly label: string;
  readonly parentKey: string | null;
  readonly firstPage: number;
  readonly pieces: Pieces;
  readonly items: ItemAcc[];
  instruction: string;
  review: string[];
}

interface TheoryParagraph {
  readonly kind: "text" | "example";
  readonly bands: Band[];
  readonly parentKey: string | null;
  readonly note: string[];
  readonly pageOf: Map<Band, number>;
  title?: string;
  number?: string;
}

function buildItems(source: readonly PageModel[]): DraftItem[] {
  const zones = zonesOf(source);
  const pages = source.filter((page) => !zoneOfPage(zones, page.pageNumber)?.skip);
  const geometry = new Map<number, { width: number; height: number }>(source.map((p) => [p.pageNumber, { width: p.width, height: p.height }]));

  const drafts: DraftItem[] = [];
  const usedKeys = new Set<string>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; usedKeys.has(key); n++) key = `${base}#${n}`;
    usedKeys.add(key);
    return key;
  };
  const base = (extra: Partial<DraftItem> & Pick<DraftItem, "key" | "kind" | "pageNumber" | "regions" | "text">): DraftItem => ({
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    printedPage: null,
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: {},
    evidence: [],
    metadata: {},
    lines: [],
    ...extra,
  });

  let chapter = null as { key: string; label: string; title: string } | null;
  let section = null as { key: string; label: string } | null;
  let sub = null as { key: string } | null;
  let mode = "theory" as "theory" | SetKind;
  let set = null as SetAcc | null;
  let paragraph = null as TheoryParagraph | null;
  let contentCount = 0;
  let printedOf = null as string | null;
  /** A última instrução do conjunto, que vale até a página seguinte (itens do começo da coluna seguinte). */
  let carryInstruction = "";
  const bandPage = new Map<Band, number>();
  const barsOfPage = new Map<number, readonly Graphic[]>();
  const currentParent = (): string | null => sub?.key ?? section?.key ?? chapter?.key ?? null;
  /** Os gráficos que a página já deu a um item: a teoria não os repete. */
  const claimedPlots = new Map<number, Set<FigureSpot | LarsonTable>>();
  /** A tabela que entra no enunciado como uma faixa: o `tabular` já lido. */
  const tableOfBand = new Map<Band, Tabular>();
  /** Onde começa a segunda coluna de cada página. */
  const splitOfPage = new Map<number, number>();
  const theoryFigures: { draft: DraftItem; rect: Rect; page: { width: number; height: number } }[] = [];
  const figureOf = (pageNumber: number, spot: FigureSpot, parentKey: string | null, evidence: string): DraftItem =>
    figureDraft({
      key: uniqueKey(`FIGURE:p${pageNumber}:${Math.round(spot.rect.y0)}:${Math.round(spot.rect.x0)}`),
      parentKey,
      pageNumber,
      page: geometry.get(pageNumber) ?? { width: 595, height: 765 },
      spot,
      bodyWidth: BODY_WIDTH,
      caption: null,
      evidence,
    });

  /** A leitura da faixa; a faixa de uma tabela já vem lida (`tabular`). */
  const viewOf = (band: Band, bars: readonly Graphic[]): Rendered => {
    const tabular = tableOfBand.get(band);
    return tabular ? { plain: tabular.plain, latex: tabular.latex, onlyMath: false, failed: false, result: false } : renderLarsonBand(band, bars);
  };

  // ---- Texto: parágrafos e exemplos ----
  function renderBandsText(bands: readonly Band[], withNewlines: boolean): { plain: string; latex: string; failed: boolean; reasons: string[] } {
    const views: { band: Band; view: Rendered }[] = bands.map((band) => ({ band, view: viewOf(band, barsOfPage.get(bandPage.get(band) ?? 0) ?? []) }));
    const failed = views.some(({ view }) => view.failed || hasUnreadable(view.plain));
    const joinLines = (parts: string[], starts: boolean[]): string => {
      let out = "";
      parts.forEach((part, i) => {
        if (i === 0) out = part;
        else if (withNewlines && starts[i]) out += `\n${part}`;
        else out = joinText([out, part]);
      });
      return out;
    };
    const starts = views.map(({ view }) => SUB_MARKER.test(view.plain));
    return {
      plain: joinLines(views.map(({ view }) => view.plain), starts),
      latex: joinLines(views.map(({ view }) => view.latex ?? view.plain), starts),
      failed,
      reasons: views.filter(({ view }) => view.failed).map(({ view }) => view.reason ?? "ilegível"),
    };
  }

  const startParagraph = (kind: TheoryParagraph["kind"], note: string[] = []) => {
    flushParagraph();
    paragraph = { kind, bands: [], parentKey: currentParent(), note, pageOf: new Map() };
  };

  function flushParagraph() {
    const current = paragraph;
    paragraph = null;
    if (!current || current.bands.length === 0) return;
    const isExample = current.kind === "example";
    // Um exemplo é um bloco só (ADR 0004); a teoria, um item por faixa que a geometria explica ou não.
    const runs: { bands: Band[]; failed: boolean }[] = [];
    for (const band of current.bands) {
      const view = renderLarsonBand(band, barsOfPage.get(bandPage.get(band) ?? 0) ?? []);
      const failed = view.failed || hasUnreadable(view.plain);
      const last = runs.at(-1);
      if (!isExample && last && last.failed === failed) last.bands.push(band);
      else if (isExample && last) last.bands.push(band);
      else runs.push({ bands: [band], failed });
    }
    for (const run of runs) {
      const rendered = renderBandsText(run.bands, false);
      const failed = isExample ? rendered.failed : run.failed;
      if (rendered.plain.replace(/\s+/g, "").length < 4 && !failed) continue;
      const pieces: Pieces = [];
      for (const band of run.bands) unionRect(pieces, bandPage.get(band) ?? 0, band, 0);
      const first = run.bands[0]!;
      const pageNumber = bandPage.get(first) ?? 0;
      const common = {
        parentKey: current.parentKey,
        pageNumber,
        printedPage: null,
        regions: regionsFrom(pieces, geometry),
        text: rendered.plain,
        latex: failed ? null : rendered.latex,
        needsMath: failed,
        evidence: [
          isExample ? 'exemplo resolvido, da aba "EJEMPLO N" até o fim do bloco' : "parágrafo de teoria",
          failed ? `prosa lida da camada; a conta tem buraco ou a geometria não se explica (${rendered.reasons.join(", ") || "ilegível"}): a visão lê o recorte` : "texto da camada e conta refeita pela geometria dos glifos",
          ...current.note,
        ],
        // A leitura da visão passa pela trava do livro digital (`digital-capture-guard.ts`) na aprovação.
        metadata: { visionPrompt: "larson-teoria", digitalGuard: 1 },
        confidenceParts: { pattern: 0.9, layout: failed ? 0.6 : 0.9, continuity: 0.9 },
      };
      if (isExample) {
        drafts.push(
          base({
            ...common,
            key: uniqueKey(`EXAMPLE:${pageNumber}:${current.number ?? ++contentCount}`),
            kind: "EXAMPLE",
            originalLabel: current.number === undefined ? null : `Ejemplo ${current.number}`,
            number: current.number ?? null,
            title: current.title ?? null,
          }),
        );
      } else {
        drafts.push(base({ ...common, key: uniqueKey(`CONTENT:${pageNumber}:${++contentCount}`), kind: "CONTENT" }));
      }
    }
  }

  // ---- Títulos ----
  const rectPieces = (page: number, rect: Rect): Pieces => {
    const pieces: Pieces = [];
    unionRect(pieces, page, rect, 0);
    return pieces;
  };

  const openChapter = (page: number, label: string, title: string, rect: Rect) => {
    flushParagraph();
    closeSet();
    const key = uniqueKey(`CHAPTER:${page}:${label}`);
    chapter = { key, label, title };
    section = null;
    sub = null;
    mode = "theory";
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: `Capítulo ${label}`,
        number: label,
        title,
        pageNumber: page,
        regions: regionsFrom(rectPieces(page, rect), geometry),
        text: `Capítulo ${label} ${title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: 0.95 },
        evidence: ["abertura de capítulo: número em 70 pt e título em 28 pt"],
      }),
    );
  };

  const openSection = (page: number, label: string, title: string, rect: Rect) => {
    flushParagraph();
    closeSet();
    const key = uniqueKey(`SECTION:${page}:${label}`);
    section = { key, label };
    sub = null;
    mode = "theory";
    drafts.push(
      base({
        key,
        parentKey: chapter?.key ?? null,
        kind: "SECTION",
        originalLabel: label,
        number: label,
        title,
        pageNumber: page,
        regions: regionsFrom(rectPieces(page, rect), geometry),
        text: title,
        confidenceParts: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: ['número "N.M" em 21 pt e título em Univers negrito de 17 pt'],
      }),
    );
  };

  const openSubsection = (page: number, title: string, rect: Rect) => {
    flushParagraph();
    const key = uniqueKey(`SUBSECTION:${page}:${++contentCount}`);
    sub = { key };
    drafts.push(
      base({
        key,
        parentKey: section?.key ?? chapter?.key ?? null,
        kind: "SUBSECTION",
        title,
        pageNumber: page,
        regions: regionsFrom(rectPieces(page, rect), geometry),
        text: title,
        confidenceParts: { pattern: 0.85, typography: 0.9, layout: 0.9 },
        evidence: ["subtítulo em GillSans negrito de 13 pt"],
      }),
    );
  };

  // ---- Exercícios ----
  function startSet(kind: SetKind, label: string, page: number) {
    flushParagraph();
    closeSet();
    mode = kind;
    carryInstruction = "";
    set = {
      key: uniqueKey(`GROUP:${label}`),
      kind,
      label,
      parentKey: section?.key ?? chapter?.key ?? null,
      firstPage: page,
      pieces: [],
      items: [],
      instruction: "",
      review: [],
    };
    // Os conjuntos do fim do capítulo são filhos do capítulo, e não da última seção.
    if (kind !== "exercises") (set as SetAcc & { parentKey: string | null }).parentKey = chapter?.key ?? null;
  }

  function closeSet() {
    const closing = set;
    set = null;
    if (!closing || closing.items.length === 0) return;
    const title =
      closing.kind === "exercises" ? `Ejercicios ${closing.label}` : closing.kind === "review" ? `Ejercicios de repaso del capítulo ${chapter?.label ?? ""}`.trim() : `Solución de problemas del capítulo ${chapter?.label ?? ""}`.trim();
    const numbers = closing.items.map((item) => item.number).sort((a, b) => a - b);
    const gaps = numbers.some((n, i) => i > 0 && n !== numbers[i - 1]! + 1) || numbers[0] !== 1;
    drafts.push(
      base({
        key: closing.key,
        parentKey: closing.parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: closing.label,
        number: closing.label,
        title,
        pageNumber: closing.firstPage,
        regions: regionsFrom(closing.pieces, geometry),
        text: title,
        confidenceParts: { pattern: 0.95, continuity: gaps ? 0.6 : 0.95 },
        evidence: [
          closing.kind === "exercises" ? `faixa "${closing.label} Ejercicios"` : closing.kind === "review" ? "cabeçalho corrente \"Ejercicios de repaso\"" : "cabeçalho corrente \"Solución de problemas\"",
          gaps ? `itens ${numbers[0]}…${numbers.at(-1)} com salto na numeração: confira` : `${numbers.length} itens, de ${numbers[0]} a ${numbers.at(-1)}`,
          ...closing.review,
        ],
        metadata: { exerciseSet: closing.kind },
      }),
    );
    for (const item of [...closing.items].sort((a, b) => a.number - b.number)) {
      const question = questionOf(closing, item);
      drafts.push(question);
      for (const { pageNumber, spot } of item.plots) drafts.push(figureOf(pageNumber, spot, question.key, "gráfico do exercício: na faixa do item, ao lado do número ou abaixo do enunciado"));
    }
  }

  function questionOf(owner: SetAcc, item: ItemAcc): DraftItem {
    const bands: Band[] = [];
    for (const pageNumber of [...item.byPage.keys()].sort((a, b) => a - b)) {
      const bars = barsOfPage.get(pageNumber) ?? [];
      const split = splitOfPage.get(pageNumber) ?? Number.POSITIVE_INFINITY;
      const columnOf = (band: Band): number => (band.x0 >= split ? 1 : 0);
      const ofPage = bandsOf(item.byPage.get(pageNumber)!, bars).sort((a, b) => columnOf(a) - columnOf(b) || a.y0 - b.y0 || a.x0 - b.x0);
      for (const band of ofPage) bandPage.set(band, pageNumber);
      // A tabela entra no enunciado onde a página a imprime, e o texto dela já saiu da leitura da página.
      for (const { table } of item.tables.filter((t) => t.pageNumber === pageNumber).sort((a, b) => a.table.table.rect.y0 - b.table.table.rect.y0)) {
        const rect = table.table.rect;
        const at = insertAt(ofPage.map((band) => ({ rect: band, column: columnOf(band) })), rect, rect.x0 >= split ? 1 : 0);
        const band: Band = { spans: [], x0: rect.x0, x1: rect.x1, y0: rect.y0, y1: rect.y1, baseline: rect.y1, size: 8.3 };
        bandPage.set(band, pageNumber);
        tableOfBand.set(band, table.tabular);
        ofPage.splice(at, 0, band);
      }
      bands.push(...ofPage);
    }
    // Sem o número do item: ele é o rótulo.
    const cleaned = bands.map((band) => {
      const spans = band.spans.filter((s) => s !== item.marker && !(item.marker === null && /^\d{1,3}\.$/.test(s.text.trim()) && s.x0 <= item.x0 + 30));
      return spans.length === band.spans.length ? band : { ...band, spans };
    });
    for (const [i, band] of cleaned.entries()) bandPage.set(band, bandPage.get(bands[i]!) ?? item.pageNumber);
    const live = cleaned.filter((band) => tableOfBand.has(band) || band.spans.some((s) => s.text.trim() !== ""));
    const views = live.map((band) => viewOf(band, barsOfPage.get(bandPage.get(band) ?? item.pageNumber) ?? []));
    const empty = views.every((v) => v.plain.trim() === "");
    const failed = empty || views.some((v) => v.failed || hasUnreadable(v.plain));
    const rendered = renderBandsText(live, true);
    const label = `${item.number}.`;
    const reasons = views.map((v) => v.reason).filter((r): r is string => !!r);
    return base({
      key: uniqueKey(`QUESTION:${owner.label}:${item.number}`),
      parentKey: owner.key,
      kind: "QUESTION",
      originalLabel: label,
      number: String(item.number),
      pageNumber: item.pageNumber,
      regions: regionsFrom(item.pieces, geometry),
      text: `${label} ${rendered.plain}`.trim(),
      latex: failed ? null : `${label} ${rendered.latex}`.trim(),
      needsMath: failed,
      confidenceParts: { pattern: item.inferred ? 0.75 : 0.92, layout: failed ? 0.6 : 0.92, continuity: 0.95 },
      evidence: [
        item.continued ? "item que atravessa a coluna ou a página" : "item numerado em negrito, em duas colunas",
        ...(item.inferred ? ["número inferido: a caixa \"¿CÓMO LO VE?\" o imprime numa imagem"] : []),
        failed ? `visão: a conta tem buraco ou a geometria não se explica (${reasons.join(", ") || (empty ? "só desenho" : "ilegível")}): a visão lê o recorte` : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        exercise: owner.label,
        ...(item.instruction === "" ? {} : { instruction: item.instruction }),
        visionPrompt: "larson-item",
        digitalGuard: 1,
        // O livro imprime a resposta dos ímpares no fim do volume, e não no item: um "R." na visão é invenção.
        answerless: 1,
        ...(failed ? { captureNeedsVision: 1 } : {}),
      },
    });
  }

  /** Lê o conjunto de exercícios de uma página (ou da parte dela abaixo da faixa). */
  function readExercises(read: LarsonPage, page: PageModel, fromY: number) {
    const current = set;
    if (!current) return;
    const claimed = claimedPlots.get(read.pageNumber) ?? new Set<FigureSpot | LarsonTable>();
    claimedPlots.set(read.pageNumber, claimed);
    const split = read.leftX + COLUMN_STEP - 12;
    splitOfPage.set(read.pageNumber, split);
    const colOf = (x: number): number => (x < split ? 0 : 1);
    const leftOf = (col: number): number => read.leftX + col * COLUMN_STEP;
    const region = read.body.filter((s) => s.y0 >= fromY - 2 && !BOILERPLATE.test(s.text.trim()));
    // As linhas do rodapé ("El símbolo … indica un ejercicio …") e a faixa de crédito não são exercício.
    // As linhas são lidas por coluna: a de uma coluna não cola a da outra na mesma altura ("En losFunciones inversas…").
    const pageLines = [0, 1]
      .flatMap((col) => linesOf(read.body.filter((s) => colOf(s.x0) === col)))
      .filter((line) => line.y0 >= fromY - 2);
    const dropped = new Set<TextSpan>();
    for (let i = 0; i < pageLines.length; i++) {
      const line = pageLines[i]!;
      if (BOILERPLATE.test(line.text.trim())) {
        dropped.add(line.spans[0]!);
        for (const s of line.spans) dropped.add(s);
        // O parágrafo do rodapé continua nas linhas seguintes da mesma coluna, coladas.
        if (/^El s[ií]mbolo/i.test(line.text.trim())) {
          let prev = line;
          for (let j = i + 1; j < pageLines.length; j++) {
            const next = pageLines[j]!;
            if (colOf(next.x0) !== colOf(line.x0) || next.y0 - prev.y1 > 6 || next.y0 < prev.y0) break;
            for (const s of next.spans) dropped.add(s);
            prev = next;
          }
        }
      }
      if (BOX_TITLES.test(boxText(line))) {
        for (const s of line.spans) {
          const t = s.text.trim();
          if (/BoldCn|Univers/i.test(s.fontName) && /^[¿A-ZÓÉÍÚ ?]+$/.test(t)) dropped.add(s);
          else if (/^\d{1,3}\.?$/.test(t) || /^\(continuaci[oó]n\)$/i.test(t)) dropped.add(s);
        }
      }
    }
    const inFigure = (s: TextSpan): boolean => s.size <= 8.6 && read.figures.some((f) => (s.x0 + s.x1) / 2 >= f.x0 && (s.x0 + s.x1) / 2 <= f.x1 && s.y0 >= f.y0 - 1 && s.y1 <= f.y1 + 1);
    const spans = region.filter((s) => !dropped.has(s) && !inFigure(s));

    // Os marcadores: o "N." em negrito que abre a linha.
    interface Marker {
      readonly span: TextSpan | null;
      readonly number: number;
      readonly col: number;
      readonly baseline: number;
      readonly x0: number;
      readonly reach: number;
      readonly inferred: boolean;
    }
    const markers: Marker[] = [];
    const rowsOfSpans = [...spans].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    for (const s of rowsOfSpans) {
      const text = s.text.trim();
      const m = /^(\d{1,3})\.$/.exec(text) ?? /^(\d{1,3})\.\s/.exec(text);
      if (!m || !isBold(s) || s.size < 8.4 || s.size > 10.2) continue;
      const col = colOf(s.x0);
      if (s.x0 < leftOf(col) - 8) continue;
      markers.push({ span: s, number: Number(m[1]), col, baseline: s.baseline, x0: s.x0, reach: 0, inferred: false });
    }
    // A caixa "¿CÓMO LO VE?" (e as de "Desarrollo de conceptos") põe o número numa imagem: ele é o que falta na sequência.
    for (const line of pageLines) {
      if (!/^¿C[OÓ]MO LO VE\?/.test(boxText(line))) continue;
      const head = line.spans[0]!;
      markers.push({ span: null, number: -1, col: colOf(head.x0), baseline: head.baseline, x0: head.x0 - 22, reach: 0, inferred: true });
    }
    // A ordem de leitura: coluna da esquerda, de cima para baixo, e depois a da direita.
    markers.sort((a, b) => a.col - b.col || a.baseline - b.baseline || a.x0 - b.x0);
    // Na grade (7. 8. na mesma linha) a linha de base varia décimos de ponto: a ordem é a do x.
    const rowsOfMarkers: Marker[][] = [];
    for (const marker of markers) {
      const row = rowsOfMarkers.at(-1);
      if (row && row[0]!.col === marker.col && Math.abs(row[0]!.baseline - marker.baseline) <= 3) row.push(marker);
      else rowsOfMarkers.push([marker]);
    }
    markers.splice(0, markers.length, ...rowsOfMarkers.flatMap((row) => row.sort((a, b) => a.x0 - b.x0)));
    // A numeração tem de avançar: "2." de uma linha de texto depois do "135." não é item.
    const kept: Marker[] = [];
    let last = current.items.at(-1)?.number ?? 0;
    for (const marker of markers) {
      if (marker.inferred) {
        kept.push({ ...marker, number: last + 1 });
        last += 1;
        continue;
      }
      const n = marker.number;
      const expected = last + 1;
      if (n === expected || (n > expected && n <= expected + 3) || (last === 0 && n <= 3)) {
        kept.push(marker);
        last = n;
      }
    }
    const withReach: Marker[] = kept.map((marker) => {
      const right = kept
        .filter((m) => m !== marker && m.col === marker.col && m.x0 > marker.x0 + 40 && Math.abs(m.baseline - marker.baseline) <= 3)
        .sort((a, b) => a.x0 - b.x0)[0];
      return { ...marker, reach: right ? right.x0 - 6 : marker.col === 0 ? read.leftX + COLUMN_STEP - 8 : read.width };
    });

    const instructions: { col: number; y: number; text: string }[] = [];
    const accs = new Map<Marker, ItemAcc>();
    for (const marker of withReach) {
      const acc: ItemAcc = {
        number: marker.number,
        col: marker.col,
        marker: marker.span,
        baseline: marker.baseline,
        x0: marker.x0,
        pageNumber: read.pageNumber,
        inferred: marker.inferred,
        spans: [],
        byPage: new Map(),
        pieces: [],
        instruction: "",
        continued: false,
        plots: [],
        tables: [],
        slot: null,
      };
      accs.set(marker, acc);
      current.items.push(acc);
    }
    const attach = (acc: ItemAcc, s: TextSpan) => {
      acc.spans.push(s);
      acc.byPage.set(read.pageNumber, [...(acc.byPage.get(read.pageNumber) ?? []), s]);
      unionRect(acc.pieces, read.pageNumber, s, colOf(s.x0) + 1);
    };

    // A instrução do grupo: linhas todas em negrito que não abrem item.
    const instructionLines = pageLines.filter((line) => {
      const live = line.spans.filter((s) => !dropped.has(s) && s.text.trim() !== "");
      if (live.length === 0) return false;
      if (live.some((s) => kept.some((m) => m.span === s))) return false;
      if (BOX_TITLES.test(boxText(line))) return false;
      return boldRatio(live) >= 0.9 && live.some((s) => /TimesLTStd-Bold|UniversLTStd-Bold|Univers-Bold/i.test(s.fontName)) && !inFigure(live[0]!) && live[0]!.size >= 8.4;
    });
    // Na Álgebra Lineal a instrução abre com o título em Univers negrito de 9,5 pt e segue em prosa comum, na mesma coluna
    // ("Representación paramétrica  En los ejercicios 7 a 10, encuentre …"): o título e as linhas coladas até o próximo
    // número são a instrução, e não o texto do exercício de cima.
    const markerSpans = new Set(kept.map((m) => m.span));
    const runIn: { col: number; y: number; text: string; spans: TextSpan[] }[] = [];
    for (let i = 0; i < pageLines.length; i++) {
      const head = pageLines[i]!;
      const first = head.spans.find((s) => !dropped.has(s) && s.text.trim() !== "");
      if (!first || !/UniversLTStd-Bold|Univers-Bold/i.test(first.fontName) || first.size < 9 || first.size > 10.5 || markerSpans.has(first) || inFigure(first)) continue;
      const col = colOf(head.x0);
      // O título que ocupa duas linhas ("Espacio renglón / y rango"): a linha de cima, também em Univers negrito, entra.
      let top = head;
      for (let j = i - 1; j >= 0; j--) {
        const before = pageLines[j]!;
        const lead = before.spans.find((s) => !dropped.has(s) && s.text.trim() !== "");
        if (colOf(before.x0) !== col || !lead || !/UniversLTStd-Bold|Univers-Bold/i.test(lead.fontName) || lead.size < 9 || lead.size > 10.5 || markerSpans.has(lead)) continue;
        if (top.y0 - before.y1 > 5 || before.y1 > top.y0 + 1) continue;
        top = before;
        break;
      }
      let last = head;
      for (let j = i + 1; j < pageLines.length; j++) {
        const next = pageLines[j]!;
        if (colOf(next.x0) !== col || next.y0 < last.y0 - 1) break;
        // A continuação na mesma altura do título ("En los ejercicios 7 a 10,") também é da instrução.
        if (next.y0 <= head.y1 && next.y1 >= head.y0 && !next.spans.some((s) => markerSpans.has(s))) {
          last = last.y1 >= next.y1 ? last : next;
          continue;
        }
        if (next.y0 - last.y1 > 5) break;
        if (next.spans.some((s) => markerSpans.has(s)) || !next.spans.some((s) => isProse(s)) || boldRatio(next.spans) > 0.5) break;
        last = next;
      }
      const members = spans
        .filter((s) => colOf(s.x0) === col && s.y0 >= top.y0 - 2 && s.y1 <= last.y1 + 2 && s.x0 >= head.x0 - 2 && !markerSpans.has(s))
        .sort((a, b) => (Math.abs(a.baseline - b.baseline) < 2.5 ? a.x0 - b.x0 : a.baseline - b.baseline));
      const text = joinText(members.map((s) => s.text.trim()).filter((t) => t !== ""));
      if (!/[Ee]n los [Ee]jercicios\b|[Ee]n el [Ee]jercicio\b/.test(text)) continue;
      runIn.push({ col, y: top.y0, text, spans: members });
    }
    if (runIn.length > 0) {
      const runInSpans = new Set(runIn.flatMap((entry) => entry.spans));
      for (let k = instructionLines.length - 1; k >= 0; k--) {
        if (instructionLines[k]!.spans.some((s) => runInSpans.has(s))) instructionLines.splice(k, 1);
      }
    }
    const instructionSpans = new Set<TextSpan>();
    for (const line of instructionLines) for (const s of line.spans) instructionSpans.add(s);
    for (const entry of runIn) for (const s of entry.spans) instructionSpans.add(s);
    // Junta as linhas coladas, da mesma coluna, numa instrução só.
    let currentInstruction: { col: number; y: number; parts: string[]; lastY: number } | null = null;
    for (const line of [...instructionLines].sort((a, b) => colOf(a.x0) - colOf(b.x0) || a.y0 - b.y0)) {
      const col = colOf(line.x0);
      if (currentInstruction && currentInstruction.col === col && line.y0 - currentInstruction.lastY < 16) {
        currentInstruction.parts.push(line.text);
        currentInstruction.lastY = line.y0;
      } else {
        if (currentInstruction) instructions.push({ col: currentInstruction.col, y: currentInstruction.y, text: joinText(currentInstruction.parts) });
        currentInstruction = { col, y: line.y0, parts: [line.text], lastY: line.y0 };
      }
    }
    if (currentInstruction) instructions.push({ col: currentInstruction.col, y: currentInstruction.y, text: joinText(currentInstruction.parts) });
    for (const entry of runIn) instructions.push({ col: entry.col, y: entry.y, text: entry.text });

    const lastOfColumn = (col: number): ItemAcc | null => {
      const inCol = withReach.filter((m) => m.col === col);
      return inCol.length > 0 ? accs.get(inCol.at(-1)!)! : null;
    };
    const carry = current.items.filter((acc) => ![...accs.values()].includes(acc)).at(-1) ?? null;
    const place = (s: TextSpan): ItemAcc | null => {
      const col = colOf(s.x0);
      const bar = read.bars.find((b) => b.y0 > s.baseline - 1 && b.y0 - s.baseline <= 14 && s.x0 >= b.x0 - 3 && s.x1 <= b.x1 + 3);
      const at = bar ? bar.y0 : s.baseline;
      const slack = bar ? 6 : 2.8;
      const owner = withReach
        .filter((m) => m.col === col && m.x0 - 8 <= s.x0 && s.x0 <= m.reach && m.baseline - slack <= at)
        .sort((a, b) => b.baseline - a.baseline || b.x0 - a.x0)[0];
      if (owner) return accs.get(owner)!;
      // Antes do primeiro marcador da coluna: continua o item que veio da coluna de antes (ou da página anterior).
      if (col === 0) return carry;
      return lastOfColumn(0) ?? carry;
    };

    const mainSize = Math.max(0, ...spans.map((s) => s.size).filter((size) => size <= 9.6));
    for (const s of spans) {
      if (kept.some((m) => m.span === s)) continue;
      if (instructionSpans.has(s)) continue;
      if (s.size < mainSize * 0.55 && !isMathFont(s)) continue;
      const home = place(s);
      if (home === null) continue;
      if (home.pageNumber !== read.pageNumber || (home.col === 0 && colOf(s.x0) === 1 && home !== lastOfColumn(0))) home.continued = true;
      if (home.pageNumber === read.pageNumber && colOf(s.x0) !== home.col) home.continued = true;
      attach(home, s);
    }
    // O marcador também entra no recorte do item.
    for (const marker of withReach) {
      const acc = accs.get(marker)!;
      if (marker.span) unionRect(acc.pieces, read.pageNumber, marker.span, marker.col + 1);
    }
    // As figuras do espaço de cada item entram no recorte dele.
    for (const marker of withReach) {
      const acc = accs.get(marker)!;
      const next = withReach.filter((m) => m.col === marker.col && m.baseline > marker.baseline + 3 && m.x0 <= marker.x0 + 3).sort((a, b) => a.baseline - b.baseline)[0];
      const top = marker.baseline - 8;
      const bottom = next ? next.baseline - 8 : BODY_BOTTOM;
      const laneX0 = marker.x0 - 8;
      for (const figure of read.figures) {
        const cx = (figure.x0 + figure.x1) / 2;
        if (cx < laneX0 || cx > marker.reach) continue;
        if (figure.y0 < top - 2 || figure.y0 >= bottom) continue;
        unionRect(acc.pieces, read.pageNumber, { x0: figure.x0, y0: figure.y0, x1: figure.x1, y1: Math.min(figure.y1, bottom) }, marker.col + 1);
      }
    }
    // Os gráficos do conjunto: o item cuja faixa os contém; sem faixa, o último número acima, na coluna.
    const placed = [...read.plots.map((plot) => ({ plot, rect: plot.rect })), ...read.tables.map((table) => ({ table, rect: table.table.rect }))];
    for (const entry of placed) {
      const r = entry.rect;
      const plot = "plot" in entry ? entry.plot : entry.table;
      if (centerY(r) < fromY - 2 || claimed.has(plot)) continue;
      const col = colOf(centerX(r));
      const lane = withReach.find((marker) => {
        const next = withReach.filter((m) => m.col === marker.col && m.baseline > marker.baseline + 3 && m.x0 <= marker.x0 + 3).sort((a, b) => a.baseline - b.baseline)[0];
        const bottom = next ? next.baseline - 8 : BODY_BOTTOM;
        return marker.col === col && centerX(r) >= marker.x0 - 8 && centerX(r) <= marker.reach && r.y0 >= marker.baseline - 10 && r.y0 < bottom;
      });
      const above = withReach.filter((m) => m.col === col && m.baseline <= r.y0 + 4).sort((a, b) => b.baseline - a.baseline || b.x0 - a.x0)[0];
      const owner = lane ?? above;
      const target = owner ? accs.get(owner) : (col === 0 ? carry : (lastOfColumn(0) ?? carry));
      if (!target) continue;
      claimed.add(plot);
      if ("plot" in entry) target.plots.push({ pageNumber: read.pageNumber, spot: entry.plot });
      else target.tables.push({ pageNumber: read.pageNumber, table: entry.table });
    }
    // A instrução vale para os itens que vêm depois dela na ordem de leitura.
    const ordered = [...instructions].sort((a, b) => a.col - b.col || a.y - b.y);
    for (const marker of withReach) {
      const acc = accs.get(marker)!;
      const before = ordered.filter((ins) => ins.col < marker.col || (ins.col === marker.col && ins.y <= marker.baseline + 2));
      const text = before.at(-1)?.text ?? carryInstruction;
      acc.instruction = !marker.inferred && instructionCovers(text, marker.number) ? text : "";
      if (before.length > 0) carryInstruction = before.at(-1)!.text;
    }
    // O grupo guarda a primeira instrução; as figuras de cada item já estão nas peças dele.
    if (current.instruction === "" && ordered[0]) current.instruction = ordered[0].text;
    unionRect(current.pieces, read.pageNumber, { x0: read.leftX, y0: fromY, x1: read.width - 30, y1: BODY_BOTTOM }, 0);
    void extentOf;
    void plainOf;
  }

  // ---- A teoria ----
  function readTheory(read: LarsonPage, toY: number) {
    for (const entry of read.tables) {
      const r = entry.table.rect;
      if (centerY(r) > toY || claimedPlots.get(read.pageNumber)?.has(entry)) continue;
      const parent = currentParent();
      if (parent === null) continue;
      const claimed = claimedPlots.get(read.pageNumber) ?? new Set<FigureSpot | LarsonTable>();
      claimedPlots.set(read.pageNumber, claimed);
      claimed.add(entry);
      const page = geometry.get(read.pageNumber) ?? { width: 595, height: 765 };
      theoryFigures.push({
        draft: tableContentDraft({
          key: uniqueKey(`TABLE:p${read.pageNumber}:${Math.round(r.y0)}:${Math.round(r.x0)}`),
          parentKey: parent,
          pageNumber: read.pageNumber,
          page,
          table: entry.table,
          tabular: entry.tabular,
          evidence: "tabela da teoria, na posição em que o livro a imprime",
        }),
        rect: r,
        page,
      });
    }
    for (const plot of read.plots) {
      if (centerY(plot.rect) > toY || claimedPlots.get(read.pageNumber)?.has(plot)) continue;
      const parent = currentParent();
      if (parent === null) continue;
      const claimed = claimedPlots.get(read.pageNumber) ?? new Set<FigureSpot | LarsonTable>();
      claimedPlots.set(read.pageNumber, claimed);
      claimed.add(plot);
      theoryFigures.push({
        draft: figureOf(read.pageNumber, plot, parent, "gráfico ou diagrama da teoria, na posição em que o livro o imprime"),
        rect: plot.rect,
        page: geometry.get(read.pageNumber) ?? { width: 595, height: 765 },
      });
    }
    // A margem esquerda da coluna do texto: onde começam as linhas da prosa de 10 pt.
    const proseLines = read.body.filter((s) => isProse(s) && s.size >= 9.8 && s.y1 <= toY + 2 && s.text.trim().length > 12);
    const starts = new Map<number, number>();
    for (const s of proseLines) starts.set(Math.round(s.x0 / 3) * 3, (starts.get(Math.round(s.x0 / 3) * 3) ?? 0) + 1);
    // A coluna do texto é a que tem mais linhas; a margem esquerda ("COMENTARIO", com 3 ou mais linhas de 10 pt) fica fora dela.
    const frequent = [...starts.entries()].filter(([, n]) => n >= 3).sort((a, b) => a[0] - b[0]);
    const dominant = [...starts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const left = (dominant === undefined ? frequent[0]?.[0] : frequent.find(([x]) => x >= dominant - 30)?.[0]) ?? 190;
    const rightEdge = Math.max(0, ...proseLines.map((s) => s.x1));

    // A margem esquerda ("COMENTARIO", "NOTA", "Exploración"): cada nota é um item de corpo à parte, na posição da página.
    const pageRect = geometry.get(read.pageNumber) ?? { width: 595, height: 765 };
    const inFigure = (s: TextSpan): boolean =>
      [...read.plots.map((p) => p.crop), ...read.tables.map((t) => t.table.rect)].some(
        (r) => (s.x0 + s.x1) / 2 >= r.x0 - 14 && (s.x0 + s.x1) / 2 <= r.x1 + 14 && (s.y0 + s.y1) / 2 >= r.y0 - 12 && (s.y0 + s.y1) / 2 <= r.y1 + 14,
      );
    const aside = read.body.filter((s) => s.text.trim() !== "" && s.y1 <= toY + 2 && s.x1 < left - 6 && s.size >= 7 && !BOILERPLATE.test(s.text.trim()) && !inFigure(s) && !read.figures.some((f) => (s.x0 + s.x1) / 2 >= f.x0 - 4 && (s.x0 + s.x1) / 2 <= f.x1 + 4 && s.y0 >= f.y0 - 4 && s.y1 <= f.y1 + 14));
    for (const cluster of marginClusters(aside, 40)) {
      const parent = currentParent();
      if (parent === null) break;
      const asideBands = bandsOf(cluster, read.bars);
      const views = asideBands.map((band) => renderLarsonBand(band, read.bars));
      const plain = joinText(views.map((v) => v.plain));
      if (!isMarginNote(plain)) continue;
      const failed = views.some((v) => v.failed);
      const rect = { x0: Math.min(...cluster.map((s) => s.x0)), y0: Math.min(...cluster.map((s) => s.y0)), x1: Math.max(...cluster.map((s) => s.x1)), y1: Math.max(...cluster.map((s) => s.y1)) };
      theoryFigures.push({
        draft: marginContentDraft({
          key: uniqueKey(`MARGIN:p${read.pageNumber}:${Math.round(rect.y0)}:${Math.round(rect.x0)}`),
          parentKey: parent,
          pageNumber: read.pageNumber,
          page: pageRect,
          rect,
          plain,
          latex: failed ? null : marginLatex(joinText(views.map((v) => v.latex ?? v.plain))),
          needsMath: failed,
        }),
        rect,
        page: pageRect,
      });
    }

    const spans = read.body.filter((s) => {
      if (s.y1 > toY + 2) return false;
      if (s.x0 < left - 6) return false;
      if (BOILERPLATE.test(s.text.trim())) return false;
      if (/GillSans/i.test(s.fontName)) return s.size >= 12.5;
      if (/Univers/i.test(s.fontName)) return isBold(s) && s.size >= 9.8 && (s.size <= 11.2 || (s.size <= 12.2 && /^EJEMPLO\b/.test(s.text.trim())));
      if (isProse(s)) return s.size >= 9.8;
      if (isMathFont(s)) return s.size >= 5.4 && !/Times-Bold/i.test(s.fontName);
      return false;
    });
    if (spans.length === 0) return;
    barsOfPage.set(read.pageNumber, read.bars);
    const bands = bandsOf(spans, read.bars);
    for (const band of bands) bandPage.set(band, read.pageNumber);
    // Na Álgebra Lineal a aba "EJEMPLO N" fica no meio vertical do título (que tem uma ou duas linhas): a primeira
    // linha do título vem antes da aba na ordem das linhas de base, e passa para depois dela.
    for (let i = 1; i < bands.length; i++) {
      const isTab = bands[i]!.spans.some((s) => /Univers/i.test(s.fontName) && isBold(s) && /^EJEMPLO\b/.test(s.text.trim()));
      const before = bands[i - 1]!;
      if (isTab && before.x0 > bands[i]!.x1 && bands[i]!.baseline - before.baseline <= 9 && before.spans.every((s) => /Univers/i.test(s.fontName) && isBold(s))) {
        bands[i - 1] = bands[i]!;
        bands[i] = before;
      }
    }

    const isProseBand = (band: Band) => band.spans.some((s) => isProse(s) && s.size >= 9.8) && plainOf(band.spans).replace(/[^\p{L}]/gu, "").length >= 4;
    const proseIdx = bands.map((band, i) => (isProseBand(band) ? i : -1)).filter((i) => i >= 0);
    const near = (i: number): boolean => {
      const above = proseIdx.filter((p) => p < i).at(-1);
      const below = proseIdx.find((p) => p > i);
      const gap = (a: number, b: number) => Math.abs(bands[a]!.baseline - bands[b]!.baseline);
      return above !== undefined && below !== undefined && gap(above, i) <= 46 && gap(below, i) <= 46;
    };

    let last: Band | null = null;
    for (let i = 0; i < bands.length; i++) {
      const band = bands[i]!;
      const heading = band.spans.every((s) => /GillSans/i.test(s.fontName) && s.size >= 12.5);
      if (heading) {
        let title = plainOf(band.spans);
        let rect: Rect = band;
        while (i + 1 < bands.length) {
          const nxt = bands[i + 1]!;
          if (!nxt.spans.every((s) => /GillSans/i.test(s.fontName) && s.size >= 12.5) || nxt.baseline - band.baseline > 20) break;
          title = `${title} ${plainOf(nxt.spans)}`;
          rect = { x0: Math.min(rect.x0, nxt.x0), y0: rect.y0, x1: Math.max(rect.x1, nxt.x1), y1: nxt.y1 };
          i++;
        }
        openSubsection(read.pageNumber, title.replace(/\s+/g, " ").trim(), rect);
        last = null;
        continue;
      }
      const tab = band.spans.find((s) => /Univers/i.test(s.fontName) && isBold(s) && /^EJEMPLO/.test(s.text.trim()));
      if (tab) {
        const numberSpan = band.spans.find((s) => s !== tab && /Univers/i.test(s.fontName) && isBold(s) && /^\d{1,2}$/.test(s.text.trim()) && Math.abs(s.baseline - tab.baseline) < 2);
        const number = /\d{1,2}/.exec(tab.text)?.[0] ?? numberSpan?.text.trim();
        const titleSpans = band.spans.filter((s) => s !== tab && s !== numberSpan && /Univers/i.test(s.fontName) && isBold(s) && s.size >= 10.8);
        startParagraph("example", ["começa na aba \"EJEMPLO N\""]);
        // Na Álgebra Lineal o título do exemplo vem em outra faixa (o vão da aba ao título passa de 30 pt) e tem até duas linhas.
        const titleBands: Band[] = [];
        if (titleSpans.length === 0) {
          const isTitleBand = (candidate: Band | undefined, from: number): candidate is Band =>
            candidate !== undefined &&
            candidate.baseline - from >= -8 &&
            candidate.baseline - from <= 16 &&
            candidate.spans.every((s) => /Univers/i.test(s.fontName) && isBold(s) && s.size >= 10.2 && !/^(?:SOLUCI[OÓ]N|EJEMPLO)/.test(s.text.trim()));
          let from = tab.baseline;
          while (isTitleBand(bands[i + 1], from)) {
            titleBands.push(bands[i + 1]!);
            from = bands[i + 1]!.baseline;
            i++;
          }
        }
        if (paragraph) {
          if (number !== undefined) paragraph.number = number;
          const title = titleBands.length > 0 ? titleBands.map((b) => plainOf(b.spans)).join(" ").replace(/\s+/g, " ").trim() : plainOf(titleSpans);
          if (title !== "") paragraph.title = title;
          // O que sobra da faixa depois do título (o enunciado na mesma linha) entra no corpo.
          const rest = band.spans.filter((s) => s !== tab && s !== numberSpan && !titleSpans.includes(s));
          if (rest.length > 0) {
            const [restBand] = bandsOf(rest, read.bars);
            if (restBand) {
              bandPage.set(restBand, read.pageNumber);
              paragraph.bands.push(restBand);
            }
          }
        }
        last = band;
        continue;
      }
      if (!isProseBand(band) && !near(i)) continue;
      if (paragraph?.kind === "example") {
        paragraph.bands.push(band);
        last = band;
        continue;
      }
      const indented = band.x0 >= left + 12;
      const prevShort = last !== null && last.x1 < rightEdge - 28;
      const bigGap = last !== null && band.baseline - last.baseline > 24;
      const fresh = paragraph === null || indented || prevShort || bigGap;
      if (fresh) startParagraph("text");
      paragraph!.bands.push(band);
      last = band;
    }
  }

  // ---- As páginas ----
  for (const page of pages) {
    const read = readLarsonPage(page);
    barsOfPage.set(page.pageNumber, read.bars);
    printedOf = read.printed;
    void printedOf;

    if (read.chapterOpening) {
      openChapter(page.pageNumber, read.chapterOpening.label, read.chapterOpening.title, read.chapterOpening.rect);
      continue;
    }
    if (chapter === null) continue;

    let setY: number | null = null;
    if (read.projectsStart !== null && mode !== "theory") {
      // "Proyectos" (Álgebra Lineal): o conjunto de exercícios acabou, e o que vem é texto do capítulo.
      flushParagraph();
      closeSet();
      mode = "theory";
      section = null;
      sub = null;
    }
    if (read.sectionOpening && /^Ejercicios$/i.test(read.sectionOpening.title)) {
      // A faixa "N.M Ejercicios": o rótulo do conjunto é o número dela.
      // Na Álgebra Lineal a faixa do 6.5 sai impressa "6.4 Ejercicios": o conjunto é o da seção em curso.
      startSet("exercises", section?.label ?? read.sectionOpening.label, page.pageNumber);
      setY = read.setStart?.y ?? read.sectionOpening.rect.y0 - 6;
    } else if (read.sectionOpening) {
      openSection(page.pageNumber, read.sectionOpening.label, read.sectionOpening.title, read.sectionOpening.rect);
    } else if (read.setStart && read.setStart.kind === "exercises" && mode !== "exercises") {
      startSet("exercises", section?.label ?? `${chapter.label}.?`, page.pageNumber);
      setY = read.setStart.y;
    } else if (read.setStart && read.setStart.kind !== "exercises" && mode !== read.setStart.kind) {
      startSet(read.setStart.kind, `${chapter.label}.${read.setStart.kind === "review" ? "R" : "S"}`, page.pageNumber);
      setY = read.setStart.y;
    }

    if (mode === "theory") {
      readTheory(read, setY ?? Infinity);
      if (setY === null) continue;
    }
    // Teoria acima da faixa já foi lida; o que está abaixo é do conjunto de exercícios.
    if (mode !== "theory") {
      if (setY !== null) flushParagraph();
      if (set === null) continue;
      readExercises(read, page, setY ?? 0);
    }
  }
  flushParagraph();
  closeSet();
  void sentenceCase;
  return inExamples(placeFigures(drafts, theoryFigures), theoryFigures.map((entry) => entry.draft), geometry);
}

/**
 * O gráfico que cai dentro do bloco de um exemplo é do exemplo, e não da seção.
 *
 * O exemplo é um nó com corpo próprio; a figura posta no corpo da seção, ao lado do trecho, ficaria longe dele.
 * Vale o exemplo que vem logo antes dela na ordem e cuja faixa, na página da figura, a alcança.
 */
function inExamples(drafts: readonly DraftItem[], figures: readonly DraftItem[], geometry: ReadonlyMap<number, { width: number; height: number }>): DraftItem[] {
  return drafts.map((draft, index) => {
    if (!figures.includes(draft)) return draft;
    const example = drafts
      .slice(0, index)
      .reverse()
      .find((item) => item.kind === "EXAMPLE" && item.parentKey === draft.parentKey);
    if (!example) return draft;
    const page = geometry.get(draft.pageNumber);
    const figure = draft.regions[0];
    const zone = example.regions.filter((region) => region.pageNumber === draft.pageNumber);
    if (!page || !figure || zone.length === 0) return draft;
    const top = Math.min(...zone.map((region) => region.box.y * page.height));
    const bottom = Math.max(...zone.map((region) => (region.box.y + region.box.height) * page.height));
    const y = figure.box.y * page.height;
    return y >= top - 4 && y <= bottom + 4 ? { ...draft, parentKey: example.key } : draft;
  });
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "QUESTION"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookLarsonCalculoV1: CaptureProfile = {
  id: "book-larson-calculo-v1",
  version: 1,
  label: "Larson e Edwards — Cálculo",
  documentKind: "BOOK",
  description:
    'O Cálculo de Larson e Edwards (10ª ed., Cengage, em espanhol; Tomo I e II), lido do PDF digital: capítulos, seções "N.M" com a teoria e os exemplos (aba "EJEMPLO N") como corpo, conjuntos "N.M Ejercicios", "Ejercicios de repaso" e "Solución de problemas", cada exercício numerado uma questão. Texto exato da camada; onde a camada perde símbolo da conta, a visão lê o recorte.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },
  decodeSpanText: decodeLarsonText,

  /*
    A nota: três assinaturas do livro, página após página. O cabeçalho corrente em Univers ("Capítulo N …" ou "N.M …"),
    a prosa em TimesLTStd de 10 pt e a faixa "Ejercicios" em Univers condensado de 17 pt (ou a remissão ao CalcChat.com).
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let faixas = 0;
    let exemplos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.baseline < 50 && /Univers/i.test(s.fontName) && /^(?:Cap[ií]tulo\s+(?:P|\d+)|(?:P|\d+)\.\d+)\b/.test(s.text.trim()))) cabecalhos++;
      if (spans.some((s) => /BoldCn/i.test(s.fontName) && s.size >= 16 && /^Ejercicios$/i.test(s.text.trim())) || spans.some((s) => /CalcChat\.com/.test(s.text))) faixas++;
      if (spans.some((s) => /Univers/i.test(s.fontName) && isBold(s) && /^EJEMPLO\b/.test(s.text.trim()))) exemplos++;
    }
    const sinais = cabecalhos + faixas * 2 + exemplos;
    return {
      score: Math.min(1, sinais / (paginas * 1.6)),
      evidence: `${cabecalhos} cabeçalhos "Capítulo N"/"N.M" em Univers, ${faixas} faixas "Ejercicios"/CalcChat e ${exemplos} abas "EJEMPLO" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  zones: zonesOf,

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Cálculo de Larson e Edwards em PDF digital, em espanhol: capítulo (CHAPTER), seção "N.M" (SECTION), subtítulo (SUBSECTION), exemplo "EJEMPLO N" (EXAMPLE), conjunto de exercícios (EXERCISE_GROUP) e exercício numerado (QUESTION).',
    ),
};
