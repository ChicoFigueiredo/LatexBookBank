import type { CaptureProfile, DocumentZone } from "../capture-profile";
import { makeLine, type Graphic, type PageModel, type TextLine, type TextSpan } from "../page";
import type { SpanTextDecoder } from "../symbol-fonts";
import { makeAnpecProfiles, type AnpecLayout, type HeadingLine } from "./book-anpec-estatistica-v1";

/**
 * `book-anpec-economia-brasileira-v1` e `book-anpec-economia-brasileira-respostas-v1` — *Questões ANPEC: Economia Brasileira* (1ª ed., 2014,
 * Lavinia Barros de Castro e André Villela, Elsevier), organização de Cristiane Alkmin J. Schmidt. O PDF é a conversão do ePub pelo Calibre
 * (416 páginas, carta, fluxo de texto sem diagramação) e levou a marca d'água do *ebook converter* na camada de texto.
 *
 * A estrutura é a da coleção — capítulo, "PROVA DE <ano>", "Questão N", itens (0) a (4) em texto comum e "Resolução:" com "(0) Verdadeiro." por
 * item —, com estas diferenças:
 *
 * - **A marca d'água é mobília:** "******Created by ebook converter…******" no alto e "ebook converter DEMO…" embaixo de cada página; o rótulo
 *   deles é só texto, nunca parte do item.
 * - **Ligaduras sem Unicode:** o "fi" e o "fl" saem da camada como letras de outro alfabeto (U+067C e U+067D na Minion, U+0346 e U+0347 na
 *   Myriad), e o "Th" do inglês como "М" e "ѳ". O texto sairia "nanças" e "inação": `decodeEcoText` as devolve.
 * - **O capítulo abre em duas linhas** (o número e o título, ambos em Myriad bold de 30 pt, em alturas diferentes), e o Capítulo 8 se divide em
 *   seções "8.1." a "8.5." (17 pt).
 * - **As questões discursivas** ("Questões Discursivas", uma seção no fim de cada capítulo ou de cada seção do 8) numeram de novo a partir de 1 e
 *   não têm itens (0) a (4): são questão sem subquestão. O grupo delas leva o sufixo "D" ("2005.7D"), para a questão 2 da objetiva e a da
 *   discursiva do mesmo ano e capítulo não se confundirem (`sectionsHoldExams`).
 * - **Uma linha emendada:** na Questão 2 da Prova de 2005 (Capítulo 2) o conversor juntou o fim do item (4) e o "Resolução:" na mesma linha;
 *   `splitGluedResolution` as separa.
 * - O enunciado sai em negrito e o item em regular; o livro não tem "Revisão de Conceitos" nem Gabarito. A Resposta fica vazia: o texto do livro
 *   é a Resolução (`answersAsSolution`, ADR 0025).
 */

/** O "fi" e o "fl" que a camada traz como letra de outro alfabeto, e o "Th" do inglês. */
const LIGATURES: Readonly<Record<string, string>> = {
  "\u067C": "fi",
  "\u067D": "fl",
  "\u0346": "fi",
  "\u0347": "fl",
  "\u041C": "Th",
  "\u0473": "Th",
};

const HAS_LIGATURE = /[\u067C\u067D\u0346\u0347\u041C\u0473]/u;
/** Na Myriad a camada põe um espaço depois do glifo da ligatura ("intensifi cada"): ele sai junto com o glifo. */
const LIGATURE_PATTERN = /[\u0346\u0347] ?|[\u067C\u067D\u041C\u0473]/gu;

/** O trecho que termina na ligatura leva este marcador (invisível): o resto da palavra vem no trecho seguinte, e `joinLigatureSpans` os une. */
const GLUE = "\u2060";
const ENDS_WITH_LIGATURE = /[\u067C\u067D\u0346\u0347]$/u;

