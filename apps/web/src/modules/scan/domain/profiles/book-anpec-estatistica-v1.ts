import { type AnchorMatch, type CaptureProfile, type DocumentZone, type DraftItem, type WalkContext } from "../capture-profile";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import type { DocLine } from "../document";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildProposal } from "../structure";
import { letterIndex } from "../text";
import { lettersOfMarks, lettersOutOfMath } from "./anpec-marcadores";
import { decodeAnpecText } from "./estatistica-anpec-symbols";
import type { SpanTextDecoder } from "../symbol-fonts";
import { restampKeys } from "./estatistica-keys";
import { pageTools, reboxByLines, relatex, splitRuns } from "./estatistica-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-anpec-estatistica-v1` e `book-anpec-estatistica-respostas-v1` — *Questões ANPEC: Estatística* (Moura e Souza,
 * Elsevier), lidas do **PDF digital** (358 páginas, 482 x 680 pt).
 *
 * O livro tem 8 capítulos. Cada um abre com o número em 90 pt e o título em Swiss 24 pt; os capítulos 1 a 6 e 8 trazem
 * a "REVISÃO DE CONCEITOS" (teoria), e todos trazem as provas da ANPEC: "PROVA DE 2003" (14 pt), "Questão N" (13 pt),
 * o enunciado em Swiss 10 pt e os itens marcados por ⓪ ① ② ③ ④ (Arial Unicode), julgados verdadeiro ou falso — cada
 * item é uma **subquestão** (a), (b)… (ADR 0012). A seguir vem a "Resolução:" (Swiss 12 pt em negrito) e, por item,
 * "(0) Falso.", "(1) Verdadeiro."…; a questão numérica traz a conta e o resultado.
 *
 * Duas varreduras da mesma publicação, como o Morettin (ADR 0017):
 *
 * - `book-anpec-estatistica-v1` lê a teoria, as provas, as questões e os itens; a Resolução fica de fora.
 * - `book-anpec-estatistica-respostas-v1` lê só a Resolução de cada questão e a grava como **Resposta** dela (o item
 *   "(0) Falso." vira o "a)" da questão, para a aprovação repartir pelas letras).
 *
 * O PDF tem dois blocos de provas: o texto principal (2003 a 2012, pp. 31 a 313) e o "Material Complementar" (a prova de
 * 2002, pp. 325 a 357, que reabre os capítulos). A Gabarito (pp. 315 a 317), as Referências e o Anexo (a tabela normal)
 * ficam de fora: o gabarito repete o que a Resolução diz de cada item.
 *
 * Chave estável: `QUESTION:<ano>.<questão>` (a mesma questão impressa em dois capítulos ganha `#2`, porque a ANPEC
 * a divide por assunto), `QUESTION:<ano>.<questão>.<letra>` na subquestão (⓪ = a, ① = b …), `GROUP:<ano>.<capítulo>`
 * para a prova do capítulo, `CHAPTER:<n>` (`CHAPTER:C<n>` no Material Complementar) e `SECTION:<capítulo>:revisao`.
 * A resposta é `ANSWER:<ano>.<capítulo>:<questão>`, com o grupo `<ano>.<capítulo>` (é ele que a aprovação casa com o
 * rótulo do grupo de provas).
 */

/**
 * O que muda de uma edição do livro para outra (a 2ª, de Moura e Souza, e a 5ª, de Schmidt, têm a mesma estrutura —
 * capítulo, "REVISÃO DE CONCEITOS", "PROVA DE <ano>", "Questão N", itens ⓪ a ④, "Resolução:" — com outra tipografia):
 * como se reconhece a abertura do capítulo e o negrito dos títulos, o cabeçalho corrido, o fim do texto e a limpeza das
 * páginas. O resto (itens, chaves, resolução ligada à questão) é comum e vive em `makeAnpecProfiles`.
 */
/** O que uma linha de título traz para o perfil conferir: o texto, o corpo e as fontes. */
export interface HeadingLine {
  readonly text: string;
  readonly size: number;
  readonly spans: readonly { readonly fontName: string }[];
}

