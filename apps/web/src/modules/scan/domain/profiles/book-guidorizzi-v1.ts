import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DocumentZone, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { GUIDORIZZI_CHAPTERS } from "./guidorizzi-contents";
import {
  exampleHeading,
  exercisesHeading,
  isArialLine,
  itemMarker,
  joinLines,
  readGuidorizziPage,
  renderLine,
  sectionHeading,
  type GPage,
  type Rect,
} from "./guidorizzi-layout";
import { VISION_CLOSE, VISION_OPEN } from "../resolution-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-guidorizzi-v1` — *Um Curso de Cálculo*, de Hamilton Luiz Guidorizzi (LTC, 6ª ed.), volumes 1 a 4, lidos
 * do PDF que a edição digital dá. Os volumes 1 a 3 foram refeitos pelo calibre e o 4 pelo Acrobat: nenhum tem foto
 * de página, todos têm texto de verdade (Times New Roman), e nos quatro **a conta em destaque é imagem**.
 *
 * O livro, como o PDF o entrega:
 *
 *     [imagem]            abertura do capítulo: número e título em imagem, sem texto (o título vem de `guidorizzi-contents.ts`)
 *     3.2 Definição de…   seção: "3.2" e o título em Arial (em duas linhas, na camada)
 *     Exemplo 9           caixa de fundo creme (a camada não a dá); "Solução" dentro dela
 *     Exercícios 3.2      faixa; os exercícios "1." (Arial, na margem), com as letras a), b) no corpo
 *
 * Decisões, as mesmas dos outros livros digitais (a *Álgebra*): cada capítulo é um `CHAPTER`, cada seção "N.M" uma
 * `SECTION`, cada exemplo um `EXAMPLE` com a teoria dele em `CONTENT`, cada lista "Exercícios N.M" um
 * `EXERCISE_GROUP` e cada exercício numerado uma `QUESTION` (as letras ficam no enunciado, e a aprovação as reparte
 * em subquestões). A teoria é o corpo da seção: um `CONTENT` por parágrafo.
 *
 * **A chave estável** de um exercício é `QUESTION:<capítulo>.<seção>:<número>` ("QUESTION:3.2:4"), e a da
 * subquestão acrescenta a letra ("3.2-4-a"). Na publicação, o grupo "Exercícios 3.2" leva o rótulo "3.2" e a questão
 * o rótulo "4.": é por esse par que as respostas do fim do volume (`book-guidorizzi-respostas-v1`) acham a questão.
 * O número que não vem da camada (o exercício cujo número está dentro da imagem, em boa parte do vol. 1 e quase
 * todo o vol. 4) é deduzido pela sequência — "o anterior mais um" — e só vale se a sequência desembocar no número
 * seguinte que a camada deu; senão a imagem volta a ser parte do exercício anterior.
 *
 * **O que vai à visão** (critério medido; ver o relatório do ensaio): o item ou o parágrafo que tem **imagem de
 * fórmula** no recorte (inline, ou em destaque dentro do exercício); a conta em destaque da teoria, sozinha, em
 * recorte apertado; e a linha em que o apóstrofo da derivada pode ter sumido ("g (x)"), ou o símbolo é ilegível.
 * O resto sai da camada: o texto exato, com o expoente e o índice refeitos pelo corpo e pela linha de base.
 *
 * A caixa do exemplo é um fundo creme que a camada não dá, e a teoria de depois do exemplo e a dele não se
 * distinguem: o exemplo vai do cabeçalho "Exemplo N" até o próximo título (seção, exemplo ou lista de exercícios).
 *
 * Fora do escopo, declarado: o "Material suplementar" do fim (Problemas e desafios, Pré-Cálculo) e a
 * bibliografia. As respostas são outra varredura do mesmo livro.
 */

// ---------------------------------------------------------------------------------------------
// Zonas
// ---------------------------------------------------------------------------------------------

const FRONT_LABEL = "Capa e sumário";
const BODY_LABEL = "Texto";
export const ANSWERS_LABEL = "Respostas, Sugestões ou Soluções";
const BIBLIOGRAPHY_LABEL = "Bibliografia";
const SUPPLEMENT_LABEL = "Material suplementar";

const textOf = (line: TextLine): string => line.text.normalize("NFC");
const pageText = (page: PageModel): string => page.lines.map(textOf).join("\n");