export const decodeEcoText: SpanTextDecoder = (_fontName, text) =>
  HAS_LIGATURE.test(text) ? `${text.replace(LIGATURE_PATTERN, (char) => LIGATURES[char.trim()] ?? char)}${ENDS_WITH_LIGATURE.test(text) ? GLUE : ""}` : null;

/**
 * Na Myriad o "fi" e o "fl" saem como um trecho próprio e o resto da palavra começa no trecho seguinte, com um vão (a largura que a camada dá
 * ao glifo): sem isto a linha lê "fi nal" e "fi nanceira". O trecho que termina na ligatura e o seguinte, na mesma linha e sem espaço entre
 * eles, viram um só.
 */
export function joinLigatureSpans(pages: readonly PageModel[]): readonly PageModel[] {
  return pages.map((page): PageModel => {
    if (!page.lines.some((line) => line.text.includes(GLUE))) return page;
    const lines = page.lines.map((line, index): TextLine => {
      if (!line.text.includes(GLUE)) return line;
      const spans: TextSpan[] = [];
      let carry: TextSpan | null = null;
      for (const span of line.spans) {
        const base: TextSpan = carry === null ? span : { ...carry, text: carry.text + span.text, x1: span.x1 };
        carry = null;
        if (base.text.endsWith(GLUE)) {
          const clean = { ...base, text: base.text.slice(0, -1) };
          carry = clean;
          continue;
        }
        spans.push(base);
      }
      if (carry !== null) spans.push(carry);
      return makeLine(page.pageNumber, index, spans, { x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
    });
    return { ...page, lines };
  });
}

const isMyriadBold = (line: { readonly spans: readonly { readonly fontName: string }[] }): boolean => line.spans.some((span) => /MyriadPro-Bold/i.test(span.fontName));

/** O capítulo abre com o número ("1") numa linha de 30 pt e o título (uma ou duas linhas de 30 pt) mais abaixo. */
const OPENING_SIZE = 28;
const isBigHeading = (line: HeadingLine | undefined): line is HeadingLine => line !== undefined && line.size >= OPENING_SIZE && isMyriadBold(line);
const ofText = (line: HeadingLine): string => line.text.replace(/\s+/g, " ").trim();

/** "Questões Discursivas" (17 pt), "8.1. O papel do Estado…" (17 pt, o título pode ocupar duas linhas). */
const SECTION_SIZE = 16;
const NUMBERED_SECTION = /^(\d)\.(\d)\.?\s+(\S.*)$/;

function sectionOpening(line: HeadingLine, peek: (offset: number) => HeadingLine | undefined): { readonly number: string; readonly title: string; readonly extraLines: number } | null {
  if (line.size < SECTION_SIZE || line.size >= OPENING_SIZE || !isMyriadBold(line)) return null;
  const text = ofText(line);
  if (/^Quest[õo]es Discursivas$/.test(text)) return { number: "D", title: "Questões Discursivas", extraLines: 0 };
  const numbered = NUMBERED_SECTION.exec(text);
  if (!numbered) return null;
  const title = [numbered[3]!];
  const next = peek(1);
  // A continuação do título está em corpo igual e sem número; a seguinte é "PROVA DE …" ou a questão.
  if (next !== undefined && next.size >= SECTION_SIZE && next.size < OPENING_SIZE && isMyriadBold(next) && !/^(PROVA DE|Quest[ãõao]|\d\.\d)/.test(ofText(next))) title.push(ofText(next));
  return { number: `${numbered[1]}.${numbered[2]}`, title: title.join(" "), extraLines: title.length - 1 };
}

function zonesEco(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) => page.lines.some((line) => isBigHeading(line) && /^\d$/.test(line.text.trim())));
  if (opening && opening.pageNumber > first) zones.push({ label: "Capa e apresentação", from: first, skip: true });
  if (opening) zones.push({ label: "Texto principal", from: opening.pageNumber });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber && page.lines.slice(0, 6).some((line) => isBigHeading(line) && /^Refer[êe]ncias$/.test(line.text.trim())));
  if (back) zones.push({ label: "Referências bibliográficas", from: back.pageNumber, skip: true });
  return zones;
}

