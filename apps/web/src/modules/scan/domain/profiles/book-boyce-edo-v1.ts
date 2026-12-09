import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { DocLine } from "../document";
import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import { alglinProfile, mergedPages, type AlglinSpec } from "./alglin-layout";
import { BOYCE_CHAPTERS, BOYCE_SECTIONS } from "./edo-boyce-sections";
import { restoreLigatures } from "./guidorizzi-ligatures";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-boyce-edo-v1` — *Equações Diferenciais Elementares e Problemas de Valores de Contorno* (Boyce, DiPrima e Meade, 11ª ed.,
 * LTC, 2020), 937 páginas, PDF nativo mas **impresso de HTML** (Skia/Chromium, Times e Myriad, página de 595 pt de largura e altura
 * variável). O layout, como o PDF o entrega:
 *
 *     capítulo            imagem de 503 pt de largura no alto da página (sem texto); o número e o título vêm do sumário
 *     N.M Título          caixa desenhada (31×24 pt, a 46 pt da borda) com o título em traços; em 61 das 74 seções o texto também
 *                         está na camada: a `prepare` tira os dois e põe uma linha só, sintética, com o número e o título do sumário
 *     EXEMPLO n | título  Arial negrito 11,4 pt; o corpo do exemplo é Myriad condensada 10,3 pt, dentro de uma caixa
 *     Problemas           SourceSansPro 14,8 pt, uma lista por seção (uma só); "Problemas de Revisão do Capítulo" no fim do capítulo 2
 *     N.                  o número do problema, em Times negrito, a 46 pt; as partes "a." a 92 pt (os problemas marcados com ícone
 *                         trazem o número dentro do texto, "1. Resolva…", recuado a 70 pt)
 *     Referências         fim do capítulo: fora do escopo
 *
 * A conta (equação em destaque, número da equação) é IMAGEM e o resto da conta é texto sem índice nem itálico, então todo item de
 * texto vai à visão. As respostas do fim (pp. 829–937) são imagens fatiadas, com o título "Seção N.M" em texto entre as fatias: outra
 * varredura (`book-boyce-edo-respostas-v1`, ADR 0017).
 *
 * **A chave** do problema é a seção mais o número: `QUESTION:2.3:7`; a lista é `GROUP:2.3` (a do fim do capítulo, `GROUP:2.RE`).
 */

// ─── A caixa do título e a abertura do capítulo ────────────────────────────────────────────────────────────────

const isSectionBox = (graphic: Graphic): boolean => {
  const w = graphic.x1 - graphic.x0;
  const h = graphic.y1 - graphic.y0;
  return graphic.kind === "drawing" && graphic.x0 > 38 && graphic.x0 < 56 && w > 20 && w < 60 && h > 16 && h < 30;
};
const isChapterImage = (graphic: Graphic): boolean => {
  const w = graphic.x1 - graphic.x0;
  return graphic.kind === "image" && w > 490 && w < 515 && graphic.x0 < 62 && graphic.y0 < 300;
};

const SECTION_FONT = "EDO-SECTION";
const CHAPTER_FONT = "EDO-CHAPTER";

const syntheticLine = (page: PageModel, id: string, text: string, fontName: string, y0: number, y1: number): TextLine => {
  const span: TextSpan = { text, x0: 46, x1: 300, y0, y1, baseline: y1, size: 12.5, fontName, bold: true, italic: false, math: false };
  return { id, pageNumber: page.pageNumber, text, spans: [span], x0: 46, x1: 300, y0, y1, size: 12.5, fontName, bold: true, italic: false, mathRatio: 0 };
};

/**
 * Põe, no lugar da caixa desenhada, a linha "N.M Título" (e, na primeira seção do capítulo, a linha do capítulo), e tira da página
 * o texto e os traços do título, que seriam lidos como parágrafo e como figura. A seção da página vem da tabela do sumário.
 */
export function prepareBoyce(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page) => {
    const boxes = page.graphics.filter(isSectionBox).sort((a, b) => a.y0 - b.y0);
    const known = BOYCE_SECTIONS.filter((section) => section.page === page.pageNumber);
    const lines = page.lines.map((line) => {
      const fixed = restoreLigatures(line.text);
      return fixed === line.text ? line : { ...line, text: fixed };
    });
    if (boxes.length === 0 || known.length === 0) return lines.every((line, index) => line === page.lines[index]) ? page : { ...page, lines };
    const drop = new Set<string>();
    const dropGraphic = new Set<Graphic>();
    const made: TextLine[] = [];
    boxes.slice(0, known.length).forEach((box, index) => {
      const section = known[index]!;
      const band = { top: box.y0 - 6, bottom: box.y1 + 6 };
      for (const line of lines) if (line.y0 >= band.top && line.y1 <= band.bottom + 4 && line.x0 < 540) drop.add(line.id);
      for (const graphic of page.graphics) if (graphic.y0 >= band.top && graphic.y1 <= band.bottom && graphic.x0 < 560 && graphic.kind === "drawing") dropGraphic.add(graphic);
      const chapter = section.number.endsWith(".1") ? section.number.split(".")[0]! : null;
      if (chapter !== null) {
        const image = page.graphics.find(isChapterImage);
        if (image) dropGraphic.add(image);
        const top = image !== undefined ? image.y0 : box.y0 - 1;
        made.push(syntheticLine(page, `${page.pageNumber}-cap${chapter}`, `Capítulo ${chapter} ${BOYCE_CHAPTERS[chapter] ?? ""}`, CHAPTER_FONT, top, top + 14));
      }
      made.push(syntheticLine(page, `${page.pageNumber}-sec${section.number}`, `${section.number} ${section.title}`, SECTION_FONT, box.y0, box.y1));
    });
    return { ...page, lines: [...lines.filter((line) => !drop.has(line.id)), ...made].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0), graphics: page.graphics.filter((graphic) => !dropGraphic.has(graphic)) };
  });
}

// ─── A classificação das linhas ─────────────────────────────────────────────────────────────────────────────

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();
const isTimes = (line: TextLine): boolean => /TimesNewRoman/.test(line.fontName);
const isMyriad = (line: TextLine): boolean => /Myriad/.test(line.fontName);
const isSourceSans = (line: TextLine): boolean => /SourceSans/.test(line.fontName);
const isBoldArial = (line: TextLine): boolean => /Arial-Bold/.test(line.fontName);

const PROBLEMAS = /^Problemas$/;
const REVISAO = /^Problemas de Revis[ãa]o do Cap[ií]tulo$/;
const REFERENCIAS = /^Refer[êe]ncias\*?$/;
const EXEMPLO = /^EXEMPLO\s+(\d{1,2})\b/;
const NUMBER_ALONE = /^(\d{1,3})\.$/;
const NUMBER_INLINE = /^(\d{1,3})\.\s+\S/;

/** Os problemas que cada lista já abriu, e o capítulo da lista em curso. */
const seenNumbers = new WeakMap<object, number>();
const inReferences = new WeakMap<object, boolean>();

/** A linha anterior na leitura do documento (o `order` conta as linhas que a figura engoliu, e `doc.lines` já não as tem). */
const positions = new WeakMap<object, Map<string, number>>();
function previousOf(context: WalkContext): DocLine | undefined {
  let map = positions.get(context.doc);
  if (map === undefined) {
    map = new Map(context.doc.lines.map((line, index) => [line.id, index]));
    positions.set(context.doc, map);
  }
  const at = map.get(context.line.id);
  return at === undefined || at === 0 ? undefined : context.doc.lines[at - 1];
}

const sectionNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";
const chapterNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? sectionNumberOf(context).split(".")[0]!;

function groupMatch(code: string, title: string, evidence: string): AnchorMatch {
  return { kind: "EXERCISE_GROUP", label: code, number: code, title, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [evidence], closes: ["EXERCISE_GROUP", "QUESTION", "EXAMPLE"] };
}

function questionMatch(context: WalkContext, n: number, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  const last = seenNumbers.get(group.anchor) ?? 0;
  // A lista de problemas é numerada em sequência: o que sai disso é um número solto no texto de um item.
  // Os itens que são imagem inteira (a linha "22. y' = …" desenhada) não têm âncora de texto: o número pode saltar, mas nunca voltar.
  if (n <= last || n > last + 40) return null;
  seenNumbers.set(group.anchor, n);
  return { kind: "QUESTION", label: `${n}.`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.92, continuity: n === last + 1 ? 0.95 : 0.8, layout: 0.9 }, evidence: [evidence] };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  if (line.fontName === CHAPTER_FONT) {
    inReferences.set(context.doc, false);
    const chapter = /^Cap[ií]tulo (\d{1,2}) (.*)$/.exec(text);
    return chapter ? { kind: "CHAPTER", label: `Capítulo ${chapter[1]}`, number: chapter[1]!, title: chapter[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.95 }, evidence: ["abertura do capítulo (imagem), com o título do sumário"] } : null;
  }
  if (line.fontName === SECTION_FONT) {
    inReferences.set(context.doc, false);
    const section = /^(\d{1,2}\.\d{1,2}) (.*)$/.exec(text);
    return section ? { kind: "SECTION", label: section[1]!, number: section[1]!, title: section[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.95 }, evidence: ['caixa "N.M" desenhada, com o título do sumário'] } : null;
  }

  if (isSourceSans(line) && line.size >= 12) {
    if (REFERENCIAS.test(text)) {
      inReferences.set(context.doc, true);
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["Referências: fora do escopo"], metadata: { dropped: 1 }, closes: ["QUESTION", "EXERCISE_GROUP", "EXAMPLE"] };
    }
    if (PROBLEMAS.test(text) && (open.includes("SECTION") || open.includes("CHAPTER"))) return groupMatch(sectionNumberOf(context), "Problemas", 'lista "Problemas" da seção');
    // "APÊNDICE A" / "APÊNDICE B" (a dedução da equação de calor e a da onda, no capítulo 10): texto do livro, com o título do sumário.
    const appendix = /^AP[ÊE]NDICE ([AB])$/.exec(text);
    if (appendix) {
      const title = appendix[1] === "A" ? "Dedução da Equação de Calor" : "Dedução da Equação de Onda";
      return { kind: "SUBSECTION", label: `Apêndice ${appendix[1]}`, number: null, title: `Apêndice ${appendix[1]}: ${title}`, extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ['título "APÊNDICE A/B" em SourceSansPro'], closes: ["QUESTION", "EXERCISE_GROUP", "EXAMPLE"] };
    }
    if (REVISAO.test(text)) return groupMatch(`${chapterNumberOf(context)}.RE`, "Problemas de Revisão do Capítulo", 'lista "Problemas de Revisão do Capítulo"');
  }
  // Nas Referências nada abre item: o resto até o próximo capítulo é bibliografia.
  if (inReferences.get(context.doc) === true) return null;

  if (isBoldArial(line) && line.size >= 10.5 && line.size <= 12.5) {
    const example = EXEMPLO.exec(text);
    if (example) {
      const next = context.peek(1);
      const hasTitle = next !== undefined && next.pageNumber === line.pageNumber && /Arial/.test(next.fontName) && !isBoldArial(next) && next.size >= 10.5 && Math.abs(next.y0 - line.y0) < 5;
      return {
        kind: "EXAMPLE",
        label: `Exemplo ${example[1]}`,
        number: example[1]!,
        title: hasTitle ? textOf(next) : null,
        extent: "until-boundary",
        lines: hasTitle ? 2 : 1,
        confidence: { pattern: 0.95, typography: 0.9 },
        evidence: ['rótulo "EXEMPLO n |" em Arial negrito'],
        closes: ["QUESTION", "EXERCISE_GROUP"],
      };
    }
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (group !== undefined) {
    // O número do problema: Times negrito sozinho a 46 pt; ou, nos problemas com ícone de margem, "1. Resolva…" recuado a 70 pt.
    if (line.bold && isTimes(line) && line.x0 > 40 && line.x0 < 72) {
      const alone = NUMBER_ALONE.exec(text);
      if (alone) return questionMatch(context, Number.parseInt(alone[1]!, 10), "número do problema em negrito na margem");
    }
    if (!line.bold && (isTimes(line) || isMyriad(line)) && line.x0 > 40 && line.x0 < 78) {
      const inline = NUMBER_INLINE.exec(text);
      const n = inline ? Number.parseInt(inline[1]!, 10) : 0;
      // A 46 pt o "N." solto no começo da linha só vale como o próximo da lista; a 70 pt (problema com ícone) vale o salto.
      if (inline && (line.x0 >= 62 || n === (seenNumbers.get(group.anchor) ?? 0) + 1)) return questionMatch(context, n, "número do problema no início do enunciado");
    }
    return null;
  }

  // O texto corrido: o parágrafo abre numa linha recuada, depois de outra fonte ou de outra página. O corpo do exemplo é Myriad, e a
  // primeira linha em Times que o segue abre a teoria e o fecha.
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && isTimes(line) && line.size >= 9.8 && line.size <= 10.8 && text.length >= 4) {
    const previous = previousOf(context);
    const indented = previous !== undefined && previous.pageNumber === line.pageNumber && line.x0 > previous.x0 + 8 && line.x0 < previous.x0 + 40;
    // Na virada de página a frase continua quando a anterior não terminou e esta começa em minúscula.
    const continues = previous !== undefined && previous.pageNumber !== line.pageNumber && isTimes(previous) && !/[.:;?!”")\]]$/.test(textOf(previous)) && /^\p{Ll}/u.test(text);
    const after = previous === undefined || (previous.pageNumber !== line.pageNumber && !continues) || !isTimes(previous) || previous.size < 9.8;
    if (indented || after) return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["linha recuada ou depois de outra fonte: abre um parágrafo"] };
  }
  // Uma linha em Myriad sem exemplo aberto (o exemplo começou em outra página e perdeu o rótulo): conteúdo.
  if ((open.includes("SECTION") || open.includes("CHAPTER")) && !open.includes("EXAMPLE") && isMyriad(line) && text.length >= 4) {
    const previous = previousOf(context);
    if (previous === undefined || previous.pageNumber !== line.pageNumber || !isMyriad(previous)) return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.6, layout: 0.7 }, evidence: ["corpo de exemplo sem rótulo"] };
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly import("../proposal").ScanKind[]>> = {
  ROOT: ["CHAPTER", "SECTION"],
  CHAPTER: ["SECTION", "CONTENT", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opening = BOYCE_SECTIONS[0]!.page;
  const textStart = sorted.find((page) => page.pageNumber >= opening && (page.graphics.some(isSectionBox) || page.lines.some((line) => line.fontName === SECTION_FONT) || page.pageNumber === opening));
  if (!textStart) return [];
  const zones: DocumentZone[] = [];
  if (textStart.pageNumber > first) zones.push({ label: "Abertura do livro", from: first, skip: true });
  zones.push({ label: "Texto", from: textStart.pageNumber });
  const answers = sorted.find((page) => page.pageNumber > textStart.pageNumber && page.lines.some((line) => line.size >= 20 && /^Respostas dos Problemas$/.test(textOf(line))));
  if (answers) zones.push({ label: "Respostas dos Problemas", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  return zones;
}

/**
 * Os problemas que são **imagem**: a lista de equações ("1. y′ = …", "2. …") de uma instrução "Em cada um dos Problemas 1 a 4" vem num
 * bloco de imagem só, com os números dentro dele, e a camada não tem âncora para eles. O número que falta entre dois problemas com
 * âncora (ou o intervalo da instrução, no fim da lista) vira um problema com a região do bloco de imagem; o prompt do item ("o exercício
 * de número N") faz a visão escolher a linha dele no recorte.
 */
const INSTRUCTION = /(?:Problemas?|problemas?)\s+(?:de\s+)?(\d{1,2})\s*(?:a|e|at[ée]|[–-])\s*(\d{1,2})/;
const IMAGE_LEFT = 75;

interface Spot {
  readonly page: number;
  readonly y: number;
}
const before = (a: Spot, b: Spot): boolean => a.page < b.page || (a.page === b.page && a.y < b.y);

export function imageRowQuestions(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const byPage = mergedPages(pages);
  const sortedPages = [...byPage.keys()].sort((x, y) => x - y);
  const made: DraftItem[] = [];

  const imagesBetween = (top: Spot, bottom: Spot | null, maxLeft: number): { page: PageModel; images: Graphic[] }[] => {
    const found: { page: PageModel; images: Graphic[] }[] = [];
    for (const number of sortedPages) {
      if (number < top.page || (bottom !== null && number > bottom.page)) continue;
      const page = byPage.get(number)!;
      const images = page.graphics.filter(
        (graphic) =>
          graphic.kind === "image" &&
          graphic.x0 <= maxLeft &&
          graphic.x1 - graphic.x0 >= 40 &&
          graphic.y1 - graphic.y0 >= 12 &&
          !before({ page: number, y: graphic.y0 }, top) &&
          (bottom === null || before({ page: number, y: graphic.y1 - 2 }, bottom)),
      );
      if (images.length > 0) found.push({ page, images });
    }
    return found;
  };

  /** A instrução da faixa que abre no número `want` (a primeira do trecho, quando nenhuma abre nele). */
  const instructionIn = (top: Spot, bottom: Spot | null, want: number): { line: TextLine; from: number; to: number } | null => {
    const found: { line: TextLine; from: number; to: number }[] = [];
    for (const number of sortedPages) {
      if (number < top.page || (bottom !== null && number > bottom.page)) continue;
      for (const line of [...byPage.get(number)!.lines].sort((a, b) => a.y0 - b.y0)) {
        if (before({ page: number, y: line.y0 }, top) || (bottom !== null && !before({ page: number, y: line.y0 }, bottom))) continue;
        const match = INSTRUCTION.exec(textOf(line));
        if (match && isMyriad(line)) found.push({ line, from: Number.parseInt(match[1]!, 10), to: Number.parseInt(match[2]!, 10) });
      }
    }
    return found.find((entry) => entry.from === want) ?? found[0] ?? null;
  };

  const fill = (group: string, prevNumber: number, nextNumber: number | null, top: Spot, bottom: Spot | null): void => {
    const from = prevNumber + 1;
    const instruction = instructionIn(top, bottom, from);
    const to = nextNumber !== null ? nextNumber - 1 : instruction !== null && instruction.to > prevNumber ? instruction.to : prevNumber;
    if (to < from || to - from > 40) return;
    const start: Spot = instruction !== null ? { page: instruction.line.pageNumber, y: instruction.line.y1 } : top;
    // Sob uma instrução de faixa o bloco pode vir centralizado (equações recuadas); sem ela só vale o que começa na margem.
    const blocks = imagesBetween(start, bottom, instruction !== null && instruction.from === from ? 300 : IMAGE_LEFT);
    if (blocks.length === 0) return;
    const regions = blocks.map(({ page, images }) => ({
      pageNumber: page.pageNumber,
      box: toNormalizedBox({ x0: Math.min(...images.map((g) => g.x0)) - 3, y0: Math.min(...images.map((g) => g.y0)) - 3, x1: Math.max(...images.map((g) => g.x1)) + 3, y1: Math.max(...images.map((g) => g.y1)) + 3 }, page),
      role: "PRIMARY" as const,
    }));
    for (let n = from; n <= to; n++) {
      made.push({
        key: `${group}:IMG:${n}`,
        parentKey: group,
        kind: "QUESTION",
        originalLabel: `${n}.`,
        number: String(n),
        title: null,
        pageNumber: blocks[0]!.page.pageNumber,
        printedPage: null,
        regions,
        text: "",
        latex: null,
        needsMath: true,
        confidence: 0,
        confidenceParts: { pattern: 0.6, layout: 0.7 },
        evidence: [`problema em imagem: o bloco de equações sob "Problemas ${instruction?.from ?? from} a ${instruction?.to ?? to}" traz o número ${n} dentro dele`],
        metadata: { imageRow: 1 },
        lines: [],
      });
    }
  };

  const groups = new Map<string, DraftItem[]>();
  for (const draft of drafts) if (draft.kind === "QUESTION" && draft.parentKey !== null) groups.set(draft.parentKey, [...(groups.get(draft.parentKey) ?? []), draft]);
  const headings = new Map(drafts.filter((draft) => draft.kind === "EXERCISE_GROUP").map((draft) => [draft.key, draft]));

  for (const [group, questions] of groups) {
    const heading = headings.get(group);
    const headLine = heading?.lines[0];
    if (!heading || !headLine) continue;
    const numbered = questions.filter((q) => q.lines.length > 0).sort((a, b) => a.lines[0]!.order - b.lines[0]!.order);
    let prev: DraftItem | null = null;
    for (const question of numbered) {
      const n = Number.parseInt(question.number ?? "0", 10);
      const prevN = prev === null ? 0 : Number.parseInt(prev.number ?? "0", 10);
      const nextLine = question.lines[0]!;
      if (n - prevN > 1) {
        const top: Spot = prev === null ? { page: headLine.pageNumber, y: headLine.y1 } : { page: prev.lines[0]!.pageNumber, y: prev.lines[0]!.y1 };
        fill(group, prevN, n, top, { page: nextLine.pageNumber, y: nextLine.y0 });
      }
      prev = question;
    }
    // O fim da lista: as imagens depois do último problema, até o próximo item do livro que não é dele.
    const last = prev;
    const lastLine = last?.lines.at(-1) ?? headLine;
    const after = drafts.find((draft) => draft.lines.length > 0 && draft.kind !== "FIGURE" && draft.key !== group && !(draft.kind === "QUESTION" && draft.parentKey === group) && draft.lines[0]!.order > lastLine.order);
    const bottom: Spot | null = after ? { page: after.lines[0]!.pageNumber, y: after.lines[0]!.y0 } : null;
    const lastTop: Spot = last === null ? { page: headLine.pageNumber, y: headLine.y1 } : { page: last.lines[0]!.pageNumber, y: last.lines[0]!.y1 };
    fill(group, last === null ? 0 : Number.parseInt(last.number ?? "0", 10), null, lastTop, bottom);
  }
  return [...drafts, ...made];
}

/**
 * Tira o que não é do livro: as Referências e a figura que é só bloco de equações (imagem sem legenda dentro da lista de problemas).
 * Todo item de texto vai à visão (a camada perde índice, itálico e a equação em destaque, que é imagem).
 */
function tidy(rawDrafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const drafts = imageRowQuestions(rawDrafts, pages);
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const inList = (draft: DraftItem): boolean => {
    let parent = draft.parentKey === null ? undefined : byKey.get(draft.parentKey);
    while (parent !== undefined) {
      if (parent.kind === "EXERCISE_GROUP") return true;
      parent = parent.parentKey === null ? undefined : byKey.get(parent.parentKey);
    }
    return false;
  };
  const rowRegions = drafts.filter((draft) => draft.metadata["imageRow"] === 1).flatMap((draft) => draft.regions);
  // A figura que é o próprio bloco de equações de um problema em imagem não é figura.
  const isRowBlock = (region: DraftItem["regions"][number]): boolean =>
    rowRegions.some((row) => {
      if (row.pageNumber !== region.pageNumber) return false;
      const w = Math.min(row.box.x + row.box.width, region.box.x + region.box.width) - Math.max(row.box.x, region.box.x);
      const h = Math.min(row.box.y + row.box.height, region.box.y + region.box.height) - Math.max(row.box.y, region.box.y);
      return w > 0 && h > 0 && (w * h) / (region.box.width * region.box.height) > 0.5;
    });
  return drafts
    .filter((draft) => draft.metadata["dropped"] !== 1)
    .filter((draft) => {
      if (draft.kind !== "FIGURE") return true;
      const region = draft.regions[0];
      if (!region || isRowBlock(region)) return false;
      const page = pages.find((candidate) => candidate.pageNumber === region.pageNumber);
      const height = region.box.height * (page?.height ?? 841);
      const captioned = draft.originalLabel !== null || draft.title !== null;
      // Uma figura de verdade tem legenda ("FIGURA 1.1.1") ou é grande; dentro da lista de problemas a imagem sem legenda é bloco de equações.
      if (captioned) return true;
      return inList(draft) ? height >= 220 : height >= 90;
    })
    .map((draft) => (draft.kind === "QUESTION" || draft.kind === "EXAMPLE" || draft.kind === "CONTENT" ? { ...draft, needsMath: true } : draft));
}

const spec: AlglinSpec = {
  id: "book-boyce-edo-v1",
  version: 1,
  label: "Boyce e DiPrima — Equações Diferenciais Elementares e PVC",
  description:
    'Equações Diferenciais Elementares e Problemas de Valores de Contorno (Boyce, DiPrima e Meade, 11ª ed., LTC), PDF impresso de HTML: título de seção em caixa desenhada, exemplos "EXEMPLO n |", lista "Problemas" por seção. A conta é lida pela visão; as respostas do fim são outra varredura.',
  prompts: { item: "boyce-item", teoria: "boyce-texto", exemplo: "boyce-exemplo" },
  bookPrompt: 'O documento é o Boyce e DiPrima de Equações Diferenciais: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo "EXEMPLO n" (EXAMPLE), lista "Problemas" (EXERCISE_GROUP) e problema "N." (QUESTION).',
  extend: { topMargin: 40, bottomMargin: 10 },
  singleColumn: true,
  contains: CONTAINS,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let caixas = 0;
    let exemplos = 0;
    let listas = 0;
    for (const page of sample) {
      caixas += page.graphics.filter(isSectionBox).length;
      for (const line of page.lines) {
        const text = textOf(line);
        if (isBoldArial(line) && EXEMPLO.test(text)) exemplos++;
        else if (isSourceSans(line) && PROBLEMAS.test(text)) listas++;
      }
    }
    return { score: Math.min(1, (caixas * 3 + exemplos * 2 + listas * 3) / (paginas * 1.2)), evidence: `${caixas} caixas de seção, ${exemplos} exemplos e ${listas} listas "Problemas" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    if (line.fontName === SECTION_FONT || line.fontName === CHAPTER_FONT) return true;
    const text = textOf(line);
    if (line.bold && isTimes(line) && line.x0 > 40 && line.x0 < 72 && NUMBER_ALONE.test(text)) return true;
    return (isSourceSans(line) && line.size >= 12 && (/^AP[ÊE]NDICE [AB]$/.test(text) || PROBLEMAS.test(text) || REVISAO.test(text) || REFERENCIAS.test(text))) || (isBoldArial(line) && EXEMPLO.test(text));
  },
  zones: zonesOf,
  prepare: prepareBoyce,
  tidy,
};

