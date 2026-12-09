import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import { decodeElonText } from "../elon-symbols";
import type { Graphic, PageModel, TextSpan } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { extentOf, firstWordOf, joinText, plainOf, type Band, type Rect, type Rendered } from "./algebra-layout";
import { fixHyphens, HEADER_BASELINE, readElonPage, type ElonPage } from "./elon-layout";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";
import { renderStewart, stewartBands, tidyLatex } from "./stewart-layout";

/**
 * `book-elon-analise-v1` — a *Análise Real* de Elon Lages Lima (IMPA, Coleção Matemática Universitária), volumes 1 a 3,
 * lida do **PDF digital** (LaTeX, dvips + Ghostscript; fontes Computer Modern, 453×652 pt).
 *
 * O livro: o capítulo abre numa página própria (o número em CMSSBX de 24,8 pt e o título embaixo), as seções são
 * "N Título" em CMSSBX de 12 pt, e a teoria é prosa com rótulos em negrito ("Teorema 3.", "Corolário 1.", "Exemplo 2.",
 * "Demonstração:"). A última seção de cada capítulo é "N Exercícios", dividida em "Seção k: Título" (um bloco por seção
 * do capítulo), e cada bloco numera os exercícios de 1 em diante, com as partes (a), (b)… dentro do enunciado.
 *
 * A **chave** do exercício é capítulo.seção + número: `QUESTION:3.2:5` é o exercício 5 do bloco "Seção 2" do capítulo 3.
 * O capítulo final do volume, "Sugestões e Respostas", usa a mesma chave: "3.2" é o exercício 2 da seção 3 do capítulo
 * correspondente — outro perfil (`book-elon-analise-respostas-v1`).
 *
 * O texto vem da camada (acentos compostos pelo `readElonPage`) e a conta é refeita pela geometria dos glifos
 * (`spatial-math.ts`); a visão lê só a faixa que a geometria não explicou, com a trava do livro digital.
 */

const FRONT_LABEL = "Capa, prefácio e sumário";
const ANSWERS_LABEL = "Sugestões e respostas";

const CHAPTER_FONT = /^CMSSBX/;
export const isChapterFont = (s: TextSpan): boolean => CHAPTER_FONT.test(s.fontName);
const isBoldFace = (s: TextSpan): boolean => s.bold;
export const live = (spans: readonly TextSpan[]): TextSpan[] => spans.filter((s) => s.text.trim() !== "");
export const leftmost = (band: Band): TextSpan | undefined => [...live(band.spans)].sort((a, b) => a.x0 - b.x0)[0];

export interface Opening {
  readonly number: number;
  readonly title: string;
  readonly rect: Rect;
  readonly spans: readonly TextSpan[];
}

export const rectOf = (spans: readonly TextSpan[]): Rect => ({
  x0: Math.min(...spans.map((s) => s.x0)),
  y0: Math.min(...spans.map((s) => s.y0)),
  x1: Math.max(...spans.map((s) => s.x1)),
  y1: Math.max(...spans.map((s) => s.y1)),
});

/** O texto de um título: os trechos por linha e por x, com espaço só onde há vão (o acento solto não é espaço). */
export function titleOf(spans: readonly TextSpan[]): string {
  const rows: TextSpan[][] = [];
  for (const s of [...live(spans)].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)) {
    const row = rows.find((r) => Math.abs(r[0]!.baseline - s.baseline) < 10);
    if (row) row.push(s);
    else rows.push([s]);
  }
  const lines = rows.map((row) => {
    let text = "";
    let last: TextSpan | null = null;
    for (const s of row.sort((a, b) => a.x0 - b.x0)) {
      const gap = last ? s.x0 - last.x1 : 0;
      text += last && gap > 0.2 * s.size && !text.endsWith(" ") ? ` ${s.text.trim()}` : s.text.trim();
      last = s;
    }
    return text;
  });
  return lines.reduce((acc, line) => (acc === "" ? line : /\p{L}-$/u.test(acc) ? acc.slice(0, -1) + line : `${acc} ${line}`), "").replace(/\s+/g, " ").trim();
}

/** A abertura de capítulo: o número (dígitos) e o título, ambos em CMSSBX de 24,8 pt. */
export function openingOf(read: ElonPage): Opening | null {
  const big = live(read.spans).filter((s) => isChapterFont(s) && s.size >= 22);
  const number = big.find((s) => /^\d{1,2}$/.test(s.text.trim()));
  if (!number) return null;
  const titleSpans = big.filter((s) => s !== number).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (titleSpans.length === 0) return null;
  const title = titleOf(titleSpans);
  return { number: Number.parseInt(number.text.trim(), 10), title, rect: rectOf([number, ...titleSpans]), spans: [number, ...titleSpans] };
}

