import { algebraColorGraphics } from "../algebra-color-boxes";
import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { romanToNumber } from "../text";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import {
  bandsOf,
  braceStacks,
  extentOf,
  firstWordOf,
  isBold,
  joinText,
  mergeSystems,
  plainOf,
  readAlgebraPage,
  renderBand,
  type AlgebraPage,
  type Band,
  type Rendered,
  type Rect,
} from "./algebra-layout";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-baldor-algebra-v1` — a *Álgebra* de Baldor (Nueva Imagen, Patria), lida do **PDF digital** da gráfica:
 * 582 páginas de 454×652 pt, com marcas de corte e sangria (o perfil lê só a área útil), texto de verdade
 * (Swiss721BT, TrajanPro nos títulos, `Symbol` nos operadores) e nenhum OCR.
 *
 * O livro, como o PDF o entrega (medido nas 582 páginas):
 *
 *     Capítulo XXXVII  Progresiones             abertura: "Capítulo" em 14,5, o romano em 25, o título em versal
 *     [47] SUMA DE POLINOMIOS CON …             seção: o número na margem (esquerda nas pares, direita nas
 *                                               ímpares) e o título em versal azul de 11 pt
 *     I. SUPRESIÓN DE SIGNOS …                  subdivisão do capítulo, em 12 pt, sem número
 *     2) Restar 4b de 2a.   … 2a − 4b  R.       exemplo resolvido: "N)" e o resultado marcado com "R."
 *     [Ejercicio 17]  1. x2 + 4x; −5x + x2      caixa creme com aba vermelha: o número do exercício é do
 *                                               círculo da aba; os itens "k." em negrito, em até três colunas
 *
 * Decisões, as mesmas da *Aritmética* (versão 3): cada capítulo é um `CHAPTER`; cada parágrafo numerado da
 * margem uma `SECTION` (o título versal é o dela; a seção sem título impresso — a abertura do capítulo — herda o
 * título do capítulo); a teoria é o corpo (`CONTENT`), um parágrafo por item e cada exemplo resolvido inteiro
 * como um bloco; cada "Ejercicio N" um `EXERCISE_GROUP`, e cada item uma `QUESTION` independente, com a
 * instrução comum ("Hallar la suma de:") em `metadata.instruction`.
 *
 * **O texto é exato; a conta é geometria.** A prosa vem da camada de texto, sem tocar. A conta é refeita pelas
 * posições dos glifos (`spatial-math.ts`): o expoente e o índice pela linha de base e pelo corpo, a fração pela
 * barra desenhada e pelos dois trechos pequenos, o operador pela fonte `Symbol`. Só vai à visão o que a
 * geometria não explica — e então com o recorte apertado **na faixa** que falhou (teoria) ou no item (exercício),
 * com o prompt do livro (`algebra-prompts.ts`).
 *
 * Fora do escopo, declarado: a figura (o que está dentro de uma imagem não é texto do livro), a *Respuestas a
 * los ejercicios* do fim (cada exercício reinicia a numeração em 1: a aprovação casa a resposta pelo número da
 * questão, e "1." existe em centenas de exercícios) e o apêndice (tabelas numéricas). Zonas `skip`.
 */

const FRONT_LABEL = "Capa e introdução";
const APPENDIX_LABEL = "Apéndice";
const ANSWERS_LABEL = "Respuestas a los ejercicios";
const INDEX_LABEL = "Índice";

function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const body = pages.find((page) => readAlgebraPage(page).opening !== null);
  if (body && body.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (body) zones.push({ label: "Texto", from: body.pageNumber });
  const big = (page: PageModel, pattern: RegExp, min: number): boolean =>
    page.lines.some((line) => line.spans.some((span) => span.size >= min && span.baseline > 38 && pattern.test(span.text.trim())));
  const appendix = pages.find((page) => big(page, /^AP[ÉE]NDICE$/, 24));
  const answers = pages.find((page) => big(page, /^RESPUESTAS A LOS EJERCICIOS/, 13.5));
  const index = pages.find((page) => big(page, /^[ÍI]NDICE$/, 24));
  if (appendix) zones.push({ label: APPENDIX_LABEL, from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.pageNumber, skip: true });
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

const sentenceCase = (text: string): string => {
  const lower = text.toLocaleLowerCase("es");
  return lower.charAt(0).toLocaleUpperCase("es") + lower.slice(1);
};

/** O trecho que a camada deixou ilegível: o motor o marca na área privada, ou o U+FFFD. */
const hasUnreadable = (text: string): boolean => /[-�]/u.test(text);

// ---------------------------------------------------------------------------------------------
// Títulos
// ---------------------------------------------------------------------------------------------

interface Heading {
  /** O título, em versal como impresso. */
  readonly title: string;
  /** Corpo do título: 11 (seção), 12 (subdivisão do capítulo). */
  readonly size: number;
  /** Os trechos que depois do título seguem a linha (o parágrafo embutido). */
  readonly rest: readonly TextSpan[];
  readonly spans: readonly TextSpan[];
}

const CAPS = /^[\p{Lu}\d\s.,:;()¿?¡!'’"“”/-]+$/u;

/** O título versal em negrito que abre (ou é) a faixa. */
function headingOf(band: Band): Heading | null {
  const lead: TextSpan[] = [];
  for (const span of band.spans) {
    const text = span.text.trim();
    const isHeading = isBold(span) && span.size >= 10.9 && span.size <= 12.6 && CAPS.test(text) && /\p{Lu}/u.test(text);
    if (isHeading) lead.push(span);
    else if (lead.length > 0) break;
    else return null;
  }
  const rest = band.spans.slice(lead.length);
  const title = lead.map((s) => s.text.trim()).join(" ").replace(/\s+/g, " ").trim();
  if ((title.match(/\p{Lu}/gu) ?? []).length < 3) return null;
  // Um "A" ou "EL" solto que abre uma frase em negrito não é título: precisa de 5 letras ou do corpo de título.
  if (title.replace(/[^\p{L}]/gu, "").length < 4) return null;
  return { title, size: Math.round(lead[0]!.size), rest, spans: lead };
}

// ---------------------------------------------------------------------------------------------
// O percurso
// ---------------------------------------------------------------------------------------------

interface Chapter {
  readonly key: string;
  readonly roman: string | null;
  title: string;
}

interface Paragraph {
  readonly kind: "text" | "example" | "aside";
  readonly bands: Band[];
  readonly parentKey: string | null;
  readonly note: string[];
}

interface ItemAcc {
  readonly number: number;
  readonly markerX: number;
  readonly pageNumber: number;
  readonly spans: TextSpan[];
  readonly slices: Map<number, Extent>;
  /** As faixas de cada página, para a conta não misturar as duas. */
  readonly pages: Map<number, TextSpan[]>;
  continued: boolean;
}

interface GroupAcc {
  readonly key: string;
  readonly number: number | null;
  readonly guessed: boolean;
  readonly parentKey: string | null;
  readonly slices: Map<number, Extent>;
  readonly firstPage: number;
  instruction: string;
  readonly items: ItemAcc[];
  review: string[];
}

const ITEM_MARKER = /^(\d{1,3})\.$/;
const EXAMPLE_START = /^\d{1,2}\)\s/;

function buildItems(source: readonly PageModel[]): DraftItem[] {
  const zones = zonesOf(source);
  const pages = source.filter((page) => !zoneOfPage(zones, page.pageNumber)?.skip);
  const geometry = new Map<number, { width: number; height: number }>(source.map((p) => [p.pageNumber, { width: p.width, height: p.height }]));

  // O título do capítulo, com a caixa como o cabeçalho corrente o escreve ("Capítulo XXXVII Progresiones").
  const casing = new Map<string, string>();
  const reads = new Map<number, AlgebraPage>();
  for (const page of pages) {
    const read = readAlgebraPage(page);
    reads.set(page.pageNumber, read);
    if (read.running && !casing.has(read.running.roman)) casing.set(read.running.roman, read.running.title);
  }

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

  let chapter = null as Chapter | null;
  let major = null as { key: string } | null;
  let section = null as { key: string; number: number | null } | null;
  let minor = null as { key: string } | null;
  let sectionsInChapter = 0;
  let contentCount = 0;
  let group = null as GroupAcc | null;
  let paragraph = null as Paragraph | null;
  let lastExerciseNumber = 0;

  const currentParent = (): string | null => minor?.key ?? section?.key ?? major?.key ?? chapter?.key ?? null;

  // ---- O corpo: parágrafos, exemplos e laterais ----
  const flushParagraph = () => {
    const current = paragraph;
    paragraph = null;
    if (!current || current.bands.length === 0) return;
    const rendered = current.bands.map((band) => {
      const view = renderBand(band, reads.get(pageOfBand(band))?.bars ?? []);
      return { band, view };
    });
    // A palavra partida no fim da linha: a outra metade, no começo da seguinte, também é texto.
    for (let k = 1; k < rendered.length; k++) {
      if (!rendered[k - 1]!.view.plain.endsWith("-")) continue;
      const again = renderBand(rendered[k]!.band, reads.get(pageOfBand(rendered[k]!.band))?.bars ?? [], firstWordOf(rendered[k]!.band));
      if (!again.failed || rendered[k]!.view.failed) rendered[k] = { band: rendered[k]!.band, view: again };
    }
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
            current.kind === "example" ? "exemplo resolvido, do \"N)\" até o seguinte" : current.kind === "aside" ? "texto lateral (biografia ou nota), fora da coluna" : "parágrafo de teoria",
            needsMath ? "prosa e conta lidas do recorte (a camada de texto traz os trechos, mas não a ordem da conta)" : "texto da camada e conta refeita pela geometria dos glifos",
            ...current.note,
            ...reasons.map((reason) => `visão: ${reason}`),
          ],
          // A leitura da visão passa pela trava do livro digital (`digital-capture-guard.ts`) na aprovação.
          metadata: { visionPrompt: "algebra-teoria", digitalGuard: 1, ...(current.kind === "aside" ? { aside: 1 } : {}) },
        }),
      );
    }
  };

  /** O texto de uma sequência de faixas: prosa unida, a conta em destaque numa linha à parte. */
  function renderText(views: readonly Rendered[], display: boolean): { plain: string; latex: string } {
    const plainLines: string[] = [];
    const latexLines: string[] = [];
    let plainRun: string[] = [];
    let latexRun: string[] = [];
    const close = () => {
      if (plainRun.length > 0) {
        plainLines.push(joinText(plainRun));
        latexLines.push(joinText(latexRun.map((l) => l ?? "")));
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
    return { plain: plainLines.join("\n"), latex: latexLines.join("\n") };
  }

  const bandPage = new Map<Band, number>();
  const pageOfBand = (band: Band): number => bandPage.get(band) ?? 0;

  const startParagraph = (kind: Paragraph["kind"], note: string[] = []) => {
    flushParagraph();
    paragraph = { kind, bands: [], parentKey: currentParent(), note };
  };

  // ---- Os títulos ----
  const openChapter = (page: number, roman: string | null, title: string, rect: Rect | null, evidence: string) => {
    flushParagraph();
    closeGroup();
    const proper = roman !== null ? (casing.get(roman) ?? sentenceCase(title)) : sentenceCase(title);
    const number = roman === null ? null : romanToNumber(roman);
    const key = uniqueKey(`CHAPTER:${page}:${roman ?? "0"}`);
    const label = roman === null ? proper : `Capítulo ${roman}`;
    const slices = new Map<number, Extent>();
    if (rect) grow(slices, page, rect);
    chapter = { key, roman, title: proper };
    major = null;
    section = null;
    minor = null;
    sectionsInChapter = 0;
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: label,
        number: roman,
        title: proper,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: roman === null ? proper : `${label} ${proper}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: number === null || number > 0 ? 0.95 : 0.7 },
        evidence: [evidence],
      }),
    );
  };

  const openSection = (page: number, number: number | null, title: string | null, rect: Rect, evidence: string[], confidence = 0.92) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`SECTION:${page}:${number ?? "s"}`);
    section = { key, number };
    major = major && sectionsInChapter === 0 ? major : null;
    minor = null;
    sectionsInChapter++;
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    drafts.push(
      base({
        key,
        parentKey: chapter?.key ?? null,
        kind: "SECTION",
        originalLabel: number === null ? null : String(number),
        number: number === null ? null : String(number),
        title,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: title ?? "",
        confidenceParts: { pattern: title === null ? 0.7 : confidence, typography: 0.9, layout: 0.9 },
        evidence,
        metadata: title === null ? { captureReview: "seção numerada sem título impresso: confira no recorte" } : {},
      }),
    );
  };

  const openSubsection = (page: number, title: string, rect: Rect, level: "major" | "minor") => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`SUBSECTION:${page}:${++contentCount}`);
    const parentKey = level === "major" ? (chapter?.key ?? null) : (section?.key ?? major?.key ?? chapter?.key ?? null);
    if (level === "major") {
      major = { key };
      section = null;
    }
    minor = level === "minor" ? { key } : null;
    const slices = new Map<number, Extent>();
    grow(slices, page, rect);
    drafts.push(
      base({
        key,
        parentKey,
        kind: "SUBSECTION",
        title: sentenceCase(title.replace(/^[IVXLC]+\.\s*/, "")),
        originalLabel: /^[IVXLC]+\./.exec(title)?.[0] ?? null,
        pageNumber: page,
        regions: regionsOf(slices, geometry),
        text: title,
        confidenceParts: { pattern: 0.85, typography: 0.9, layout: 0.9 },
        evidence: [level === "major" ? "subdivisão do capítulo, em versal de 12 pt" : "título em versal sem número na margem"],
      }),
    );
  };

  // ---- Exercícios ----
  function closeGroup() {
    const closing = group;
    group = null;
    if (!closing || closing.items.length === 0) return;
    const label = closing.number === null ? "Ejercicio" : `Ejercicio ${closing.number}`;
    const numbers = closing.items.map((item) => item.number).sort((a, b) => a - b);
    const gaps = numbers.some((n, i) => i > 0 && n !== numbers[i - 1]! + 1) || numbers[0] !== 1;
    drafts.push(
      base({
        key: closing.key,
        parentKey: closing.parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: label,
        number: closing.number === null ? null : String(closing.number),
        title: label,
        pageNumber: closing.firstPage,
        regions: regionsOf(closing.slices, geometry),
        text: [label, closing.instruction].filter((part) => part !== "").join("\n"),
        confidenceParts: { pattern: closing.guessed ? 0.6 : 0.95, continuity: gaps ? 0.6 : 0.95 },
        evidence: [
          closing.guessed ? "número pela sequência (a aba não foi lida)" : "número do círculo da aba vermelha",
          gaps ? `itens ${numbers[0]}…${numbers.at(-1)} com salto na numeração: confira` : `${numbers.length} itens, de ${numbers[0]} a ${numbers.at(-1)}`,
          ...closing.review,
        ],
        metadata: closing.instruction === "" ? {} : { instruction: closing.instruction },
      }),
    );
    for (const item of [...closing.items].sort((a, b) => a.number - b.number)) drafts.push(questionOf(closing, item));
  }

  function questionOf(owner: GroupAcc, item: ItemAcc): DraftItem {
    const views: Rendered[] = [];
    for (const pageNumber of [...item.pages.keys()].sort((a, b) => a - b)) {
      const bars = reads.get(pageNumber)?.bars ?? [];
      for (const band of mergeSystems(bandsOf(item.pages.get(pageNumber)!, bars))) {
        bandPage.set(band, pageNumber);
        views.push(renderBand(band, bars));
      }
    }
    // Item sem nada depois do número: o conteúdo é desenho (fração, parênteses altos) e quem lê é a visão.
    const empty = views.every((v) => v.plain.trim() === "");
    const failed = empty || views.some((v) => v.failed || hasUnreadable(v.plain));
    const text = renderText(views, false);
    const label = `${item.number}.`;
    return base({
      key: uniqueKey(`QUESTION:${owner.number ?? owner.firstPage}:${item.number}`),
      parentKey: owner.key,
      kind: "QUESTION",
      originalLabel: label,
      number: String(item.number),
      pageNumber: item.pageNumber,
      regions: regionsOf(item.slices, geometry),
      text: `${label} ${text.plain}`.trim(),
      latex: failed ? null : `${label} ${text.latex}`.trim(),
      needsMath: failed,
      confidenceParts: { pattern: 0.92, layout: failed ? 0.6 : 0.92, continuity: 0.95 },
      evidence: [
        item.continued ? "item que atravessa a página" : "item numerado em negrito, dentro da caixa creme do exercício",
        failed ? `visão: a geometria do item não se explica (${views.map((v) => v.reason).filter((r) => r).join(", ") || (empty ? "só desenho" : "ilegível")}): a visão lê o recorte` : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        ...(owner.number === null ? {} : { exercise: String(owner.number) }),
        ...(owner.instruction === "" ? {} : { instruction: owner.instruction }),
        visionPrompt: "algebra-item",
        // A leitura da visão e o LaTeX do perfil passam pela trava do livro digital (`digital-capture-guard.ts`).
        digitalGuard: 1,
        // O livro não imprime a resposta no item (vai todas ao fim): um "R." na saída da visão é invenção.
        answerless: 1,
        ...(failed ? { captureNeedsVision: 1 } : {}),
      },
    });
  }

  function processBox(read: AlgebraPage, index: number) {
    flushParagraph();
    const box = read.boxes[index]!;
    const spans = read.boxSpans[index]!;
    const atTop = box.rect.y0 <= 72;
    const continuing = box.number === null && atTop && group !== null && group.firstPage < read.pageNumber;
    if (!continuing) {
      closeGroup();
      const guessed = box.number === null;
      const number = box.number ?? lastExerciseNumber + 1;
      lastExerciseNumber = number;
      group = {
        key: uniqueKey(`GROUP:${number}`),
        number,
        guessed,
        parentKey: currentParent(),
        slices: new Map(),
        firstPage: read.pageNumber,
        instruction: "",
        items: [],
        review: guessed ? ["caixa sem número na aba: o número é o seguinte ao último exercício"] : [],
      };
    }
    const owner = group!;
    grow(owner.slices, read.pageNumber, box.rect);

    const markers = spans.filter((s) => isBold(s) && s.size <= 9.6 && ITEM_MARKER.test(s.text.trim()));
    const others = spans.filter((s) => !markers.includes(s));

    // As colunas: onde começam os marcadores.
    const xs = [...new Set(markers.map((m) => Math.round(m.x0 / 4) * 4))].sort((a, b) => a - b);
    const columns: number[] = [];
    for (const x of xs) if (columns.length === 0 || x - columns[columns.length - 1]! > 24) columns.push(x);
    const columnOf = (x: number): number => {
      let at = -1;
      columns.forEach((c, i) => {
        if (c - 6 <= x) at = i;
      });
      return at;
    };

    const accs = new Map<TextSpan, ItemAcc>();
    for (const marker of markers) {
      const number = Number.parseInt(ITEM_MARKER.exec(marker.text.trim())![1]!, 10);
      const acc: ItemAcc = { number, markerX: marker.x0, pageNumber: read.pageNumber, spans: [], slices: new Map(), pages: new Map(), continued: false };
      accs.set(marker, acc);
      owner.items.push(acc);
      grow(acc.slices, read.pageNumber, { x0: marker.x0, x1: marker.x1, y0: marker.y0, y1: marker.y1 });
    }

    const preamble: TextSpan[] = [];
    const attach = (acc: ItemAcc, span: TextSpan) => {
      acc.spans.push(span);
      acc.pages.set(read.pageNumber, [...(acc.pages.get(read.pageNumber) ?? []), span]);
      grow(acc.slices, read.pageNumber, span);
      grow(acc.slices, read.pageNumber, { x0: span.x0, x1: span.x1, y0: span.y0, y1: span.y1 });
    };
    /** De quem é o trecho: do item de cima na coluna dele, do item que atravessou a página, ou da instrução. */
    type Home = ItemAcc | "carry" | "pre";
    // A faixa horizontal de cada item: do marcador até o marcador da mesma linha à direita (ou a borda da caixa).
    const reach = new Map<TextSpan, number>();
    for (const marker of markers) {
      const right = markers.filter((m) => m !== marker && m.x0 > marker.x0 + 20 && Math.abs(m.baseline - marker.baseline) <= 3).sort((a, b) => a.x0 - b.x0)[0];
      reach.set(marker, right ? right.x0 - 6 : box.rect.x1 + 8);
    }
    const place = (span: TextSpan, tolerance: number): Home => {
      // O numerador de uma fração fica acima da linha do número do item: a linha dele é a da barra logo abaixo.
      const bar = read.bars.find((b) => b.y0 > span.baseline - 1 && b.y0 - span.baseline <= 14 && span.x0 >= b.x0 - 3 && span.x1 <= b.x1 + 3);
      const at = bar ? bar.y0 : span.baseline;
      const slack = bar ? Math.max(tolerance, 6) : tolerance;
      const marker = markers
        .filter((m) => m.x0 - 6 <= span.x0 && span.x0 <= reach.get(m)! && m.baseline - slack <= at)
        .sort((a, b) => b.baseline - a.baseline || b.x0 - a.x0)[0];
      if (marker) return accs.get(marker)!;
      return continuing || owner.items.length > markers.length ? "carry" : "pre";
    };
    const homes = new Map<TextSpan, Home>();
    // O sistema de equações: a primeira linha fica acima da linha do número do item, e a chave diz de quem é.
    for (const stack of braceStacks(others)) {
      const owner = markers
        .filter((m) => m.x0 < stack.x && stack.x <= (reach.get(m) ?? Infinity) && m.baseline >= stack.top - 2 && m.baseline <= stack.bottom + 2)
        .sort((a, b) => b.x0 - a.x0)[0];
      if (!owner) continue;
      for (const span of others) {
        if (span.x0 >= stack.x - 1 && span.x0 < stack.limit - 1 && span.baseline >= stack.top && span.baseline <= stack.bottom) homes.set(span, accs.get(owner)!);
      }
    }
    const topSize = Math.max(0, ...others.map((s) => s.size));
    const mains = others.filter((s) => s.size >= topSize * 0.93);
    for (const span of mains) if (!homes.has(span)) homes.set(span, place(span, 2.5));
    // O expoente, o índice e as pontas da fração são do corpo mais próximo: o numerador do expoente do item de
    // baixo fica mais perto da linha dele que da linha do item de cima.
    for (const span of others) {
      if (homes.has(span)) continue;
      const near = mains
        .filter((m) => Math.abs(m.x0 - span.x0) < 60 && Math.abs(m.baseline - span.baseline) <= 14 && columnOf(m.x0) === columnOf(span.x0))
        .sort((a, b) => Math.abs(a.baseline - span.baseline) + 0.05 * Math.abs(a.x0 - span.x0) - (Math.abs(b.baseline - span.baseline) + 0.05 * Math.abs(b.x0 - span.x0)))[0];
      homes.set(span, near ? homes.get(near)! : place(span, 5.5));
    }
    for (const span of others) {
      const home = homes.get(span)!;
      if (home === "pre") {
        preamble.push(span);
        continue;
      }
      if (home === "carry") {
        const c = columnOf(span.x0);
        const carried = [...owner.items].reverse().filter((acc) => !markers.some((m) => accs.get(m) === acc));
        const previous = carried.find((acc) => Math.abs(acc.markerX - (columns[Math.max(0, c)] ?? span.x0)) < 14) ?? carried[0];
        if (previous) {
          previous.continued = true;
          attach(previous, span);
        } else preamble.push(span);
        continue;
      }
      attach(home, span);
    }
    if (preamble.length > 0 && !continuing) {
      const bars = read.bars;
      const views = bandsOf(preamble, bars).map((band) => renderBand(band, bars));
      owner.instruction = joinText(views.map((v) => v.plain));
    } else if (preamble.length > 0) {
      const bars = read.bars;
      const views = bandsOf(preamble, bars).map((band) => renderBand(band, bars));
      owner.instruction = [owner.instruction, joinText(views.map((v) => v.plain))].filter((p) => p !== "").join(" ");
    }
    // O recorte do item que continua da página anterior cobre a página de baixo também: `pages` já o separa.
    if (box.rect.y1 < read.height * 0.9) closeGroup();
  }

  // ---- As páginas ----
  for (const page of pages) {
    const read = reads.get(page.pageNumber)!;

    if (read.opening) {
      openChapter(page.pageNumber, read.opening.roman, read.opening.title, read.opening.rect, "abertura de capítulo: rótulo grande e título em versal");
    } else if (read.running && read.running.roman !== chapter?.roman) {
      openChapter(page.pageNumber, read.running.roman, read.running.title, { x0: 40, y0: 14, x1: 300, y1: 34 }, "cabeçalho corrente da página");
    }
    // O recorte começa no meio de um capítulo: nada se perde, mas o capítulo fica sem nome, para a revisão.
    if (chapter === null) openChapter(page.pageNumber, null, "Capítulo anterior ao recorte", { x0: 40, y0: 14, x1: 300, y1: 34 }, "o recorte começa depois da abertura do capítulo: confira o capítulo");
    if (chapter === null) continue;

    const rows = mergeSystems(bandsOf(read.theory, read.bars));
    for (const band of rows) bandPage.set(band, page.pageNumber);
    // O texto lateral: biografia e nota, em corpo pequeno e em duas colunas, sem conta.
    const asides = bandsOf(read.aside, read.bars);
    for (const band of asides) bandPage.set(band, page.pageNumber);
    if (asides.length > 0) {
      const mid = (Math.min(...asides.map((b) => b.x0)) + Math.max(...asides.map((b) => b.x1))) / 2;
      const left = asides.filter((b) => (b.x0 + b.x1) / 2 < mid);
      const right = asides.filter((b) => (b.x0 + b.x1) / 2 >= mid);
      startParagraph("aside");
      paragraph!.bands.push(...left, ...right);
      flushParagraph();
    }

    // A margem esquerda do texto e o fim da linha cheia, desta página.
    const long = rows.filter((b) => b.x1 - b.x0 > 200);
    const L = long.length > 0 ? Math.min(...long.map((b) => b.x0)) : 47;
    const rightEdge = long.length > 0 ? Math.max(...long.map((b) => b.x1)) : 398;

    interface Event {
      readonly y: number;
      readonly band?: Band;
      readonly box?: number;
    }
    const events: Event[] = [...rows.map((band) => ({ y: band.y0, band })), ...read.boxes.map((box, index) => ({ y: box.rect.y0, box: index }))].sort((a, b) => a.y - b.y);
    const consumed = new Set<number>();
    let last: Band | null = null;

    for (let e = 0; e < events.length; e++) {
      const event = events[e]!;
      if (event.box !== undefined) {
        processBox(read, event.box);
        last = null;
        continue;
      }
      const band = event.band!;
      // Depois de uma caixa de exercício que continua na página seguinte, o corpo recomeça aqui.
      if (group !== null) closeGroup();

      const heading = headingOf(band);
      const marginIndex = read.margin.findIndex((m, i) => !consumed.has(i) && Math.abs(m.baseline - band.baseline) <= 8);

      if (heading) {
        // O título em duas linhas: as faixas seguintes, também só de título, do mesmo corpo.
        let title = heading.title;
        let rect: Rect = band;
        let numberAt = marginIndex;
        let tail = band;
        let restSpans = heading.rest;
        while (restSpans.length === 0) {
          const nextBand = events[e + 1]?.band;
          const nextHeading = nextBand ? headingOf(nextBand) : null;
          if (!nextBand || !nextHeading || nextHeading.size !== heading.size) break;
          const step = nextBand.baseline - tail.baseline;
          if (step > 18 || step < 6) break;
          title = `${title} ${nextHeading.title}`;
          rect = { x0: Math.min(rect.x0, nextBand.x0), y0: Math.min(rect.y0, nextBand.y0), x1: Math.max(rect.x1, nextBand.x1), y1: Math.max(rect.y1, nextBand.y1) };
          if (numberAt < 0) numberAt = read.margin.findIndex((m, i) => !consumed.has(i) && Math.abs(m.baseline - nextBand.baseline) <= 8);
          restSpans = nextHeading.rest;
          tail = nextBand;
          e++;
        }
        if (numberAt >= 0) consumed.add(numberAt);
        const number = numberAt >= 0 ? read.margin[numberAt]!.value : null;
        const cleaned = title.replace(/\s+/g, " ").trim();
        if (number !== null) openSection(page.pageNumber, number, cleaned, rect, ["título em versal azul, com o número na margem"]);
        else if (heading.size >= 12 || /^[IVXLC]+\.\s/.test(cleaned)) openSubsection(page.pageNumber, cleaned, rect, "major");
        else openSubsection(page.pageNumber, cleaned, rect, "minor");
        // O parágrafo que segue o título na mesma linha ("SERIE es una sucesión …").
        last = null;
        if (restSpans.length > 0) {
          startParagraph("text");
          for (const rest of bandsOf(restSpans, read.bars)) {
            bandPage.set(rest, page.pageNumber);
            paragraph!.bands.push(rest);
            last = rest;
          }
        }
        continue;
      }

      // O número da margem sem título versal: a abertura do capítulo, ou o parágrafo numerado sem título.
      if (marginIndex >= 0) {
        consumed.add(marginIndex);
        const value = read.margin[marginIndex]!.value;
        const text = plainOf(band.spans);
        const caps = /^(\p{Lu}[\p{Lu}\d.,;:()¿?¡!-]*(?:\s+\p{Lu}[\p{Lu}\d.,;:()¿?¡!-]*)*)\s+\p{Ll}/u.exec(text)?.[1] ?? null;
        const own = caps && caps.replace(/[^\p{L}]/gu, "").length >= 4 ? caps : null;
        const first = sectionsInChapter === 0;
        const title = own ? sentenceCase(own) : first ? chapter.title : null;
        openSection(
          page.pageNumber,
          value,
          title,
          band,
          [own ? "número na margem; o título é a palavra em versal que abre o parágrafo" : first ? "número na margem sem título: a abertura do capítulo, que empresta o título do capítulo" : "número na margem sem título impresso"],
          own ? 0.85 : 0.75,
        );
        startParagraph("text");
        paragraph!.bands.push(band);
        last = band;
        continue;
      }

      const plain = plainOf(band.spans);
      const boldChars = band.spans.filter(isBold).reduce((n, s) => n + s.text.length, 0);
      const totalChars = band.spans.reduce((n, s) => n + s.text.length, 0) || 1;
      const exampleStart = EXAMPLE_START.test(plain) && boldChars / totalChars < 0.8;

      if (exampleStart) {
        startParagraph("example");
        paragraph!.bands.push(band);
        last = band;
        continue;
      }
      if (paragraph?.kind === "example" && last && band.baseline - last.baseline <= 34) {
        paragraph.bands.push(band);
        last = band;
        continue;
      }
      if (paragraph?.kind === "example") flushParagraph();

      const display = band.x0 >= L + 28 && band.x1 <= rightEdge - 30;
      const previousBand = paragraph?.bands.at(-1) ?? null;
      const prevShort = previousBand !== null && previousBand.x1 < rightEdge - 22;
      const prevDisplay = previousBand !== null && previousBand.x0 >= L + 28 && previousBand.x1 <= rightEdge - 30;
      const indented = band.x0 >= L + 8;
      // Um parágrafo acaba numa linha curta; depois da conta em destaque, só o recuo abre outro. A linha recuada
      // que segue uma linha cheia é a continuação (a lista com recuo pendurado), não um parágrafo novo.
      const fresh = paragraph === null || paragraph.kind !== "text" || (!display && (prevDisplay ? indented : prevShort));
      if (fresh) startParagraph("text");
      paragraph!.bands.push(band);
      last = band;
    }
    // O parágrafo que fica aberto continua na página seguinte, se ela abrir sem recuo.
  }
  flushParagraph();
  closeGroup();
  return drafts;
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "QUESTION"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP"],
  SECTION: ["SUBSECTION", "CONTENT", "EXERCISE_GROUP"],
  SUBSECTION: ["CONTENT", "EXERCISE_GROUP"],
  EXERCISE_GROUP: ["QUESTION"],
};