export interface AnpecLayout {
  readonly questionsId: string;
  readonly answersId: string;
  readonly label: string;
  readonly description: string;
  readonly answersDescription: string;
  readonly subject: string;
  /** O título em negrito dos cabeçalhos (PROVA, Questão, Resolução). */
  readonly isBold: (line: { readonly spans: readonly { readonly fontName: string }[] }) => boolean;
  /** A linha que abre o capítulo: o número e o título, e quantas linhas seguintes são do título. */
  readonly chapterOpening: (line: DocLine, peek: (offset: number) => DocLine | undefined) => { readonly number: string; readonly title: string; readonly extraLines: number } | null;
  /** A linha de abertura de capítulo é estrutura (a figura e a mobília não a tocam). */
  readonly isOpeningLine: (line: { readonly text: string; readonly size: number; readonly spans: readonly { readonly fontName: string }[] }) => boolean;
  readonly zones: (pages: readonly PageModel[]) => DocumentZone[];
  /** O cabeçalho corrido e as notas de rodapé não são texto do item. */
  readonly furniture: (span: TextSpan) => boolean;
  readonly prepare?: (pages: readonly PageModel[]) => readonly PageModel[];
  /** Nenhuma linha é mobília (o livro não tem cabeçalho nem rodapé: a primeira linha de cada página é texto). */
  readonly protectAll?: boolean;
  /** Decodificador dos trechos de fontes de símbolos do livro (a série traz `decodeAnpecText`, que serve à 2ª ed. de Estatística). */
  readonly decodeSpanText?: SpanTextDecoder;
  /** "Questão 01" é a questão 1: o número do rótulo perde o zero à esquerda (a chave da ANPEC é `…:<questão>`). */
  readonly plainQuestionNumbers?: boolean;
  /**
   * A questão guarda só o enunciado comum (as linhas antes do primeiro item): cada item é lido pelo próprio recorte e a aprovação o
   * junta ao enunciado com a letra da estrutura (`metadata.stemOnly`; a visão confunde o ⓪ com o ① e não serve para dar a letra).
   */
  readonly stemOnlyQuestions?: boolean;
  /** O título em negrito que abre a resolução, quando não é só "Resolução:" (a Microeconomia também traz "Solução:"). */
  readonly resolutionHeading?: RegExp;
  /** A conta que a camada só refaz pela geometria dos glifos também vai à visão (a camada fica de reserva). */
  readonly mathToVision?: boolean;
  /** A faixa de abertura do capítulo (o número e a ilustração decorativa) não é figura do livro. */
  readonly dropChapterBanner?: boolean;
  /** A "figura" mais baixa que isto (fração da página, uma linha de texto) é a conta em imagem dentro da linha, não gráfico. */
  readonly minFigureHeight?: number;
  /** O recorte do item refaz-se pelas linhas depois de tirar o "Questão N"/"Resolução:" (a imagem da visão não os leva). */
  readonly reboxAfterHeading?: boolean;
  /** O fim do livro é Resolução comentada (ADR 0025): o texto vai para a Resolução da questão, e não para a Resposta (`metadata.answerField`). */
  readonly answersAsSolution?: boolean;
  /**
   * A questão que a ANPEC divide por assunto sai em pedaços, um por capítulo, e o pedaço abre no item que cabe ao assunto ("(2) Senhoriagem…"):
   * o primeiro item de uma questão pode ser qualquer um de (0) a (4), e a letra segue o número do item.
   */
  readonly firstItemAnywhere?: boolean;
  /** A resolução que abre direto no veredito do item ("(0) Verdadeiro."), sem o cabeçalho "Resolução:" (a provas do 2004 do livro de Macro). */
  readonly verdictOpensResolution?: boolean;
  /**
   * A resolução cujas contas a geometria não explica fica com o texto da camada (escapado), em vez de ir à visão: a resolução do livro de
   * Macro tem ~1.060 faixas de conta, o que levaria horas de placa. A camada traz as letras e os símbolos legíveis; o que ela não lê
   * (símbolo ilegível) segue para a visão. A leitura pela visão vem depois, do cache, sem mudar o perfil.
   */
  readonly noteFromLayer?: boolean;
  /**
   * Com `noteFromLayer`: a resolução que traz uma tabela de números (a faixa que a geometria monta e não fecha, "build#…") não fica com o texto da camada,
   * que a leria linha a linha e fora de ordem: ela segue para a visão, que lê o recorte.
   */
  readonly noteTablesThroughVision?: boolean;
  /**
   * A questão numérica (sem item ⓪ a ④) traz dados "a) … b) …" que o divisor de subquestões tomaria por filhas, e fórmulas: ela vai à visão
   * (o LaTeX lido do recorte), que a aprovação protege dessa divisão (ADR 0025: a questão numérica não tem subquestões).
   */
  readonly numericThroughVision?: boolean;
  /** O decodificador das fontes de símbolo do livro (padrão: `decodeAnpecText`, o das Questões de Estatística). */
  readonly decodeSpanText?: SpanTextDecoder;
  /**
   * A linha que abre uma seção do capítulo (SECTION) além da "Revisão de Conceitos": o número da seção ("8.1") ou "D" para as "Questões
   * Discursivas" (Economia Brasileira), o título e quantas linhas seguintes são dele. A seção é irmã da anterior (a nova fecha a velha).
   */
  readonly sectionOpening?: (line: HeadingLine, peek: (offset: number) => HeadingLine | undefined) => { readonly number: string; readonly title: string; readonly extraLines: number } | null;
  /**
   * As provas do ano ficam dentro da seção (e não só do capítulo): a prova de dentro da seção "D" (as discursivas) leva o sufixo "D" no rótulo do grupo
   * ("2005.7D") e na chave da questão ("QUESTION:2005D.1"), porque a questão 1 da objetiva e a da discursiva do mesmo ano são questões diferentes.
   */
  readonly sectionsHoldExams?: boolean;
  /** O ajuste do LaTeX que a camada deu a um enunciado, item ou resolução (o "$1929.$" que a geometria põe na última linha curta). */
  readonly fixLatex?: (latex: string) => string;
  /**
   * A questão com itens (⓪ a ④) leva só o enunciado (até o primeiro item), e cada item é lido pela visão no recorte dele: a
   * leitura de um item só não troca letra nem junta itens, como a da questão inteira. A aprovação monta o `enumerate` pelos ITEMs.
   */
  readonly itemsApart?: boolean;
}

const FRONT_LABEL = "Capa e apresentação";
const TEXT_LABEL = "Texto principal";
const BACK_LABEL = "Gabarito, referências e anexo";
const EXTRA_LABEL = "Material complementar";

const RESOLUTION_HEADING = /^Resolu[çc][ãa]o:?$/;
const ITEM_MARK = /^\(([0-4])\)\s*(.*)$/;
const LETTERS = ["a", "b", "c", "d", "e"] as const;