export function zonesOf(pages: readonly PageModel[], dialect: ElonDialect = ANALISE_REAL): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const reads = pages.map((page) => ({ page, opening: dialect.opening(readElonPage(page, dialect.header)) }));
  const first = reads.find((r) => r.opening !== null);
  if (first && first.page.pageNumber > (pages[0]?.pageNumber ?? 1)) zones.push({ label: FRONT_LABEL, from: pages[0]!.pageNumber, skip: true });
  if (first) zones.push({ label: "Texto", from: first.page.pageNumber });
  const answers = reads.find((r) => r.opening !== null && /^(Sugest|Solu)/i.test(r.opening.title));
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.page.pageNumber, skip: true, answersTo: "QUESTION" });
  // O fim do livro (bibliografia e índice) não é corpo.
  const tail = dialect.tail === undefined ? undefined : pages.find((page) => dialect.tail!(readElonPage(page, dialect.header)));
  if (tail) zones.push({ label: "Bibliografia e índice", from: tail.pageNumber, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// Pequenos auxiliares
// ---------------------------------------------------------------------------------------------

const PAD_X = 3;
const PAD_Y = 2;

export function regionsOf(slices: ReadonlyMap<number, Extent>, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = pages.get(pageNumber);
      const e = slices.get(pageNumber);
      if (!page || !e) return [];
      const rect = { x0: e.x0 - PAD_X, x1: e.x1 + PAD_X, y0: e.y0 - PAD_Y, y1: e.y1 + PAD_Y };
      return [{ pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

export function grow(target: Map<number, Extent>, pageNumber: number, rect: Rect): void {
  const current = target.get(pageNumber);
  target.set(
    pageNumber,
    current
      ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) }
      : extentOf(rect),
  );
}

/** As figuras da página: desenho ou imagem de verdade (não o filete da tabela nem a borda), de cima para baixo. */
export function figuresOf(page: PageModel, labels?: readonly TextSpan[]): Rect[] {
  const found: Rect[] = page.graphics
    .filter((g) => (g.kind === "drawing" || g.kind === "image") && g.x1 - g.x0 >= 30 && g.y1 - g.y0 >= 25 && g.x1 - g.x0 < page.width - 40 && g.y0 > 50)
    .map((g) => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }));
  // Os painéis de uma mesma figura ("Figura 2" com dois gráficos lado a lado) se tocam ou quase: viram um só recorte.
  const GAP = 14;
  const touches = (a: Rect, b: Rect) => a.x0 - GAP <= b.x1 && b.x0 - GAP <= a.x1 && a.y0 - GAP <= b.y1 && b.y0 - GAP <= a.y1;
  const merged: Rect[] = [];
  for (const rect of found) {
    let current = rect;
    for (let i = merged.length - 1; i >= 0; i--) {
      if (touches(merged[i]!, current)) {
        const other = merged.splice(i, 1)[0]!;
        current = { x0: Math.min(other.x0, current.x0), y0: Math.min(other.y0, current.y0), x1: Math.max(other.x1, current.x1), y1: Math.max(other.y1, current.y1) };
        i = merged.length;
      }
    }
    merged.push(current);
  }
  // Os rótulos soltos em volta do desenho (o "O" da origem, o "P" de um ponto): curtos, sozinhos na linha, a até 14 pt da borda.
  // Sem eles o recorte perde a letra, e a letra vira um parágrafo de uma palavra no texto.
  if (labels) {
    const REACH = 14;
    const ink = labels.filter((s) => s.text.trim() !== "");
    for (const rect of merged) {
      const reach = { x0: rect.x0 - REACH, x1: rect.x1 + REACH, y0: rect.y0 - REACH, y1: rect.y1 + REACH };
      const around = (s: TextSpan) => s.x0 >= reach.x0 && s.x1 <= reach.x1 && s.y0 >= reach.y0 && s.y1 <= reach.y1;
      for (const s of ink) {
        if (s.text.trim().length > 3 || around(s) === false) continue;
        const inside = s.x0 >= rect.x0 && s.x1 <= rect.x1 && s.y0 >= rect.y0 && s.y1 <= rect.y1;
        if (inside) continue;
        const lonely = !ink.some((t) => t !== s && t.text.trim().length > 3 && Math.abs(t.baseline - s.baseline) <= 3 && !around(t) && Math.max(t.x0, s.x0) - Math.min(t.x1, s.x1) <= 25);
        if (!lonely) continue;
        (rect as { x0: number; y0: number; x1: number; y1: number }).x0 = Math.min(rect.x0, s.x0);
        (rect as { x0: number; y0: number; x1: number; y1: number }).x1 = Math.max(rect.x1, s.x1);
        (rect as { x0: number; y0: number; x1: number; y1: number }).y0 = Math.min(rect.y0, s.y0);
        (rect as { x0: number; y0: number; x1: number; y1: number }).y1 = Math.max(rect.y1, s.y1);
      }
    }
  }
  return merged.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

/** O trecho que a camada deixou ilegível: o decodificador o marca na área privada (U+F8FF), ou o U+FFFD. */
export const hasUnreadable = (text: string): boolean => /[\uE000-\uF8FF\uFFFD]/u.test(text);

/**
 * Os delimitadores altos (colchete, parêntese, chave e barra de matriz ou de sistema, das fontes de extensão CMEX/EUEX): as regiões
 * que eles cercam. A conta dentro de uma delas é matriz, e a geometria de uma linha só não a explica — as entradas de uma
 * coluna viram "1 −1 2" e o item sairia errado em silêncio. O que cai na região vai à visão.
 */
export function delimiterRegions(spans: readonly TextSpan[]): Rect[] {
  const DELIMITER = /^[[\](){}|\u2016\u2308-\u230b\u2329\u232a\u3008\u3009\uE000-\uF8FF]+$/u;
  const found = spans.filter((s) => /^CMEX|^EUEX/.test(s.fontName) && s.text.trim() !== "" && DELIMITER.test(s.text.trim())).sort((a, b) => a.y0 - b.y0);
  const columns: { x0: number; x1: number; y0: number; y1: number }[] = [];
  for (const s of found) {
    const column = columns.find((c) => Math.abs(c.x0 - s.x0) <= 10 && s.y0 <= c.y1 + 3 && s.y1 >= c.y0 - 3);
    if (column) {
      column.y0 = Math.min(column.y0, s.y0);
      column.y1 = Math.max(column.y1, s.y1);
      column.x1 = Math.max(column.x1, s.x1);
    } else columns.push({ x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1 });
  }
  const regions: Rect[] = [];
  const paired = new Set<object>();
  for (const a of columns) {
    const b = columns.find((c) => c !== a && !paired.has(c) && c.x0 > a.x1 && c.x0 - a.x1 < 350 && Math.abs(c.y0 - a.y0) <= 6 && Math.abs(c.y1 - a.y1) <= 6);
    if (b && !paired.has(a)) {
      paired.add(a);
      paired.add(b);
      regions.push({ x0: a.x0, x1: b.x1, y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) });
    }
  }
  for (const column of columns) if (!paired.has(column)) regions.push({ ...column, x1: column.x1 + 320 });
  return regions;
}

const overlapsRegion = (band: Rect, region: Rect): boolean => {
  const y = Math.min(band.y1, region.y1) - Math.max(band.y0, region.y0);
  const x = Math.min(band.x1, region.x1) - Math.max(band.x0, region.x0);
  return x > 0 && y >= 0.4 * (band.y1 - band.y0);
};

/** A caixa do texto (453×652 pt): a margem esquerda e a direita do corpo. */
const BODY_LEFT = 51;
const BODY_RIGHT = 391;

const ITEM_START = /^(\d{1,3})\.(?=\s|$)/;
const LABEL_START = /^(Teorema|Corol[áa]rio|Lema|Proposi[çc][ãa]o|Exemplos?|Observa[çc][õo]es|Observa[çc][ãa]o|Defini[çc][ãa]o|Demonstra[çc][ãa]o|Nota[çc][ãa]o|Nota|Problema|Afirma[çc][ãa]o)\b/;
export const SECTION_HEADING = /^(\d{1,2})\s+(\S.*)$/;
const GROUP_HEADING = /^Se[çc][ãa]o\s+(\d{1,2})\s*:\s*(.*)$/;

const ANALISE_REAL: ElonDialect = {
  opening: openingOf,
  isSectionFont: (s) => isChapterFont(s) && s.size >= 11.5 && s.size <= 12.6,
  left: BODY_LEFT,
  right: BODY_RIGHT,
  header: HEADER_BASELINE,
  groupHeading: (first, plain) => {
    const m = isBoldFace(first) ? GROUP_HEADING.exec(plain) : null;
    return m ? { code: m[1]!, title: m[2]!.trim() } : null;
  },
  itemNumber: (text) => {
    const m = ITEM_START.exec(text);
    return m ? Number.parseInt(m[1]!, 10) : null;
  },
  itemPrefix: /^(\s*)\d{1,3}\.\s*/,
  openingEvidence: "abertura de capítulo: o número e o título em 24,8 pt (CMSSBX)",
  sectionEvidence: 'título de seção "N Título" em CMSSBX de 12 pt',
};

/** O que muda de um livro do Elon para outro: a abertura de capítulo, o título de seção e o bloco de exercícios. */
export interface ElonDialect {
  readonly opening: (read: ElonPage) => Opening | null;
  /** O primeiro trecho de um título de seção ("N Título"). */
  readonly isSectionFont: (span: TextSpan) => boolean;
  /** O título sem número que abre o bloco de exercícios do capítulo (só o Curso de Análise). */
  readonly exercisesHeading?: (first: TextSpan, plain: string) => boolean;
  readonly left: number;
  readonly right: number;
  /** A linha de base abaixo da qual a página já é corpo (acima dela, o cabeçalho corrente). */
  readonly header: number;
  /** O título de um bloco de exercícios dentro do bloco geral ("Seção 2: …", "§2."): o código dentro do capítulo e o título. */
  readonly groupHeading?: (first: TextSpan, plain: string) => { readonly code: string; readonly title: string } | null;
  /** O número do exercício que começa neste trecho ("12." ou "2.12."), ou null. */
  readonly itemNumber: (text: string, chapter?: number) => number | null;
  /** O que tirar do começo do enunciado: o número do exercício. */
  readonly itemPrefix: RegExp;
  readonly openingEvidence: string;
  readonly sectionEvidence: string;
  /** Os rótulos soltos em volta do desenho (letra de ponto, origem) entram no recorte da figura. */
  readonly figureLabels?: boolean;
  /** O item que atravessa a página (mais de um recorte) pede o prompt `<chave>-item-cont`, que lê o pedaço sem o número. */
  readonly continuationPrompt?: boolean;
  /** As travas de geometria dos livros de Álgebra Linear: seta de vetor solta e dígito de índice perdido mandam a faixa à visão. */
  readonly strictGeometry?: boolean;
  /** A matriz (delimitador alto de CMEX/EUEX) é lida pela visão: as faixas dentro dela não passam pela geometria. */
  readonly matrices?: boolean;
  /** O prefixo dos prompts de visão (`<prefixo>-item`, `<prefixo>-teoria`); o padrão é "elon". */
  readonly promptKey?: string;
  /** O título de seção (número e título, nos grupos 1 e 2); o padrão é "N Título". */
  readonly sectionHeading?: RegExp;
  /** As margens do corpo desta página, quando mudam de página para página (livro com margem de encadernação). */
  readonly margins?: (read: ElonPage) => { readonly left: number; readonly right: number };
  /** O rótulo impresso do exercício, quando traz a seção ("1.1."); o padrão é "N.". */
  readonly labelOf?: (chapter: number, item: number) => string;
  /** Onde o número do exercício começa, em pontos a partir da margem esquerda (padrão: de 4 a 28). */
  readonly itemX?: readonly [number, number];
  /** A página em que o corpo acaba (bibliografia, índice). */
  readonly tail?: (read: ElonPage) => boolean;
}

interface ItemAcc {
  /** A chave da questão, reservada ao abrir o item: a figura que cai dentro dele a usa como pai. */
  readonly key: string;
  readonly number: number;
  /** As figuras que caem dentro do item: saem depois da questão. */
  readonly figures: DraftItem[];
  readonly pageNumber: number;
  readonly bands: Band[];
  readonly bandPages: number[];
  readonly slices: Map<number, Extent>;
  /** O texto do número ("1.") vai embora da primeira faixa. */
  continued: boolean;
}

interface GroupAcc {
  readonly key: string;
  readonly code: string;
  readonly title: string;
  readonly parentKey: string | null;
  readonly slices: Map<number, Extent>;
  readonly firstPage: number;
  readonly items: ItemAcc[];
}

interface Paragraph {
  readonly kind: "text" | "example";
  readonly bands: Band[];
  readonly pages: number[];
  readonly parentKey: string | null;
}

export function buildElonItems(source: readonly PageModel[], dialect: ElonDialect): DraftItem[] {
  const zones = zonesOf(source, dialect);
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

  const barsByPage = new Map<number, readonly Graphic[]>(pages.map((p) => [p.pageNumber, p.pieces ?? []]));
  const barsOf = (pageNumber: number): readonly Graphic[] => barsByPage.get(pageNumber) ?? [];
  const bandPage = new Map<Band, number>();
  const pageOfBand = (band: Band): number => bandPage.get(band) ?? 0;
  const matrixBands = new Set<Band>();
  const bandMargins = new Map<number, { left: number; right: number }>();
  const marginsOfBand = (band: Band): { left: number; right: number } => bandMargins.get(pageOfBand(band)) ?? { left: dialect.left, right: dialect.right };

  let chapter = null as { key: string; number: number } | null;
  let section = null as { key: string; number: string; exercises: boolean } | null;
  let mode = "theory" as "theory" | "exercises";
  let group = null as GroupAcc | null;
  let item = null as ItemAcc | null;
  let paragraph = null as Paragraph | null;
  let contentCount = 0;

  const currentParent = (): string | null => section?.key ?? chapter?.key ?? null;

  // ---- A teoria: parágrafos ----
  function renderText(views: readonly Rendered[], display: boolean): { plain: string; latex: string } {
    const plainLines: string[] = [];
    const latexLines: string[] = [];
    let plainRun: string[] = [];
    let latexRun: string[] = [];
    const close = () => {
      if (plainRun.length > 0) {
        plainLines.push(joinText(plainRun));
        latexLines.push(joinText(latexRun));
      }
      plainRun = [];
      latexRun = [];
    };
    for (const view of views) {
      if (display && view.onlyMath && view.bare !== undefined) {
        close();
        plainLines.push(view.plain);
        latexLines.push(`\\[ ${view.bare} \\]`);
      } else {
        plainRun.push(view.plain);
        latexRun.push(view.latex ?? view.plain);
      }
    }
    close();
    return { plain: fixHyphens(plainLines.join("\n")), latex: fixHyphens(tidyLatex(latexLines.join("\n"))) };
  }

  /**
   * O que a geometria deixa cair sem avisar (livros de Álgebra Linear): a seta do vetor (o "−→" solto no lugar do
   * `\\overrightarrow{AB}`) e o índice miúdo de uma letra no meio da prosa ("a₁ e a₂" saía "a e a"). A faixa vai à visão.
   */
  const geometryLoss = (band: Band, view: Rendered): string | null => {
    const shown = `${view.plain} ${view.latex ?? ""}`;
    if (/[−–-]{1,2}→/.test(shown)) return "seta de vetor solta no texto";
    const digits = (text: string) => (text.match(/\d/g) ?? []).length;
    const layer = digits(band.spans.map((span) => span.text).join(""));
    // O número do exercício ("11.17.") sai da faixa antes de a conta ser lida: não conta como perdido.
    const lead = band.spans.find((span) => span.text.trim() !== "");
    const numbered = lead !== undefined && /^\s*\d{1,2}(?:\.\d{1,3})?\.?\s*$/.test(lead.text) ? digits(lead.text) : 0;
    if (layer > digits(view.plain) + numbered) return "dígito (índice ou expoente) da camada que a conta não escreveu";
    // O índice de letra ("a_{ii}", "u_n") que a conta deixou cair: o trecho miúdo da camada precisa aparecer no que foi escrito.
    const sizes = band.spans.filter((span) => span.text.trim() !== "").map((span) => span.size).sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] ?? 0;
    const flat = view.plain.replace(/[_{}^\s\\]/g, "");
    for (const span of band.spans) {
      const small = span.text.replace(/\s/g, "");
      if (small === "" || span.size >= body * 0.85 || !/^[A-Za-z0-9]{1,3}$/.test(small)) continue;
      if (!flat.includes(small)) return `índice (${small}) da camada que a conta não escreveu`;
    }
    return null;
  };

  const renderBands = (bands: readonly Band[]): Rendered[] => {
    const rendered = bands.map((band) => {
      const view = renderStewart(band, barsOf(pageOfBand(band)));
      if (matrixBands.has(band)) return { band, view: { ...view, latex: null, failed: true, reason: "matriz (delimitador alto)", bare: undefined, onlyMath: false } };
      const lost = dialect.strictGeometry && !view.failed ? geometryLoss(band, view) : null;
      return { band, view: lost !== null ? { ...view, latex: null, failed: true, reason: lost, bare: undefined, onlyMath: false } : view };
    });
    // O sistema de equações em destaque (duas linhas ou mais, só conta): a geometria escreve cada linha à parte e o enunciado as
    // junta numa frase só ("x + 2y = 0 5x + 6y = 0"). A visão lê o bloco com o `cases` ou o `aligned`.
    if (dialect.strictGeometry) {
      for (let k = 0; k < rendered.length; k++) {
        const here = rendered[k]!.view;
        const next = rendered[k + 1]?.view;
        if (!here.onlyMath || here.failed || next === undefined || !next.onlyMath) continue;
        for (const index of [k, k + 1]) rendered[index] = { band: rendered[index]!.band, view: { ...rendered[index]!.view, latex: null, failed: true, reason: "conta em destaque em várias linhas (sistema)", bare: undefined, onlyMath: false } };
      }
    }
    // A palavra partida no fim da linha: a outra metade, no começo da seguinte, também é texto.
    for (let k = 1; k < rendered.length; k++) {
      if (!rendered[k - 1]!.view.plain.endsWith("-")) continue;
      const again = renderStewart(rendered[k]!.band, barsOf(pageOfBand(rendered[k]!.band)), firstWordOf(rendered[k]!.band));
      if (!again.failed || rendered[k]!.view.failed) rendered[k] = { band: rendered[k]!.band, view: again };
    }
    return rendered.map((entry) => entry.view);
  };

  const flushParagraph = () => {
    const current = paragraph;
    paragraph = null;
    if (!current || current.bands.length === 0) return;
    const views = renderBands(current.bands);
    const rendered = current.bands.map((band, index) => ({ band, view: views[index]! }));
    // O parágrafo com faixa que a geometria não explica vai à visão em janelas de até 10 faixas (a visão lê o recorte
    // inteiro: lê melhor o parágrafo do que a linha solta, e a prosa que a camada tem certa volta junto). Janelas sem
    // falha, vizinhas, ficam num item só.
    const WINDOW = 10;
    const failedOf = (entry: { view: Rendered }) => entry.view.failed || hasUnreadable(entry.view.plain);
    const windows: { items: typeof rendered; failed: boolean }[] = [];
    if (rendered.some(failedOf)) {
      // A janela não corta uma conta em destaque no meio ("lim … =" numa linha e o resto na outra): a visão leria a segunda
      // metade sem a abertura do `\\[` e devolveria um `\\]` sobrando.
      const isDisplay = (entry: { band: Band }) => {
        const m = marginsOfBand(entry.band);
        return entry.band.x0 >= m.left + 28 && entry.band.x1 <= m.right - 30;
      };
      for (let start = 0; start < rendered.length; ) {
        let end = Math.min(rendered.length, start + WINDOW);
        while (end < rendered.length && end < start + WINDOW + 6 && isDisplay(rendered[end - 1]!) && isDisplay(rendered[end]!)) end++;
        // Uma matriz grande (a de blocos 2×2 de uma página inteira) é lida inteira: cortada no meio, a visão devolve duas matrizes sem fechar.
        while (end < rendered.length && matrixBands.has(rendered[end - 1]!.band) && matrixBands.has(rendered[end]!.band)) end++;
        const items = rendered.slice(start, end);
        windows.push({ items, failed: items.some(failedOf) });
        start = end;
      }
    } else windows.push({ items: rendered, failed: false });
    const runs: { items: typeof rendered; failed: boolean }[] = [];
    for (const window of windows) {
      const last = runs.at(-1);
      if (last && !window.failed && !last.failed) last.items.push(...window.items);
      else runs.push({ items: [...window.items], failed: window.failed });
    }
    for (const run of runs) {
      const text = renderText(run.items.map((e) => e.view), true);
      if (text.plain.replace(/\s+/g, "").length < 3 && !run.failed) continue;
      const slices = new Map<number, Extent>();
      for (const e of run.items) grow(slices, pageOfBand(e.band), e.band);
      const first = run.items[0]!.band;
      const needsMath = run.failed;
      const reasons = run.failed ? [`a geometria não explica ${run.items.filter(failedOf).length} faixa(s) (${run.items.filter(failedOf).map((e) => e.view.reason ?? "ilegível").join(", ")}): a visão lê o recorte`] : [];
      drafts.push(
        base({
          key: uniqueKey(`CONTENT:${pageOfBand(first)}:${++contentCount}`),
          parentKey: current.parentKey,
          kind: "CONTENT",
          pageNumber: pageOfBand(first),
          regions: regionsOf(slices, geometry),
          text: text.plain,
          latex: needsMath ? null : text.latex,
          needsMath,
          confidenceParts: { pattern: 0.9, layout: needsMath ? 0.6 : 0.92, continuity: 0.9 },
          evidence: [
            current.kind === "example" ? "exemplo, do rótulo \"Exemplo N.\" até o próximo rótulo" : "parágrafo de teoria",
            needsMath ? "prosa e conta lidas do recorte (a camada traz os trechos, mas não a ordem da conta)" : "texto da camada e conta refeita pela geometria dos glifos",
            ...reasons.map((reason) => `visão: ${reason}`),
          ],
          metadata: { visionPrompt: `${dialect.promptKey ?? "elon"}-teoria`, digitalGuard: 1 },
        }),
      );
    }
  };

  const startParagraph = (kind: Paragraph["kind"]) => {
    flushParagraph();
    paragraph = { kind, bands: [], pages: [], parentKey: currentParent() };
  };

  // ---- Os títulos ----
  const openChapter = (page: number, opening: Opening) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`CHAPTER:${opening.number}`);
    const slices = new Map<number, Extent>();
    grow(slices, page, opening.rect);
    chapter = { key, number: opening.number };
    section = null;
    mode = "theory";
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: `Capítulo ${opening.number}`,
        number: String(opening.number),
        title: opening.title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: `Capítulo ${opening.number} ${opening.title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: 0.95 },
        evidence: [dialect.openingEvidence],
      }),
    );
  };

  const openSection = (page: number, number: string, title: string, rect: Rect) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`SECTION:${chapter?.number ?? 0}.${number}`);
    const exercises = /^Exerc[ií]cios$/.test(title);
    section = { key, number, exercises };
    mode = exercises ? "exercises" : "theory";
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    drafts.push(
      base({
        key,
        parentKey: chapter?.key ?? null,
        kind: "SECTION",
        originalLabel: number,
        number,
        title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: `${number} ${title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: [dialect.sectionEvidence],
      }),
    );
  };

  // ---- Exercícios ----
  const openGroup = (page: number, code: string, title: string, rect: Rect) => {
    flushParagraph();
    closeGroup();
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    group = { key: uniqueKey(`GROUP:${code}`), code, title, parentKey: section?.key ?? chapter?.key ?? null, slices, firstPage: page, items: [] };
    item = null;
    mode = "exercises";
  };

  function closeGroup() {
    const closing = group;
    group = null;
    item = null;
    if (!closing || closing.items.length === 0) return;
    const numbers = closing.items.map((entry) => entry.number);
    const gaps = numbers.some((n, i) => i > 0 && n <= numbers[i - 1]!);
    const label = `Exercícios ${closing.code}`;
    drafts.push(
      base({
        key: closing.key,
        parentKey: closing.parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: label,
        number: closing.code,
        title: closing.title === "" ? label : closing.title,
        pageNumber: closing.firstPage,
        regions: regionsOf(closing.slices, geometry),
        text: closing.title === "" ? label : `${label}: ${closing.title}`,
        confidenceParts: { pattern: 0.95, continuity: gaps ? 0.6 : 0.95 },
        evidence: [gaps ? `itens ${numbers[0]}…${numbers.at(-1)} fora de ordem: confira` : `${numbers.length} itens, de ${numbers[0]} a ${numbers.at(-1)}`],
        metadata: { exercise: closing.code },
      }),
    );
    for (const entry of closing.items) {
      drafts.push(questionOf(closing, entry));
      drafts.push(...entry.figures);
    }
  }

  /** Tira o "N." do começo da faixa do item: o número vai no rótulo, não no enunciado. */
  function withoutNumber(band: Band): Band {
    let removed = false;
    let dotPending = false;
    const spans = [...band.spans].sort((a, b) => a.x0 - b.x0).map((s) => {
      if (s.text.trim() === "") return s;
      if (!removed) {
        removed = true;
        const text = s.text.replace(dialect.itemPrefix, "$1");
        // O número sem o ponto ("11.2" e, no trecho seguinte, ". Use o…"): o ponto sobra no começo do próximo trecho.
        dotPending = text.trim() === "";
        return { ...s, text };
      }
      if (dotPending) {
        dotPending = false;
        return { ...s, text: s.text.replace(/^(\s*)\.\s*/, "$1") };
      }
      return s;
    });
    const copy = { ...band, spans };
    if (matrixBands.has(band)) matrixBands.add(copy);
    return copy;
  }

  function questionOf(owner: GroupAcc, entry: ItemAcc): DraftItem {
    const bands = entry.bands.map((band, index) => (index === 0 ? withoutNumber(band) : band));
    entry.bands.forEach((band, index) => bandPage.set(bands[index]!, entry.bandPages[index]!));
    const views = renderBands(bands);
    const empty = views.every((v) => v.plain.trim() === "");
    const text = renderText(views, false);
    const failed = !empty && views.some((v) => v.failed || hasUnreadable(v.plain));
    const label = dialect.labelOf && chapter ? dialect.labelOf(chapter.number, entry.number) : `${entry.number}.`;
    return base({
      key: entry.key,
      parentKey: owner.key,
      kind: "QUESTION",
      originalLabel: label,
      number: label.replace(/\.$/, ""),
      pageNumber: entry.pageNumber,
      regions: regionsOf(entry.slices, geometry),
      text: `${label} ${text.plain}`.trim(),
      latex: failed || empty ? null : `${label} ${text.latex}`.trim(),
      needsMath: failed,
      confidenceParts: { pattern: 0.92, layout: failed ? 0.6 : empty ? 0.7 : 0.92, continuity: 0.95 },
      evidence: [
        entry.continued ? "item que atravessa a página" : "item numerado \"N.\" no bloco de exercícios da seção",
        empty
          ? "só o número: o enunciado é a figura"
          : failed
            ? `visão: a geometria do item não se explica (${views.map((v) => v.reason).filter((r) => r).join(", ") || "ilegível"}): a visão lê o recorte`
            : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        exercise: owner.code,
        visionPrompt: `${dialect.promptKey ?? "elon"}-item${dialect.continuationPrompt && regionsOf(entry.slices, geometry).length > 1 ? "-cont" : ""}`,
        digitalGuard: 1,
        // O livro não imprime a resposta no item: as sugestões vão ao capítulo final.
        answerless: 1,
        ...(dialect.continuationPrompt ? { strictCoverage: 1 } : {}),
        ...(failed ? { captureNeedsVision: 1 } : {}),
      },
    });
  }

  // ---- As páginas ----
  for (const page of pages) {
    const read = readElonPage(page, dialect.header);
    const opening = dialect.opening(read);
    if (opening) openChapter(page.pageNumber, opening);
    if (chapter === null) continue;
    const taken = new Set<TextSpan>(opening?.spans ?? []);
    // As figuras (desenho ou imagem de verdade, não o filete): o que está dentro delas é da figura, não do texto (ADR 0005).
    const figures = figuresOf(page, dialect.figureLabels ? read.spans : undefined);
    const inFigure = (s: TextSpan): boolean => {
      const cx = (s.x0 + s.x1) / 2;
      const cy = s.baseline - s.size * 0.3;
      return (s.text.trim().length <= 14 || s.size < 9.4) && figures.some((f) => cx >= f.x0 - 3 && cx <= f.x1 + 3 && cy >= f.y0 - 3 && cy <= f.y1 + 3);
    };
    const body = read.spans.filter((s) => !taken.has(s) && !inFigure(s));
    const bars = barsOf(page.pageNumber);
    const bands = stewartBands(body, bars);
    for (const band of bands) bandPage.set(band, page.pageNumber);
    if (dialect.matrices) {
      const regions = delimiterRegions(read.spans);
      for (const band of bands) if (regions.some((region) => overlapsRegion(band, region))) matrixBands.add(band);
    }
    let nextFigure = 0;
    const placeFigures = (before: number) => {
      while (nextFigure < figures.length && figures[nextFigure]!.y0 <= before) {
        const figure = figures[nextFigure++]!;
        const owner = mode === "exercises" && item !== null ? item : null;
        if (owner === null) flushParagraph();
        const slices = new Map<number, Extent>();
        grow(slices, page.pageNumber, figure);
        const draft = base({
          key: uniqueKey(`FIGURE:p${page.pageNumber}:${Math.round(figure.y0)}`),
          parentKey: owner !== null ? owner.key : currentParent(),
          kind: "FIGURE",
          pageNumber: page.pageNumber,
          regions: regionsOf(slices, geometry).map((region) => ({ ...region, role: "ILLUSTRATION" as const })),
          text: "",
          confidenceParts: { layout: 0.85, pattern: 0.7 },
          evidence: ["desenho vetorial do PDF, fora da linha de texto: figura (gráfico ou diagrama)"],
          metadata: { figureKind: "vector" },
        });
        if (owner !== null) owner.figures.push(draft);
        else drafts.push(draft);
      }
    };
    // A margem esquerda e a direita do corpo: as linhas longas dizem onde ele está.
    const margins = dialect.margins?.(read) ?? { left: dialect.left, right: dialect.right };
    bandMargins.set(page.pageNumber, margins);
    const L = margins.left;
    const R = margins.right;
    const headingRe = dialect.sectionHeading ?? SECTION_HEADING;

    for (let index = 0; index < bands.length; index++) {
      const band = bands[index]!;
      placeFigures(band.y0);
      const first = leftmost(band);
      if (!first) continue;
      const plain = plainOf(band.spans).trim();

      // O título da seção: "N Título" em CMSSBX de 12 pt (às vezes em duas linhas).
      if (dialect.exercisesHeading?.(first, plain) && chapter !== null) {
        flushParagraph();
        closeGroup();
        section = null;
        openGroup(page.pageNumber, `${chapter.number}`, "Exercícios", band);
        continue;
      }
      if (dialect.isSectionFont(first) && headingRe.test(plain)) {
        const m = headingRe.exec(plain)!;
        const rect = { x0: band.x0, y0: band.y0, x1: band.x1, y1: band.y1 };
        const parts: TextSpan[] = [...band.spans];
        for (let k = index + 1; k < bands.length; k++) {
          const next = bands[k]!;
          const f = leftmost(next);
          if (!f || !dialect.isSectionFont(f) || headingRe.test(plainOf(next.spans).trim()) || /^\d/.test(plainOf(next.spans).trim())) break;
          parts.push(...next.spans);
          rect.y1 = next.y1;
          rect.x1 = Math.max(rect.x1, next.x1);
          index = k;
        }
        const whole = titleOf(parts);
        const title = dialect.sectionHeading ? (dialect.sectionHeading.exec(whole)?.[2] ?? whole) : whole.replace(/^\d{1,2}\s*/, "");
        openSection(page.pageNumber, m[1]!, title, rect);
        continue;
      }

      if (mode === "exercises") {
        const heading = dialect.groupHeading?.(first, plain) ?? null;
        if (heading) {
          openGroup(page.pageNumber, `${chapter.number}.${heading.code}`, heading.title, band);
          continue;
        }
        const start = dialect.itemNumber(first.text.trim(), chapter.number);
        const [itemLo, itemHi] = dialect.itemX ?? [4, 28];
        if (start !== null && first.x0 < L + itemHi && (dialect.itemX ? first.x0 >= L + itemLo : first.x0 > L + itemLo)) {
          if (group === null) openGroup(page.pageNumber, `${chapter.number}`, "", band);
          const number = start;
          item = { key: uniqueKey(`QUESTION:${group!.code}:${number}`), number, figures: [], pageNumber: page.pageNumber, bands: [band], bandPages: [page.pageNumber], slices: new Map(), continued: false };
          grow(item.slices, page.pageNumber, band);
          group!.items.push(item);
          grow(group!.slices, page.pageNumber, band);
          continue;
        }
        if (item !== null && group !== null) {
          if (item.pageNumber !== page.pageNumber && item.bands.at(-1) !== undefined && pageOfBand(item.bands.at(-1)!) !== page.pageNumber) item.continued = true;
          item.bands.push(band);
          item.bandPages.push(page.pageNumber);
          grow(item.slices, page.pageNumber, band);
          grow(group.slices, page.pageNumber, band);
        }
        continue;
      }

      // A teoria. O texto de corpo pequeno solto (nota de rodapé, legenda de figura) não é teoria.
      if (band.size < 9.4 && !(band.x1 - band.x0 > 150)) continue;
      const labelled = isBoldFace(first) && LABEL_START.test(first.text.trim());
      const display = band.x0 >= L + 28 && band.x1 <= R - 30;
      const previous = paragraph?.bands.at(-1) ?? null;
      const prevShort = previous !== null && previous.x1 < R - 22;
      const prevDisplay = previous !== null && previous.x0 >= L + 28 && previous.x1 <= R - 30;
      const indented = band.x0 >= L + 8;
      // As linhas de uma matriz alta são do mesmo parágrafo: cada uma, sozinha, virava um item e a visão lia "uma linha vertical preta".
      const insideMatrix = previous !== null && matrixBands.has(band) && matrixBands.has(previous);
      const fresh = paragraph === null || labelled || (!display && !insideMatrix && (prevDisplay ? indented : prevShort && (indented || band.x0 <= L + 3)));
      if (fresh) startParagraph(labelled && /^Exemplos?\b/.test(first.text.trim()) ? "example" : "text");
      paragraph!.bands.push(band);
      paragraph!.pages.push(page.pageNumber);
    }
    placeFigures(Number.POSITIVE_INFINITY);
  }
  flushParagraph();
  closeGroup();
  return drafts;
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookElonAnaliseV1: CaptureProfile = {
  id: "book-elon-analise-v1",
  version: 1,
  label: "Elon Lages Lima — Análise Real",
  documentKind: "BOOK",
  description:
    'A Análise Real de Elon Lages Lima (IMPA), volumes 1 a 3, lida do PDF digital: capítulos, seções "N Título" com a teoria (teoremas, exemplos e demonstrações) como corpo, a seção final "N Exercícios" com um bloco "Seção k" e um QUESTION por número (partes (a), (b)… no enunciado). Acentos do TeX compostos e o "\\not" resolvido (`elon-layout.ts`); a conta refeita pela geometria dos glifos.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: as assinaturas que o livro tem página após página — o número do capítulo em CMSSBX de 24,8 pt, o título de
    seção em CMSSBX de 12 pt e os rótulos "Teorema N." em CMBX.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => CHAPTER_FONT.test(s.fontName) && s.size >= 22 && /^\d{1,2}$/.test(s.text.trim()))) capitulos++;
      secoes += spans.filter((s) => CHAPTER_FONT.test(s.fontName) && s.size >= 11.5 && s.size <= 12.6).length;
      rotulos += spans.filter((s) => /^CMBX/.test(s.fontName) && LABEL_START.test(s.text.trim())).length;
    }
    return {
      score: Math.min(1, (capitulos * 4 + Math.min(secoes, paginas) + Math.min(rotulos, paginas * 2)) / (paginas * 1.5)),
      evidence: `${capitulos} aberturas de capítulo em CMSSBX, ${secoes} títulos de seção e ${rotulos} rótulos de teorema em CMBX em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  decodeSpanText: decodeElonText,

  zones: zonesOf,

  buildItems: (pages) => buildElonItems(pages, ANALISE_REAL),

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Análise Real de Elon Lages Lima em PDF digital, em português: capítulo (CHAPTER), seção "N Título" (SECTION), bloco de exercícios "Seção k" (EXERCISE_GROUP) e exercício numerado (QUESTION).',
    ),
};