export const bookBoyceEdoV1 = alglinProfile(spec);

// ─── As respostas do fim do livro ───────────────────────────────────────────────────────────────────────────

/** Uma fatia de resposta lida de uma vez: no máximo esta altura (pt), para a visão não perder respostas. */
const MAX_PIECE = 330;

interface Heading {
  readonly y0: number;
  readonly y1: number;
  readonly text: string;
}

/**
 * As páginas de respostas são imagens fatiadas (cada fatia com 100 a 400 pt), com o título "Seção N.M" em **texto** entre as fatias.
 * O bloco é o trecho entre dois títulos (o primeiro vai do alto da página), partido nas fatias para não passar de `MAX_PIECE`; a
 * visão lê o bloco (o título, que está na página, vem no recorte) e a aprovação o reparte por lista, número e letra.
 */
export function boyceAnswerBlocks(page: PageModel): { part: number; top: number; bottom: number; right: number; heading: string | null }[] {
  const headings: Heading[] = [...page.lines]
    .filter((line) => line.text.trim() !== "")
    .sort((a, b) => a.y0 - b.y0)
    .map((line) => ({ y0: line.y0, y1: line.y1, text: textOf(line) }));
  const images = page.graphics.filter((graphic) => graphic.kind === "image" && graphic.y1 - graphic.y0 > 12).sort((a, b) => a.y0 - b.y0);
  const edges = [{ y0: 0, y1: 0, text: "" }, ...headings];
  const blocks: { part: number; top: number; bottom: number; right: number; heading: string | null }[] = [];
  edges.forEach((edge, index) => {
    const next = edges[index + 1];
    const inside = images.filter((image) => image.y0 >= edge.y1 - 2 && (next === undefined || image.y1 <= next.y0 + 2));
    if (inside.length === 0) return;
    // As linhas de título seguidas ("Capítulo 2", "Seção 2.1") formam um título só.
    const title = index === 0 ? [] : headings.filter((heading) => heading.y0 >= edge.y0 - 40 && heading.y1 <= edge.y1 + 0.1).map((heading) => heading.text);
    let piece: Graphic[] = [];
    let part = 0;
    const flush = () => {
      if (piece.length === 0) return;
      const top = part === 0 && index > 0 ? edge.y0 - 3 : Math.max(0, piece[0]!.y0 - 3);
      blocks.push({ part, top, bottom: Math.max(...piece.map((image) => image.y1)) + 3, right: Math.max(...piece.map((image) => image.x1)) + 6, heading: part === 0 && index > 0 ? title.join(" ") : null });
      part++;
      piece = [];
    };
    for (const image of inside) {
      if (piece.length > 0 && image.y1 - (part === 0 && index > 0 ? edge.y0 : piece[0]!.y0) > MAX_PIECE) flush();
      piece.push(image);
    }
    flush();
  });
  return blocks;
}