const bigDigit = (page: PageModel): boolean => page.lines.some((line) => line.size >= 60 && /^\d$/.test(line.text.trim()));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find(bigDigit);
  if (opening && opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opening) zones.push({ label: TEXT_LABEL, from: opening.pageNumber });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber && page.lines.slice(0, 4).some((line) => /^Gabarito$/.test(line.text.trim())));
  if (back) {
    zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
    const extra = pages.find((page) => page.pageNumber > back.pageNumber && bigDigit(page));
    if (extra) zones.push({ label: EXTRA_LABEL, from: extra.pageNumber });
  }
  return zones;
}

// ---------------------------------------------------------------------------------------------
// A classificação das linhas
// ---------------------------------------------------------------------------------------------

const match = (kind: ScanKind, label: string | null, number: string | null, title: string | null, extent: AnchorMatch["extent"], evidence: string, lines = 1): AnchorMatch => ({
  kind,
  label,
  number,
  title,
  extent,
  lines,
  confidence: { pattern: 0.94, typography: 0.9 },
  evidence: [evidence],
});

/** O número do capítulo aberto, sem o "C" do Material Complementar: o grupo "2002.3" é o mesmo nos dois blocos. */
const chapterOf = (context: WalkContext): string => ([...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "").replace(/^C/, "");

/** "D" quando a prova está na seção das questões discursivas (só nos livros com `sectionsHoldExams`). */
const DISCURSIVE_SECTION = "D";
const discursiveSuffix = (context: WalkContext): string => (context.open.some((element) => element.kind === "SECTION" && element.number === DISCURSIVE_SECTION) ? DISCURSIVE_SECTION : "");

const classifyWith = (layout: AnpecLayout) => (context: WalkContext): AnchorMatch | null => {
  const isSwissBold = layout.isBold;
  const { line } = context;
  const text = line.text.replace(/\s+/g, " ").trim();

  const opening = layout.chapterOpening(line, context.peek);
  if (opening) {
    const extra = context.zone?.label === EXTRA_LABEL;
    return match("CHAPTER", `Capítulo ${opening.number}`, extra ? `C${opening.number}` : opening.number, opening.title || null, "heading", "abertura de capítulo: o número e o título em corpo grande", 1 + opening.extraLines);
  }

  const section = layout.sectionOpening?.(line, context.peek);
  if (section) {
    return match("SECTION", section.number === DISCURSIVE_SECTION ? section.title : section.number, section.number, section.title, "heading", "título de seção em negrito, em corpo de título", 1 + section.extraLines);
  }

  if (/^REVIS[ÃA]O DE CONCEITOS$/.test(text) && line.size >= 13) {
    return match("SECTION", "Revisão de Conceitos", "revisao", "Revisão de Conceitos", "heading", "título \"REVISÃO DE CONCEITOS\" em Swiss 14 pt");
  }

  const exam = /^PROVA DE (\d{4})$/.exec(text);
  if (exam && line.size >= 13) {
    // O rótulo "<ano>.<capítulo>" é o do grupo (a resolução o casa); o número fica vazio para o rótulo valer.
    return match("EXERCISE_GROUP", `${exam[1]}.${chapterOf(context)}${layout.sectionsHoldExams === true ? discursiveSuffix(context) : ""}`, null, `Prova de ${exam[1]}`, "heading", "título \"PROVA DE <ano>\" em Swiss 14 pt");
  }

  const question = /^Quest[ãa]o\s+(\d{1,2})$/.exec(text);
  if (question && line.size >= 12 && isSwissBold(line) && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    return { ...match("QUESTION", `Questão ${question[1]}`, layout.plainQuestionNumbers === true ? String(Number.parseInt(question[1]!, 10)) : question[1]!, null, "until-boundary", "\"Questão N\" em Swiss 13 pt, dentro da prova"), confidence: { pattern: 0.95, typography: 0.92, layout: 0.9 } };
  }

  if ((layout.resolutionHeading ?? RESOLUTION_HEADING).test(text) && isSwissBold(line) && context.open.some((element) => element.kind === "QUESTION")) {
    return match("NOTE", null, null, "Resolução", "until-boundary", "\"Resolução:\" em Swiss 12 pt depois do enunciado");
  }

  const item = ITEM_MARK.exec(text);
  const last = context.open.at(-1)?.kind;
  if (layout.verdictOpensResolution === true && /^\(?[0-4]\)\s*(?:Verdadeir|Fals|Anulad)/.test(text) && (last === "QUESTION" || last === "ITEM")) {
    return match("NOTE", null, null, "Resolução", "until-boundary", "resolução que abre no veredito \"(0) Verdadeiro.\" ou \"(0) Falso.\", sem o cabeçalho \"Resolução:\"");
  }
  // O item é o "(k)" que continua a sequência 0, 1, 2… do enunciado (na maioria vem como número circulado em Arial Unicode;
  // em alguns enunciados vem em texto comum, mas a sequência é a mesma).
  const previousItem = context.lastSibling("ITEM");
  const expected = last === "QUESTION" || previousItem === null ? 0 : letterIndex(previousItem.number ?? "a") + 1;
  // Num pedaço de questão, os itens que vêm são crescentes mas não consecutivos ("(2)" e "(4)", com o "(3)" em outro capítulo).
  const opensHere = layout.firstItemAnywhere === true && (last === "QUESTION" || (last === "ITEM" && Number.parseInt(item?.[1] ?? "-1", 10) >= expected));
  if (item && (last === "QUESTION" || last === "ITEM") && (opensHere || Number.parseInt(item[1]!, 10) === expected)) {
    const letter = LETTERS[Number.parseInt(item[1]!, 10)]!;
    return { kind: "ITEM", label: `${letter})`, number: letter, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`item "(${item[1]})" marcado com o número circulado`] };
  }
  return null;
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE", "CONTENT"],
  QUESTION: ["ITEM", "FIGURE", "NOTE"],
  ITEM: ["FIGURE"],
  NOTE: ["FIGURE"],
};

