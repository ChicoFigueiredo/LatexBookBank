import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { fillGaps, mergeDangling, trimHeadRegions } from "./alglin-en-kit";
import { dehyphenate, flowText, mathSignals, rekey } from "./estat-kit-morgado-ross";
import { inkFigureGraphics } from "../ink-figures";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-chiang-v1` — *Matemática para Economistas* (Alpha C. Chiang e Kevin Wainwright, 4ª ed., Elsevier/Campus), PDF
 * **escaneado em ~96 dpi com uma camada de OCR do PaperPort** que o app refaz em português (`ocrmypdf -l por`): a camada
 * acerta as **palavras** e desmonta a **matemática** (conjuntos, matrizes, derivadas, somatórios), e o corpo do texto tem
 * tamanhos que oscilam de linha para linha. Por isso a estrutura vem de padrões e da sequência (capítulo, "2.3 Título",
 * "EXEMPLO 7", "EXERCÍCIO 2.3", "1.", "2."), nunca do tamanho da fonte; o texto de quem não tem sinal de matemática fica
 * como a camada o leu, e a visão lê o item que tem (ADR 0022, como o Morgado e o Ross).
 *
 * O livro: capítulo ("CAPÍTULO 2" em corpo de título, o nome logo abaixo), seção "2.3 O conceito de conjunto", subseções
 * sem número (negrito), `EXEMPLO n` em caixa (a numeração recomeça em cada seção) e, no fim de quase toda seção, o bloco
 * `EXERCÍCIO 2.3` com os problemas `1.`, `2.`, … (a numeração recomeça em 1 em cada bloco; as partes `(a)`, `(b)` ficam
 * em colunas, dentro do problema). As "Respostas a exercícios selecionados" do fim do livro são outro perfil
 * (`book-chiang-respostas-v1`).
 *
 * **A chave estável** é o endereço do livro: `CHAPTER:<n>`, `SECTION:<n.m>`, `EXAMPLE:<n.m>:<k>`, `GROUP:<n.m>` (o bloco
 * `EXERCÍCIO n.m`), `QUESTION:<n.m>:<k>`. A letra das subquestões nasce na aprovação, do texto que a visão leu.
 */

const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const fold = (text: string) => stripAccents(squash(text)).toUpperCase();

/** "CAPÍTULO 2" (a camada escreve "CAPiTULO", "CAPIITULO"); o número pode vir antes, em outra linha ou faltar. */
const CHAPTER = /^(?:(\d{1,2})\s+)?CAP\S{0,4}TULO\W*(\d{1,2})?\W*$/;
/** "2.3 O conceito de conjunto": capítulo.seção, e o título começa em maiúscula. */
const SECTION = /^(\d{1,2})\s*\.\s*(\d{1,2})\s+(\p{Lu}.{2,110})$/u;
/** "EXEMPLO 7" em caixa: a camada põe barras e colchetes em volta e erra as letras ("EXEMPL2O", "EXEMPLO2", "(exemprO3"). */
const EXAMPLE = /^[|[(\s]*(EX[EA]MP[A-Z0-9]{0,4})\s*(\d{1,2})?(?![A-Z])/;
/** Só abre exemplo a linha que a caixa emoldura ("|", "[", "(" na frente) ou que está em maiúsculas: "Exemplo 3 mostra…" na prosa não. */
const isExampleLabel = (original: string, upper: string): boolean => EXAMPLE.test(upper) && (/^[|[(\s]/.test(original) || /^[A-Z]{4}/.test(original));
/** "EXERCÍCIO 2.3" (a camada escreve "EXERCliCIO", "EXERdC10", "EXERCIICIO"): só o começo é fixo. */
const EXERCISES = /^EXER\S{2,8}\s*(?:(\d{1,2})\s*[.,]\s*(\d{1,2}))?/;
const NUMBERED = /^(\d{1,2})\s*[.,]\s+(\S.*)$/u;
/** Letras de lado, nome do livro e da editora que a camada lê como linha (a orelha da página). */
const EDGE_WORDS = new Set(["CHIANG", "WAINWRIGHT", "ELSEVIER", "MATEMATICA", "PARA", "ECONOMISTAS", "/", "|"]);
const isEdge = (text: string): boolean => {
  const words = fold(text).split(" ").filter((word) => word !== "");
  return words.length > 0 && (words.every((word) => EDGE_WORDS.has(word)));
};

/**
 * A orelha de lado ("MATEMÁTICA PARA ECONOMISTAS", "CHIANG / WAINWRIGHT") sai da camada como uma ou duas letras soltas na frente da
 * linha ("a 2. Dada a função", "e 5. Mostre", "* EXERCÍCIO 9.5"): elas saem antes de a linha ser reconhecida.
 */
const GHOST_PREFIX = /^(?:[^\s\d]{1,2}\s+){1,2}(?=\d{1,2}\s*[.,]\s+\S|[|[(]*EX[EA]|CAP\S{0,4}TULO|\d{1,2}\s*\.\s*\d{1,2}\s+\p{Lu})/u;
const withoutGhost = (text: string): string => squash(text).replace(GHOST_PREFIX, "");

const HEAD_FRACTION = 0.075;
/** A tira da orelha: mais estreita que isto e a menos desta fração da borda, não é figura. */
const EDGE_STRIP = 0.08;
const EDGE_BAND = 0.12;
const MAX_SECTION_JUMP = 2;
const MAX_EXERCISE_JUMP = 3;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);
const chapterNumber = (context: WalkContext): number => Number.parseInt(openOf(context, "CHAPTER")?.number ?? "0", 10) || 0;
const sectionNumber = (context: WalkContext): string | null => openOf(context, "SECTION")?.number ?? null;

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const original = withoutGhost(line.text.normalize("NFC"));
  const upper = fold(original);
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  // CAPÍTULO: "CAPÍTULO" em corpo de título e o nome do capítulo nas linhas de baixo (corpo ainda maior que o do texto).
  const chapter = CHAPTER.exec(upper);
  if (chapter && line.size >= 11) {
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 15 || /^\d{1,2}$/.test(squash(next.text))) break;
      title.push(squash(next.text));
    }
    const previous = context.lastSibling("CHAPTER");
    const sequence = previous?.number && /^\d+$/.test(previous.number) ? Number.parseInt(previous.number, 10) + 1 : 1;
    const printed = chapter[1] ?? chapter[2];
    // O número impresso vale quando é o seguinte (a camada às vezes o lê errado, ou o perde).
    const number = sequence;
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number: String(number),
      title: title.length > 0 ? title.join(" ") : `Capítulo ${number}`,
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: 0.9, continuity: printed !== undefined && Number.parseInt(printed, 10) === sequence ? 0.95 : 0.7 },
      evidence: ['"CAPÍTULO" em corpo de título', title.length > 0 ? "o nome logo abaixo" : "sem o nome na camada", printed === undefined ? "o número é a sequência dos capítulos" : "o número está na camada"],
    };
  }

  // SEÇÃO "2.3 Título": o capítulo é o aberto, e o número é o seguinte (ou pula até 2: a camada perde uma seção).
  const section = SECTION.exec(original);
  if (section && !inGroupNumberLine(context, section) && line.y0 > 0) {
    const chapterOpen = chapterNumber(context);
    const sectionN = Number.parseInt(section[2]!, 10);
    const previous = context.lastSibling("SECTION");
    const before = previous?.number ? Number.parseInt(previous.number.split(".")[1] ?? "0", 10) : 0;
    const title = section[3]!.trim();
    const endsInPage = /\s\d{1,3}\s*\|?$/.test(title);
    if (Number.parseInt(section[1]!, 10) === chapterOpen && sectionN > before && sectionN <= before + MAX_SECTION_JUMP && !endsInPage && (title.match(/\p{L}/gu) ?? []).length >= 4) {
      return {
        kind: "SECTION",
        label: `${chapterOpen}.${sectionN}`,
        number: `${chapterOpen}.${sectionN}`,
        title,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.92, continuity: sectionN === before + 1 ? 0.95 : 0.7, typography: 0.7 },
        evidence: [`seção "${chapterOpen}.${sectionN}"`, before === 0 ? "primeira do capítulo" : `segue a ${chapterOpen}.${before}`],
      };
    }
  }

  // EXEMPLO n (em caixa, maiúsculas): a numeração recomeça em cada seção; o número que a camada erra vale a sequência.
  const example = EXAMPLE.exec(upper);
  if (example && !inGroup && isExampleLabel(original, upper)) {
    const sectionCode = sectionNumber(context) ?? `${chapterNumber(context)}.0`;
    const previous = context.lastSibling("EXAMPLE");
    const before = previous?.number?.startsWith(`${sectionCode}:`) ? Number.parseInt(previous.number.split(":")[1]!, 10) : 0;
    const printedDigits = (example[1]!.replace(/\D/g, "") + (example[2] ?? "")).slice(0, 2);
    const printed = printedDigits === "" ? null : Number.parseInt(printedDigits, 10);
    const number = printed !== null && printed > before && printed <= before + 3 ? printed : before + 1;
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${number}`,
      number: `${sectionCode}:${number}`,
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.9, layout: 0.8, continuity: printed === number ? 0.95 : 0.6 },
      evidence: ['"EXEMPLO n" em caixa, seguido do desenvolvimento', printed === number ? "o número está na camada" : "o número é a sequência dos exemplos da seção"],
    };
  }

  // EXERCÍCIO n.m: o bloco de problemas do fim da seção.
  const exercises = EXERCISES.exec(upper);
  if (exercises && /^[|[(\s]*EXER/.test(original.toUpperCase()) && original.slice(0, 4) === original.slice(0, 4).toUpperCase() && line.size >= 8) {
    const chapterOpen = chapterNumber(context);
    const printedChapter = exercises[1] !== undefined ? Number.parseInt(exercises[1], 10) : null;
    const printed = printedChapter === chapterOpen && exercises[2] !== undefined ? `${chapterOpen}.${Number.parseInt(exercises[2], 10)}` : null;
    const code = printed ?? sectionNumber(context);
    if (code !== null) {
      return {
        kind: "EXERCISE_GROUP",
        label: code,
        number: code,
        title: "Exercícios",
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.92, layout: 0.85, continuity: printed !== null ? 0.9 : 0.6 },
        evidence: [printed !== null ? `bloco "EXERCÍCIO ${code}"` : `bloco de exercícios com o número ilegível: vale a seção ${code}`],
        metadata: { exercise: code },
      };
    }
  }

  // Problema "1.", "2.": segue o anterior (a camada perde, no máximo, um número).
  const numbered = NUMBERED.exec(original);
  if (numbered && inGroup) {
    const number = Number.parseInt(numbered[1]!, 10);
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const follows = number === before + 1;
    const skips = before > 0 && number > before && number <= before + MAX_EXERCISE_JUMP;
    if (follows || skips || (before === 0 && number <= 2)) {
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.88, continuity: follows ? 0.97 : 0.7, typography: 0.8 },
        evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
      };
    }
  }
  return null;
}