const lastSection = (heading: string | null, previous: string | null): string | null => /Se[cç][aã]o (\d+\.\d+)/.exec(heading ?? "")?.[1] ?? previous;

/** O título que fecha a página sem nenhuma imagem depois dele: a lista dele começa na página seguinte. */
function trailingHeading(page: PageModel): string | null {
  const images = page.graphics.filter((graphic) => graphic.kind === "image" && graphic.y1 - graphic.y0 > 12);
  const lines = [...page.lines].filter((line) => line.text.trim() !== "").sort((a, b) => a.y0 - b.y0);
  const last = lines.at(-1);
  if (last === undefined || images.some((image) => image.y0 >= last.y1 - 2)) return null;
  const run = lines.filter((line) => line.y0 >= last.y0 - 40).map(textOf);
  return run.join(" ");
}

export const bookBoyceEdoRespostasV1: CaptureProfile = (() => {
  function buildItems(pages: readonly PageModel[]): DraftItem[] {
    const items: DraftItem[] = [];
    let section: string | null = null;
    let carry: string | null = null;
    for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
      boyceAnswerBlocks(page).forEach((block, order) => {
        // O título que ficou no pé da página anterior vale para o primeiro bloco desta, que não o traz no recorte.
        const carried = order === 0 && block.heading === null && carry !== null;
        const heading = carried ? carry : block.heading;
        section = lastSection(heading, section);
        const chapter = section?.split(".")[0] ?? "N";
        const variados = /Problemas Variados/i.test(heading ?? "");
        const list = variados ? `${chapter}.RE` : section;
        const hint = carried
          ? `Este recorte é o começo da lista \`Exercícios ${list ?? "?"}\` (o título ficou na página anterior): escreva essa linha primeiro.`
          : variados
            ? `Este recorte abre com \`Problemas Variados\` do capítulo ${chapter}: escreva \`Exercícios ${chapter}.RE\`.`
            : null;
        const rect = { x0: 40, x1: Math.min(page.width, block.right), y0: Math.max(0, block.top), y1: Math.min(page.height, block.bottom) };
        items.push({
          key: `ANSWERS:${page.pageNumber}:0:${order}`,
          parentKey: null,
          kind: "ANSWER",
          originalLabel: null,
          number: null,
          title: null,
          pageNumber: page.pageNumber,
          printedPage: null,
          regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox(rect, page), role: "PRIMARY" }],
          text: heading ?? "",
          latex: null,
          needsMath: true,
          confidence: 0,
          confidenceParts: { pattern: 0.85, layout: 0.7 },
          evidence: [`respostas da p. ${page.pageNumber}, trecho ${order + 1}: a visão lê o bloco e a aprovação o reparte por lista, número e letra`],
          metadata: { answerGroup: "bloco", answerBlock: 1, answersTo: "QUESTION", visionPrompt: hint === null ? "boyce-resposta" : `boyce-resposta:${hint}`, captureNeedsVision: 1 },
          lines: [],
        });
      });
      carry = trailingHeading(page);
    }
    return items;
  }

  return {
    id: "book-boyce-edo-respostas-v1",
    version: 1,
    label: "Boyce e DiPrima — Respostas dos Problemas",
    documentKind: "BOOK",
    description: "As respostas dos problemas (pp. 829–937) do Boyce e DiPrima: imagens fatiadas com o título da seção em texto; cada trecho é lido pela visão e repartido por lista, número e letra.",
    kinds: ["ANSWER"],
    singleColumn: true,
    settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
    score: (sample) => ({ score: 0, evidence: `${sample.length} páginas: perfil de respostas, escolhido pelo nome` }),
    classifyLine: () => null,
    canContain: (parent, child) => parent === null && child === "ANSWER",
    buildItems,
    buildSemanticPrompt: (input) => semanticPrompt(input, "O documento são as respostas dos problemas do fim de um livro de equações diferenciais: cada bloco (ANSWER) é um trecho de página, repartido depois por lista e número do problema."),
  };
})();