// ---------------------------------------------------------------------------------------------
// O que se refaz depois do percurso: itens, chave, conta
// ---------------------------------------------------------------------------------------------

/** O cabeçalho corrido (no alto) e as notas de rodapé (Myriad) não são texto do item. */
const furnitureSpan2ed = (span: TextSpan): boolean => span.baseline < 45 || /Myriad/i.test(span.fontName) || /^ELSEVIER$/.test(span.text.trim());

/**
 * Os símbolos que a camada traz e o LaTeX da resposta não aceita: as peças de parêntese e colchete grandes (⎛⎜⎝ ⎡⎢⎣ ⎞⎟⎠ ⎤⎥⎦, uma por linha da
 * fração empilhada) viram um parêntese ou colchete só, a seta para baixo vira `\downarrow`, e as ligaduras e acentos soltos voltam ao normal.
 */
export const layerSymbols = (latex: string): string =>
  latex
    .replace(/[⎛⎜⎝](?:\s*[⎛⎜⎝])*/gu, "(")
    .replace(/[⎞⎟⎠](?:\s*[⎞⎟⎠])*/gu, ")")
    .replace(/[⎡⎢⎣](?:\s*[⎡⎢⎣])*/gu, "[")
    .replace(/[⎤⎥⎦](?:\s*[⎤⎥⎦])*/gu, "]")
    .replace(/[⎧⎨⎩⎫⎬⎭]/gu, "")
    .replace(/⎯+/gu, "-")
    .replace(/↓/gu, "$\\downarrow$")
    .replace(/›/gu, "$>$")
    .replace(/œ/gu, "oe")
    .replace(/ﬁ/gu, "fi")
    .replace(/ˆ/gu, "")
    // As maiúsculas gregas que são a mesma letra do alfabeto latino (Α Β Ε Ζ Η Ι Κ Μ Ν Ο Ρ Τ Χ): a camada as traz no lugar da latina.
    .replace(/[ΑΒΕΖΗΙΚΜΝΟΡΤΧ]/gu, (letter) => "ABEZHIKMNOPTX"[ "ΑΒΕΖΗΙΚΜΝΟΡΤΧ".indexOf(letter)]!);

const ITEM_NUMBER = /^\s*\(([0-4])\)\s*/;

/** A linha que abria com "(k)" passa a abrir com a letra: "(0) o valor…" vira "a) o valor…". */
const letterLine = (line: DocLine, letter: string): DocLine => ({
  ...line,
  text: line.text.replace(ITEM_NUMBER, `${letter}) `),
  // O "(k)" está no primeiro trecho que o traz (o PDF às vezes abre a linha com um trecho vazio ou só de espaço).
  spans: ((first) => line.spans.map((span, index) => (index === first ? { ...span, text: span.text.replace(ITEM_NUMBER, `${letter}) `) } : span)))(Math.max(0, line.spans.findIndex((span) => ITEM_NUMBER.test(span.text)))),
});

/** O item "(0)" vira "a)": a letra é o rótulo que a aprovação usa para repartir o enunciado e a resposta. */
function letterItem(draft: DraftItem): DraftItem {
  const first = draft.lines[0];
  if (draft.kind !== "ITEM" || first === undefined || draft.number === null) return draft;
  // O "(k)" pode não estar na primeira linha do rascunho (uma linha vazia antes): a letra entra na primeira que o traz.
  const at = draft.lines.findIndex((line) => ITEM_NUMBER.test(line.text));
  const lines = at <= 0 ? [letterLine(first, draft.number), ...draft.lines.slice(1)] : draft.lines.map((line, index) => (index === at ? letterLine(line, draft.number!) : line));
  return { ...draft, text: draft.text.replace(ITEM_NUMBER, `${draft.number}) `), lines };
}

/** As linhas de item que o enunciado da questão leva (o percurso as deixa nele) também ganham a letra. */
function letterStatement(draft: DraftItem, starts: ReadonlyMap<number, string>): DraftItem {
  if (draft.kind !== "QUESTION") return draft;
  const lines = draft.lines.map((line) => {
    const letter = starts.get(line.order);
    return letter === undefined ? line : letterLine(line, letter);
  });
  return { ...draft, lines, text: lines.map((line) => line.text).join("\n") };
}

/** O enunciado sem a linha "Questão N" e a resolução sem a linha "Resolução:": o rótulo vai em `originalLabel`, não no texto. */
function withoutHeading(draft: DraftItem, heading: RegExp = RESOLUTION_HEADING): DraftItem {
  const pattern = draft.kind === "QUESTION" ? /^Quest[ãa]o\s+\d+\s*/ : draft.kind === "NOTE" ? new RegExp(heading.source.replace(/\$$/, "\\s*")) : null;
  if (pattern === null) return draft;
  const [head, ...rest] = draft.lines;
  if (head === undefined || !pattern.test(head.text.trim())) return draft;
  return { ...draft, lines: rest, text: draft.text.replace(pattern, "") };
}