/** As fronteiras do volume: o corpo, as respostas, a bibliografia e o material suplementar. */
export interface Bounds {
  readonly volume: number | null;
  readonly body: number;
  readonly answers: number | null;
  readonly bibliography: number | null;
  readonly supplement: number | null;
}

/** O livro tem texto de corpo na página: pelo menos 4 linhas de Times com uma frase. */
const hasProse = (page: PageModel): boolean => page.lines.filter((line) => /Times/i.test(line.spans[0]?.fontName ?? "") && line.text.length >= 30).length >= 4;

export function boundsOf(pages: readonly PageModel[]): Bounds {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const volume = sorted.slice(0, 12).flatMap((page) => [...pageText(page).matchAll(/\bvolume\s+([1-4])\b|\bv\.\s*([1-4])\b/gi)]).map((m) => Number(m[1] ?? m[2]))[0] ?? null;
  const scale = new Map(sorted.map((page) => [page.pageNumber, readGuidorizziPage(page)]));
  const headed = (page: PageModel): boolean => scale.get(page.pageNumber)!.lines.some((line) => sectionHeading(line) !== null);
  // Uma varredura de páginas do meio do livro (a partir da 41) não tem capa nem sumário: o corpo é a primeira página.
  const body = first > 40 ? first : (sorted.find((page) => headed(page) && hasProse(page))?.pageNumber ?? first);
  const answers = sorted.find((page) => page.pageNumber > body && /Abaixo as respostas da maioria/i.test(pageText(page)))?.pageNumber ?? null;
  const bibliography = sorted.find((page) => page.pageNumber > (answers ?? body) && /APOSTOL, T\. M\./.test(pageText(page)))?.pageNumber ?? null;
  const supplement = sorted.find((page) => page.pageNumber > body && /Materiais Suplementares do livro/i.test(pageText(page)))?.pageNumber ?? null;
  if (answers === null) {
    // O vol. 4 não tem a frase: as respostas abrem com "CAPÍTULO 1 / Exercícios 1.1" numa página sem prosa, depois do corpo.
    const guess = [...sorted].reverse().find((page) => page.pageNumber > body && !hasProse(page) && /CAP[ÍI]TULO 1\b/.test(pageText(page)) && /Exerc[íi]cios 1\.1\b/.test(pageText(page)))?.pageNumber ?? null;
    return { volume, body, answers: guess, bibliography, supplement };
  }
  return { volume, body, answers, bibliography, supplement };
}