export const bookBaldorAlgebraV1: CaptureProfile = {
  id: "book-baldor-algebra-v1",
  version: 1,
  label: "Baldor — Álgebra",
  documentKind: "BOOK",
  description:
    'A Álgebra de Baldor (Nueva Imagen), em espanhol, lida do PDF digital: capítulos, seções (número na margem e título em versal) com a teoria e os exemplos resolvidos como corpo, blocos "Ejercicio N" numerados pela aba vermelha, cada item uma questão. Texto exato da camada; a conta refeita pelas posições dos glifos.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: três assinaturas que o Baldor digital tem página após página. O cabeçalho "Baldor álgebra" em
    TrajanPro, o negrito de 12 pt "Ejercicio" na aba, e o "R." em negrito no fim da conta do exemplo.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let abas = 0;
    let respostas = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      if (spans.some((s) => s.baseline < 38 && /trajan/i.test(s.fontName) && /baldor|cap[ií]tulo/i.test(s.text))) cabecalhos++;
      if (spans.some((s) => s.size >= 11.5 && s.size <= 12.5 && isBold(s) && /^Ejercicio$/.test(s.text.trim()))) abas++;
      if (spans.filter((s) => isBold(s) && s.text.trim() === "R.").length >= 1) respostas++;
    }
    const sinais = cabecalhos + abas * 2 + respostas;
    return {
      score: Math.min(1, sinais / (paginas * 2)),
      evidence: `${cabecalhos} cabeçalhos "Baldor álgebra"/"Capítulo" em TrajanPro, ${abas} abas "Ejercicio" e ${respostas} páginas com "R." em negrito em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  /*
    A cor da página: a caixa creme do exercício e a aba vermelha que a abre (`algebra-color-boxes.ts`). O PDF
    é digital, mas a caixa não é um objeto — é o fundo funde com a faixa da margem. 36 dpi bastam.
  */
  pixelGraphics: { dpi: 36, analyze: algebraColorGraphics },

  zones: zonesOf,

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Álgebra de Baldor em PDF digital, em espanhol: capítulo (CHAPTER), seção numerada na margem (SECTION), subdivisão em versal (SUBSECTION), bloco "Ejercicio N" (EXERCISE_GROUP) e item numerado (QUESTION).',
    ),
};