const MARK_BEFORE_VERDICT = /(^|\s+)\(?([0-4])\)\s*(?=Verdadeir|Fals|Anulad|Correto|Incorret|Certo|Errad)/g;

/**
 * "(0) Falso." na resolução vira "a) Falso.", para a aprovação repartir pelas letras. O marcador vem logo antes do
 * veredito (Verdadeiro, Falso, Anulada…), no começo do texto ou de um parágrafo — o texto da camada junta as linhas
 * do parágrafo, e o marcador do item seguinte pode vir depois de um ponto, na mesma linha. Ele passa a abrir parágrafo.
 */
export const lettersOfResolution = (text: string): string =>
  text.replace(MARK_BEFORE_VERDICT, (_all, before: string, digit: string, offset: number) => `${offset === 0 || before === "" ? before : "\n\n"}${LETTERS[Number.parseInt(digit, 10)]!}) `);

const rowOverlap = (a: DocLine, b: DocLine): number => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);

/**
 * O texto que segue uma conta em imagem na mesma linha do marcador do item ("④ Seja [conta] uma série convergente…") é outra linha
 * da camada, e a conta em imagem (alta) a faz começar um fio acima do marcador: o documento a ordena antes dele e o percurso a deixa no
 * item de antes. As linhas à direita do marcador, na mesma faixa dele e antes dele na ordem, voltam a ser do item que o marcador abre.
 */
function reclaimRowLines(drafts: readonly DraftItem[], tools: ReturnType<typeof pageTools>): readonly DraftItem[] {
  const byParent = new Map<string, DraftItem[]>();
  for (const draft of drafts) {
    if (draft.kind === "ITEM" && draft.parentKey !== null && draft.lines[0] !== undefined) byParent.set(draft.parentKey, [...(byParent.get(draft.parentKey) ?? []), draft]);
  }
  const changed = new Map<string, DraftItem>();
  const current = (draft: DraftItem): DraftItem => changed.get(draft.key) ?? draft;
  for (const [parentKey, items] of byParent) {
    const ordered = [...items].sort((a, b) => a.lines[0]!.order - b.lines[0]!.order);
    for (const [index, item] of ordered.entries()) {
      const marker = item.lines[0]!;
      const source = index === 0 ? drafts.find((draft) => draft.key === parentKey) : current(ordered[index - 1]!);
      if (source === undefined) continue;
      const moved = current(source).lines.filter(
        (line) => line.order < marker.order && line.pageNumber === marker.pageNumber && line.x0 > marker.x0 + 1 && rowOverlap(line, marker) >= 0.6 * Math.min(line.y1 - line.y0, marker.y1 - marker.y0),
      );
      if (moved.length === 0) continue;
      const gone = new Set(moved.map((line) => line.order));
      const strip = (draft: DraftItem): DraftItem => reboxByLines({ ...draft, lines: draft.lines.filter((line) => !gone.has(line.order)) }, tools);
      changed.set(source.key, strip(current(source)));
      const question = drafts.find((draft) => draft.key === parentKey);
      if (question !== undefined && question.key !== source.key) changed.set(question.key, strip(current(question)));
      changed.set(item.key, reboxByLines({ ...current(item), lines: [marker, ...moved, ...current(item).lines.slice(1)] }, tools));
    }
  }
  return changed.size === 0 ? drafts : drafts.map(current);
}

