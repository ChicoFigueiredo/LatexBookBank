import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { PageModel } from "../page";
import { UNREADABLE_SYMBOL, type SpanTextDecoder } from "../symbol-fonts";
import { decodeAnpecText } from "./estatistica-anpec-symbols";
import { LAYOUT_2ED, makeAnpecProfiles, type AnpecLayout } from "./book-anpec-estatistica-v1";

/**
 * `book-anpec-micro-v1` e `book-anpec-micro-respostas-v1` — *Questões ANPEC: Microeconomia* (2ª ed., Schmidt (org.), Elsevier,
 * 2012), lida do **PDF digital** (406 páginas, 482 x 680 pt).
 *
 * É da mesma série e da mesma editora da 2ª edição de Estatística, e a diagramação é a mesma: o capítulo abre com o número em
 * 90 pt e o título em Swiss 24 pt, "PROVA DE <ano>" (14 pt), "Questão N" (13 pt), o enunciado em Swiss 10 pt, os itens ⓪ a ④
 * (Arial Unicode), "Resolução:" e "(0) Falso." por item, e o cabeçalho corrido "<n> Microeconomia ELSEVIER" no alto. Só muda o
 * que o livro não tem (não há "Revisão de Conceitos") e o que a Microeconomia traz: a conta é fração e derivada em fonte de símbolo
 * (a camada junta o numerador e o denominador numa linha ilegível) e há gráficos (curvas de oferta e demanda, caixa de
 * Edgeworth), que viram FIGURE com o recorte da página.
 *
 * Por isso o recorte do item não leva o "Questão N" nem o "Resolução:" (`reboxAfterHeading`) e a leitura da visão é a fonte do
 * enunciado (`visionIsSource`, `numberless`). Cada item (0) a (4) é uma subquestão livre (a) a e) (ADR 0025), e a Resolução é
 * lida por uma varredura própria (ADR 0017). A prova de 2002 vem no fim (a "Material complementar", que reabre os capítulos).
 */
/** O ⓪ ① ② ③ ④ da Arial Unicode do livro (sem tabela Unicode: o pdf.js entrega o número do glifo, em "tibetano"), na ordem dos itens. */
const CIRCLED_GLYPH: Readonly<Record<string, string>> = { "\u0ffa": "(0) ", "\u0fd4": "(0) ", "\u0f70": "(1) ", "\u0f71": "(2) ", "\u0f72": "(3) ", "\u0f73": "(4) " };

/** A SymbolMT e a MT-Extra do livro são CID sem tabela Unicode: o caractere é o número do glifo, e o " " da SymbolMT chega a ser o "=". */
const GLYPH_NUMBERED = /(?:^|\+)(?:SymbolMT|MT-Extra)(?:-Identity-H)?$/;
const ARIAL = /(?:^|\+)ArialUnicodeMS/;

/**
 * Os números circulados dos itens viram "(k) ", como nos outros livros da série. Os símbolos da SymbolMT e da MT-Extra e os outros
 * glifos da Arial Unicode (o "≿" da preferência) ficam ilegíveis de propósito: pelo número do glifo o "=", o "∂" e a seta se
 * confundem com letra e espaço, e o erro seria silencioso. O item vai à visão, que lê o recorte.
 */
export const decodeMicroText: SpanTextDecoder = (fontName, text) => {
  if (GLYPH_NUMBERED.test(fontName)) return text === "" ? "" : [...text].map(() => UNREADABLE_SYMBOL).join("");
  if (ARIAL.test(fontName)) {
    let out = "";
    for (const char of text) out += CIRCLED_GLYPH[char] ?? (char === "\u0003" ? " " : /\s/.test(char) ? char : UNREADABLE_SYMBOL);
    return out;
  }
  return decodeAnpecText(fontName, text);
};

/** O número do capítulo em 90 pt; o pdf.js o junta ao título (24 pt) na mesma linha, e é pelo trecho, não pela linha, que se acha. */
const bigDigit = (page: PageModel): boolean => page.lines.some((line) => line.spans.some((span) => span.size >= 60 && /^\d$/.test(span.text.trim())));

/** A capa e a apresentação ficam de fora; o texto principal abre no capítulo 1; o Gabarito, as referências e o anexo ficam de fora; a prova de 2002 reabre os capítulos. */
export function zonesMicro(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find(bigDigit);
  if (opening && opening.pageNumber > first) zones.push({ label: "Capa e apresentação", from: first, skip: true });
  if (opening) zones.push({ label: "Texto principal", from: opening.pageNumber });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber && page.lines.slice(0, 4).some((line) => /^Gabarito$/.test(line.text.trim())));
  if (back) {
    zones.push({ label: "Gabarito, referências e anexo", from: back.pageNumber, skip: true });
    const extra = pages.find((page) => page.pageNumber > back.pageNumber && bigDigit(page));
    if (extra) zones.push({ label: "Material complementar", from: extra.pageNumber });
  }
  return zones;
}

export const LAYOUT_MICRO: AnpecLayout = {
  ...LAYOUT_2ED,
  questionsId: "book-anpec-micro-v1",
  answersId: "book-anpec-micro-respostas-v1",
  label: "Questões ANPEC: Microeconomia",
  subject: "Microeconomia",
  description:
    'As provas da ANPEC de Microeconomia com a resolução de cada questão (2ª edição, Elsevier), em PDF digital: o capítulo, a prova do ano, a questão numerada e cada item (⓪ a ④), que vira subquestão livre. A conta e os gráficos são lidos pela visão e pelo recorte da página; a resolução é lida pela varredura de respostas.',
  answersDescription:
    'A "Resolução:" de cada questão das provas da ANPEC de Microeconomia (2ª edição): lida pelo grupo "<ano>.<capítulo>" e pelo número da questão e gravada, na aprovação, como a Resposta da questão já aprovada (o item "(0) Falso." vira o "a)" da questão). Rode sobre as mesmas páginas do livro.',
  answersAsSolution: true,
  resolutionHeading: /^(?:Resolu[çc][ãa]o|Solu[çc][ãa]o):?$/,
  plainQuestionNumbers: true,
  stemOnlyQuestions: true,
  mathToVision: true,
  dropChapterBanner: true,
  minFigureHeight: 0.03,
  zones: zonesMicro,
  decodeSpanText: decodeMicroText,
  reboxAfterHeading: true,
};

const micro = makeAnpecProfiles(LAYOUT_MICRO);
export const bookAnpecMicroV1: CaptureProfile = micro.book;
export const bookAnpecMicroRespostasV1: CaptureProfile = micro.answers;
