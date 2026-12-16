import { type AnchorMatch, type CaptureProfile, type DocumentZone, type DraftItem, type WalkContext } from "../capture-profile";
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

const isSwissBold = (line: { readonly spans: readonly { readonly fontName: string }[] }): boolean => line.spans.some((span) => /Swiss721BT-Bol/i.test(span.fontName));

/** O número do capítulo aberto, sem o "C" do Material Complementar: o grupo "2002.3" é o mesmo nos dois blocos. */
const chapterOf = (context: WalkContext): string => ([...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "").replace(/^C/, "");

const classifyWith = (layout: AnpecLayout) => (context: WalkContext): AnchorMatch | null => {
  const isSwissBold = layout.isBold;
  const { line } = context;
  const text = line.text.replace(/\s+/g, " ").trim();

  const opening = layout.chapterOpening(line, context.peek);
  if (opening) {
    const extra = context.zone?.label === EXTRA_LABEL;
    return match("CHAPTER", `Capítulo ${opening.number}`, extra ? `C${opening.number}` : opening.number, opening.title || null, "heading", "abertura de capítulo: o número e o título em corpo grande", 1 + opening.extraLines);
  }

  if (/^REVIS[ÃA]O DE CONCEITOS$/.test(text) && line.size >= 13) {
    return match("SECTION", "Revisão de Conceitos", "revisao", "Revisão de Conceitos", "heading", "título \"REVISÃO DE CONCEITOS\" em Swiss 14 pt");
  }

  const exam = /^PROVA DE (\d{4})$/.exec(text);
  if (exam && line.size >= 13) {
    // O rótulo "<ano>.<capítulo>" é o do grupo (a resolução o casa); o número fica vazio para o rótulo valer.
    return match("EXERCISE_GROUP", `${exam[1]}.${chapterOf(context)}`, null, `Prova de ${exam[1]}`, "heading", "título \"PROVA DE <ano>\" em Swiss 14 pt");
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
  // O item é o "(k)" que continua a sequência 0, 1, 2… do enunciado (na maioria vem como número circulado em Arial Unicode;
  // em alguns enunciados vem em texto comum, mas a sequência é a mesma).
  const previousItem = context.lastSibling("ITEM");
  const expected = last === "QUESTION" || previousItem === null ? 0 : letterIndex(previousItem.number ?? "a") + 1;
  if (item && (last === "QUESTION" || last === "ITEM") && Number.parseInt(item[1]!, 10) === expected) {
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

const ITEM_NUMBER = /^\(([0-4])\)\s*/;
const SPAN_ITEM_NUMBER = /^\s*\(([0-4])\)\s*/;

/** A linha que abria com "(k)" passa a abrir com a letra: "(0) o valor…" vira "a) o valor…". */
const letterLine = (line: DocLine, letter: string): DocLine => ({
  ...line,
  text: line.text.replace(ITEM_NUMBER, `${letter}) `),
  // O marcador é o primeiro trecho que abre com "(k)" (a camada pode pôr um trecho vazio ou um espaço antes dele).
  spans: (() => {
    const at = line.spans.findIndex((span) => SPAN_ITEM_NUMBER.test(span.text));
    return line.spans.map((span, index) => (index === (at < 0 ? 0 : at) ? { ...span, text: span.text.replace(at < 0 ? ITEM_NUMBER : SPAN_ITEM_NUMBER, `${letter}) `) } : span));
  })(),
});

/** O item "(0)" vira "a)": a letra é o rótulo que a aprovação usa para repartir o enunciado e a resposta. */
function letterItem(draft: DraftItem): DraftItem {
  const first = draft.lines[0];
  if (draft.kind !== "ITEM" || first === undefined || draft.number === null) return draft;
  return { ...draft, text: draft.text.replace(ITEM_NUMBER, `${draft.number}) `), lines: [letterLine(first, draft.number), ...draft.lines.slice(1)] };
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

    const itemStarts = new Map<number, string>();
    const firstItemLine = new Map<string, number>();
    for (const draft of trimmed) {
      const order = draft.kind === "ITEM" && draft.parentKey !== null ? draft.lines[0]?.order : undefined;
      if (order !== undefined && draft.parentKey !== null) firstItemLine.set(draft.parentKey, Math.min(order, firstItemLine.get(draft.parentKey) ?? order));
    }
    const stemmed = layout.stemOnlyQuestions !== true ? trimmed : trimmed.map((draft): DraftItem => {
      // O item de uma questão que só guarda o enunciado comum é lido pelo próprio recorte (`readOwnCrop`).
      if (draft.kind === "ITEM" && draft.parentKey !== null && firstItemLine.has(draft.parentKey)) return { ...draft, metadata: { ...draft.metadata, readOwnCrop: 1 } };
      const start = draft.kind === "QUESTION" ? firstItemLine.get(draft.key) : undefined;
      if (start === undefined) return draft;
      const stem = draft.lines.filter((line) => line.order < start);
      if (stem.length === 0 || stem.length === draft.lines.length) return draft;
      return reboxByLines({ ...draft, lines: stem, text: stem.map((line) => line.text).join("\n"), metadata: { ...draft.metadata, stemOnly: 1 } }, tools);
    });
    for (const draft of trimmed) if (draft.kind === "ITEM" && draft.number !== null && draft.lines[0] !== undefined) itemStarts.set(draft.lines[0].order, draft.number);

    const read = stemmed.flatMap((draft): DraftItem[] => {
      if (draft.kind === "CONTENT") {
        const whole = relatex(draft, tools, furnitureSpan);
        return whole.needsMath ? (splitRuns(draft, tools, furnitureSpan) ?? [whole]) : [whole];
      }
      if (draft.kind === "QUESTION" || draft.kind === "ITEM" || draft.kind === "NOTE") {
        const stripped = withoutHeading(letterStatement(letterItem(draft), itemStarts), layout.resolutionHeading);
        // O recorte que vai à visão não leva o "Questão N" nem o "Resolução:": o rótulo vai em `originalLabel`.
        const reboxed = layout.reboxAfterHeading === true;
        const relatexed = relatex(reboxed ? reboxByLines(stripped, tools) : stripped, tools, furnitureSpan, layout.mathToVision === true);
        // A linha de conta com a letra do item dentro do `$…$` ("$a) E(X)$") não abre pela letra para o divisor de subquestões.
        const read = reboxed && relatexed.latex !== null && relatexed.latex !== undefined ? { ...relatexed, latex: lettersOutOfMath(relatexed.latex) } : relatexed;
        // Sem o "Questão N" no recorte, a leitura da visão não abre com o número: a trava do número não vale (`numberless`). A equação é
        // imagem, que a camada não lê: a visão é a fonte e a conferência com a camada não a troca pelo texto sem equação (`visionIsSource`).
        return [reboxed ? { ...read, metadata: { ...read.metadata, visionIsSource: 1, ...(draft.kind === "QUESTION" ? { numberless: 1 } : {}) } } : read];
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
      if (draft.kind === "SECTION") return `SECTION:${at.parentKey ?? chapter}:revisao`;
      if (draft.kind === "EXERCISE_GROUP") {
        const code = draft.originalLabel ?? `0.${chapter.replace(/^C/, "")}`;
        groupCode.set(draft.key, code);
        return `GROUP:${code}`;
      }
      if (draft.kind === "QUESTION") {
        const code = (at.parent && groupCode.get(at.parent.key)) ?? `0.${chapter}`;
        return `QUESTION:${code.split(".")[0]}.${draft.number ?? at.ordinal}`;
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
  canContain: (parent: ScanKind | null, child: ScanKind) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: (line: { readonly text: string; readonly size: number; readonly spans: readonly { readonly fontName: string }[] }) =>
    layout.protectAll === true || layout.isOpeningLine(line) || /^PROVA DE \d{4}$/.test(line.text.trim()) || (/^Quest[ãa]o\s+\d{1,2}$/.test(line.text.trim()) && line.size >= 12) || ((layout.resolutionHeading ?? RESOLUTION_HEADING).test(line.text.trim()) && layout.isBold(line)) || /^REVIS[ÃA]O DE CONCEITOS$/.test(line.text.trim()),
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
    'A "Resolução:" de cada questão das provas da ANPEC: cada uma é lida pelo grupo "<ano>.<capítulo>" e pelo número da questão e gravada, na aprovação, como a Resposta da questão já aprovada (o item "(0) Falso." vira o "a)" da questão). Rode sobre as mesmas páginas do livro, na publicação do próprio livro.',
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
};

const second = makeAnpecProfiles(LAYOUT_2ED);
export const bookAnpecEstatisticaV1: CaptureProfile = second.book;
export const bookAnpecEstatisticaRespostasV1: CaptureProfile = second.answers;

export { lettersOfMarks };