function refineWith(layout: AnpecLayout, keepNotes: boolean) {
  const furnitureSpan = layout.furniture;
  return function refine(drafts: readonly DraftItem[], context: { readonly pages: readonly PageModel[] }): readonly DraftItem[] {
    const tools = pageTools(context.pages);

    // A resolução e as figuras dela: na varredura das questões não entram.
    const noteKeys = new Set(drafts.filter((draft) => draft.kind === "NOTE").map((draft) => draft.key));
    const chapterKeys = new Set(drafts.filter((draft) => draft.kind === "CHAPTER").map((draft) => draft.key));
    const notFigureNoise = (draft: DraftItem): boolean => {
      if (draft.kind !== "FIGURE") return true;
      if (layout.dropChapterBanner === true && draft.parentKey !== null && chapterKeys.has(draft.parentKey)) return false;
      const height = draft.regions[0]?.box.height;
      return !(layout.minFigureHeight !== undefined && height !== undefined && height < layout.minFigureHeight);
    };
    const kept = (keepNotes ? drafts : drafts.filter((draft) => draft.kind !== "NOTE" && !(draft.parentKey !== null && noteKeys.has(draft.parentKey)))).filter(notFigureNoise);

    // O enunciado vai até a "Resolução:": as linhas que o percurso deixou na questão depois dela saem (e o recorte encolhe).
    const noteStart = new Map<string, number>();
    for (const draft of drafts) if (draft.kind === "NOTE" && draft.parentKey !== null && draft.lines[0] !== undefined) noteStart.set(draft.parentKey, draft.lines[0].order);
    const trimmed = kept.map((draft): DraftItem => {
      if (keepNotes || (draft.kind !== "QUESTION" && draft.kind !== "ITEM")) return draft;
      const start = noteStart.get(draft.kind === "QUESTION" ? draft.key : (draft.parentKey ?? ""));
      if (start === undefined || !draft.lines.some((line) => line.order >= start)) return draft;
      return reboxByLines({ ...draft, lines: draft.lines.filter((line) => line.order < start) }, tools);
    });

    // `itemsApart`: o enunciado da questão acaba onde o primeiro item começa (os itens têm o recorte deles).
    const firstItem = new Map<string, number>();
    const trimmedItems = layout.itemsApart === true ? reclaimRowLines(trimmed, tools) : trimmed;
    if (layout.itemsApart === true) {
      for (const draft of trimmedItems) {
        const start = draft.lines[0]?.order;
        if (draft.kind === "ITEM" && draft.parentKey !== null && start !== undefined) firstItem.set(draft.parentKey, Math.min(firstItem.get(draft.parentKey) ?? Number.POSITIVE_INFINITY, start));
      }
    }
    const stems = firstItem.size === 0 ? trimmedItems : trimmedItems.map((draft): DraftItem => {
      const start = draft.kind === "QUESTION" ? firstItem.get(draft.key) : undefined;
      if (start === undefined || !draft.lines.some((line) => line.order >= start)) return draft;
      const stem = draft.lines.filter((line) => line.order < start);
      return stem.length === 0 ? draft : reboxByLines({ ...draft, lines: stem }, tools);
    });
    // `stemOnlyQuestions` (Microeconomia): o item é lido pelo próprio recorte (`readOwnCrop`) e a aprovação o junta ao enunciado com a letra da estrutura.
    const firstItemLine = new Map<string, number>();
    for (const draft of trimmedItems) {
      const order = draft.kind === "ITEM" && draft.parentKey !== null ? draft.lines[0]?.order : undefined;
      if (order !== undefined && draft.parentKey !== null) firstItemLine.set(draft.parentKey, Math.min(order, firstItemLine.get(draft.parentKey) ?? order));
    }
    const stemmed = layout.stemOnlyQuestions !== true ? stems : trimmedItems.map((draft): DraftItem => {
      if (draft.kind === "ITEM" && draft.parentKey !== null && firstItemLine.has(draft.parentKey)) return { ...draft, metadata: { ...draft.metadata, readOwnCrop: 1 } };
      const start = draft.kind === "QUESTION" ? firstItemLine.get(draft.key) : undefined;
      if (start === undefined) return draft;
      const stem = draft.lines.filter((line) => line.order < start);
      if (stem.length === 0 || stem.length === draft.lines.length) return draft;
      return reboxByLines({ ...draft, lines: stem, text: stem.map((line) => line.text).join("\n"), metadata: { ...draft.metadata, stemOnly: 1 } }, tools);
    });
    const withItems = new Set(stemmed.filter((draft) => draft.kind === "ITEM" && draft.parentKey !== null).map((draft) => draft.parentKey));

    const itemStarts = new Map<number, string>();
    for (const draft of stemmed) if (draft.kind === "ITEM" && draft.number !== null && draft.lines[0] !== undefined) itemStarts.set(draft.lines[0].order, draft.number);

    const read = stemmed.flatMap((draft): DraftItem[] => {
      if (draft.kind === "CONTENT") {
        const whole = relatex(draft, tools, furnitureSpan);
        return whole.needsMath ? (splitRuns(draft, tools, furnitureSpan) ?? [whole]) : [whole];
      }
      if (draft.kind === "QUESTION" || draft.kind === "ITEM" || draft.kind === "NOTE") {
        const stripped = withoutHeading(letterStatement(letterItem(draft), itemStarts), layout.resolutionHeading);
        // O recorte que vai à visão não leva o "Questão N" nem o "Resolução:": o rótulo vai em `originalLabel`.
        const reboxed = layout.reboxAfterHeading === true;
        const viaVision = relatex(reboxed ? reboxByLines(stripped, tools) : stripped, tools, furnitureSpan, layout.mathToVision === true);
        const tableNote = layout.noteTablesThroughVision === true && viaVision.evidence.some((entry) => /build#\d/.test(entry));
        const layerOnly = layout.noteFromLayer === true && draft.kind === "NOTE" && viaVision.needsMath && viaVision.metadata["visionCause"] === "geometria não explica a faixa" && !tableNote;
        const fromLayer = layerOnly ? { ...viaVision, needsMath: false, latex: escapeLatexText(viaVision.text), metadata: { ...viaVision.metadata, noteFromLayer: 1 } } : viaVision;
        const relatexed = layout.noteFromLayer === true && draft.kind === "NOTE" && typeof fromLayer.latex === "string" ? { ...fromLayer, latex: layerSymbols(fromLayer.latex) } : fromLayer;
        // A linha de conta com a letra do item dentro do `$…$` ("$a) E(X)$") não abre pela letra para o divisor de subquestões.
        const lettered = reboxed && relatexed.latex !== null && relatexed.latex !== undefined ? { ...relatexed, latex: lettersOutOfMath(relatexed.latex) } : relatexed;
        const read = layout.fixLatex !== undefined && typeof lettered.latex === "string" ? { ...lettered, latex: layout.fixLatex(lettered.latex) } : lettered;
        // Sem o "Questão N" no recorte, a leitura da visão não abre com o número: a trava do número não vale (`numberless`). A equação é
        // imagem, que a camada não lê: a visão é a fonte e a conferência com a camada não a troca pelo texto sem equação (`visionIsSource`).
        // `itemsApart`: a questão diz que os itens vêm à parte, e cada item com conta em imagem é lido sozinho (`readApart`).
        const apart = layout.itemsApart === true ? (draft.kind === "ITEM" ? { readApart: 1 } : firstItem.has(draft.key) ? { itemsApart: 1 } : {}) : {};
        const numeric = layout.numericThroughVision === true && draft.kind === "QUESTION" && !withItems.has(draft.key);
        const routed = numeric ? { ...read, needsMath: true, latex: null, metadata: { ...read.metadata, captureNeedsVision: 1, visionCause: "questão numérica" } } : read;
        return [reboxed ? { ...routed, metadata: { ...routed.metadata, visionIsSource: 1, ...apart, ...(draft.kind === "QUESTION" ? { numberless: 1 } : {}) } } : routed];
      }
      // O título do capítulo, da revisão e da prova não vai à visão: o rótulo e o título já são o texto.
      if (draft.kind === "CHAPTER") return [{ ...draft, needsMath: false, title: draft.text.replace(/^\d+\s*/, "").replace(/\s+/g, " ").trim() || draft.title }];
      if (draft.kind === "SECTION" || draft.kind === "EXERCISE_GROUP") return [{ ...draft, needsMath: false }];
      return [draft];
    });

    let chapter = "";
    const groupCode = new Map<string, string>();
    return restampKeys(read, (draft, at) => {
      if (draft.kind === "CHAPTER") {
        chapter = draft.number ?? "";
        return `CHAPTER:${chapter || (at.ordinal)}`;
      }
      if (draft.kind === "SECTION") return `SECTION:${at.parentKey ?? chapter}:${draft.number ?? "revisao"}`;
      if (draft.kind === "EXERCISE_GROUP") {
        const code = draft.originalLabel ?? `0.${chapter.replace(/^C/, "")}`;
        groupCode.set(draft.key, code);
        return `GROUP:${code}`;
      }
      if (draft.kind === "QUESTION") {
        const code = (at.parent && groupCode.get(at.parent.key)) ?? `0.${chapter}`;
        // O sufixo "D" do grupo (as discursivas) segue no ano: a questão 1 da objetiva e a da discursiva do mesmo ano têm chaves próprias.
        return `QUESTION:${code.split(".")[0]}${/D$/.test(code) ? "D" : ""}.${draft.number ?? at.ordinal}`;
      }
      if (draft.kind === "ITEM") return `${at.parentKey}.${draft.number ?? at.ordinal}`;
      if (draft.kind === "NOTE") return `NOTE:${at.parentKey}`;
      return `${draft.kind}:${at.parentKey ?? "ROOT"}:${at.ordinal}`;
    });
  };
}

const sharedFieldsOf = (layout: AnpecLayout) => ({
  documentKind: "BOOK" as const,
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION", "ITEM", "NOTE", "FIGURE"] as readonly ScanKind[],
  classifyLine: classifyWith(layout),
  canContain: (parent: ScanKind | null, child: ScanKind) =>
    parent === "SECTION" && child === "EXERCISE_GROUP" ? layout.sectionsHoldExams === true : (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: (line: { readonly text: string; readonly size: number; readonly spans: readonly { readonly fontName: string }[] }) =>
    layout.protectAll === true || layout.isOpeningLine(line) || (layout.sectionOpening?.(line, () => undefined) ?? null) !== null || /^PROVA DE \d{4}$/.test(line.text.trim()) || (/^Quest[ãa]o\s+\d{1,2}$/.test(line.text.trim()) && line.size >= 12) || ((layout.resolutionHeading ?? RESOLUTION_HEADING).test(line.text.trim()) && layout.isBold(line)) || /^REVIS[ÃA]O DE CONCEITOS$/.test(line.text.trim()),
  singleColumn: true,
  decodeSpanText: layout.decodeSpanText ?? decodeAnpecText,
  zones: layout.zones,
  ...(layout.prepare ? { prepare: layout.prepare } : {}),
});

/** Os dois perfis de um livro da coleção ANPEC (o das questões e o das resoluções), pela tipografia da edição. */
export function makeAnpecProfiles(layout: AnpecLayout): { readonly book: CaptureProfile; readonly answers: CaptureProfile } {
  const sharedFields = sharedFieldsOf(layout);
  const isSwissBold = layout.isBold;

/** A varredura que acha as resoluções junto das questões; as duas perfis a partilham. */
const walker: CaptureProfile = {
  id: layout.questionsId,
  version: 1,
  label: layout.label,
  description: "",
  ...sharedFields,
  kinds: [...sharedFields.kinds],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },
  refineDrafts: refineWith(layout, true),
  score: () => ({ score: 0, evidence: "" }),
  buildSemanticPrompt: () => "",
};

const book: CaptureProfile = {
  ...walker,
  description: layout.description,
  refineDrafts: refineWith(layout, false),

  /* A nota: o capítulo com o número em 90 pt, o "PROVA DE <ano>" e o "Questão N" em Swiss bold. */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let provas = 0;
    let questoes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (layout.isOpeningLine(line)) aberturas++;
        else if (/^PROVA DE \d{4}$/.test(text) && line.size >= 13) provas++;
        else if (/^Quest[ãa]o\s+\d{1,2}$/.test(text) && line.size >= 12 && isSwissBold(line)) questoes++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 6 + provas * 3 + questoes * 2) / (paginas * 2)),
      evidence: `${aberturas} aberturas de capítulo, ${provas} "PROVA DE <ano>" e ${questoes} "Questão N" em negrito em ${paginas} páginas`,
    };
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      `O documento são as provas de ${layout.subject} da ANPEC com a resolução, em português: capítulo (CHAPTER), "Revisão de Conceitos" (SECTION), prova do ano (EXERCISE_GROUP), "Questão N" (QUESTION), item ⓪ a ④ (ITEM) e a "Resolução:" (NOTE).`,
    ),
};