/** Uma linha "3. 5 x 8" não é seção só porque começa com "n.m": dentro de um bloco de exercícios, "2.3" é número decimal. */
function inGroupNumberLine(context: WalkContext, match: RegExpExecArray): boolean {
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");
  if (!inGroup) return false;
  // Dentro do bloco, a seção seguinte só abre se for exatamente a seguinte do capítulo.
  const previous = context.lastSibling("SECTION");
  const before = previous?.number ? Number.parseInt(previous.number.split(".")[1] ?? "0", 10) : 0;
  return Number.parseInt(match[2]!, 10) !== before + 1;
}

/** A abertura (capa, créditos, sumário, prefácio) e o fim (bibliografia, respostas, índice) saem do texto. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => CHAPTER.test(fold(line.text)) && line.size >= 11 && line.y0 < page.height * 0.3 && /^CAP/.test(fold(line.text))));
  const start = pages[0]?.pageNumber ?? 1;
  const from = first?.pageNumber ?? start;
  const back = pages.find(
    (page) => page.pageNumber > from + 100 && page.lines.some((line) => /^(BIBLIOGRAFIA RECOMENDADA|RESPOSTAS A EXERC)/.test(fold(line.text)) && line.y0 < page.height * 0.3 && squash(line.text).length < 60),
  );
  const zones: DocumentZone[] = [];
  if (from > start) zones.push({ label: "Abertura (capa, créditos, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from });
  if (back) zones.push({ label: "Bibliografia, respostas e índice", from: back.pageNumber, skip: true });
  return zones;
}

/**
 * Critério de visão do Chiang: o sinal de matemática da camada (`mathSignals`) ou o vão de fórmula em destaque (`extra`).
 * A leitura da visão usa o prompt do item; o que a camada não tem de matemática fica como ela leu.
 */
