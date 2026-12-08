import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import type { Graphic, PageModel, TextSpan } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { decodeStewartText } from "../stewart-symbols";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { extentOf, isBold, joinText, plainOf, rereadAfterHyphen, type Band, type Rect, type Rendered } from "./algebra-layout";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";
import { centerX, centerY, figureDraft, placeFigures } from "./digital-figures";
import { readStewartPage, renderStewart, stewartBands, tidyLatex, type Mark, type StewartPage, type StewartPlot, type StewartTable } from "./stewart-layout";
import { insertAt, tableContentDraft } from "./digital-tables";
import { MARGIN_TITLE, isMarginNote, marginClusters, marginLatex } from "./digital-margin";

/**
 * `book-stewart-calculo-v1` — o *Cálculo* de James Stewart, 7ª edição em português (Cengage), volumes 1 e 2, lido
 * do **PDF digital** (Acrobat Distiller, ~2.000 caracteres por página, sem imagem de página).
 *
 * A fonte de matemática do livro (MathematicalPi, Beacon, Grk, TECHMath-Mix) troca os símbolos por outros
 * caracteres — "f 共x兲 苷 x 5 ⫺ 5x ⫹ 3" é f(x) = x⁵ − 5x + 3 —, e a tabela de tradução está em `stewart-symbols.ts`
 * (ligada em `decodeSpanText`). O texto é exato; a conta é refeita pela geometria dos glifos (`spatial-math.ts`).
 *
 * O livro: capítulo (`CHAPTER`), seção "N.M" (`SECTION`), subtítulo de 11 pt e rótulo "EXEMPLO k" (`SUBSECTION`),
 * teoria e resolução em parágrafos (`CONTENT`), e o bloco de exercícios (`EXERCISE_GROUP`) com um `QUESTION` por
 * número. A **chave** do exercício é capítulo.seção + número (+ letra da subquestão, que nasce depois da aprovação,
 * ADR 0012): "QUESTION:1.2:5" é o exercício 5 da seção 1.2, e sua parte (b) vira "1.2.5.b" no acervo.
 *
 * Fora da seção numerada, o capítulo tem a **Revisão** (Verificação de Conceitos, Testes Verdadeiro-Falso,
 * Exercícios) e os **Problemas Quentes**; a chave usa o código da parte: "1.VC", "1.VF", "1.RE", "1.PQ".
 *
 * O livro imprime as respostas dos exercícios **ímpares** no apêndice — outro perfil
 * (`book-stewart-calculo-respostas-v1`), cuja chave é a mesma.
 *
 * **As figuras** (gráficos, diagramas e tabelas desenhadas) saem como `FIGURE` (ADR 0005), ligadas ao exercício a que
 * pertencem — o gráfico fica ao lado do número ou logo abaixo do enunciado — ou, na teoria, ao título que as contém,
 * na posição em que o livro as imprime. O rótulo de eixo e a legenda ("FIGURA 3") vão com a figura, e não com o texto.
 *
 * **A margem lateral** (notas, "TEC", biografias, rótulos das propriedades) entra como `CONTENT` "Nota de margem" (chave
 * `MARGIN:`), ligado à seção, na posição da página (`digital-margin.ts`). As tabelas desenhadas saem em `tabular`, no lugar
 * que a página as imprime (`digital-tables.ts`), e só a que a leitura não explica fica como `FIGURE`.
 *
 * Fora do escopo, declarado: os apêndices, a página de referência e o índice remissivo. Zonas `skip`.
 */

const FRONT_LABEL = "Capa e introdução";
const APPENDIX_LABEL = "Apêndices";
const ANSWERS_LABEL = "Respostas dos exercícios ímpares";
const INDEX_LABEL = "Índice remissivo e páginas de referência";