function buildAnswers(rawPages: readonly PageModel[]): DraftItem[] {
  const pages = layout.prepare ? layout.prepare(rawPages) : rawPages;
  const proposal = buildProposal(pages, walker);
  const byKey = new Map(proposal.items.map((item) => [item.key, item]));
  const answers: DraftItem[] = [];
  for (const item of proposal.items) {
    if (item.kind !== "NOTE") continue;
    const question = item.parentKey === null ? undefined : byKey.get(item.parentKey);
    const group = question?.parentKey === null || question?.parentKey === undefined ? undefined : byKey.get(question.parentKey);
    const groupLabel = group?.originalLabel ?? null;
    const number = question?.number ?? null;
    if (groupLabel === null || number === null) continue;
    const figures = proposal.items.filter((other) => other.kind === "FIGURE" && other.parentKey === item.key).length;
    const { reviewState: _state, diagnostic: _diagnostic, ...rest } = item;
    answers.push({
      ...rest,
      key: `ANSWER:${groupLabel}:${number}`,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: `Questão ${number}`,
      number,
      title: null,
      text: lettersOfResolution(item.text),
      latex: item.latex === null ? null : lettersOfResolution(item.latex),
      evidence: [`${group?.title ?? `Prova ${groupLabel}`}, questão ${number}`, ...item.evidence],
      metadata: { ...item.metadata, answerGroup: groupLabel, answersTo: "QUESTION", ...(layout.answersAsSolution === true ? { answerField: "solution" } : {}), ...(figures > 0 ? { hasFigure: 1 } : {}) },
      lines: [],
    });
  }
  // A mesma questão duas vezes na mesma prova do capítulo (uma resolução partida): a segunda ganha "#2".
  const seen = new Map<string, number>();
  return answers.map((answer) => {
    const n = (seen.get(answer.key) ?? 0) + 1;
    seen.set(answer.key, n);
    return n === 1 ? answer : { ...answer, key: `${answer.key}#${n}` };
  });
}