function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const bounds = boundsOf(pages);
  const first = [...pages].sort((a, b) => a.pageNumber - b.pageNumber)[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  if (bounds.body > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  zones.push({ label: BODY_LABEL, from: bounds.body });
  if (bounds.answers !== null) zones.push({ label: ANSWERS_LABEL, from: bounds.answers, skip: true });
  const end = bounds.bibliography ?? bounds.supplement;
  if (end !== null) zones.push({ label: bounds.bibliography !== null ? BIBLIOGRAPHY_LABEL : SUPPLEMENT_LABEL, from: end, skip: true });
  if (bounds.supplement !== null && bounds.bibliography !== null && bounds.supplement > bounds.bibliography) zones.push({ label: SUPPLEMENT_LABEL, from: bounds.supplement, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// Linhas visuais
// ---------------------------------------------------------------------------------------------

/** Uma linha visual da página: o que está na mesma altura (texto, marcador e imagens de fórmula inline). */
interface Row extends Rect {
  readonly page: GPage;
  readonly lines: readonly TextLine[];
  readonly inline: readonly Rect[];
  /** Linha só de imagem: conta em destaque ou figura. */
  readonly imageOnly: boolean;
  readonly images: readonly Rect[];
}

const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const height = (r: Rect): number => r.y1 - r.y0;
const union = (items: readonly Rect[]): Rect => ({
  x0: Math.min(...items.map((r) => r.x0)),
  y0: Math.min(...items.map((r) => r.y0)),
  x1: Math.max(...items.map((r) => r.x1)),
  y1: Math.max(...items.map((r) => r.y1)),
});

function rowsOf(page: GPage): Row[] {
  const textRows: { lines: TextLine[]; inline: Rect[] }[] = [];
  for (const line of page.lines) {
    const last = textRows.at(-1);
    const lastBox = last ? union(last.lines) : null;
    if (last && lastBox && overlap(lastBox, line) >= 0.5 * Math.min(height(lastBox), height(line))) last.lines.push(line);
    else textRows.push({ lines: [line], inline: [] });
  }
  const standalone: Rect[] = [];
  for (const image of page.images) {
    let best = -1;
    let bestOverlap = 0;
    textRows.forEach((row, index) => {
      const box = union(row.lines);
      const o = overlap(box, image);
      if (o > bestOverlap && o >= 0.4 * Math.min(height(box), height(image))) {
        best = index;
        bestOverlap = o;
      }
    });
    if (best >= 0) textRows[best]!.inline.push(image);
    else standalone.push(image);
  }
  const rows: Row[] = textRows.map((row) => {
    const box = union([...row.lines, ...row.inline]);
    return { ...box, page, lines: [...row.lines].sort((a, b) => a.x0 - b.x0), inline: row.inline, imageOnly: false, images: row.inline };
  });
  // As imagens soltas, uma sobre a outra (fórmula e a conta seguinte), formam uma linha só.
  const sorted = [...standalone].sort((a, b) => a.y0 - b.y0);
  let group: Rect[] = [];
  const flush = () => {
    if (group.length > 0) rows.push({ ...union(group), page, lines: [], inline: [], imageOnly: true, images: group });
    group = [];
  };
  for (const image of sorted) {
    const gap = group.length === 0 ? 0 : image.y0 - Math.max(...group.map((g) => g.y1));
    if (group.length > 0 && gap > 0.9 * page.scale) flush();
    group.push(image);
  }
  flush();
  return rows.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

const first = (row: Row): TextLine | undefined => row.lines[0];

// ---------------------------------------------------------------------------------------------
// O percurso
// ---------------------------------------------------------------------------------------------

const PAD_X = 3;
const PAD_Y = 2;
/** Uma imagem solta com mais de 13% da altura da página é figura (gráfico); abaixo disso é conta em destaque. */
const FIGURE_HEIGHT = 0.13;

const BLOCK_START = /^(?:Teorema|Defini[çc][ãa]o|Observa[çc][ãa]o|Proposi[çc][ãa]o|Lema|Corol[áa]rio|Demonstra[çc][ãa]o|Solu[çc][ãa]o|Propriedade)\b/;
const SUBITEM = /^(?:[a-z]|[ivx]{1,4})\)\s/;

interface GroupAcc {
  readonly key: string;
  readonly section: string;
  readonly rows: Row[];
  items: { number: string; rows: Row[]; figures: Row[]; inferred?: boolean }[];
  markerX: number | null;
  readonly instruction: Row[];
}

/** O recorte de um conjunto de linhas, uma região por página. */
function regionsOf(rows: readonly Row[], pages: ReadonlyMap<number, PageModel>): ProposedRegion[] {
  const byPage = new Map<number, Rect[]>();
  for (const row of rows) byPage.set(row.page.pageNumber, [...(byPage.get(row.page.pageNumber) ?? []), row]);
  return [...byPage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([pageNumber, parts], index) => {
      const page = pages.get(pageNumber)!;
      const box = union(parts);
      const rect = { x0: box.x0 - PAD_X, x1: box.x1 + PAD_X, y0: box.y0 - PAD_Y, y1: box.y1 + PAD_Y };
      return { pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) };
    });
}

/**
 * A faixa que a visão lê dentro de um item: a imagem de fórmula (no meio da frase, ou em destaque) ou a linha que a
 * geometria não explicou. O resto do item sai da camada de texto, exato, e a faixa entra no lugar dela (`latexTemplate`).
 */
interface Segment {
  readonly page: GPage;
  readonly rect: Rect;
  /** `inline`: a fórmula no meio da frase; `display`: a conta em destaque; `text`: a linha de prosa com fórmula. */
  readonly kind: "inline" | "display" | "text";
  /** O que entra se a visão não leu ou a leitura não vale. */
  readonly fallback: string;
  /** O texto que a camada deu para a faixa (a linha suspeita); vazio na imagem. */
  readonly expected: string;
}

interface Composed {
  /** O texto da camada, sem as imagens. */
  readonly plain: string;
  /** O LaTeX com cada faixa pelo `fallback`. */
  readonly latex: string;
  /** O LaTeX com um marcador no lugar de cada faixa (`fillTemplate`). */
  readonly template: string;
  readonly segments: readonly Segment[];
  readonly suspect: readonly string[];
}

/** A marca interna de "esta linha começa em linha nova", tirada ao colar as linhas (`composeRows`). */
const OWN_LINE = "\u0001";
const UNREAD = "\\fbox{?}";

/**
 * O texto e o LaTeX de uma lista de linhas: a letra `a)` abre linha; a palavra partida no fim da linha se junta; a
 * imagem de fórmula entra como faixa no lugar em que a página a tem (as linhas de texto e as imagens, pela posição).
 * A linha que a camada lê mal (símbolo ilegível, apóstrofo da derivada perdido) também vira faixa.
 */
function composeRows(rows: readonly Row[], textFirst = false): Composed {
  const segments: Segment[] = [];
  const plains: string[] = [];
  const templates: string[] = [];
  const fallbacks: string[] = [];
  const suspect: string[] = [];
  const marker = (segment: Segment): string => {
    segments.push(segment);
    return `${VISION_OPEN}${segments.length - 1}${VISION_CLOSE}`;
  };
  let first = true;
  for (const row of rows) {
    const parts = [
      ...row.lines.map((line) => ({ x: line.x0, line, image: null as Rect | null })),
      ...row.images.map((image) => ({ x: image.x0, line: null as TextLine | null, image })),
    ].sort((a, b) => a.x - b.x);
    const plainParts: string[] = [];
    const templateParts: string[] = [];
    const fallbackParts: string[] = [];
    for (const part of parts) {
      if (part.image !== null) {
        const kind = row.imageOnly ? "display" : textFirst && first ? "text" : "inline";
        const segment: Segment = { page: row.page, rect: part.image, kind, fallback: UNREAD, expected: "" };
        templateParts.push(marker(segment));
        fallbackParts.push(UNREAD);
      } else if (part.line !== null) {
        const rendered = renderLine(part.line);
        plainParts.push(rendered.plain);
        for (const reason of rendered.suspect) if (!suspect.includes(reason)) suspect.push(reason);
        if (rendered.suspect.length > 0) {
          const segment: Segment = { page: row.page, rect: part.line, kind: "text", fallback: rendered.latex, expected: rendered.plain };
          templateParts.push(marker(segment));
        } else templateParts.push(rendered.latex);
        fallbackParts.push(rendered.latex);
      }
    }
    first = false;
    if (templateParts.length === 0) continue;
    // A linha só de imagem (a letra e a conta de um subitem, ou a conta em destaque) fica na sua própria linha: o
    // divisor de subquestões lê "a) …" no começo da linha.
    const own = row.imageOnly ? OWN_LINE : "";
    plains.push(own + plainParts.join(" "));
    templates.push(own + templateParts.join(" "));
    fallbacks.push(own + fallbackParts.join(" "));
  }
  const glue = (parts: readonly string[]): string => {
    let out = "";
    for (const part of parts) {
      const own = part.startsWith(OWN_LINE);
      const text = own ? part.slice(OWN_LINE.length) : part;
      if (text === "") continue;
      if (out === "") out = text;
      else if (own || SUBITEM.test(text)) out += `\n${text}`;
      else out = joinLines([out, text]);
    }
    return out;
  };
  return { plain: glue(plains), latex: glue(fallbacks), template: glue(templates), segments, suspect };
}

/** Os metadados que levam as faixas à visão (`recognizeSegments`) e à aprovação (`guardDigital`). */
function segmentMetadata(composed: Composed, pages: ReadonlyMap<number, PageModel>): Record<string, string | number | readonly string[]> {
  if (composed.segments.length === 0) return {};
  return {
    latexTemplate: composed.template,
    visionBoxes: composed.segments.map((segment) => {
      const page = pages.get(segment.page.pageNumber)!;
      const box = toNormalizedBox({ x0: segment.rect.x0 - 2, x1: segment.rect.x1 + 2, y0: segment.rect.y0 - 2, y1: segment.rect.y1 + 2 }, page);
      return `${segment.page.pageNumber}|${box.x}|${box.y}|${box.width}|${box.height}`;
    }),
    visionFallbacks: composed.segments.map((segment) => segment.fallback),
    // O tamanho da faixa (largura|altura, em pt): a leitura mais longa do que a imagem comporta é invenção (`composeSegments`).
    visionSizes: composed.segments.map((segment) => `${Math.round(segment.rect.x1 - segment.rect.x0)}|${Math.round(segment.rect.y1 - segment.rect.y0)}`),
    visionTexts: composed.segments.map((segment) => segment.expected),
    visionKinds: composed.segments.map((segment) => segment.kind),
    segmentPrompt: "guidorizzi-formula",
    captureNeedsVision: 1,
  };
}

function buildItems(source: readonly PageModel[]): DraftItem[] {
  const bounds = boundsOf(source);
  const zones = zonesOf(source);
  const inBody = (page: PageModel): boolean => {
    let zone: DocumentZone | null = null;
    for (const candidate of zones) if (candidate.from <= page.pageNumber) zone = candidate;
    return zone !== null && zone.skip !== true;
  };
  const pageModels = new Map(source.map((page) => [page.pageNumber, page]));
  const reads: GPage[] = [];
  let scale = 14.2;
  for (const page of [...source].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const read = readGuidorizziPage(page, scale);
    scale = read.scale;
    if (inBody(page)) reads.push(read);
  }

  const drafts: (() => DraftItem | null)[] = [];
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

  // ---- O estado ----
  let chapterKey: string | null = null;
  let chapterId: string | null = null;
  let sectionKey: string | null = null;
  let sectionNumber: string | null = null;
  let exampleKey: string | null = null;
  let group = null as GroupAcc | null;
  let paragraph: Row[] = [];
  let contentCount = 0;

  const chapterTitle = (id: string): string => (bounds.volume !== null ? (GUIDORIZZI_CHAPTERS[bounds.volume]?.[id] ?? null) : null) ?? "";

  const parentOfBody = (): string | null => exampleKey ?? sectionKey ?? chapterKey;

  // ---- O corpo: parágrafos e contas em destaque ----
  const flushParagraph = () => {
    const rows = paragraph;
    paragraph = [];
    if (rows.length === 0) return;
    const parentKey = parentOfBody();
    const inExample = exampleKey !== null;
    drafts.push(() => {
      const composed = composeRows(rows);
      const { plain, latex, segments } = composed;
      if (plain.replace(/\s/g, "").length < 2 && segments.length === 0) return null;
      const needsMath = segments.length > 0;
      const reasons = [...(rows.some((row) => row.images.length > 0) ? ["há imagem de fórmula no meio da frase"] : []), ...composed.suspect];
      return base({
        key: uniqueKey(`CONTENT:${rows[0]!.page.pageNumber}:${++contentCount}`),
        parentKey,
        kind: "CONTENT",
        pageNumber: rows[0]!.page.pageNumber,
        regions: regionsOf(rows, pageModels),
        text: plain,
        latex,
        needsMath,
        confidenceParts: { pattern: 0.9, layout: needsMath ? 0.7 : 0.92, continuity: 0.9 },
        evidence: [
          inExample ? "parágrafo do exemplo resolvido" : "parágrafo de teoria",
          needsMath ? `visão só nas faixas: ${reasons.join("; ")} (${segments.length})` : "texto da camada, com o expoente e o índice pela linha de base",
        ],
        metadata: { digitalGuard: 2, ...segmentMetadata(composed, pageModels) },
      });
    });
  };

  const imageRow = (row: Row, owner: string | null) => {
    const tall = height(row) >= FIGURE_HEIGHT * row.page.height && row.x1 - row.x0 >= 6 * row.page.scale;
    drafts.push(() => {
      if (tall) {
        return base({
          key: uniqueKey(`FIGURE:p${row.page.pageNumber}:${Math.round(row.y0)}`),
          parentKey: owner,
          kind: "FIGURE",
          pageNumber: row.page.pageNumber,
          regions: regionsOf([row], pageModels).map((region) => ({ ...region, role: "ILLUSTRATION" as const })),
          text: "",
          confidenceParts: { layout: 0.85, pattern: 0.7 },
          evidence: ["imagem alta, fora de linha: figura (gráfico)"],
          metadata: { figureKind: "raster", widthFraction: Math.min(1, Math.round(((row.x1 - row.x0) / row.page.width) * 100) / 100) },
        });
      }
      const composed = composeRows([row]);
      return base({
        key: uniqueKey(`CONTENT:${row.page.pageNumber}:${++contentCount}`),
        parentKey: owner,
        kind: "CONTENT",
        pageNumber: row.page.pageNumber,
        regions: regionsOf([row], pageModels),
        text: composed.plain,
        latex: composed.latex,
        needsMath: true,
        confidenceParts: { pattern: 0.85, layout: 0.7 },
        evidence: ["conta em destaque em imagem: a visão lê o recorte"],
        metadata: { digitalGuard: 2, ...segmentMetadata(composed, pageModels) },
      });
    });
  };

  // ---- Títulos ----
  const openChapter = (id: string, row: Row) => {
    flushParagraph();
    closeGroup();
    exampleKey = null;
    chapterId = id;
    const key = uniqueKey(`CHAPTER:${id}`);
    chapterKey = key;
    sectionKey = null;
    const appendix = /^[A-F]$/.test(id);
    const title = chapterTitle(id);
    const label = appendix ? `Apêndice ${id}` : `Capítulo ${id}`;
    drafts.push(() =>
      base({
        key,
        kind: "CHAPTER",
        originalLabel: label,
        number: id,
        title: title === "" ? label : title,
        pageNumber: row.page.pageNumber,
        regions: regionsOf([row], pageModels),
        text: title === "" ? label : `${label} ${title}`,
        confidenceParts: { pattern: 0.85, typography: 0.8, continuity: 0.9 },
        evidence: [title === "" ? "o número do capítulo vem da seção; o título está em imagem e o volume não foi reconhecido" : "o número do capítulo vem da seção; o título vem do sumário do volume"],
      }),
    );
  };

  const openSection = (number: string, title: string, row: Row) => {
    flushParagraph();
    closeGroup();
    exampleKey = null;
    const id = number.split(".")[0]!;
    if (chapterId !== id) openChapter(id, row);
    const key = uniqueKey(`SECTION:${number}`);
    sectionKey = key;
    sectionNumber = number;
    const parentKey = chapterKey;
    drafts.push(() =>
      base({
        key,
        parentKey,
        kind: "SECTION",
        originalLabel: number,
        number,
        title,
        pageNumber: row.page.pageNumber,
        regions: regionsOf([row], pageModels),
        text: `${number} ${title}`,
        confidenceParts: { pattern: 0.95, typography: 0.9, layout: 0.9 },
        evidence: ["número e título da seção em Arial"],
      }),
    );
  };

  const openExample = (number: string, row: Row) => {
    flushParagraph();
    closeGroup();
    const key = uniqueKey(`EXAMPLE:${sectionNumber ?? "0"}:${number}`);
    exampleKey = key;
    const parentKey = sectionKey ?? chapterKey;
    drafts.push(() =>
      base({
        key,
        parentKey,
        kind: "EXAMPLE",
        originalLabel: `Exemplo ${number}`,
        number,
        title: `Exemplo ${number}`,
        pageNumber: row.page.pageNumber,
        regions: regionsOf([row], pageModels),
        text: `Exemplo ${number}`,
        confidenceParts: { pattern: 0.95, typography: 0.9 },
        evidence: ["cabeçalho \"Exemplo N\" da caixa com barra à esquerda"],
      }),
    );
  };

  // ---- Exercícios ----
  function openGroup(section: string, row: Row) {
    flushParagraph();
    closeGroup();
    exampleKey = null;
    const key = uniqueKey(`GROUP:${section}`);
    group = { key, section, rows: [row], items: [], instruction: [], markerX: null };
  }

  /**
   * A sequência confere o número que se deduziu: a corrente de itens deduzidos tem de desembocar no número
   * seguinte do que a camada deu. Se não desemboca (a imagem era a continuação do exercício), volta ao item anterior.
   */
  function settleInferred(items: GroupAcc["items"]): GroupAcc["items"] {
    const out: GroupAcc["items"] = [];
    let chain: GroupAcc["items"] = [];
    const flush = (next: GroupAcc["items"][number] | null) => {
      if (chain.length === 0) return;
      const last = Number(chain.at(-1)!.number);
      const consistent = next === null || Number(next.number) === last + 1;
      if (consistent) out.push(...chain);
      else {
        const owner = out.at(-1)!;
        for (const item of chain) {
          owner.rows.push(...item.rows);
          owner.figures.push(...item.figures);
        }
      }
      chain = [];
    };
    for (const item of items) {
      if (item.inferred) chain.push(item);
      else {
        flush(item);
        out.push(item);
      }
    }
    flush(null);
    return out;
  }

  function closeGroup() {
    const closing = group;
    group = null;
    if (!closing) return;
    closing.items = settleInferred(closing.items);
    const parentKey = sectionKey ?? chapterKey;
    const groupRows = closing.rows;
    drafts.push(() => {
      const numbers = closing.items.map((item) => Number(item.number));
      const gaps = numbers.some((n, i) => i > 0 && n !== numbers[i - 1]! + 1);
      const instruction = composeRows(closing.instruction).plain;
      return base({
        key: closing.key,
        parentKey,
        kind: "EXERCISE_GROUP",
        originalLabel: closing.section,
        number: closing.section,
        title: `Exercícios ${closing.section}`,
        pageNumber: groupRows[0]!.page.pageNumber,
        regions: regionsOf(groupRows, pageModels),
        text: `Exercícios ${closing.section}${instruction === "" ? "" : `\n${instruction}`}`,
        confidenceParts: { pattern: 0.95, continuity: gaps || numbers.length === 0 ? 0.6 : 0.95 },
        evidence: [numbers.length === 0 ? "lista sem exercício numerado" : gaps ? `exercícios ${numbers[0]}…${numbers.at(-1)} com salto na numeração: confira` : `${numbers.length} exercícios, de ${numbers[0]} a ${numbers.at(-1)}`],
        metadata: instruction === "" ? {} : { instruction },
      });
    });
    for (const item of closing.items) {
      const owner = closing.key;
      const section = closing.section;
      const key = uniqueKey(`QUESTION:${section}:${item.number}`);
      drafts.push(() => questionOf(key, owner, section, item.number, item.rows, item.inferred === true));
      for (const figure of item.figures) imageRow(figure, key);
    }
  }

  function questionOf(key: string, parentKey: string, section: string, number: string, rows: readonly Row[], inferred: boolean): DraftItem {
    const composed = composeRows(rows, inferred);
    const needsMath = composed.segments.length > 0;
    const label = `${number}.`;
    const reasons = [
      ...(inferred ? ["o número do exercício está na imagem e foi deduzido pela sequência"] : []),
      ...(rows.some((row) => row.images.length > 0) ? ["há imagem de fórmula no enunciado"] : []),
      ...composed.suspect,
    ];
    return base({
      key,
      parentKey,
      kind: "QUESTION",
      originalLabel: label,
      number,
      pageNumber: rows[0]!.page.pageNumber,
      regions: regionsOf(rows, pageModels),
      text: composed.plain,
      latex: composed.latex,
      needsMath,
      confidenceParts: { pattern: 0.92, layout: needsMath ? 0.7 : 0.92, continuity: 0.95 },
      evidence: [
        rows.some((row, index) => index > 0 && row.page.pageNumber !== rows[0]!.page.pageNumber) ? "exercício que atravessa a página" : "exercício numerado em Arial, na margem esquerda",
        needsMath ? `visão só nas faixas: ${reasons.join("; ")} (${composed.segments.length})` : "texto da camada, com o expoente e o índice pela linha de base",
      ],
      metadata: {
        exercise: section,
        digitalGuard: 2,
        answerless: 1,
        ...segmentMetadata(composed, pageModels),
      },
    });
  }

  /** A imagem larga no alto da página que abre o capítulo (número e título em imagem): não é figura. */
  const isBanner = (row: Row, pageRows: readonly Row[]): boolean =>
    row.y0 < 0.15 * row.page.height &&
    row.x1 - row.x0 >= 0.8 * (row.page.right - row.page.left) &&
    pageRows.some((other) => {
      const heading = first(other) ? sectionHeading(first(other)!) : null;
      return heading !== null && /\.1$/.test(heading.number);
    });

  const isFigureRow = (row: Row): boolean => row.imageOnly && height(row) >= FIGURE_HEIGHT * row.page.height && row.x1 - row.x0 >= 6 * row.page.scale;

  let previous: Row | null = null;

  for (const page of reads) {
    const rows = rowsOf(page);
    for (const row of rows) {
      const line = first(row);
      const heading = line ? sectionHeading(line) : null;
      const exercises = line ? exercisesHeading(line) : null;
      const example = line ? exampleHeading(line) : null;
      const marker = line ? itemMarker(line, page) : null;

      if (heading) {
        openSection(heading.number, heading.title, row);
        previous = row;
        continue;
      }
      if (exercises) {
        openGroup(exercises, row);
        previous = row;
        continue;
      }
      if (example) {
        openExample(example, row);
        previous = row;
        continue;
      }

      if (group) {
        if (marker) {
          group.markerX = first(row)!.x0;
          group.items.push({ number: marker.number, rows: [row], figures: [] });
        } else if (group.items.length > 0 && group.markerX !== null && row.images.length > 0 && row.x0 <= group.markerX + 4 && !isFigureRow(row)) {
          // O número do exercício dentro da imagem (a conta vem junto): só se vê a imagem encostada na margem do número.
          const number = String(Number(group.items.at(-1)!.number) + 1);
          group.items.push({ number, rows: [row], figures: [], inferred: true });
        } else if (group.items.length === 0) {
          if (row.lines.length > 0) group.instruction.push(row);
        } else {
          const item = group.items.at(-1)!;
          if (isFigureRow(row)) item.figures.push(row);
          else item.rows.push(row);
        }
        previous = row;
        continue;
      }

      // Teoria e exemplos
      if (row.imageOnly && isBanner(row, rows)) continue;
      if (row.imageOnly) {
        flushParagraph();
        imageRow(row, parentOfBody());
        previous = row;
        continue;
      }
      const text = line ? textOf(line).trim() : "";
      const gap = previous && previous.page === page ? row.y0 - previous.y1 : 0;
      const indented = paragraph.length > 0 && row.x0 >= Math.min(...paragraph.map((r) => r.x0)) + 0.9 * page.scale;
      const crossed = previous !== null && previous.page !== page;
      const shortEnd = crossed && previous!.x1 < previous!.page.right - 2 * page.scale;
      const fresh = paragraph.length === 0 || gap >= 0.85 * page.scale || indented || shortEnd || BLOCK_START.test(text) || (previous?.imageOnly ?? false);
      if (fresh) flushParagraph();
      paragraph.push(row);
      previous = row;
    }
    // O parágrafo só fecha no próximo título, na imagem em destaque ou na quebra: continua na página seguinte.
  }
  flushParagraph();
  closeGroup();
  return drafts.map((make) => make()).filter((item): item is DraftItem => item !== null);
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["CONTENT", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookGuidorizziV1: CaptureProfile = {
  id: "book-guidorizzi-v1",
  version: 1,
  label: "Guidorizzi — Um Curso de Cálculo",
  documentKind: "BOOK",
  description:
    'Um Curso de Cálculo (Guidorizzi, LTC, 6ª ed.), volumes 1 a 4, do PDF digital: capítulos, seções "N.M", exemplos, a teoria em parágrafos e as listas "Exercícios N.M" com cada exercício numerado uma questão (as letras viram subquestões na aprovação). A conta em imagem vai à visão; o resto sai da camada de texto, com o expoente e o índice refeitos pela geometria.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: o corpo em Times New Roman com o "Exemplo N" e o "Exercícios N.M" em Myriad, e o número do exercício
    ("1.") em Arial na margem. Três assinaturas que o livro tem página após página.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let exemplos = 0;
    let listas = 0;
    let marcadores = 0;
    for (const page of sample) {
      const read = readGuidorizziPage(page);
      if (read.lines.some((line) => exampleHeading(line) !== null && /Myriad/i.test(line.spans[0]?.fontName ?? ""))) exemplos++;
      if (read.lines.some((line) => exercisesHeading(line) !== null)) listas++;
      if (read.lines.some((line) => itemMarker(line, read) !== null && isArialLine(line))) marcadores++;
    }
    return {
      score: Math.min(1, (exemplos + listas * 2 + marcadores) / (paginas * 1.5)),
      evidence: `${exemplos} páginas com "Exemplo N" em Myriad, ${listas} com "Exercícios N.M" e ${marcadores} com exercício numerado em Arial, em ${paginas} páginas`,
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
      'O documento é "Um Curso de Cálculo" de Guidorizzi em PDF digital: capítulo (CHAPTER), seção "N.M" (SECTION), "Exemplo N" (EXAMPLE), lista "Exercícios N.M" (EXERCISE_GROUP) e exercício numerado (QUESTION).',
    ),
};