const bigText = (page: PageModel, pattern: RegExp, min: number): boolean =>
  page.lines.some((line) => line.spans.some((span) => span.size >= min && span.baseline > 38 && pattern.test(span.text.trim())));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const body = pages.find((page) => readStewartPage(page).opening);
  if (body && body.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (body) zones.push({ label: "Texto", from: body.pageNumber });
  const afterBody = (page: PageModel): boolean => body !== undefined && page.pageNumber > body.pageNumber;
  const appendix = pages.find((page) => afterBody(page) && bigText(page, /^Ap[êe]ndices$/i, 28));
  const answers = pages.find((page) => afterBody(page) && bigText(page, /^Respostas para os Exerc[ií]cios [ÍI]mpares$/i, 13.5));
  const index = pages.find((page) => afterBody(page) && bigText(page, /^[ÍI]ndice Remissivo$/i, 28));
  if (appendix) zones.push({ label: APPENDIX_LABEL, from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (index) zones.push({ label: INDEX_LABEL, from: index.pageNumber, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// Pequenos auxiliares
// ---------------------------------------------------------------------------------------------

const PAD_X = 3;
const PAD_Y = 2;

function regionsOf(slices: ReadonlyMap<number, Extent>, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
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

function grow(target: Map<number, Extent>, pageNumber: number, rect: Rect): void {
  const current = target.get(pageNumber);
  target.set(
    pageNumber,
    current
      ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) }
      : extentOf(rect),
  );
}

/** O trecho que a camada deixou ilegível: o decodificador o marca na área privada (U+F8FF), ou o U+FFFD. */
const hasUnreadable = (text: string): boolean => /[-�]/u.test(text);

/** O texto que sobra de uma faixa que a geometria não explicou. */
const PART_NAMES = { VC: "Verificação de Conceitos", VF: "Testes Verdadeiro-Falso", RE: "Exercícios", PQ: "Problemas Quentes" } as const;

// ---------------------------------------------------------------------------------------------
// O percurso
// ---------------------------------------------------------------------------------------------

interface ItemAcc {
  readonly number: number;
  readonly pageNumber: number;
  readonly pages: Map<number, TextSpan[]>;
  readonly slices: Map<number, Extent>;
  continued: boolean;
  instruction: string;
  /** Os gráficos do item: ao lado do número ou logo abaixo do enunciado. */
  readonly plots: { readonly pageNumber: number; readonly plot: StewartPlot }[];
  /** As tabelas do item, em `tabular`: entram no enunciado onde a página as imprime. */
  readonly tables: { readonly pageNumber: number; readonly table: StewartTable }[];
}

interface GroupAcc {
  readonly key: string;
  /** "1.2", "1.VC", "1.VF", "1.RE", "1.PQ": o código que a resposta do apêndice leva. */
  readonly code: string;
  readonly label: string;
  readonly parentKey: string | null;
  readonly slices: Map<number, Extent>;
  readonly firstPage: number;
  readonly items: ItemAcc[];
  /** As instruções de faixa ("47–48 Faça o esboço…"), com o intervalo. */
  readonly ranges: { lo: number; hi: number; spans: TextSpan[]; page: number }[];
}

interface Paragraph {
  readonly kind: "text" | "example";
  readonly bands: Band[];
  readonly pages: number[];
  readonly parentKey: string | null;
}

const ITEM_MARKER = /^(\d{1,3})\.$/;
const RANGE_MARKER = /^(\d{1,3})\s*[–-]\s*(\d{1,3})$/;
const isMarkerFont = (s: TextSpan): boolean => isBold(s) && s.size >= 8 && s.size <= 9.4 && /^UniversLTStd-B/.test(s.fontName);

const COLUMN_SPLIT = 299;
/** A largura do corpo do texto, para a proporção em que a figura entra no LaTeX. */
const BODY_WIDTH = 510;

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

  const reads = new Map<number, StewartPage>();
  for (const page of pages) reads.set(page.pageNumber, readStewartPage(page));

  let chapter = null as { key: string; number: number } | null;
  let section = null as { key: string; code: string } | null;
  let subsection = null as { key: string } | null;
  /** Em que parte do capítulo estamos: define o que um "Exercícios" e um item numerado são. */
  let mode: "theory" | "exercises" = "theory";
  let group = null as GroupAcc | null;
  let paragraph = null as Paragraph | null;
  let contentCount = 0;
  const bandPage = new Map<Band, number>();
  const pageOfBand = (band: Band): number => bandPage.get(band) ?? 0;
  const barsOf = (pageNumber: number): readonly Graphic[] => reads.get(pageNumber)?.bars ?? [];

  const currentParent = (): string | null => subsection?.key ?? section?.key ?? chapter?.key ?? null;
  /** As figuras da teoria: vão para o lugar do livro no fim, quando todos os parágrafos já existem. */
  /** Os gráficos que um exercício já levou, por página: a teoria não os repete. */
  const claimedPlots = new Map<number, Set<StewartPlot | StewartTable>>();
  const theoryFigures: { draft: DraftItem; rect: Rect; page: { width: number; height: number } }[] = [];

  /** O item `FIGURE` de um gráfico da página `read`, ligado a `parentKey`. */
  const figureOf = (read: StewartPage, plot: StewartPlot, parentKey: string | null, evidence: string): DraftItem =>
    figureDraft({
      key: uniqueKey(`FIGURE:p${read.pageNumber}:${Math.round(plot.spot.rect.y0)}:${Math.round(plot.spot.rect.x0)}`),
      parentKey,
      pageNumber: read.pageNumber,
      page: { width: read.width, height: read.height },
      spot: plot.spot,
      bodyWidth: BODY_WIDTH,
      caption: plot.caption,
      evidence,
    });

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
    return { plain: plainLines.join("\n"), latex: tidyLatex(latexLines.join("\n")) };
  }

  const flushParagraph = () => {
    const current = paragraph;
    paragraph = null;
    if (!current || current.bands.length === 0) return;
    const rendered = current.bands.map((band) => ({ band, view: renderStewart(band, barsOf(pageOfBand(band))) }));
    // A palavra partida no fim da linha: a outra metade, no começo da seguinte, também é texto.
    rereadAfterHyphen(rendered, (band, broken) => renderStewart(band, barsOf(pageOfBand(band)), broken));
    // Uma faixa que a geometria não explica vira um item à parte, com o recorte apertado nela.
    const runs: { items: typeof rendered; failed: boolean }[] = [];
    for (const entry of rendered) {
      const failed = entry.view.failed || hasUnreadable(entry.view.plain);
      const last = runs.at(-1);
      if (last && failed === last.failed) last.items.push(entry);
      else runs.push({ items: [entry], failed });
    }
    for (const run of runs) {
      const text = renderText(run.items.map((e) => e.view), true);
      if (text.plain.replace(/\s+/g, "").length < 3 && !run.failed) continue;
      const slices = new Map<number, Extent>();
      for (const e of run.items) grow(slices, pageOfBand(e.band), e.band);
      const first = run.items[0]!.band;
      const needsMath = run.failed;
      const reasons = run.failed ? [`a geometria da faixa não se explica (${run.items.map((e) => e.view.reason ?? "ilegível").join(", ")}): a visão lê o recorte`] : [];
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
            current.kind === "example" ? "exemplo resolvido, do rótulo \"EXEMPLO k\" até o título seguinte" : "parágrafo de teoria",
            needsMath ? "prosa e conta lidas do recorte (a camada de texto traz os trechos, mas não a ordem da conta)" : "texto da camada e conta refeita pela geometria dos glifos",
            ...reasons.map((reason) => `visão: ${reason}`),
          ],
          metadata: { visionPrompt: "stewart-teoria", digitalGuard: 1 },
        }),
      );
    }
  };

  const startParagraph = (kind: Paragraph["kind"]) => {
    flushParagraph();
    paragraph = { kind, bands: [], pages: [], parentKey: currentParent() };
  };

  // ---- Os títulos ----
  const openChapter = (page: number, number: number, title: string, rect: Rect) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`CHAPTER:${number}`);
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    chapter = { key, number };
    section = null;
    subsection = null;
    mode = "theory";
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: `Capítulo ${number}`,
        number: String(number),
        title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: `Capítulo ${number} ${title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: 0.95 },
        evidence: ["abertura de capítulo: o número em 60 pt e o título em 30 pt"],
      }),
    );
  };

  const openSection = (page: number, code: string, number: string | null, title: string, rect: Rect, evidence: string, label: string | null = number) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`SECTION:${code}`);
    section = { key, code };
    subsection = null;
    mode = "theory";
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    drafts.push(
      base({
        key,
        parentKey: chapter?.key ?? null,
        kind: "SECTION",
        originalLabel: label,
        number,
        title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: [number, title].filter((p) => p !== null).join(" "),
        confidenceParts: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: [evidence],
      }),
    );
  };

  const openSubsection = (page: number, title: string, rect: Rect, evidence: string) => {
    flushParagraph();
    // Nos Problemas Quentes o exemplo ("EXEMPLO 1") abre a seção e os problemas vêm depois, no mesmo bloco.
    if (!/\.(?:PQ|PS)$/.test(section?.code ?? "")) closeGroup();
    const key = uniqueKey(`SUBSECTION:${page}:${++contentCount}`);
    subsection = { key };
    mode = "theory";
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    drafts.push(
      base({
        key,
        parentKey: section?.key ?? chapter?.key ?? null,
        kind: "SUBSECTION",
        title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: title,
        confidenceParts: { pattern: 0.85, typography: 0.9, layout: 0.9 },
        evidence: [evidence],
      }),
    );
  };

  // ---- Exercícios ----
  const openGroup = (page: number, code: string, label: string, rect: Rect, parentKey: string | null) => {
    flushParagraph();
    closeGroup();
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    group = { key: uniqueKey(`GROUP:${code}`), code, label, parentKey, slices, firstPage: page, items: [], ranges: [] };
    mode = "exercises";
  };

  function closeGroup() {
    const closing = group;
    group = null;
    if (!closing || closing.items.length === 0) return;
    const numbers = closing.items.map((item) => item.number);
    const gaps = numbers.some((n, i) => i > 0 && n <= numbers[i - 1]!);
    drafts.push(
      base({
        key: closing.key,
        parentKey: closing.parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: closing.label,
        number: closing.code,
        title: closing.label,
        pageNumber: closing.firstPage,
        regions: regionsOf(closing.slices, geometry),
        text: closing.label,
        confidenceParts: { pattern: 0.95, continuity: gaps ? 0.6 : 0.95 },
        evidence: [gaps ? `itens ${numbers[0]}…${numbers.at(-1)} fora de ordem: confira` : `${numbers.length} itens, de ${numbers[0]} a ${numbers.at(-1)}`],
        metadata: { exercise: closing.code },
      }),
    );
    for (const range of closing.ranges) {
      const all = stewartBands(range.spans, barsOf(range.page));
      // O enunciado do intervalo é prosa que volta à margem da coluna; o que fica à direita (limite de integral, ramo de
      // função por partes, fração do primeiro item) é do item de baixo, e não da instrução.
      const margin = Math.min(...all.map((band) => band.x0));
      const bands = all.filter((band, index) => index === 0 || band.x0 <= margin + 4);
      const views = bands.map((band) => renderStewart(band, barsOf(range.page)));
      const text = joinText(views.map((v) => v.plain));
      for (const item of closing.items) if (item.number >= range.lo && item.number <= range.hi) item.instruction = text;
    }
    for (const item of [...closing.items].sort((a, b) => a.number - b.number)) {
      const question = questionOf(closing, item);
      drafts.push(question);
      for (const { pageNumber, plot } of item.plots) {
        const read = reads.get(pageNumber)!;
        drafts.push(figureOf(read, plot, question.key, "gráfico do exercício: ao lado do número ou logo abaixo do enunciado"));
      }
    }
  }

  function questionOf(owner: GroupAcc, item: ItemAcc): DraftItem {
    const entries: { band: Band; view: Rendered }[] = [];
    // Duas colunas: o item que passa da esquerda para a direita lê a coluna inteira antes da outra.
    const single = /\.(?:PQ|PS)$/.test(owner.code);
    const columnOf = (band: Band): number => (!single && band.x0 >= COLUMN_SPLIT ? 1 : 0);
    for (const pageNumber of [...item.pages.keys()].sort((a, b) => a - b)) {
      const bars = barsOf(pageNumber);
      const bands = stewartBands(item.pages.get(pageNumber)!, bars).sort((a, b) => columnOf(a) - columnOf(b) || a.y0 - b.y0 || a.x0 - b.x0);
      const rendered = bands.map((band) => {
        bandPage.set(band, pageNumber);
        return { band, view: renderStewart(band, bars) };
      });
      // A tabela entra no enunciado onde a página a imprime, e o texto dela já saiu da leitura da página.
      for (const { table, pageNumber: tablePage } of item.tables.filter((t) => t.pageNumber === pageNumber).sort((a, b) => a.table.table.rect.y0 - b.table.table.rect.y0)) {
        const rect = table.table.rect;
        const at = insertAt(rendered.map((e) => ({ rect: e.band, column: columnOf(e.band) })), rect, !single && rect.x0 >= COLUMN_SPLIT ? 1 : 0);
        const band: Band = { spans: [], x0: rect.x0, x1: rect.x1, y0: rect.y0, y1: rect.y1, baseline: rect.y1, size: 8.3 };
        bandPage.set(band, tablePage);
        rendered.splice(at, 0, { band, view: { plain: table.tabular.plain, latex: table.tabular.latex, onlyMath: false, failed: false, result: false } });
      }
      entries.push(...rendered);
    }
    // A palavra partida no fim da linha ("tan-" / "gente"): a metade de baixo também é texto, e não o nome da função.
    rereadAfterHyphen(entries, (band, broken) => renderStewart(band, barsOf(pageOfBand(band)), broken));
    const views = entries.map((entry) => entry.view);
    // Item sem nada depois do número: o conteúdo é desenho (o gráfico do exercício) e quem lê é a visão.
    const empty = views.every((v) => v.plain.trim() === "");
    const text = renderText(views, false);
    // "(x) = ln …": a letra da função (g, h em Beacon) ficou noutra faixa da linha, e o texto sai sem ela, sem acusar falha.
    const missingLetter = /^\s*\(\p{L}\)\s*[=,]/u.test(text.plain);
    const failed = !empty && (missingLetter || views.some((v) => v.failed || hasUnreadable(v.plain)));
    const label = `${item.number}.`;
    return base({
      key: uniqueKey(`QUESTION:${owner.code}:${item.number}`),
      parentKey: owner.key,
      kind: "QUESTION",
      originalLabel: label,
      number: String(item.number),
      pageNumber: item.pageNumber,
      regions: regionsOf(item.slices, geometry),
      text: `${label} ${text.plain}`.trim(),
      latex: failed || empty ? null : `${label} ${text.latex}`.trim(),
      needsMath: failed,
      confidenceParts: { pattern: 0.92, layout: failed ? 0.6 : empty ? 0.7 : 0.92, continuity: 0.95 },
      evidence: [
        item.continued ? "item que atravessa a coluna ou a página" : "item numerado em negrito (Univers de 8,5 pt), em duas colunas",
        empty
          ? "só o número: o enunciado é a figura (ou o item está no enunciado de faixa, ex.: 7–10)"
          : failed
            ? `visão: a geometria do item não se explica (${missingLetter ? "falta a letra da função" : views.map((v) => v.reason).filter((r) => r).join(", ") || "ilegível"}): a visão lê o recorte`
            : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        exercise: owner.code,
        ...(item.instruction === "" ? {} : { instruction: item.instruction }),
        visionPrompt: "stewart-item",
        digitalGuard: 1,
        // O livro não imprime a resposta no item (as ímpares vão ao apêndice): um "R." na visão é invenção.
        answerless: 1,
        ...(failed ? { captureNeedsVision: 1 } : {}),
      },
    });
  }

  /** Os itens de uma região de exercícios de uma página: duas colunas, da esquerda para a direita. */
  /**
   * O texto de uma coluna só (Problemas Quentes e Princípios): o corpo de 9 pt e os números dos itens, sem as notas de
   * margem (corpo menor). O expoente e o índice (5,4 pt, 3,2 pt) são corpo menor também, mas estão colados ao texto
   * de 9 pt: ficam, e as notas de margem, que não encostam em nada, saem.
   */
  function singleColumnContent(read: StewartPage, spans: readonly TextSpan[]): TextSpan[] {
    const inside = spans.filter((s) => s.x1 >= read.body.left - 12 && s.x0 <= read.body.right + 12);
    const kept = inside.filter((s) => s.size > 8.6 || isMarkerFont(s));
    const scripts: TextSpan[] = [];
    for (let pass = 0; pass < 3; pass++) {
      for (const s of inside) {
        if (kept.includes(s) || scripts.includes(s) || s.size >= 7) continue;
        if ([...kept, ...scripts].some((b) => Math.abs(b.baseline - s.baseline) <= 7 && s.x0 >= b.x0 - 1 && s.x0 <= b.x1 + 3)) scripts.push(s);
      }
    }
    return [...kept, ...scripts];
  }

  /** O trecho de corpo normal a que um trecho miúdo (expoente, índice, limite) está colado: o mais próximo na altura. */
  function hostOf(small: TextSpan, among: readonly TextSpan[]): TextSpan | undefined {
    let best: TextSpan | undefined;
    for (const h of among) {
      if (h === small || h.size < 7 || (h.size === small.size && /^[\d,.\-−∞n+π]{1,4}$/.test(h.text.trim()))) continue;
      if (small.x0 > h.x1 + 4 || small.x1 < h.x0 - 4) continue;
      const diff = Math.abs(h.baseline - small.baseline);
      if (diff > (h.size >= 12 ? 14 : 11)) continue;
      // Uma linha de prosa larga só é hospedeira de um expoente da sua própria linha (a "cm 2" do fim dela).
      if (h.x1 - h.x0 > 60 && diff > 6) continue;
      if (best === undefined || diff < Math.abs(best.baseline - small.baseline)) best = h;
    }
    return best;
  }

  function processExercises(read: StewartPage, spans: readonly TextSpan[], top: number, bottom: number) {
    const owner = group;
    if (!owner || spans.length === 0) return;
    const claimed = claimedPlots.get(read.pageNumber) ?? new Set<StewartPlot | StewartTable>();
    claimedPlots.set(read.pageNumber, claimed);
    // Os Problemas Quentes têm uma coluna só, com a margem lateral como a da teoria; os outros exercícios, duas colunas.
    const single = /\.(?:PQ|PS)$/.test(owner.code);
    // A nota de rodapé da lista ("1. As Homework Hints estão disponíveis em…", em 8 pt) também começa por "1." em Univers: não
    // é o item 1, e ela e a legenda do ícone, logo acima, saem do exercício.
    const notes = spans.filter((s) => isMarkerFont(s) && ITEM_MARKER.test(s.text.trim()) && spans.some((t) => t !== s && Math.abs(t.baseline - s.baseline) < 1.5 && t.x0 >= s.x1 && t.x0 <= s.x1 + 10 && t.size >= 7.5 && t.size <= 8.2 && /Times/.test(t.fontName)));
    const noteTop = Math.min(...notes.map((s) => s.baseline));
    const body = Number.isFinite(noteTop) ? spans.filter((s) => !notes.includes(s) && !(s.baseline >= noteTop - 2 && (s.size <= 8.2 || /Beacon/.test(s.fontName)))) : spans;
    const content = single ? singleColumnContent(read, body) : body;
    for (const column of single ? ([0] as const) : ([0, 1] as const)) {
      const inColumn = single ? content : content.filter((s) => (column === 0 ? s.x0 < COLUMN_SPLIT : s.x0 >= COLUMN_SPLIT));
      const markers = inColumn.filter((s) => isMarkerFont(s) && (ITEM_MARKER.test(s.text.trim()) || RANGE_MARKER.test(s.text.trim())));
      const accs = new Map<TextSpan, ItemAcc | { range: GroupAcc["ranges"][number] }>();
      for (const marker of markers) {
        const text = marker.text.trim();
        const range = RANGE_MARKER.exec(text);
        if (range) {
          const entry = { lo: Number.parseInt(range[1]!, 10), hi: Number.parseInt(range[2]!, 10), spans: [] as TextSpan[], page: read.pageNumber };
          owner.ranges.push(entry);
          accs.set(marker, { range: entry });
          continue;
        }
        const number = Number.parseInt(ITEM_MARKER.exec(text)![1]!, 10);
        const acc: ItemAcc = { number, pageNumber: read.pageNumber, pages: new Map(), slices: new Map(), continued: false, instruction: "", plots: [], tables: [] };
        accs.set(marker, acc);
        owner.items.push(acc);
        grow(acc.slices, read.pageNumber, marker);
      }
      const attach = (target: ItemAcc | { range: GroupAcc["ranges"][number] }, span: TextSpan) => {
        if ("range" in target) {
          target.range.spans.push(span);
          return;
        }
        target.pages.set(read.pageNumber, [...(target.pages.get(read.pageNumber) ?? []), span]);
        grow(target.slices, read.pageNumber, span);
      };
      const ordered = [...markers].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
      for (const span of inColumn) {
        if (markers.includes(span)) continue;
        // O numerador de uma fração fica acima da linha do número do item: a linha dele é a da barra logo abaixo.
        const bar = read.bars.find((b) => b.y0 > span.baseline - 1 && b.y0 - span.baseline <= 14 && span.x0 >= b.x0 - 3 && span.x1 <= b.x1 + 3 && b.y1 - b.y0 <= 1.6);
        // O limite da integral e o expoente (corpo 5,4) são do glifo grande a que estão colados, e não da linha em que
        // caem: o limite de cima da integral do item sobe até ~8 pt, e para o enunciado de cima parece resto dele.
        const host = (span.size < 7 || /^[\d,.\-−∞n+π]{1,4}$/.test(span.text.trim())) && !bar ? hostOf(span, inColumn) : undefined;
        const at = bar ? bar.y0 : (host?.baseline ?? span.baseline);
        // Sem glifo grande colado (a cauda de um expoente comprido), o miúdo sobe até ~5 pt da linha do seu número.
        const slack = bar ? 6 : host === undefined && span.size < 7 ? 5.5 : 3;
        const above = ordered.filter((m) => m.baseline - slack <= at);
        // Dois números na mesma linha ("17." e "18." lado a lado): o trecho é do que está mais perto, à esquerda dele.
        const rowBaseline = above.at(-1)?.baseline ?? 0;
        const row = above.filter((m) => Math.abs(m.baseline - rowBaseline) <= 3).sort((a, b) => a.x0 - b.x0);
        const marker = row.length > 1 ? (row.filter((m) => m.x0 <= span.x0 + 2).at(-1) ?? row[0]) : above.at(-1);
        if (marker) {
          attach(accs.get(marker)!, span);
          continue;
        }
        // Antes do primeiro número da coluna: o que sobra do item de cima (da coluna ou da página anterior).
        const previous = owner.items.filter((acc) => !markers.some((m) => accs.get(m) === acc)).at(-1);
        if (previous) {
          previous.continued = true;
          attach(previous, span);
        }
      }
      // Os gráficos desta coluna: o item cujo número está à esquerda do gráfico, ou o último número acima dele.
      const itemMarkers = ordered.filter((m) => !("range" in accs.get(m)!));
      const placed = [...read.plots.map((plot) => ({ plot, rect: plot.spot.rect })), ...read.tables.map((table) => ({ table, rect: table.table.rect }))];
      for (const entry of placed) {
        const r = entry.rect;
        const plot = "plot" in entry ? entry.plot : entry.table;
        if (centerY(r) <= top || centerY(r) > bottom || claimed.has(plot)) continue;
        if (!single && (column === 0) !== (centerX(r) < COLUMN_SPLIT)) continue;
        const beside = itemMarkers
          .filter((m) => m.baseline >= r.y0 - 6 && m.baseline <= r.y0 + 30 && m.x1 <= r.x0 + 4 && r.x0 - m.x1 <= 40)
          .sort((a, b) => b.x1 - a.x1)[0];
        let marker = beside;
        if (!marker) {
          const above = itemMarkers.filter((m) => m.baseline <= r.y0 + 4);
          const rowBase = above.at(-1)?.baseline;
          if (rowBase !== undefined) {
            const row = above.filter((m) => Math.abs(m.baseline - rowBase) <= 3).sort((a, b) => a.x0 - b.x0);
            marker = row.filter((m) => m.x0 <= r.x0 + 20).at(-1) ?? row[0];
          }
        }
        const target = marker ? (accs.get(marker) as ItemAcc) : owner.items.filter((acc) => !markers.some((m) => accs.get(m) === acc)).at(-1);
        if (!target) continue;
        claimed.add(plot);
        if ("plot" in entry) target.plots.push({ pageNumber: read.pageNumber, plot: entry.plot });
        else target.tables.push({ pageNumber: read.pageNumber, table: entry.table });
      }
      if (inColumn.length > 0) for (const s of inColumn) grow(owner.slices, read.pageNumber, s);
    }
  }

  // ---- As páginas ----
  const inRegion = (spans: readonly TextSpan[], top: number, bottom: number): TextSpan[] => spans.filter((s) => s.baseline > top && s.baseline <= bottom);

  /** O texto da teoria de uma região: parágrafos pela indentação depois de linha curta, a conta em destaque à parte. */
  function processTheory(read: StewartPage, spans: readonly TextSpan[], top: number, bottom: number) {
    for (const plot of read.plots) {
      const r = plot.spot.rect;
      if (centerY(r) <= top || centerY(r) > bottom || claimedPlots.get(read.pageNumber)?.has(plot)) continue;
      const parent = currentParent();
      if (parent === null) continue;
      const claimed = claimedPlots.get(read.pageNumber) ?? new Set<StewartPlot | StewartTable>();
      claimedPlots.set(read.pageNumber, claimed);
      claimed.add(plot);
      theoryFigures.push({
        draft: figureOf(read, plot, parent, "gráfico ou diagrama da teoria, na posição em que o livro o imprime"),
        rect: plot.spot.rect,
        page: { width: read.width, height: read.height },
      });
    }
    for (const entry of read.tables) {
      const r = entry.table.rect;
      if (centerY(r) <= top || centerY(r) > bottom || claimedPlots.get(read.pageNumber)?.has(entry)) continue;
      const parent = currentParent();
      if (parent === null) continue;
      const claimed = claimedPlots.get(read.pageNumber) ?? new Set<StewartPlot | StewartTable>();
      claimedPlots.set(read.pageNumber, claimed);
      claimed.add(entry);
      theoryFigures.push({
        draft: tableContentDraft({
          key: uniqueKey(`TABLE:p${read.pageNumber}:${Math.round(r.y0)}:${Math.round(r.x0)}`),
          parentKey: parent,
          pageNumber: read.pageNumber,
          page: { width: read.width, height: read.height },
          table: entry.table,
          tabular: entry.tabular,
          evidence: "tabela da teoria, na posição em que o livro a imprime",
        }),
        rect: r,
        page: { width: read.width, height: read.height },
      });
    }
    // A margem lateral ("TEC Em Visual 2.1, você pode ver como…", os destaques ao lado do texto): cada nota é um item de corpo
    // à parte, na posição em que a página a imprime. O que é do corpo fica com a teoria, na faixa abaixo.
    const aside = spans.filter((s) => s.text.trim() !== "" && (s.x1 < read.body.left - 12 || s.x0 > read.body.right + 12) && s.baseline > top && s.baseline <= bottom);
    for (const cluster of marginClusters(aside)) {
      const parent = currentParent();
      if (parent === null) break;
      const bands = stewartBands(cluster, []);
      const views = bands.map((band) => renderStewart(band, []));
      const plain = joinText(views.map((v) => v.plain));
      if (!isMarginNote(plain)) continue;
      const failed = views.some((v) => v.failed || hasUnreadable(v.plain));
      const slices = new Map<number, Extent>();
      for (const s of cluster) grow(slices, read.pageNumber, s);
      const rect = { x0: Math.min(...cluster.map((s) => s.x0)), y0: Math.min(...cluster.map((s) => s.y0)), x1: Math.max(...cluster.map((s) => s.x1)), y1: Math.max(...cluster.map((s) => s.y1)) };
      theoryFigures.push({
        draft: base({
          key: uniqueKey(`MARGIN:p${read.pageNumber}:${Math.round(rect.y0)}:${Math.round(rect.x0)}`),
          parentKey: parent,
          kind: "CONTENT",
          title: MARGIN_TITLE,
          pageNumber: read.pageNumber,
          regions: regionsOf(slices, geometry),
          text: plain,
          latex: failed ? null : marginLatex(tidyLatex(joinText(views.map((v) => v.latex ?? v.plain)))),
          needsMath: failed,
          confidenceParts: { pattern: 0.8, layout: failed ? 0.6 : 0.88, continuity: 0.85 },
          evidence: ["nota da margem lateral, fora da coluna do texto", failed ? "a geometria da nota não se explica: a visão lê o recorte" : "texto da camada e conta refeita pela geometria dos glifos"],
          metadata: { digitalMargin: 1, visionPrompt: "stewart-teoria", digitalGuard: 1 },
        }),
        rect,
        page: { width: read.width, height: read.height },
      });
    }
    const body = spans.filter((s) => s.x1 >= read.body.left - 12 && s.x0 <= read.body.right + 12);
    if (body.length === 0) return;
    const bars = read.bars;
    const rows = stewartBands(body, bars);
    for (const band of rows) bandPage.set(band, read.pageNumber);
    const L = read.body.left;
    const rightEdge = read.body.right;
    for (const band of rows) {
      // O texto de corpo pequeno solto (nota de rodapé, tabela, legenda de gráfico): só o corpo de 10 pt é teoria.
      if (band.size < 9.4 && !(band.x1 - band.x0 > 150)) continue;
      const display = band.x0 >= L + 28 && band.x1 <= rightEdge - 30;
      const previousBand = paragraph?.bands.at(-1) ?? null;
      const prevShort = previousBand !== null && previousBand.x1 < rightEdge - 22;
      const prevDisplay = previousBand !== null && previousBand.x0 >= L + 28 && previousBand.x1 <= rightEdge - 30;
      const indented = band.x0 >= L + 8;
      const fresh = paragraph === null || (!display && (prevDisplay ? indented : prevShort && (indented || band.x0 <= L + 3)));
      if (fresh) startParagraph(paragraph?.kind === "example" ? "example" : "text");
      paragraph!.bands.push(band);
    }
  }

  for (const page of pages) {
    const read = reads.get(page.pageNumber)!;
    const opening = read.marks.find((m): m is Extract<Mark, { kind: "chapter" }> => m.kind === "chapter");
    if (opening) openChapter(page.pageNumber, opening.number, opening.title, opening.rect);
    if (chapter === null) continue;
    if (read.opening) continue;

    // As regiões da página: do topo ao primeiro título, de cada título ao seguinte.
    const marks = read.marks.filter((m) => m.kind !== "chapter");
    const cuts = [{ y: 0, mark: null as Mark | null }, ...marks.map((mark) => ({ y: mark.rect.y1, mark: mark as Mark | null }))];
    for (let i = 0; i < cuts.length; i++) {
      const cut = cuts[i]!;
      const next = cuts[i + 1];
      const bottom = next ? next.mark!.rect.y0 - 1 : 10_000;
      const mark = cut.mark;
      if (mark) {
        if (mark.kind === "section") {
          openSection(page.pageNumber, mark.number, mark.number, mark.title, mark.rect, "número \"N.M\" em Univers bold de 14 pt e título em Univers condensado de 14 pt");
        } else if (mark.kind === "exercises") {
          const code = mark.number ?? section?.code ?? `${chapter.number}.?`;
          openGroup(page.pageNumber, code, `Exercícios ${code}`, mark.rect, section?.key ?? chapter.key);
        } else if (mark.kind === "review") {
          openSection(page.pageNumber, `${chapter.number}.R`, null, "Revisão", mark.rect, "título \"Revisão\" em Univers condensado de 14 pt", `Revisão ${chapter.number}`);
        } else if (mark.kind === "principles") {
          openSection(page.pageNumber, `${chapter.number}.PS`, null, mark.title, mark.rect, "título de 18 pt: a página de Princípios da Resolução de Problemas");
        } else if (mark.kind === "part") {
          // "Problemas Quentes" abre a própria seção; as outras partes ficam na Revisão.
          if (mark.part === "PQ") {
            if (section?.code !== `${chapter.number}.PQ`) openSection(page.pageNumber, `${chapter.number}.PQ`, null, "Problemas Quentes", mark.rect, "título \"Problemas Quentes\" de 18 pt", "Problemas Quentes");
          } else {
            openGroup(page.pageNumber, `${chapter.number}.${mark.part}`, `Revisão ${chapter.number}: ${PART_NAMES[mark.part]}`, mark.rect, section?.key ?? chapter.key);
          }
        } else if (mark.kind === "subsection") {
          openSubsection(page.pageNumber, mark.title, mark.rect, "título em Univers bold de 11 pt, sem número");
        } else if (mark.kind === "project") {
          openSubsection(page.pageNumber, mark.title, mark.rect, "projeto do capítulo (caixa em versal de 11 pt)");
        } else if (mark.kind === "example") {
          openSubsection(page.pageNumber, `Exemplo ${mark.number}`, mark.rect, "rótulo \"EXEMPLO k\" em versal de 8,8 pt");
          startParagraph("example");
        }
      }
      const spans = inRegion(read.spans, cut.y === 0 ? 0 : cut.y - 1, bottom);
      if (spans.length === 0) continue;
      const hotSection = /\.(?:PQ|PS)$/.test(section?.code ?? "") === true;
      if (hotSection) {
        // Problemas Quentes: a teoria (o exemplo) vem antes do primeiro número; dali em diante tudo é problema.
        const hasMarkers = spans.some((s) => isMarkerFont(s) && ITEM_MARKER.test(s.text.trim()));
        if (group === null && hasMarkers) openGroup(page.pageNumber, section!.code, section!.code.endsWith(".PS") ? `Princípios da Resolução de Problemas ${chapter.number}` : `Problemas Quentes ${chapter.number}`, { x0: 40, y0: cut.y, x1: 300, y1: cut.y + 10 }, section!.key);
        if (group !== null && (group.items.length > 0 || hasMarkers)) {
          mode = "exercises";
          processExercises(read, spans, cut.y === 0 ? 0 : cut.y - 1, bottom);
        } else processTheory(read, spans, cut.y === 0 ? 0 : cut.y - 1, bottom);
        continue;
      }
      if (mode === "exercises" && group !== null) processExercises(read, spans, cut.y === 0 ? 0 : cut.y - 1, bottom);
      else processTheory(read, spans, cut.y === 0 ? 0 : cut.y - 1, bottom);
    }
    // O parágrafo que fica aberto continua na página seguinte, se ela abrir sem recuo.
  }
  flushParagraph();
  closeGroup();
  return placeFigures(drafts, theoryFigures);
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookStewartCalculoV1: CaptureProfile = {
  id: "book-stewart-calculo-v1",
  version: 1,
  label: "Stewart — Cálculo",
  documentKind: "BOOK",
  description:
    'O Cálculo de James Stewart (7ª ed., Cengage), volumes 1 e 2, lido do PDF digital: capítulos, seções "N.M" com a teoria e os exemplos resolvidos como corpo, blocos de exercícios em duas colunas, cada número uma questão (com as partes (a), (b)… no enunciado). Símbolos da fonte de matemática traduzidos (`stewart-symbols.ts`); a conta refeita pela geometria dos glifos.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: as assinaturas que o livro tem página após página — o título de seção em Univers condensado de 14 pt,
    os itens numerados em Univers bold de 8,5 pt e a fonte de símbolos MathematicalPi.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let itens = 0;
    let simbolos = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => /^Univers-Conden/.test(s.fontName) && Math.abs(s.size - 14) < 0.6)) titulos++;
      itens += spans.filter(isMarkerFont).filter((s) => ITEM_MARKER.test(s.text.trim())).length;
      if (spans.some((s) => /^MathematicalPi/.test(s.fontName))) simbolos++;
    }
    return {
      score: Math.min(1, (titulos * 2 + Math.min(itens, paginas * 4) / 2 + simbolos) / (paginas * 3)),
      evidence: `${titulos} títulos em Univers condensado de 14 pt, ${itens} itens numerados em Univers bold e ${simbolos} páginas com a fonte MathematicalPi em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  decodeSpanText: decodeStewartText,

  zones: zonesOf,

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Cálculo de Stewart em PDF digital, em português: capítulo (CHAPTER), seção "N.M" (SECTION), subtítulo ou exemplo (SUBSECTION), bloco de exercícios (EXERCISE_GROUP) e item numerado (QUESTION).',
    ),
};

export { plainOf };