const answers: CaptureProfile = {
  id: layout.answersId,
  version: 1,
  label: `${layout.label} (resoluções)`,
  documentKind: "BOOK" as const,
  description: layout.answersDescription,
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let resolucoes = 0;
    for (const page of sample) for (const line of page.lines) if ((layout.resolutionHeading ?? RESOLUTION_HEADING).test(line.text.trim()) && isSwissBold(line)) resolucoes++;
    return { score: Math.min(1, resolucoes / paginas), evidence: `${resolucoes} "Resolução:" em Swiss bold em ${paginas} páginas` };
  },
  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  decodeSpanText: layout.decodeSpanText ?? decodeAnpecText,
  buildItems: buildAnswers,
  buildSemanticPrompt: (input) => semanticPrompt(input, `O documento são as resoluções das questões de ${layout.subject} da ANPEC: cada resolução (ANSWER) leva o ano, o capítulo e o número da questão.`),
};

  return { book, answers };
}

// ---------------------------------------------------------------------------------------------
// A 2ª edição (Moura e Souza, 482 x 680 pt): capítulo com o número em 90 pt, títulos em Swiss721 bold
// ---------------------------------------------------------------------------------------------

export const LAYOUT_2ED: AnpecLayout = {
  questionsId: "book-anpec-estatistica-v1",
  answersId: "book-anpec-estatistica-respostas-v1",
  label: "Questões ANPEC: Estatística",
  subject: "Estatística",
  description:
    'As provas da ANPEC com a teoria e a resolução de cada questão (Moura e Souza, Elsevier), em PDF digital: o capítulo, a "Revisão de Conceitos", a prova do ano, a questão numerada e cada item (⓪ a ④), que vira subquestão. A resolução é lida pela varredura de respostas.',
  answersDescription:
    'A "Resolução:" de cada questão das provas da ANPEC: cada uma é lida pelo grupo "<ano>.<capítulo>" e pelo número da questão e gravada, na aprovação, como a Resolução da questão já aprovada (o item "(0) Falso." vira o "a)" da questão); a Resposta fica só com o gabarito oficial (ADR 0025). Rode sobre as mesmas páginas do livro, na publicação do próprio livro.',
  isBold: (line) => line.spans.some((span) => /Swiss721BT-Bol/i.test(span.fontName)),
  chapterOpening: (line, peek) => {
    const digit = line.spans.find((span) => span.size >= 60 && /^\d$/.test(span.text.trim()));
    if (!digit) return null;
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = peek(offset);
      if (!next || next.size < 22 || next.size > 30) break;
      title.push(next.text.replace(/\s+/g, " ").trim());
    }
    return { number: digit.text.trim(), title: title.join(" "), extraLines: title.length };
  },
  isOpeningLine: (line) => (line.size >= 60 && /^\d$/.test(line.text.trim())) || (line.size >= 22 && line.size <= 30 && line.spans.some((span) => /Swiss721BT-Bol/i.test(span.fontName))),
  zones: zonesOf,
  furniture: furnitureSpan2ed,
  // ADR 0025: a Resposta vem só do gabarito oficial; o texto do livro é Resolução.
  answersAsSolution: true,
};

const second = makeAnpecProfiles(LAYOUT_2ED);
export const bookAnpecEstatisticaV1: CaptureProfile = second.book;
export const bookAnpecEstatisticaRespostasV1: CaptureProfile = second.answers;

export { lettersOfMarks };