/** O que é marca d'água do conversor: a linha de asteriscos e o texto "ebook converter", no alto e embaixo da página. */
const isWatermark = (span: TextSpan): boolean => /ebook[- ]converter/i.test(span.text) || /^\*{3,}$/.test(span.text.trim());

const ORDINALS: Readonly<Record<string, string>> = { o: "º", a: "ª", os: "ºs", as: "ªs" };

/**
 * O "o" sobrescrito de "nº 70" e "1ª" vem como um trecho em corpo menor e acima da linha, e a geometria o toma por expoente: o item iria à visão por
 * causa de "Instrução no 70". Ele vira o ordinal (º, ª) e se une ao trecho de antes ("n" ou o número), como no impresso.
 */
export function ordinalMarks(pages: readonly PageModel[]): readonly PageModel[] {
  const isMark = (span: TextSpan, main: number): boolean => ORDINALS[span.text.trim()] !== undefined && span.size <= 0.85 * main;
  return pages.map((page): PageModel => {
    if (!page.lines.some((line) => line.spans.some((span) => isMark(span, line.size)))) return page;
    const marks: TextSpan[] = [];
    const lines = page.lines.map((line, index): TextLine => {
      if (!line.spans.some((span) => isMark(span, line.size))) return line;
      const spans: TextSpan[] = [];
      for (const span of line.spans) {
        const before = spans.at(-1);
        if (before && isMark(span, line.size) && /[nN\d]$/.test(before.text)) {
          spans[spans.length - 1] = { ...before, text: before.text + ORDINALS[span.text.trim()]!, x1: Math.max(before.x1, span.x1) };
          marks.push(span);
        } else spans.push(span);
      }
      return makeLine(page.pageNumber, index, spans, { x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
    });
    // O º vem sublinhado no impresso: o traço de 5 pt sob ele não é "traço sobre a letra" (a geometria o leria como barra de fração).
    const underline = (piece: Graphic): boolean => piece.kind === "drawing" && piece.y1 - piece.y0 < 1 && piece.x1 - piece.x0 <= 8 && marks.some((mark) => piece.x0 >= mark.x0 - 1 && piece.x1 <= mark.x1 + 1 && Math.abs(piece.y0 - mark.baseline) <= 4);
    return { ...page, lines, graphics: page.graphics.filter((piece) => !underline(piece)), ...(page.pieces ? { pieces: page.pieces.filter((piece) => !underline(piece)) } : {}) };
  });
}

const GLUED_RESOLUTION = /^(.*\S)\s+(Resolu[çc][ãa]o:)$/;

/**
 * Separa o "Resolução:" que o conversor deixou no fim da última linha do item (4): o item fica com o que vinha antes, e a Resolução abre a linha
 * seguinte, na mesma altura. Sem isto a linha toda seria tomada por texto do item e a resolução não abriria.
 */
export function splitGluedResolution(pages: readonly PageModel[]): readonly PageModel[] {
  return pages.map((page): PageModel => {
    if (!page.lines.some((line) => GLUED_RESOLUTION.test(line.text.replace(/\s+/g, " ").trim()))) return page;
    const lines: TextLine[] = [];
    for (const line of page.lines) {
      const found = GLUED_RESOLUTION.exec(line.text.replace(/\s+/g, " ").trim());
      const last = line.spans.at(-1);
      if (!found || !last || !/Resolu[çc][ãa]o:\s*$/.test(last.text)) {
        lines.push(line);
        continue;
      }
      const cut = last.text.search(/\s*Resolu[çc][ãa]o:\s*$/);
      const head = last.text.slice(0, cut);
      const tail = last.text.slice(cut).trim();
      const edge = last.x0 + (last.x1 - last.x0) * (cut / Math.max(1, last.text.length));
      const before: TextSpan[] = [...line.spans.slice(0, -1), ...(head === "" ? [] : [{ ...last, text: head, x1: edge }])];
      const heading: TextSpan = { ...last, text: tail, x0: edge };
      lines.push(makeLine(page.pageNumber, lines.length, before, { x0: line.x0, y0: line.y0, x1: edge, y1: line.y1 }));
      lines.push(makeLine(page.pageNumber, lines.length, [heading], { x0: edge, y0: line.y0, x1: line.x1, y1: line.y1 }));
    }
    return { ...page, lines: lines.map((line, index) => ({ ...line, id: `p${page.pageNumber}-l${index}` })) };
  });
}

/**
 * O ano e o número soltos no fim de uma linha curta saem da geometria entre cifrões ("em $1929.$"): são texto. O mesmo vale para o "(0)" a "(4)" que
 * abre o veredito de cada item da resolução ("$(0)$ Verdadeiro."): fora do `$…$` a aprovação o reconhece e o troca pela letra do item.
 */
export const yearsOutOfMath = (latex: string): string =>
  latex.replace(/\$\(([0-4])\)\$/gu, "($1)").replace(/\$\s*([\d][\d.,:;\-–\s]*|:)\s*\$/gu, (_all, inner: string) => inner.trim());

export const LAYOUT_ECO: AnpecLayout = {
  questionsId: "book-anpec-economia-brasileira-v1",
  answersId: "book-anpec-economia-brasileira-respostas-v1",
  label: "Questões ANPEC: Economia Brasileira",
  subject: "Economia Brasileira",
  description:
    'As provas da ANPEC de Economia Brasileira (2005–2014) com a resolução de cada questão (1ª ed., 2014, Elsevier), em PDF convertido do ePub: o capítulo (e as seções do Capítulo 8), a prova do ano, a questão numerada e cada item (0) a (4), que vira subquestão livre; as "Questões Discursivas" de cada capítulo ficam numa seção própria, sem subquestões. A resolução é lida pela varredura de respostas.',
  answersDescription:
    'A "Resolução:" de cada questão das provas da ANPEC de Economia Brasileira: lida pelo grupo "<ano>.<capítulo>" (com o sufixo "D" nas discursivas) e pelo número da questão, e gravada, na aprovação, como a Resolução da questão já aprovada (o item "(0) Verdadeiro." vira o "a)" da questão); a Resposta fica só com o gabarito oficial (ADR 0025). Rode sobre as mesmas páginas do livro.',
  isBold: isMyriadBold,
  chapterOpening: (line, peek) => {
    if (!isBigHeading(line) || !/^\d$/.test(line.text.trim())) return null;
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = peek(offset);
      if (!isBigHeading(next) || /^\d$/.test(next.text.trim())) break;
      title.push(ofText(next));
    }
    return title.length === 0 ? null : { number: line.text.trim(), title: title.join(" "), extraLines: title.length };
  },
  isOpeningLine: (line) => line.size >= OPENING_SIZE && isMyriadBold(line),
  sectionOpening,
  sectionsHoldExams: true,
  zones: zonesEco,
  furniture: isWatermark,
  decodeSpanText: decodeEcoText,
  prepare: (pages) => splitGluedResolution(ordinalMarks(joinLigatureSpans(pages))),
  // A resolução é prosa (com aspas, datas e números entre parênteses que a geometria toma por conta): o texto da camada serve; a tabela de números vai à visão.
  noteFromLayer: true,
  noteTablesThroughVision: true,
  fixLatex: yearsOutOfMath,
  reboxAfterHeading: true,
  answersAsSolution: true,
};

const eco = makeAnpecProfiles(LAYOUT_ECO);
export const bookAnpecEconomiaBrasileiraV1: CaptureProfile = eco.book;
export const bookAnpecEconomiaBrasileiraRespostasV1: CaptureProfile = eco.answers;