function withVision(draft: DraftItem, prompt: string, extra: readonly string[]): DraftItem {
  const textual = new Set(["EXERCISE", "ITEM", "CONTENT", "EXAMPLE", "SUBSECTION"]);
  if (!textual.has(draft.kind)) return draft;
  const text = dehyphenate(draft.text);
  const reasons = [...mathSignals(flowText(text)), ...extra];
  const needsMath = reasons.length > 0;
  return {
    ...draft,
    text,
    needsMath,
    latex: needsMath ? null : escapeLatexText(flowText(text)),
    evidence: needsMath ? [...draft.evidence, `visão: a camada de OCR tem sinal de matemática (${reasons.join(", ")})`] : draft.evidence,
    metadata: { ...draft.metadata, ...(needsMath ? { visionPrompt: prompt, visionReasons: [...reasons] } : {}) },
  };
}

/** A orelha da página ("CHIANG / WAINWRIGHT", o nome do livro) que a camada lê como linha: sai do texto do item. */
const withoutEdges = (draft: DraftItem): DraftItem => {
  if (draft.lines.length === 0) return draft;
  const kept = draft.lines.filter((line) => !isEdge(line.text) && !(line.size >= 17 && draft.kind !== "CHAPTER"));
  return kept.length === draft.lines.length || kept.length === 0 ? draft : { ...draft, lines: kept, text: kept.map((line) => line.text).join("\n") };
};

