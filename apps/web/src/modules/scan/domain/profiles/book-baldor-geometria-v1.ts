import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { toNormalizedBox, type Rect } from "@/shared/geometry/normalized-box";
import { buildVocabulary, cleanTitle, fold, titleReading, type Vocabulary } from "./aritmetica-teoria";
import { cleanInstruction, findAnswerMark, mathSignals, readRoman, theorySignals, toRoman } from "./book-baldor-aritmetica-v1";
import { GEOMETRIA_COLOR_DPI, geometriaColorGraphics } from "./geometria-color";
import { brokenSignals, geometrySignals, subheadOf, theoremHeading, type SubheadKey } from "./geometria-teoria";
import { grow, isCaps, joinPieces, median, percentile, similarity, type Extent, type OcrLine, type PageGeometry, type Piece } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-baldor-geometria-v1` — a *Geometría y Trigonometría* de Baldor (Patria, 2ª ed.), em espanhol, lida do
 * **PDF pesquisável**: as 630 páginas são imagens de ~908 × 1339 pixels (108 × 160 pt, declarando 600 dpi),
 * cortadas por uma marca d'água vermelha e diagonal ("opentor.com"), e a camada de texto é o OCR do tesseract
 * sobre a página ampliada 4×. É a pior fonte que o acervo tem, e o perfil existe para **não fingir** que a lê.
 *
 * O livro (medido nas 630 páginas):
 *
 *     pp. 1–15        prólogo, sumário, breve reseña histórica          fora
 *     pp. 14–430      29 capítulos (CAPÍTULO IX Segmentos proporcionales; TEOREMA 31; Hipótesis / Tesis / Demostración)
 *     pp. 431–461     Tablas matemáticas (cabeçalho "T-nn")             fora: tabela numérica não é questão nem teoria
 *     pp. 462–492     Repasos de Álgebra ("R-nn")                       fora: é álgebra, e o livro de álgebra tem o perfil dele
 *     pp. 493–630     guia "Ejercicios adicionales" (cabeçalho "E-nn")  um grupo por lição, uma questão por item
 *
 * **O apêndice E não traz as soluções.** O que se esperava (a resolução de cada exercício, "44 (pp. 133-135)") é na
 * verdade uma guia de estudo, uma ficha por lição: o número da lição, as seções que ela cobre (com os medalhões),
 * "Puntos importantes" e "Ejercicios adicionales" com a linha "Respuesta: ________" **em branco**. Não há resposta
 * ligada a nada; as fichas viram grupos de questões, sem resposta.
 *
 * Decisões, na linha da Aritmética (`book-baldor-aritmetica-v1`, versão 3):
 *
 * - cada capítulo é um `CHAPTER`; cada medalhão azul-ardósia com um título em versal vermelho (TEOREMA 31, LEMA,
 *   NOTA O ESCOLIO, PUNTO) é uma `SECTION`; o parágrafo, o enunciado do teorema e **cada parte da demonstração**
 *   (Hipótesis, Tesis, Construcción auxiliar, Demostración, Observación) é um `CONTENT` do corpo dela;
 * - a caixa amarela com a aba "Ejercicios" é um `EXERCISE_GROUP`, e cada item "N." dela, uma `QUESTION` com o
 *   "R." no próprio texto (a aprovação o separa, como na Aritmética);
 * - a caixa cor de creme com a aba "Ejemplo" (o teorema recíproco, o postulado) é um `CONTENT` do corpo da seção;
 * - figura, legenda ("Figura 105", "Ejercicio 3") e tabela numérica ficam de fora.
 *
 * Por que a cor é própria (`geometria-color.ts`): a análise da Aritmética achava 78 medalhões a 36 dpi e 360 a 100 dpi.
 *
 * **A fonte decide o que o perfil promete.** O OCR perde o traço do segmento, troca ∠ por "Z" e deixa buracos de
 * 60 pt. Por isso o texto do OCR **nunca é dado como lido** quando o trecho tem notação de geometria ou está
 * quebrado (`geometria-teoria.ts`): vai à visão, **inteiro** (o parágrafo, a hipótese, a demonstração — nunca uma
 * linha), com o prompt de geometria (`geometria-prompts.ts`) e a trava (`geometria-vision-guard.ts`), que descarta a
 * leitura que traz palavra nova demais. O título é o que o OCR leu junto do medalhão, conferido pelo vocabulário do
 * livro: título duvidoso fica sem título e em revisão.
 */

// ---------------------------------------------------------------------------------------------
// A página
// ---------------------------------------------------------------------------------------------

export interface GeoHeader {
  readonly kind: "chapter" | "book" | "other";
  readonly chapter: number | null;
  readonly title: string | null;
  /** "T-5", "R-9", "E-8": o cabeçalho das tabelas, dos repasos e do guia. */
  readonly marker: { readonly letter: "T" | "R" | "E"; readonly number: number } | null;
  readonly text: string;
  readonly rect: Rect;
}

export interface GeoOpening {
  readonly chapter: number | null;
  readonly title: string;
  readonly rect: Rect;
}

export interface GeoPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** De que lado fica a faixa lateral colorida: as páginas pares do PDF são as ímpares do livro, com a faixa à direita. */
  readonly strip: "right" | "left";
  readonly header: GeoHeader | null;
  readonly opening: GeoOpening | null;
  readonly lines: readonly OcrLine[];
  /** A entrelinha típica, em pontos da página. */
  readonly step: number;
  readonly left: number;
  readonly right: number;
  readonly medals: readonly Rect[];
  /** As caixas amarelas de exercício e as de exemplo, de cima para baixo. */
  readonly boxes: readonly Rect[];
  readonly examples: readonly Rect[];
  readonly tabs: readonly Rect[];
}

const rectOf = (g: { x0: number; y0: number; x1: number; y1: number }): Rect => ({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 });

/** "CAPÍTULO IX Segmentos proporcionales 93": o capítulo, o título e (tirado) o número impresso. */
function parseHeader(text: string, rect: Rect): GeoHeader | null {
  const flat = fold(text);
  if (flat === "") return null;
  const marker = /(?:^|\s)([TRE])\s?-\s?(\d{1,3})(?:\s|$)/.exec(flat);
  const markerOf = marker ? { letter: marker[1] as "T" | "R" | "E", number: Number.parseInt(marker[2]!, 10) } : null;
  // O título sai do texto original, com os acentos: `fold` serve só para comparar.
  const match = /^(\S+)\s+(\S+)\s*(.*)$/u.exec(text.replace(/\s+/g, " ").trim());
  if (match && similarity(match[1] ?? "", "CAPITULO") >= 0.7) {
    // O título acaba no primeiro trecho que não é palavra: o OCR lê o filete do cabeçalho como "_—— ".
    const words: string[] = [];
    for (const word of (match[3] ?? "").split(" ")) {
      // O traço e o sublinhado que o OCR lê do filete na frente do título ("CAPÍTULO XXVIII - Logaritmos") não o encerram.
      if (words.length === 0 && !/\p{L}/u.test(word)) continue;
      if (!/^[\p{L}\p{N}:,;()¿?.-]+$/u.test(word) || !/\p{L}|^\d{1,4}$/u.test(word)) break;
      words.push(word);
    }
    const title = words.join(" ").replace(/\s+\d{1,4}$/, "").replace(/^[-–—.\s]+/, "").trim();
    return { kind: "chapter", chapter: readRoman(match[2] ?? ""), title: title === "" ? null : title, marker: markerOf, text, rect };
  }
  if (/BALDOR/.test(flat) || /GEOMETR/.test(flat)) return { kind: "book", chapter: null, title: null, marker: markerOf, text, rect };
  return { kind: "other", chapter: null, title: null, marker: markerOf, text, rect };
}

/** O título de capítulo sem o lixo que o OCR deixa no fim ("Ángulos mn o") e com a frase em maiúscula depois do ponto. */
export const chapterTitle = (raw: string): string => {
  const tokens = cleanTitle(raw).split(" ");
  while (tokens.length > 1 && tokens.at(-1)!.replace(/[^\p{L}]/gu, "").length <= 3) tokens.pop();
  return tokens.join(" ").replace(/\.\s+(\p{Ll})/gu, (_, letter: string) => `. ${letter.toUpperCase()}`);
};

const sentenceCase = (text: string): string => {
  const lower = text.toLowerCase().replace(/\s+/g, " ").trim();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

/** "Capítulo II" em corpo grande e, na linha de baixo, o título em versal: a página de abertura, com a ilustração em cima. */
function findOpening(lines: readonly OcrLine[], W: number, H: number): GeoOpening | null {
  for (const [index, line] of lines.entries()) {
    if (line.y < H * 0.2 || line.y > H * 0.75) continue;
    const match = /^(\S+)\s*(.*)$/.exec(fold(line.text));
    if (!match || similarity(match[1] ?? "", "CAPITULO") < 0.75 || line.x0 > W * 0.3) continue;
    const next = lines[index + 1];
    if (!next || !isCaps(next.text)) continue;
    return {
      chapter: readRoman(match[2] ?? ""),
      title: sentenceCase(next.text.replace(/^[^\p{L}]+/u, "")),
      rect: { x0: Math.min(line.x0, next.x0), y0: line.y - H * 0.035, x1: Math.max(line.x1, next.x1), y1: next.y + H * 0.01 },
    };
  }
  return null;
}

/** Lê uma página: o que é cabeçalho, o que é faixa lateral, e as linhas de texto que sobram. */
export function readGeoPage(page: PageModel): GeoPage {
  const { width: W, height: H } = page;
  const strip: "right" | "left" = page.pageNumber % 2 === 0 ? "right" : "left";
  const pieces: Piece[] = page.lines
    .flatMap((line) => line.spans)
    .filter((span) => span.text.trim() !== "")
    .map((span) => ({ text: span.text.trim(), x0: span.x0, x1: span.x1, y: span.baseline, size: span.size }));

  const band = pieces.filter((piece) => piece.y < H * 0.078);
  const body = pieces.filter((piece) => piece.y >= H * 0.078 && piece.y <= H * 0.985);

  // A faixa lateral: o lixo que o OCR lê dos enfeites e da aba ("Ejercicios", "ñ ;", "E").
  const kept = body.filter((piece) => {
    if (strip === "right" && piece.x0 >= W * 0.9) return false;
    if (strip === "left" && piece.x1 <= W * 0.115) return false;
    if (!/[\p{L}\p{N}]/u.test(piece.text) && piece.x1 - piece.x0 < W * 0.04 && (piece.x0 < W * 0.16 || piece.x0 > W * 0.84)) return false;
    return true;
  });

  const tolerance = H * 0.0055;
  const rows: { y: number; pieces: Piece[] }[] = [];
  for (const piece of [...kept].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const row = rows.find((candidate) => Math.abs(candidate.y - piece.y) <= tolerance);
    if (row) {
      row.pieces.push(piece);
      row.y = median(row.pieces.map((p) => p.y));
    } else rows.push({ y: piece.y, pieces: [piece] });
  }
  const lines: OcrLine[] = rows
    .sort((a, b) => a.y - b.y)
    .map((row) => {
      const sorted = [...row.pieces].sort((a, b) => a.x0 - b.x0);
      return { y: row.y, x0: sorted[0]!.x0, x1: Math.max(...sorted.map((p) => p.x1)), pieces: sorted, text: joinPieces(sorted) };
    });

  const gaps = lines.slice(1).map((line, index) => line.y - (lines[index]?.y ?? line.y)).filter((gap) => gap >= H * 0.015 && gap <= H * 0.045);
  const step = median(gaps) || H * 0.027;

  const long = kept.filter((piece) => piece.text.length >= 10);
  const left = long.length >= 3 ? percentile(long.map((piece) => piece.x0), 0.05) : strip === "right" ? W * 0.075 : W * 0.12;
  const right = long.length >= 3 ? percentile(long.map((piece) => piece.x1), 0.97) : strip === "right" ? W * 0.9 : W * 0.95;

  const bandText = joinPieces([...band].sort((a, b) => a.x0 - b.x0));
  const bandRect: Rect = {
    x0: Math.min(...band.map((p) => p.x0), W),
    y0: 0,
    x1: Math.max(...band.map((p) => p.x1), 0),
    y1: Math.max(...band.map((p) => p.y + 3), H * 0.06),
  };
  const graphics = (kind: string): Rect[] => page.graphics.filter((g) => g.kind === kind).map(rectOf).sort((a, b) => a.y0 - b.y0);

  return {
    pageNumber: page.pageNumber,
    width: W,
    height: H,
    strip,
    header: band.length > 0 ? parseHeader(bandText, bandRect) : null,
    opening: findOpening(lines, W, H),
    lines,
    step,
    left,
    right,
    medals: graphics("color-medal"),
    boxes: graphics("color-box"),
    examples: graphics("color-example"),
    tabs: graphics("color-tab"),
  };
}

// ---------------------------------------------------------------------------------------------
// As zonas e os capítulos
// ---------------------------------------------------------------------------------------------

export interface GeoZones {
  /** Primeira página do corpo, das tabelas, dos repasos e do guia (`Infinity` quando não há). */
  readonly body: number;
  readonly tables: number;
  readonly review: number;
  readonly guide: number;
}

/**
 * Onde cada parte do livro começa, pelo que a página diz dela — não por número de página cravado:
 * o corpo, duas páginas antes do primeiro cabeçalho de capítulo (a abertura do capítulo I não tem cabeçalho);
 * as tabelas, no "TABLAS MATEMÁTICAS" ou no primeiro "T-nn"; os repasos, no "Repaso N de Álgebra" ou no "R-nn";
 * o guia, na primeira ficha com "(pp. a-b)".
 */
export function zonesOf(reads: readonly GeoPage[]): GeoZones {
  const firstHeader = reads.find((read) => read.header?.kind === "chapter" && read.header.title !== null);
  const first = reads[0]?.pageNumber ?? 1;
  const body = firstHeader ? Math.max(first, firstHeader.pageNumber - 2) : first;
  const after = (from: number, test: (read: GeoPage) => boolean): number => reads.find((read) => read.pageNumber > from && test(read))?.pageNumber ?? Number.POSITIVE_INFINITY;
  const tables = after(body + 100, (read) => read.header?.marker?.letter === "T" || /^TABLAS\s+MATEM/i.test(fold(read.lines[0]?.text ?? "")));
  const review = after(Number.isFinite(tables) ? tables : body + 100, (read) => read.header?.marker?.letter === "R" || /^Repasos?\s*\d*\s*de\s+Algebra/i.test(fold([read.header?.text ?? "", ...read.lines.slice(0, 2).map((l) => l.text)].join(" ").trim())));
  const guide = after(Number.isFinite(review) ? review : body + 100, (read) => read.lines.some((line) => /\(\s*pp\.?\s*\d+\s*[-–—]\s*\d+\s*\)/i.test(line.text)));
  return { body, tables, review, guide };
}

export type PageZone = "front" | "body" | "tables" | "review" | "guide";

export function zoneOfGeoPage(zones: GeoZones, pageNumber: number): PageZone {
  if (pageNumber >= zones.guide) return "guide";
  if (pageNumber >= zones.review) return "review";
  if (pageNumber >= zones.tables) return "tables";
  return pageNumber >= zones.body ? "body" : "front";
}

/**
 * Dois títulos de capítulo são o mesmo: a semelhança de letras (>= 0,55), ou um é o **fragmento** do outro. A marca d'água
 * come o meio do título do cabeçalho ("Funci tri étricas de" por "Funciones trigonométricas de ángulos"): ao menos duas
 * palavras de 3 letras ou mais do mais curto abrem uma palavra do mais longo, e são 60% delas.
 */
export function titlesAgree(a: string, b: string): boolean {
  if (similarity(a, b) >= 0.55) return true;
  const words = (text: string): string[] => fold(text).toLowerCase().split(/[^a-zñ]+/).filter((word) => word.length >= 3);
  const [shorter, longer] = words(a).length <= words(b).length ? [words(a), words(b)] : [words(b), words(a)];
  if (shorter.length < 2) return shorter.length === 1 && longer.some((word) => word === shorter[0]);
  const matched = shorter.filter((word) => longer.some((other) => other.startsWith(word) || word.startsWith(other)));
  return matched.length >= 2 && matched.length / shorter.length >= 0.6;
}

export interface ChapterPlan {
  readonly start: number;
  readonly number: number;
  readonly title: string | null;
  readonly evidence: string;
  /** Por que o título merece uma olhada: palavra que o livro não confirma. */
  readonly review: string | null;
  readonly rect: Rect;
}

/**
 * Os capítulos, pelo título do cabeçalho corrente e pela abertura. O número que o OCR lê no cabeçalho
 * ("CAPÍTULO XXV/", "J0%/", "JI-F") erra mais que acerta, e um livro lido de ponta a ponta não pula nem repete
 * capítulo: o número é o da sequência, e o que o OCR leu vai à evidência. O capítulo seguinte começa quando duas
 * páginas seguidas trazem um título que não se parece com o do capítulo atual; o título é o mais confirmado pelo
 * vocabulário do livro, entre os que o OCR leu.
 */
export function planChapters(reads: readonly GeoPage[], zones: GeoZones, vocabulary: Vocabulary): ChapterPlan[] {
  const body = reads.filter((read) => zoneOfGeoPage(zones, read.pageNumber) === "body");
  const byNumber = new Map(reads.map((read) => [read.pageNumber, read]));
  interface Cluster {
    start: number;
    rect: Rect;
    titles: string[];
    readNumbers: (number | null)[];
    fromOpening: boolean;
  }
  const clusters: Cluster[] = [];
  const same = (cluster: Cluster, title: string): boolean => cluster.titles.some((known) => titlesAgree(known, title));
  let pending: { page: number; title: string; chapter: number | null; rect: Rect }[] = [];

  for (const read of body) {
    const opening = read.opening;
    const header = read.header?.kind === "chapter" && read.header.title !== null ? read.header : null;
    const title = opening ? chapterTitle(opening.title) : header ? chapterTitle(header.title ?? "") : null;
    if (title === null || title.replace(/[^\p{L}]/gu, "").length < 5) continue;
    const chapter = opening ? opening.chapter : (header?.chapter ?? null);
    const rect = opening ? opening.rect : header!.rect;
    const current = clusters.at(-1);
    if (!current) {
      clusters.push({ start: body[0]!.pageNumber, rect, titles: [title], readNumbers: [chapter], fromOpening: opening !== null });
      continue;
    }
    if (opening ? current.titles.some((known) => similarity(known, title) >= 0.85 || (!current.fromOpening && titlesAgree(known, title))) : same(current, title)) {
      current.titles.push(title);
      current.readNumbers.push(chapter);
      pending = [];
      continue;
    }
    if (opening) {
      clusters.push({ start: read.pageNumber, rect, titles: [title], readNumbers: [chapter], fromOpening: true });
      pending = [];
      continue;
    }
    pending.push({ page: read.pageNumber, title, chapter, rect });
    const agreed = pending.length >= 2 && titlesAgree(pending[0]!.title, pending.at(-1)!.title);
    if (agreed) {
      // A abertura do capítulo é a página sem cabeçalho que vem antes da primeira com cabeçalho.
      const firstPage = pending[0]!.page;
      // Até duas páginas antes: a abertura sem cabeçalho (a de antes pode ter o cabeçalho "BALDOR" das páginas pares).
      const lookback = [byNumber.get(firstPage - 1), byNumber.get(firstPage - 2)];
      let start = firstPage;
      for (const before of lookback) {
        if (before && before.header === null && before.pageNumber > current.start + 2 && before.pageNumber >= zones.body) start = before.pageNumber;
      }
      clusters.push({ start, rect: pending[0]!.rect, titles: pending.map((p) => p.title), readNumbers: pending.map((p) => p.chapter), fromOpening: false });
      pending = [];
    } else if (pending.length > 3) pending.shift();
  }

  return clusters.map((cluster, index) => {
    const readings = cluster.titles.map((title) => ({ title, reading: titleReading(title, vocabulary) }));
    const best = [...readings].sort((a, b) => a.reading.unknown.length - b.reading.unknown.length || b.title.length - a.title.length)[0];
    const credible = best !== undefined && (best.reading.credible || best.reading.doubtful);
    const votes = cluster.readNumbers.filter((n): n is number => n !== null);
    const sequence = index + 1;
    const agree = votes.filter((n) => n === sequence).length;
    return {
      start: cluster.start,
      number: sequence,
      title: credible ? best!.title : null,
      evidence: `${cluster.fromOpening ? "abertura de capítulo" : "cabeçalho corrente"}; número pela sequência (${agree} de ${votes.length} leituras do OCR concordam)${credible ? "" : "; título do cabeçalho não confirmado pelo vocabulário do livro"}`,
      review: !credible ? "título do capítulo não confirmado pelo vocabulário do livro: confira na página de abertura" : best!.reading.credible ? null : `título do capítulo com palavra que o livro não confirma (${best!.reading.unknown.join(", ")}): confira`,
      rect: cluster.rect,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// A caminhada
// ---------------------------------------------------------------------------------------------

interface Block {
  readonly parentKey: string;
  readonly kind: "prose" | "example";
  part: SubheadKey | null;
  readonly lines: { readonly pageNumber: number; readonly text: string; readonly y: number; readonly x1: number }[];
  readonly slices: Map<number, Extent>;
  readonly steps: Map<number, number>;
  readonly reasons: string[];
  lost: boolean;
}

interface ItemDraft {
  number: number;
  repaired: boolean;
  pageNumber: number;
  texts: string[];
  slices: Map<number, Extent>;
  /** Onde o item começa na página (y), e o limite que o recorte não passa (a legenda da figura, o item seguinte). */
  top: number;
  limit: number | null;
  column: { x0: number; x1: number };
  notSegmented?: boolean;
  /** A ficha do guia fecha o item na linha "Respuesta:": a linha seguinte é outro item, com ou sem número lido. */
  closed?: boolean;
}

interface GroupDraft {
  key: string;
  parentKey: string;
  label: string;
  number: number | null;
  pageNumber: number;
  fromTab: boolean;
  instruction: string;
  instructionIssue: string | null;
  items: ItemDraft[];
  slices: Map<number, Extent>;
  evidence: string;
  lessonPages?: string;
  /** As linhas que o OCR leu na caixa, por página (y): onde o bloco da visão pode ser cortado sem partir um item. */
  ys: Map<number, number[]>;
  /** A ficha do guia: a faixa da página que vai à visão (do "Ejercicios adicionales" ao "Calificación"). */
  sheet?: Map<number, { y0: number; y1: number }>;
  /** Na ficha do guia: onde acaba a lista de pontos importantes (página, y), para a caixa inteira virar um item quando o OCR não leu nenhum. */
  floor?: { page: number; y: number; width: { x0: number; x1: number } };
}

type Node =
  | { readonly type: "draft"; readonly draft: DraftItem }
  | { readonly type: "group"; readonly group: GroupDraft };

const ITEM_ANCHOR = /^[^\p{L}\p{N}¿¡(]{0,3}\s*(\d{1,3})\s*[.,)]\s*(?=\S)/u;
const CAPTION = /^\W*(?:[—–-]\s*)?(?:Ejercicio|Figura|Fig\.?)\s*\d*\W*$/iu;

/** Uma linha que é só a legenda da figura ("— Figura 105 —", "— Ejercicio 3 —"): do desenho, não do texto. */
export const isCaption = (text: string): boolean => CAPTION.test(text.trim()) || /^\W*(?:Figura|Ejercicio)\s*\d{1,3}\W{0,3}$/iu.test(text.trim());

const COLUMN_PAD = 1;

/**
 * O recorte de um trecho em cada página: a coluna inteira, da primeira à última linha (com a folga de sempre), e nunca
 * menos que três entrelinhas — a visão que lê uma linha só inventa (a Aritmética mediu: 12% dos trechos).
 */
export function columnRegions(slices: ReadonlyMap<number, Extent>, geometry: ReadonlyMap<number, GeoGeometry>, minSteps = 3): ProposedRegion[] {
  return [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      const extent = slices.get(pageNumber);
      if (!page || !extent) return [];
      const minimum = page.step * minSteps;
      let { y0, y1 } = extent;
      if (y1 - y0 < minimum) {
        const center = (y0 + y1) / 2;
        [y0, y1] = [center - minimum / 2, center + minimum / 2];
      }
      const rect: Rect = { x0: Math.min(extent.x0, page.left) - COLUMN_PAD, x1: Math.max(extent.x1, page.right) + COLUMN_PAD, y0, y1 };
      return [{ pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

/**
 * Onde cortar a faixa de uma caixa que não cabe numa leitura só: nos vãos entre as linhas que o OCR leu, para não
 * partir um item ao meio. Cada bloco tem no máximo `maxHeight` (a visão lê melhor um recorte de poucos itens);
 * o corte é o meio do maior vão que cai na parte final do bloco, e, sem linha nenhuma ali, a 90% do máximo.
 *
 * Com `minGap`, só vale como vão o espaço de pelo menos essa altura (uns dois espaços de linha): o OCR que leu só
 * algumas linhas da página deixa "vãos" de uma linha para outra do mesmo item, e cortar ali parte o enunciado. A
 * procura então vai até 1,2 vez o máximo, que é o que o bloco aguenta sem ficar grande demais.
 */
export function splitBlocks(y0: number, y1: number, ys: readonly number[], maxHeight: number, minGap = 0): [number, number][] {
  const sorted = [...ys].sort((a, b) => a - b);
  const out: [number, number][] = [];
  let start = y0;
  while (y1 - start > maxHeight * 1.2) {
    const lines = sorted.filter((y) => y >= start);
    const pick = (lo: number, hi: number, least: number): number | null => {
      let best: number | null = null;
      let bestGap = 0;
      for (let i = 0; i + 1 < lines.length; i++) {
        const a = lines[i]!;
        const b = lines[i + 1]!;
        const mid = (a + b) / 2;
        if (mid >= lo && mid <= hi && b - a >= least && b - a > bestGap) {
          best = mid;
          bestGap = b - a;
        }
      }
      return best;
    };
    const cut =
      (minGap > 0 ? pick(start + maxHeight * 0.45, start + maxHeight * 1.2, minGap) : null) ??
      pick(start + maxHeight * 0.55, start + maxHeight, 0) ??
      start + maxHeight * 0.9;
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, y1]);
  return out;
}

/**
 * Os recortes da visão de uma caixa de exercícios: a faixa de cada página, em blocos de no máximo `maxFraction` da
 * altura da página. O primeiro bloco é o principal; os outros, continuação.
 */
export function blockRegions(extents: ReadonlyMap<number, Extent>, ys: ReadonlyMap<number, readonly number[]>, geometry: ReadonlyMap<number, GeoGeometry>, maxFraction: number): ProposedRegion[] {
  const regions: ProposedRegion[] = [];
  for (const pageNumber of [...extents.keys()].sort((a, b) => a - b)) {
    const page = geometry.get(pageNumber);
    const extent = extents.get(pageNumber);
    if (!page || !extent) continue;
    const x0 = Math.min(extent.x0, page.left) - COLUMN_PAD;
    const x1 = Math.max(extent.x1, page.right) + COLUMN_PAD;
    for (const [y0, y1] of splitBlocks(extent.y0, extent.y1, ys.get(pageNumber) ?? [], page.height * maxFraction, page.step * 1.8)) {
      regions.push({ pageNumber, box: toNormalizedBox({ x0, x1, y0, y1 }, page), role: regions.length === 0 ? "PRIMARY" : "CONTINUATION" });
    }
  }
  return regions;
}

interface GeoGeometry extends PageGeometry {
  readonly left: number;
  readonly right: number;
  readonly step: number;
}

/** A linha cabe no começo de um item de exercício: "1." ou "12.", e o que vem depois é texto. */
export const itemAnchor = (text: string): number | null => {
  const match = ITEM_ANCHOR.exec(text);
  return match ? Number.parseInt(match[1]!, 10) : null;
};

const ORDINALS = ["primer", "primero", "segundo", "tercer", "tercero", "cuarto", "quinto"];

/**
 * O título de um caso ("SEGUNDO CASO. TEOREMA 22", "CASO II"), do vocabulário do próprio livro: o ordinal ou o numeral
 * romano e a palavra "caso", e o "TEOREMA N" que vem junto. Só o que está impresso; nada é completado.
 */
export function caseHeading(raw: string): string | null {
  const text = fold(raw.replace(/^[^\p{L}]+/u, "")).replace(/\s+/g, " ").trim();
  const ordinal = /^(\p{L}+)\s+CASO\b\.?\s*(.*)$/iu.exec(text);
  const roman = /^CASO\s+(I{1,3}|IV|V)\b\.?\s*(.*)$/i.exec(text);
  let head: string;
  let rest: string;
  if (ordinal && ORDINALS.includes(ordinal[1]!.toLowerCase())) {
    head = `${ordinal[1]![0]!.toUpperCase()}${ordinal[1]!.slice(1).toLowerCase()} caso`;
    rest = ordinal[2] ?? "";
  } else if (roman) {
    head = `Caso ${roman[1]!.toUpperCase()}`;
    rest = roman[2] ?? "";
  } else return null;
  const theorem = /^TEOREMAS?\s*(\d{1,3})\b/i.exec(rest.trim());
  return theorem ? `${head}. Teorema ${theorem[1]}` : head;
}

const REVIEW_TITLE_NOTE = "título do medalhão não lido ou não confirmado pelo vocabulário do livro: confira no recorte";

export function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const reads = pages.map(readGeoPage);
  const vocabulary: Vocabulary = buildVocabulary(reads.flatMap((read) => read.lines.map((line) => line.text)));
  const zones = zonesOf(reads);
  const plans = planChapters(reads, zones, vocabulary);
  const planByPage = new Map(plans.map((plan) => [plan.start, plan]));

  const nodes: Node[] = [];
  const keys = new Set<string>();
  const geometry = new Map<number, GeoGeometry>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; keys.has(key); n++) key = `${base}#${n}`;
    keys.add(key);
    return key;
  };

  let chapterKey: string | null = null;
  let sectionKey: string | null = null;
  /** Quantos trechos a seção já tem: o primeiro não pode começar no meio da frase. */
  let blocksInSection = 0;
  let groupCount = 0;
  let sectionCount = 0;
  let contentCount = 0;
  let group: GroupDraft | null = null;
  let block: Block | null = null;
  const current = (): Block | null => block;
  let boxOpenAtBottom = false;
  let carried: string[] = [];

  const heading = (read: GeoPage, rect: Rect, draft: Omit<DraftItem, "regions" | "pageNumber" | "printedPage" | "lines" | "confidence" | "latex" | "needsMath" | "metadata"> & { metadata?: DraftItem["metadata"]; needsMath?: boolean }) => {
    flushBlock();
    nodes.push({
      type: "draft",
      draft: {
        pageNumber: read.pageNumber,
        printedPage: null,
        regions: [{ pageNumber: read.pageNumber, box: toNormalizedBox(rect, read), role: "PRIMARY" }],
        latex: null,
        needsMath: false,
        confidence: 0,
        metadata: {},
        lines: [],
        ...draft,
      },
    });
  };

  // ---- a teoria: trechos que viram o corpo da seção ----
  function flushBlock(): void {
    const open = block;
    block = null;
    if (!open) return;
    const text = open.lines.map((line) => line.text.trim()).join("\n");
    if ((text.match(/\p{L}/gu) ?? []).length < 3 && !open.lost) return;
    // Letras soltas da marca d'água ("ye / TE. / A / RL"): sem uma palavra de 3 letras, sem dígito e sem sinal, não há texto nem fórmula.
    if (!open.lost && !/\p{L}{3}/u.test(text) && !/[\d=+<>]/.test(text)) return;
    // O mesmo com uma ou outra palavra de 3 letras no meio ("AN SEA TN TU AL LN"): quase só fragmentos, nenhuma palavra de 4 letras.
    if (!open.lost && !/[\d=+<>]/.test(text)) {
      const tokens = text.match(/\p{L}+/gu) ?? [];
      if (tokens.length >= 6 && tokens.filter((token) => token.length >= 4).length < tokens.length * 0.2) return;
    }
    let expected = 0;
    for (const [pageNumber, extent] of open.slices) expected += (extent.y1 - extent.y0) / (open.steps.get(pageNumber) ?? 4);
    // O primeiro trecho da seção que começa em minúscula, em travessão ou em vírgula: a frase perdeu o começo (o enunciado em negrito, que o OCR lê mal).
    const startsMidSentence = blocksInSection === 0 && open.kind === "prose" && open.part === null && /^[^\p{Lu}\d¿¡(“"'[]/u.test(text.trim());
    blocksInSection++;
    const reasons = [
      ...open.reasons,
      ...(startsMidSentence ? ["o trecho começa no meio da frase: o começo o OCR não leu"] : []),
      // "Hipótesis", "Tesis"... sozinhos: o subtítulo foi lido e a fórmula embaixo, não. Só a visão a lê.
      ...((open.part === "hipotesis" || open.part === "tesis" || open.part === "construccion" || open.part === "demostracion") && open.lines.length <= 1 && text.length < 40 ? ["parte do teorema só com o subtítulo: o corpo (a fórmula) o OCR não leu"] : []),
      ...theorySignals(text),
      ...geometrySignals(text),
      ...brokenSignals(open.lines, { vocabulary, expectedLines: expected, prose: open.kind === "prose" && open.part !== "hipotesis" && open.part !== "tesis" && open.part !== "demostracion" }),
    ];
    const unique = [...new Set(reasons)];
    const first = open.lines[0];
    const pageNumber = first?.pageNumber ?? Math.min(...open.slices.keys());
    nodes.push({
      type: "draft",
      draft: {
        key: uniqueKey(`CONTENT:${pageNumber}:${++contentCount}`),
        parentKey: open.parentKey,
        kind: "CONTENT",
        originalLabel: null,
        number: null,
        title: null,
        pageNumber,
        printedPage: null,
        regions: columnRegions(open.slices, geometry),
        text,
        latex: null,
        needsMath: unique.length > 0,
        confidence: 0,
        confidenceParts: { pattern: 0.85, layout: unique.length > 0 ? 0.5 : 0.9, continuity: 0.9 },
        evidence: [
          open.kind === "example" ? "caixa de exemplo (creme, aba \"Ejemplo\"), lida pela cor" : "trecho de teoria, fora das caixas",
          ...(open.part ? [`parte do teorema: ${open.part}`] : []),
          ...unique.map((reason) => `visão: ${reason}`),
        ],
        metadata: {
          visionPrompt: "geometria-teoria",
          // A visão precisa da página na resolução nativa (600 dpi → ~900 px de largura): a 200 dpi, a página de 108 pt tem 300 px.
          visionDpi: 600,
          // A trava corta o que a visão escreve além do recorte: quantas linhas ele comporta, e o que o OCR dele tem.
          geoGuard: 1,
          visionLines: Math.max(1, Math.round(expected)),
          ...(open.part ? { theoremPart: open.part } : {}),
          ...(open.kind === "example" ? { box: "ejemplo" } : {}),
        },
        lines: [],
      },
    });
  }

  const newBlock = (read: GeoPage, kind: Block["kind"], part: SubheadKey | null): Block => {
    flushBlock();
    const parentKey = sectionKey ?? chapterKey!;
    block = { parentKey, kind, part, lines: [], slices: new Map(), steps: new Map(), reasons: carried, lost: false };
    carried = [];
    return block;
  };

  const LOST = "trecho que a camada de texto não leu (a marca d'água cobriu): confira no recorte";

  const addLine = (read: GeoPage, line: OcrLine, text: string, extend: { from: number | null }) => {
    const open = block!;
    open.lines.push({ pageNumber: read.pageNumber, text, y: line.y, x1: line.x1 });
    open.steps.set(read.pageNumber, read.step);
    const top = extend.from !== null ? extend.from : line.y - read.step * 0.8;
    grow(open.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: top, y1: line.y + read.step * 0.45 });
  };

  /** Uma linha de teoria: abre trecho novo, ou continua o aberto. */
  const addTheory = (read: GeoPage, line: OcrLine): void => {
    const parentKey = sectionKey ?? chapterKey;
    const text = line.text.trim();
    if (parentKey === null || text === "" || isCaption(text)) return;
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const W = read.width;
    const sub = subheadOf(text);
    const previous = block?.lines.at(-1);
    let fresh = block === null || block.parentKey !== parentKey || block.kind !== "prose" || sub !== null;
    let gap = 0;
    if (!fresh && block && previous) {
      if (previous.pageNumber === read.pageNumber) {
        gap = line.y - previous.y;
        const ended = /[.:;!?)]\s*$/.test(previous.text);
        const indented = line.x0 - read.left > W * 0.025;
        // O vão maior que duas entrelinhas e meia, depois de frase que acabou, ou o recuo de parágrafo novo. A hipótese,
        // a tese e a demonstração são uma peça só até o subtítulo seguinte: o vão entre as fórmulas não as parte.
        const whole = block.part === "hipotesis" || block.part === "tesis" || block.part === "demostracion";
        if (whole) fresh = false;
        else if (gap > read.step * 2.6 && ended) fresh = true;
        else if (ended && indented && /^[¿¡(\p{Lu}]/u.test(text)) fresh = true;
      } else {
        const unfinished = !/[.:;!?)]\s*$/.test(previous.text);
        fresh = !unfinished;
      }
    }
    if (fresh) {
      newBlock(read, "prose", sub?.key ?? null);
    } else if (block && previous && previous.pageNumber === read.pageNumber && gap > read.step * 4 && gap <= read.step * 14) {
      // O buraco no meio do trecho: o OCR não leu nada ali, e a visão lê o recorte inteiro.
      if (!block.reasons.includes(LOST)) block.reasons.push(LOST);
      block.lost = true;
      addLine(read, line, text, { from: previous.y + read.step * 0.3 });
      return;
    }
    addLine(read, line, text, { from: null });
  };

  // ---- os exercícios ----
  const openGroup = (read: GeoPage, box: Rect, fromTab: boolean): GroupDraft => {
    flushBlock();
    const parentKey = sectionKey ?? chapterKey!;
    const draft: GroupDraft = {
      key: uniqueKey(`EXERCISE_GROUP:${read.pageNumber}:${++groupCount}`),
      parentKey,
      label: "Ejercicios",
      number: null,
      pageNumber: read.pageNumber,
      fromTab,
      instruction: "",
      instructionIssue: null,
      items: [],
      slices: new Map(),
      evidence: fromTab ? "caixa amarela com a aba \"Ejercicios\", lida pela cor da página" : "caixa amarela sem aba: o bloco não continua o da página anterior",
      ys: new Map(),
    };
    group = draft;
    nodes.push({ type: "group", group: draft });
    grow(draft.slices, read.pageNumber, box);
    return draft;
  };

  const addItemLine = (read: GeoPage, g: GroupDraft, line: OcrLine, box: Rect, column: { x0: number; x1: number }): void => {
    const text = line.text.trim();
    if (text === "" || isCaption(text) || !/[\p{L}\p{N}]/u.test(text)) return;
    g.ys.set(read.pageNumber, [...(g.ys.get(read.pageNumber) ?? []), line.y]);
    const number = itemAnchor(text);
    const last = g.items.at(-1);
    const expected = (last?.number ?? 0) + 1;
    const accepted = number !== null && (number === expected || (number > expected && number <= expected + 3 && last !== undefined) || (last === undefined && number <= 3));
    // O item cujo número o OCR não leu: a linha que abre depois da resposta do anterior, em maiúscula, no recuo do número.
    const hanging =
      number === null &&
      last !== undefined &&
      findAnswerMark(last.texts.join(" ")) !== null &&
      /^[¿¡"(]?\p{Lu}/u.test(text) &&
      text.length >= 28 &&
      line.x0 < read.left + read.width * 0.06 &&
      line.y - (last.slices.get(read.pageNumber)?.y1 ?? line.y) > -read.step;
    const forced = !accepted && !hanging && last?.closed === true;
    if (accepted || hanging || forced) {
      const item: ItemDraft = {
        number: accepted ? number! : expected,
        repaired: !accepted || number !== expected,
        pageNumber: read.pageNumber,
        texts: [text],
        slices: new Map(),
        top: line.y - read.step * 0.8,
        limit: null,
        column,
      };
      if (last && last.pageNumber === read.pageNumber && last.limit === null) last.limit = item.top;
      g.items.push(item);
      grow(item.slices, read.pageNumber, { x0: column.x0, x1: column.x1, y0: item.top, y1: line.y + read.step * 0.45 });
      grow(g.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: item.top, y1: line.y + read.step * 0.45 });
      return;
    }
    if (last === undefined) {
      // Antes do item 1: a instrução do bloco ("Hallar el valor de:") ou o item 1 sem o número.
      if (findAnswerMark(text.replace(/\s+/g, " ")) !== null) {
        const item: ItemDraft = { number: 1, repaired: true, pageNumber: read.pageNumber, texts: [text], slices: new Map(), top: line.y - read.step * 0.8, limit: null, column };
        g.items.push(item);
        grow(item.slices, read.pageNumber, { x0: column.x0, x1: column.x1, y0: item.top, y1: line.y + read.step * 0.45 });
      } else {
        g.instruction = `${g.instruction} ${text}`.trim();
      }
      return;
    }
    // Continuação do item aberto: a resposta que deu a volta, ou a segunda linha do enunciado.
    if (last.pageNumber !== read.pageNumber && !last.slices.has(read.pageNumber)) last.slices.set(read.pageNumber, { x0: column.x0, x1: column.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
    last.texts.push(text);
    grow(last.slices, read.pageNumber, { x0: column.x0, x1: column.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
    grow(g.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
  };

  // ---- o guia "Ejercicios adicionales" (E-nn): uma ficha por lição, sem resposta impressa ----
  let guideChapter: string | null = null;
  let guideMode: "pre" | "items" | "after" = "after";
  const LESSON = /\(\s*pp\.?\s*(\d+)\s*[-–—]\s*(\d+)\s*\)/i;

  const walkGuide = (read: GeoPage): void => {
    if (guideChapter === null) {
      guideChapter = uniqueKey(`CHAPTER:${read.pageNumber}:E`);
      chapterKey = guideChapter;
      sectionKey = null;
      blocksInSection = 0;
      heading(read, { x0: 0, y0: 0, x1: read.width, y1: read.height * 0.07 }, {
        key: guideChapter,
        parentKey: null,
        kind: "CHAPTER",
        originalLabel: "Apéndice E",
        number: "E",
        title: "Ejercicios adicionales",
        text: "Apéndice E Ejercicios adicionales",
        confidenceParts: { pattern: 0.8, layout: 0.8 },
        evidence: ['guia de estudo do fim do livro (cabeçalho "E-nn"): uma ficha por lição, com "Respuesta: ____" em branco — não são soluções'],
      });
    }
    const column = { x0: read.left, x1: read.right };
    const page: Rect = { x0: read.left, x1: read.right, y0: 0, y1: read.height };
    // A ficha que passa para esta página: a página inteira, até a nota; a lição nova, abaixo, tira esta faixa.
    const continued = group !== null && guideMode === "items" ? group : null;
    continued?.sheet?.set(read.pageNumber, { y0: read.height * 0.07, y1: read.height * 0.965 });
    for (const line of read.lines) {
      const text = line.text.trim();
      if (text === "") continue;
      const lesson = LESSON.exec(text);
      if (lesson) {
        continued?.sheet?.delete(read.pageNumber);
        const label = `Ejercicios adicionales (pp. ${lesson[1]}-${lesson[2]})`;
        group = {
          key: uniqueKey(`EXERCISE_GROUP:${read.pageNumber}:${++groupCount}`),
          parentKey: guideChapter,
          label,
          number: null,
          pageNumber: read.pageNumber,
          fromTab: false,
          instruction: "",
          instructionIssue: null,
          items: [],
          slices: new Map(),
          evidence: 'ficha da lição, pelo "(pp. a-b)" do cabeçalho do guia',
          lessonPages: `${lesson[1]}-${lesson[2]}`,
          ys: new Map(),
          sheet: new Map(),
        };
        nodes.push({ type: "group", group });
        guideMode = "pre";
        continue;
      }
      if (group === null) continue;
      if (/^Calificaci/i.test(fold(text))) {
        const span = group.sheet?.get(read.pageNumber);
        if (span) span.y1 = Math.max(span.y0 + read.step, line.y - read.step * 0.3);
        guideMode = "after";
        continue;
      }
      if (guideMode === "pre") {
        if (line.y < read.height * 0.62 && (/^[\W]{0,2}[a-eA-E]\s?[)\]]|^[a-e]\s|puntos|secciones|importantes/i.test(fold(text)) || line.x0 > read.left + read.width * 0.1)) {
          group.floor = { page: read.pageNumber, y: line.y + read.step * 0.6, width: column };
        }
        const heading = (/^Ejercicios?\b/i.test(fold(text)) || /adicional/i.test(fold(text))) && text.length < 32;
        if (heading) {
          guideMode = "items";
          group.sheet?.set(read.pageNumber, { y0: Math.max(read.height * 0.07, line.y - read.step * 1.2), y1: read.height * 0.965 });
        } else if (itemAnchor(text) === 1 && line.x0 - read.left < read.width * 0.06 && text.length > 14 && !/^\d\s*[.,]?\s*[a-z]\)/i.test(text)) {
          guideMode = "items";
          group.sheet?.set(read.pageNumber, { y0: Math.max(read.height * 0.07, line.y - read.step * 1.2), y1: read.height * 0.965 });
        }
        if (!heading && guideMode === "items") addItemLine(read, group, line, page, column);
        continue;
      }
      if (guideMode !== "items") continue;
      if (/^Respuesta/i.test(fold(text))) {
        const last = group.items.at(-1);
        if (last) last.closed = true;
        continue;
      }
      if (/^[_\s.\-—–]{3,}$/.test(text) || /^[\W_]*$/.test(text)) continue;
      grow(group.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
      addItemLine(read, group, line, page, column);
    }
  };

  // ---- as páginas ----
  for (const read of reads) {
    geometry.set(read.pageNumber, { pageNumber: read.pageNumber, width: read.width, height: read.height, left: read.left, right: read.right, step: read.step });
    const zone = zoneOfGeoPage(zones, read.pageNumber);
    if (zone === "tables" || zone === "review" || zone === "front") {
      flushBlock();
      group = null;
      boxOpenAtBottom = false;
      continue;
    }
    if (zone === "guide") {
      walkGuide(read);
      continue;
    }

    const plan = planByPage.get(read.pageNumber);
    if (plan) {
      sectionKey = null;
      blocksInSection = 0;
      group = null;
      boxOpenAtBottom = false;
      const roman = toRoman(plan.number);
      const key = uniqueKey(`CHAPTER:${read.pageNumber}:${plan.number}`);
      chapterKey = key;
      heading(read, plan.rect.y1 > plan.rect.y0 ? plan.rect : { x0: 0, y0: 0, x1: read.width, y1: read.height * 0.07 }, {
        key,
        parentKey: null,
        kind: "CHAPTER",
        originalLabel: `Capítulo ${roman}`,
        number: roman,
        title: plan.title,
        text: [`Capítulo ${roman}`, plan.title ?? ""].join(" ").trim(),
        confidenceParts: { pattern: plan.title ? 0.85 : 0.6, layout: 0.85 },
        evidence: [plan.evidence, ...(plan.review ? [plan.review] : [])],
        metadata: plan.review ? { captureReview: plan.review } : {},
      });
    }
    if (chapterKey === null) continue;

    // A página que abre o capítulo, sem cabeçalho: o que está acima do primeiro medalhão é a legenda da ilustração e o título grande.
    const isStart = plan !== undefined && read.header === null;
    const firstMedal = read.medals[0];
    const skipAbove = read.opening ? read.opening.rect.y1 : isStart && firstMedal ? firstMedal.y0 - read.step * 0.9 : 0;

    // Os títulos desta página: cada medalhão com a linha de versal na altura dele.
    interface Start {
      y: number;
      title: string | null;
      raw: string;
      consumed: OcrLine[];
      heading: { word: string; number: number | null } | null;
      medal: boolean;
    }
    const starts: Start[] = [];
    const used = new Set<OcrLine>();
    const titleLine = (line: OcrLine): boolean => {
      if (line.y < skipAbove || used.has(line)) return false;
      const text = line.text.trim();
      // O título é versal: "TEOREMA 31" (com dígito, que `isCaps` recusa), e não a frase "Teorema de Tales. Si varias…".
      return text.length <= 90 && (isCaps(text) || caseHeading(text) !== null || (theoremHeading(text) !== null && text.length <= 40 && text === text.toUpperCase()));
    };
    for (const medal of read.medals) {
      const cy = (medal.y0 + medal.y1) / 2;
      // O versal vermelho fica ao lado do medalhão, às vezes acima do centro dele (títulos de duas linhas): a janela
      // sobe até ~9 pt, e vale o grupo de linhas em versal mais próximo do centro.
      const window = read.lines.filter((line) => line.y >= cy - read.height * 0.056 && line.y <= cy + read.height * 0.02 && titleLine(line));
      const nearest = [...window].sort((a, b) => Math.abs(a.y - cy) - Math.abs(b.y - cy))[0];
      const candidates = nearest === undefined ? [] : window.filter((line) => Math.abs(line.y - nearest.y) <= read.step * 1.7 || Math.abs(line.y - cy) <= read.height * 0.016);
      const consumed: OcrLine[] = [];
      for (const line of candidates) consumed.push(line);
      let next = consumed.at(-1);
      while (next) {
        const after: OcrLine | undefined = read.lines[read.lines.indexOf(next) + 1];
        if (after && !used.has(after) && after.y - next.y <= read.step * 1.7 && isCaps(after.text) && consumed.length < 3) {
          consumed.push(after);
          next = after;
        } else break;
      }
      for (const line of consumed) used.add(line);
      const raw = consumed.map((line) => line.text.replace(/^[^\p{L}]+/u, "")).join(" ");
      const top = consumed.length > 0 ? Math.min(cy, ...consumed.map((line) => line.y)) : cy;
      starts.push({ y: top - read.step * 0.9, title: null, raw, consumed, heading: raw ? theoremHeading(raw) : null, medal: true });
    }
    // O título de teorema sem medalhão (a cor não o achou): "TEOREMA 17" em versal no meio da página.
    for (const line of read.lines) {
      if (line.y < skipAbove || used.has(line) || !titleLine(line)) continue;
      const heading = theoremHeading(line.text);
      if (!heading || starts.some((start) => Math.abs(start.y - line.y) < read.step * 2)) continue;
      used.add(line);
      starts.push({ y: line.y - read.step * 0.9, title: null, raw: line.text.replace(/^[^\p{L}]+/u, ""), consumed: [line], heading, medal: false });
    }
    starts.sort((a, b) => a.y - b.y);
    let startAt = 0;

    const openSection = (start: Start): void => {
      // O trecho aberto é o da seção que acaba: fecha antes de a seção nova zerar a contagem.
      flushBlock();
      let title: string | null = null;
      const notes: string[] = [];
      if (start.heading) {
        title = `${sentenceCase(start.heading.word)}${start.heading.number !== null ? ` ${start.heading.number}` : ""}`;
        // O resto do versal na mesma linha de teorema ("TEOREMA RECÍPROCO"): fica no título.
        const rest = start.raw.replace(/^\S+\s*\d*\s*/, "").trim();
        if (rest !== "" && isCaps(rest)) title = cleanTitle(start.raw);
        else if (start.heading.number === null) notes.push("número do teorema não lido pelo OCR");
      } else if (start.consumed.some((line) => caseHeading(line.text) !== null)) {
        // "SEGUNDO CASO. TEOREMA 22", "CASO II": o vocabulário do próprio livro, lido como está impresso. Só a linha do
        // caso vale: o que o OCR leu na linha de cima ("AABC=AA'B'C", do desenho) não é título.
        title = caseHeading(start.consumed.find((line) => caseHeading(line.text) !== null)!.text);
      } else if (start.raw !== "") {
        const clean = cleanTitle(start.raw);
        const reading = titleReading(clean, vocabulary);
        // Título certo é título em que o livro confirma todas as palavras e o OCR não deixou sinal solto dentro dele.
        const stray = /[)|=\\\][(<>{}]/.test(clean);
        if (reading.credible && reading.unknown.length === 0 && !stray) title = clean;
        else if (reading.credible || reading.doubtful) {
          title = clean;
          notes.push(`título duvidoso (${stray ? "sinal solto do OCR" : reading.unknown.join(", ")}): confira`);
        } else notes.push(`título lido pelo OCR ("${start.raw.slice(0, 50)}") não confere com o vocabulário do livro: fica sem título`);
      } else notes.push(REVIEW_TITLE_NOTE);
      const key = uniqueKey(`SECTION:${read.pageNumber}:${++sectionCount}`);
      sectionKey = key;
      blocksInSection = 0;
      const rect: Rect = start.consumed.length > 0
        ? { x0: read.left, x1: read.right, y0: Math.min(...start.consumed.map((l) => l.y)) - read.step * 0.8, y1: Math.max(...start.consumed.map((l) => l.y)) + read.step * 0.5 }
        : { x0: read.left, x1: read.right, y0: start.y, y1: start.y + read.step * 2 };
      heading(read, rect, {
        key,
        parentKey: chapterKey,
        kind: "SECTION",
        originalLabel: title,
        number: start.heading?.number !== null && start.heading?.number !== undefined ? String(start.heading.number) : null,
        title,
        text: title ?? "",
        confidenceParts: { pattern: start.medal ? 0.88 : 0.7, layout: title ? 0.85 : 0.5 },
        evidence: [start.medal ? "medalhão azul-ardósia lido pela cor, com o título em versal ao lado" : "título de teorema em versal, sem medalhão (a cor não o achou)", ...notes],
        metadata: {
          ...(start.heading ? { theorem: start.heading.word.toLowerCase() } : {}),
          ...(notes.length > 0 ? { captureReview: notes.join("; ") } : {}),
        },
      });
    };

    // ---- as linhas, de cima para baixo ----
    const inBox = (line: OcrLine, boxes: readonly Rect[]): number => boxes.findIndex((box) => line.y >= box.y0 - read.step * 0.3 && line.y <= box.y1 + read.step * 0.3);
    const tabOf = (box: Rect): boolean => read.tabs.some((tab) => Math.abs(tab.y0 - box.y0) < read.height * 0.04 && tab.y1 > box.y0);

    // A caixa continua a da página anterior: sem aba, no alto, e a de antes ia até o pé. O grupo abre na primeira linha
    // dentro da caixa, e não no começo da página: a seção que a caixa fecha é a que abriu antes dela.
    const groupAt = new Map<number, GroupDraft>();
    const exampleBlocks = new Map<number, Block>();
    const openedAtBottom = boxOpenAtBottom;
    const groupFor = (index: number): GroupDraft => {
      const known = groupAt.get(index);
      if (known) return known;
      const box = read.boxes[index]!;
      const tab = tabOf(box);
      const continues = index === 0 && !tab && group !== null && openedAtBottom && box.y0 < read.height * 0.2;
      let g: GroupDraft;
      if (continues) {
        g = group!;
        grow(g.slices, read.pageNumber, box);
      } else g = openGroup(read, box, tab);
      groupAt.set(index, g);
      return g;
    };

    for (const line of read.lines) {
      if (line.y < skipAbove) continue;
      // A seção que começa antes desta linha.
      while (startAt < starts.length && starts[startAt]!.y <= line.y + read.step * 0.4) {
        openSection(starts[startAt]!);
        startAt++;
      }
      if (starts.some((start) => start.consumed.includes(line))) continue;
      const boxIndex = inBox(line, read.boxes);
      if (boxIndex >= 0) {
        flushBlock();
        const box = read.boxes[boxIndex]!;
        addItemLine(read, groupFor(boxIndex), line, box, { x0: box.x0, x1: box.x1 });
        continue;
      }
      const exampleIndex = inBox(line, read.examples);
      if (exampleIndex >= 0) {
        const box = read.examples[exampleIndex]!;
        let ex = exampleBlocks.get(exampleIndex);
        if (!ex || current() !== ex) {
          ex = newBlock(read, "example", null);
          exampleBlocks.set(exampleIndex, ex);
          grow(ex.slices, read.pageNumber, { ...box });
          ex.steps.set(read.pageNumber, read.step);
        }
        const text = line.text.trim();
        if (text !== "" && /[\p{L}\p{N}]/u.test(text)) ex.lines.push({ pageNumber: read.pageNumber, text, y: line.y, x1: line.x1 });
        continue;
      }
      if (current()?.kind === "example") flushBlock();
      addTheory(read, line);
    }
    while (startAt < starts.length) {
      openSection(starts[startAt]!);
      startAt++;
    }
    // A caixa de exemplo ou de exercício sem nenhuma linha lida: a cor prova que ela existe, e a visão a lê.
    read.examples.forEach((box, index) => {
      if (exampleBlocks.has(index) || chapterKey === null) return;
      const ex = newBlock(read, "example", null);
      grow(ex.slices, read.pageNumber, { ...box });
      ex.steps.set(read.pageNumber, read.step);
      ex.lost = true;
      ex.reasons.push("caixa de exemplo em que o OCR não leu nenhuma linha: só a visão a lê");
    });
    // A caixa em que o OCR não leu linha nenhuma também é um grupo.
    read.boxes.forEach((_, index) => groupFor(index));
    boxOpenAtBottom = read.boxes.some((box) => box.y1 > read.height * 0.9);
    // O bloco de teoria que a página deixa aberto continua na seguinte; o de exemplo fecha aqui.
    if (current()?.kind === "example") flushBlock();
  }
  flushBlock();


  // ---- os grupos e os itens, na ordem do livro ----
  const drafts: DraftItem[] = [];
  for (const node of nodes) {
    if (node.type === "draft") {
      drafts.push(node.draft);
      continue;
    }
    const g = node.group;
    // A caixa que a cor achou e em que o OCR não sustentou item nenhum: a caixa inteira vira um item, para a visão e a revisão.
    if (g.items.length === 0 && g.lessonPages !== undefined) {
      // A ficha do guia em que o OCR não leu item nenhum: a parte de baixo da página, depois da lista de pontos importantes.
      const page = geometry.get(g.floor?.page ?? g.pageNumber);
      if (page) {
        const y0 = g.floor?.y ?? page.height * 0.45;
        const ext: Extent = { x0: page.left, x1: page.right, y0: Math.min(y0, page.height * 0.8), y1: page.height * 0.96 };
        const slices = new Map<number, Extent>([[g.floor?.page ?? g.pageNumber, ext]]);
        g.slices = slices;
        g.items.push({ number: 1, repaired: true, pageNumber: g.floor?.page ?? g.pageNumber, texts: [], slices: new Map([[g.floor?.page ?? g.pageNumber, { ...ext }]]), top: ext.y0, limit: null, column: { x0: ext.x0, x1: ext.x1 }, notSegmented: true });
      }
    } else if (g.items.length === 0 && g.slices.size > 0 && g.lessonPages === undefined) {
      const slices = new Map<number, Extent>();
      for (const [pageNumber, extent] of g.slices) slices.set(pageNumber, { ...extent });
      const first = Math.min(...slices.keys());
      const ext = slices.get(first)!;
      g.items.push({ number: 1, repaired: true, pageNumber: first, texts: [], slices, top: ext.y0, limit: null, column: { x0: ext.x0, x1: ext.x1 }, notSegmented: true });
    }
    if (g.items.length === 0 || g.slices.size === 0) continue;
    const instruction = g.instruction.trim() === "" ? { text: "", issue: null } : cleanInstruction(g.instruction.trim());
    // A caixa vai inteira à visão (em blocos, se for grande): a faixa da ficha do guia, ou a da caixa amarela.
    const sheetExtents = new Map<number, Extent>();
    for (const [pageNumber, span] of g.sheet ?? []) {
      const page = geometry.get(pageNumber);
      if (page) sheetExtents.set(pageNumber, { x0: page.left, x1: page.right, y0: span.y0, y1: span.y1 });
    }
    const boxRegions = blockRegions(sheetExtents.size > 0 ? sheetExtents : g.slices, g.ys, geometry, g.lessonPages !== undefined ? 0.5 : 0.3);
    // Os números que a sequência mostra e o OCR não leu: a questão existe no livro e não existe na captura. Fica dito, em vez de sumir.
    const seen = new Set(g.items.map((item) => item.number));
    const missing = Array.from({ length: Math.max(0, ...seen) }, (_, i) => i + 1).filter((n) => !seen.has(n));
    drafts.push({
      key: g.key,
      parentKey: g.parentKey,
      kind: "EXERCISE_GROUP",
      originalLabel: g.label,
      number: g.number === null ? null : String(g.number),
      title: g.label,
      pageNumber: Math.min(...(sheetExtents.size > 0 ? sheetExtents : g.slices).keys()),
      printedPage: null,
      regions: boxRegions.length > 0 ? boxRegions : columnRegions(g.slices, geometry, 1),
      text: [g.label, instruction.text].filter((part) => part !== "").join("\n"),
      latex: null,
      // A visão lê a caixa inteira, e os itens saem da leitura (`box-reading.ts`).
      needsMath: boxRegions.length > 0,
      confidence: 0,
      confidenceParts: { pattern: g.fromTab || g.lessonPages !== undefined ? 0.9 : 0.7, continuity: 0.85 },
      evidence: [
        g.evidence,
        "o livro não numera o bloco: o grupo é o da caixa",
        ...(missing.length > 0 ? [`itens que a sequência mostra e o OCR não leu: ${missing.join(", ")}`] : []),
      ],
      metadata: {
        ...(instruction.text === "" ? {} : { instruction: instruction.text }),
        ...(boxRegions.length > 0
          ? {
              boxRead: 1,
              visionPrompt: g.lessonPages !== undefined ? "geometria-ficha" : "geometria-caja",
              visionDpi: 600,
              geoGuard: 1,
              ...(g.lessonPages !== undefined ? { answerless: 1 } : {}),
            }
          : {}),
        ...(missing.length > 0 ? { missingItems: missing.join(","), captureReview: `faltam os itens ${missing.join(", ")}: o OCR não leu o número nem o texto` } : {}),
      },
      lines: [],
    });

    const answered = g.items.filter((item) => findAnswerMark(item.texts.join(" ")) !== null).length;
    // Só a ficha do guia sabe que não tem resposta. O corpo do livro imprime "R." em coluna vermelha que o OCR quase não
    // lê (trigonometria: nenhum "R." lido e todos impressos): a ausência no OCR não prova que a página não tem, e a
    // visão, que lê a caixa com o prompt "R. só onde está impresso", é quem decide.
    const printsAnswers = g.lessonPages === undefined || (answered >= 2 && answered >= g.items.length * 0.4);
    for (const item of [...g.items].sort((a, b) => a.number - b.number)) {
      const text = item.texts.join("\n");
      const mark = findAnswerMark(text.replace(/\s+/g, " ")) !== null;
      for (const [pageNumber, extent] of item.slices) {
        // O recorte vai até a legenda da figura (o que o OCR não leu entre a última linha e ela é do item).
        const page = geometry.get(pageNumber);
        if (page && item.limit !== null && pageNumber === item.pageNumber) extent.y1 = Math.max(extent.y1, Math.min(item.limit - page.step * 0.15, extent.y1 + page.step * 3));
      }
      const reasons: string[] = item.notSegmented
        ? ["caixa inteira como um item: o OCR não sustentou os itens, e o recorte é o que importa"]
        : [
            ...mathSignals(text, 0),
            ...geometrySignals(text),
            ...brokenSignals(item.texts.map((t) => ({ text: t })), { vocabulary, expectedLines: null, prose: false }),
          ];
      const unique = [...new Set(reasons)];
      const review = [instruction.issue, item.notSegmented ? "a caixa inteira é um item: o OCR não sustentou a numeração" : null, item.repaired ? "número do item pela sequência" : null].filter(
        (part): part is string => part !== null,
      );
      drafts.push({
        key: uniqueKey(`QUESTION:${item.pageNumber}:${g.key}:${item.number}`),
        parentKey: g.key,
        kind: "QUESTION",
        originalLabel: `${item.number}.`,
        number: String(item.number),
        title: null,
        pageNumber: item.pageNumber,
        printedPage: null,
        regions: columnRegions(item.slices, geometry, 2.5),
        text,
        latex: null,
        // A caixa é lida inteira (o grupo); o item só vai sozinho à visão quando a caixa não foi lida.
        needsMath: unique.length > 0 && boxRegions.length === 0,
        confidence: 0,
        confidenceParts: { pattern: item.repaired ? 0.7 : 0.9, layout: unique.length > 0 ? 0.5 : 0.9, continuity: item.repaired ? 0.6 : 0.95 },
        evidence: [
          item.notSegmented ? "itens não segmentados: a caixa inteira é um item para dividir na revisão" : item.repaired ? "número do item pela sequência (o OCR não o leu)" : "número lido, na sequência do bloco",
          mark ? 'resposta "R." no próprio item' : g.lessonPages !== undefined ? 'a ficha do guia não imprime resposta ("Respuesta:" em branco)' : 'sem "R.": a resposta não foi encontrada',
          ...unique.map((reason) => `visão: ${reason}`),
        ],
        metadata: {
          ...(instruction.text === "" ? {} : { instruction: instruction.text }),
          ...(mark ? { answerMark: "R." } : {}),
          captureGuard: 1,
          geoGuard: 1,
          visionPrompt: "geometria-item",
          visionDpi: 600,
          ...(item.notSegmented ? { notSegmented: 1 } : {}),
          ...(printsAnswers ? {} : { answerless: 1 }),
          ...(item.notSegmented ? { captureNeedsVision: 1 } : {}),
          ...(review.length > 0 ? { captureReview: review.join("; ") } : {}),
        },
        lines: [],
      });
    }
  }
  return drafts;
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "QUESTION"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP"],
  SECTION: ["CONTENT", "EXERCISE_GROUP"],
  EXERCISE_GROUP: ["QUESTION"],
};

export const bookBaldorGeometriaV1: CaptureProfile = {
  id: "book-baldor-geometria-v1",
  version: 2,
  label: "Baldor — Geometría y Trigonometría",
  documentKind: "BOOK",
  description:
    'A Geometría y Trigonometría de Baldor (Patria), em espanhol, lida do PDF pesquisável (OCR de uma digitalização de 908 × 1339 px com marca d\'água): 29 capítulos, seções (o medalhão azul-ardósia e o título em versal vermelho: TEOREMA 31, LEMA) com a teoria como corpo — o enunciado, a Hipótesis, a Tesis, a Demostración —, caixas "Ejercicios" com itens "N." e resposta "R.", e as fichas do guia "Ejercicios adicionales" (E-nn). Tabelas (T-nn) e Repasos de Álgebra (R-nn) ficam de fora.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: assinaturas que um livro de geometria digitalizado não finge. O cabeçalho "BALDOR GEOMETRÍA Y
    TRIGONOMETRÍA", o "TEOREMA N" em versal, os subtítulos Hipótesis/Tesis/Demostración e o cabeçalho de capítulo. O
    "BALDOR ARITMÉTICA" não vale: a palavra de que o perfil precisa é GEOMETR.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let capitulos = 0;
    let teoremas = 0;
    let subtitulos = 0;
    for (const page of sample) {
      const read = readGeoPage(page);
      if (read.header && /GEOMETR/.test(fold(read.header.text))) cabecalhos++;
      if (read.header?.kind === "chapter") capitulos++;
      teoremas += read.lines.filter((line) => theoremHeading(line.text) !== null && /^\W*TEOREMA/i.test(fold(line.text))).length;
      subtitulos += read.lines.filter((line) => subheadOf(line.text) !== null && /^(?:hip|tes|dem|cons)/i.test(fold(line.text))).length;
    }
    const sinais = cabecalhos * 3 + capitulos * 0.5 + teoremas * 2 + subtitulos * 1.5;
    return {
      score: Math.min(1, sinais / (paginas * 3)),
      evidence: `${cabecalhos} cabeçalhos "BALDOR GEOMETRÍA", ${capitulos} cabeçalhos de capítulo, ${teoremas} títulos "TEOREMA N" e ${subtitulos} subtítulos Hipótesis/Tesis/Demostración em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  /*
    A cor da página: o medalhão, a caixa de exercício, a caixa de exemplo e as abas (`geometria-color.ts`). A 100 dpi:
    a análise da Aritmética, a 36, achava 78 medalhões onde a de 100 dpi acha 390.
  */
  pixelGraphics: { dpi: GEOMETRIA_COLOR_DPI, analyze: geometriaColorGraphics },

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Geometría y Trigonometría de Baldor, digitalizada e lida por OCR, em espanhol: capítulo (CHAPTER), seção em versal com medalhão (SECTION: "TEOREMA 31", "LEMA"), o corpo da seção (CONTENT: enunciado, Hipótesis, Tesis, Demostración), bloco "Ejercicios" (EXERCISE_GROUP) e item numerado com a resposta "R." no próprio texto (QUESTION).',
    ),
};