export const bookChiangV1: CaptureProfile = {
  id: "book-chiang-v1",
  version: 1,
  label: "Chiang — Matemática para Economistas",
  documentKind: "BOOK",
  description:
    'Matemática para Economistas (Chiang e Wainwright, 4ª ed.), escaneado com camada de OCR: capítulo, seção "n.m", exemplos "EXEMPLO n" e o bloco "EXERCÍCIO n.m" de cada seção, com a chave "seção + número". O texto vem da camada (refeita em português); a visão lê o item em que a camada tem sinal de matemática. As respostas do fim têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  // A página é uma imagem só: o desenho (diagrama de Venn, gráfico, curva) está nos pixels, não em traços do PDF.
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },

  score(sample) {
    const pages = Math.max(1, sample.length);
    let chapters = 0;
    let examples = 0;
    let groups = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const upper = fold(line.text);
        if (CHAPTER.test(upper) && line.size >= 11 && /^CAP/.test(upper)) chapters++;
        else if (isExampleLabel(squash(line.text), upper)) examples++;
        else if (EXERCISES.test(upper) && /^EXER/.test(upper) && /\d\s*[.,]\s*\d/.test(upper)) groups++;
      }
    }
    return { score: Math.min(1, (examples + chapters * 4 + groups * 3) / (pages * 1.2)), evidence: `${chapters} aberturas de capítulo, ${examples} exemplos e ${groups} blocos "EXERCÍCIO n.m" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(allDrafts, context) {
    // A moldura de uma caixa ("EXEMPLO 5", o título "2.4 Relações e funções" em retângulo) e a orelha da página ("CHIANG /
    // WAINWRIGHT", de lado) são tinta grande: a análise da tinta as lê como desenho. Figura de verdade não é uma tira colada à
    // borda, nem uma caixa que só emoldura a linha de um título, e a página de abertura de parte (arte e título) não tem figura.
    const pagesById = new Map(context.pages.map((page) => [page.pageNumber, page]));
    const partPages = new Set(context.pages.filter((page) => page.lines.some((line) => /^PARTE\s+\d/.test(fold(line.text)) && line.y0 < page.height * 0.5) && page.lines.length <= 12).map((page) => page.pageNumber));
    const anchors = allDrafts.filter((draft) => (draft.kind === "SECTION" || draft.kind === "EXAMPLE" || draft.kind === "EXERCISE_GROUP" || draft.kind === "CHAPTER") && draft.lines.length > 0);
    const framesAnchor = (draft: DraftItem): boolean => {
      const region = draft.regions[0];
      const page = region && pagesById.get(region.pageNumber);
      if (!region || !page) return false;
      const box = { x0: region.box.x * page.width, y0: region.box.y * page.height, x1: (region.box.x + region.box.width) * page.width, y1: (region.box.y + region.box.height) * page.height };
      return region.box.height < 0.1 && anchors.some((anchor) => {
        const line = anchor.lines[0]!;
        if (line.pageNumber !== page.pageNumber) return false;
        const overlap = Math.max(0, Math.min(box.x1, line.x1) - Math.max(box.x0, line.x0)) * Math.max(0, Math.min(box.y1, line.y1) - Math.max(box.y0, line.y0));
        return overlap >= 0.5 * (line.x1 - line.x0) * (line.y1 - line.y0);
      });
    };
    const drafts = allDrafts.filter((draft) => {
      if (draft.kind === "FIGURE") {
        if (partPages.has(draft.pageNumber)) return false;
        if (draft.regions.every((region) => region.box.width < EDGE_STRIP && (region.box.x < EDGE_BAND || region.box.x + region.box.width > 1 - EDGE_BAND))) return false;
        return !framesAnchor(draft);
      }
      return !(draft.kind === "CONTENT" && partPages.has(draft.pageNumber));
    });
    const heights = new Map(context.pages.map((page) => [page.pageNumber, page.height]));
    // A cabeça corrente ("2.3 O conceito de conjunto  15") cai no meio do texto do item que vira a página: sai dele.
    const headless = drafts.map((draft) => {
      if (draft.lines.length === 0 || draft.kind === "CHAPTER") return draft;
      const body = draft.lines.filter((line) => line.y0 >= (heights.get(line.pageNumber) ?? 774) * HEAD_FRACTION);
      return body.length === draft.lines.length || body.length === 0 ? draft : { ...draft, lines: body, text: body.map((line) => line.text).join("\n") };
    });
    const keyed = rekey(headless.map(withoutEdges), (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") return draft.number === null ? null : `EXAMPLE:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed)), context.pages);
    return filled.map((draft) => draft.kind === "EXERCISE_GROUP" ? { ...draft, needsMath: false } : withVision(draft, draft.kind === "EXERCISE" ? "chiang-item" : draft.kind === "EXAMPLE" ? "chiang-exemplo" : "chiang-teoria", gapped.has(draft.key) ? ["fórmula em destaque"] : []));
  },

  isProtected(line) {
    const original = withoutGhost(line.text);
    const upper = fold(original);
    return (CHAPTER.test(upper) && line.size >= 11 && /^CAP/.test(upper)) || isExampleLabel(original, upper) || (/^EXER/.test(upper) && /^[|[(\s]*EXER/.test(original.toUpperCase()) && /\d\s*[.,]\s*\d/.test(upper));
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é o livro "Matemática para Economistas" (Chiang e Wainwright): capítulo, seção "n.m", exemplos numerados, bloco de exercícios (EXERCISE_GROUP) "EXERCÍCIO n.m" e problema numerado com partes (a), (b).'),
};
