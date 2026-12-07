import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { measureStyle, relativeSize, type PublicationStyle } from "../typography";
import { semanticPrompt } from "./semantic-prompt";
import { layoutResolutions } from "../resolution-layout";
import { decodeSymbolFontText } from "../symbol-fonts";

/**
 * `book-fme-resolucoes-v1` — o *Complemento para o Professor* de cada volume do *Fundamentos de
 * Matemática Elementar* (ADR 0013): o livro de resoluções.
 *
 * Não é uma árvore. É uma lista de resoluções, cada uma com o número do exercício do livro que ela
 * resolve — a numeração é a do original, e o "387." daqui resolve o exercício 387 do vol. 1. A
 * aprovação (`resolution-approval-plan.ts`) lê o número, acha a questão de mesmo número no livro
 * resolvido e escreve o texto na Resolução dela. O que este perfil entrega é, então, só o que essa
 * leitura precisa: o número, o texto, as letras, as figuras, e o capítulo que desambigua.
 *
 * O que a tipografia diz, medido no vol. 1 (99 páginas, uma coluna, corpo de 10 pt):
 *
 *     MANUAL | COMPLEMENTO PARA O PROFESSOR   Eurostile 6,7 pt   cabeçalho, em toda página de conteúdo
 *     CAPÍTULO I — Noções de lógica           Franklin 12 pt      o capítulo, numa linha só, sem negrito
 *     48.                                     Franklin-Demi 10 pt o número, na margem, o corpo recuado
 *     a) …  b) …                              Franklin 10 pt      subitens recuados no corpo
 *
 * O cabeçalho é o que separa o conteúdo do resto: capa, apresentação e sumário vêm antes da
 * primeira página que o traz, e a contracapa vem depois da última.
 */

const CHAPTER = /^(CAPITULO|AP[Ee]NDICE)\s+([IVXLC]+)\b\s*(?:[—–-]\s*)?(.*)$/;
/** O sumário traz o capítulo com os pontinhos e a página; o capítulo de verdade, não. */
const LEADERS = /\.{4,}/;
const NUMBER_SPAN = /^(\d{1,4})\.$/;
const NUMBER_LINE = /^(\d{1,4})\s?\.\s*(.*)$/;
/** Em alguns números ("32." do vol. 10, p. 14) o algarismo é um trecho em negrito e o ponto, outro. */
const NUMBER_DIGITS = /^\d{1,4}$/;
const ITEM = /^\(?([a-z])\)\s/;
/** O cabeçalho corrente: o mesmo nas duas faces da página, em ordem trocada. */
const RUNNING_HEADER = /COMPLEMENTO PARA O PROFESSOR/;

const fold = (line: TextLine) => stripAccents(line.text).replace(/\s+/g, " ").trim();

const isRunningHeader = (line: TextLine): boolean => line.y0 < 70 && RUNNING_HEADER.test(fold(line).toUpperCase());

/** O capítulo — "CAPÍTULO VIII — Função modular", "APÊNDICE I" —, que não é a linha do sumário. */
const ehCapitulo = (line: TextLine, style: PublicationStyle): boolean => {
  const text = fold(line);
  return CHAPTER.test(text) && !LEADERS.test(text) && relativeSize(line, style) >= 1.05;
};

/** O corpo do primeiro span em múltiplos do corpo do livro: o número tem o corpo do texto. */
function prefixRatio(line: TextLine, style: PublicationStyle): number {
  const first = line.spans[0];
  if (!first || style.bodySize <= 0) return relativeSize(line, style);
  return first.size / style.bodySize;
}

const prefixBold = (line: TextLine): boolean => line.spans[0]?.bold ?? line.bold;

/** "48." em negrito, sozinho no primeiro trecho da linha: o número da resolução. */
const isNumberLine = (line: TextLine, style: PublicationStyle): boolean => {
  if (!prefixBold(line) || prefixRatio(line, style) > 1.1) return false;
  const first = line.spans[0]?.text.trim() ?? "";
  return NUMBER_SPAN.test(first) || (NUMBER_DIGITS.test(first) && (line.spans[1]?.text.trim().startsWith(".") ?? false));
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "RESOLUTION", "FIGURE"],
  CHAPTER: ["RESOLUTION", "FIGURE"],
  // Os subitens "a)", "b)" são do texto da resolução; a aprovação os reparte pela letra.
  RESOLUTION: ["ITEM", "FIGURE"],
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line, style } = context;
  const text = fold(line);

  // CAPÍTULO I — Noções de lógica: a linha inteira, que o livro não quebra.
  const chapter = CHAPTER.exec(text);
  if (chapter && ehCapitulo(line, style)) {
    const appendix = /^AP/.test(chapter[1] ?? "");
    const chapterId = appendix ? `APÊNDICE ${chapter[2]}` : (chapter[2] ?? "");
    return {
      kind: "CHAPTER",
      label: line.text.trim(),
      number: appendix ? null : (chapter[2] ?? null),
      title: (chapter[3] ?? "").trim() || null,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: [appendix ? "APÊNDICE em romano" : "CAPÍTULO em romano", `corpo ${relativeSize(line, style).toFixed(2)}× o do livro`],
      // O capítulo de cada resolução: o filho herda o `metadata` do pai (structure.ts).
      metadata: { chapter: chapterId },
    };
  }

  /*
    O número da resolução: "48." em negrito, na margem, com o corpo recuado.

    O negrito do primeiro trecho é o que separa o número da resolução do "1." de uma lista dentro do
    texto, ou de um "3." no meio de uma conta: no vol. 1 são 219 números em negrito, todos na ordem
    do livro, e as cinco linhas que começam com número sem negrito são a ficha catalográfica e uma
    lista da p. 62. A margem não serve de régua: o título do capítulo, centralizado, é a linha mais
    à esquerda da página em que aparece.
  */
  const numbered = NUMBER_LINE.exec(line.text.trim());
  if (numbered && isNumberLine(line, style)) {
    const number = numbered[1] ?? "";
    const previous = context.lastSibling("RESOLUTION")?.number;
    const before = previous ? Number.parseInt(previous, 10) : null;
    const current = Number.parseInt(number, 10);
    // O livro resolve os exercícios na ordem. Seguir o último é a evidência forte; voltar, a suspeita.
    const continuity = before === null ? 0.8 : current > before ? 0.95 : 0.4;
    return {
      kind: "RESOLUTION",
      label: `${number}.`,
      number,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.92, typography: 0.92, continuity },
      evidence: [
        "número em negrito na margem, com o corpo recuado",
        before === null ? "primeira resolução do capítulo" : `depois da ${before}`,
      ],
    };
  }

  return null;
}

/** Os subitens `a)`, `b)` da resolução. */
function classifyItem(context: WalkContext): AnchorMatch | null {
  const match = ITEM.exec(context.line.text.trim());
  if (!match) return null;
  return {
    kind: "ITEM",
    label: `${match[1]})`,
    number: match[1] ?? null,
    title: null,
    extent: "paragraph",
    lines: 1,
    confidence: { pattern: 0.85, layout: 0.85 },
    evidence: ["letra seguida de parêntese, recuada sob o número"],
  };
}

/**
 * O decodificador de fonte, no contrato do perfil (`decodeSpanText`).
 *
 * A camada de texto deste livro troca símbolos em silêncio ("=" sai "5", "+" sai "1"): a
 * MathematicalPi tem codificação própria e o ToUnicode devolve o código. `symbol-fonts.ts` desfaz
 * a troca pelo mapa do próprio arquivo da fonte; o glifo que ele não conhece sai U+F8FF, liga
 * `needsMath`, e o reconhecimento por visão cuida só dele.
 */
const FONT_DECODING = { decodeSpanText: decodeSymbolFontText } as const;

export const bookFmeResolucoesV1: CaptureProfile = {
  id: "book-fme-resolucoes-v1",
  version: 2,
  label: "Fundamentos de Matemática Elementar — resoluções",
  documentKind: "BOOK",
  description:
    "O Complemento para o Professor de cada volume do Fundamentos: uma lista de resoluções, cada uma com o número do exercício do livro que ela resolve. A aprovação escreve o texto na Resolução da questão de mesmo número.",
  kinds: ["CHAPTER", "RESOLUTION", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: {
    // O livro de resoluções não tem questões próprias; o tipo padrão só existe para o contrato.
    defaultQuestionType: "DISCURSIVE",
    // Texto entre uma resolução e outra não existe: o que não abre nada é da resolução aberta.
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },
  ...FONT_DECODING,

  /*
    As zonas, pelo cabeçalho corrente.

    A primeira página com "COMPLEMENTO PARA O PROFESSOR" no alto é onde as resoluções começam; a
    última, onde terminam. Antes ficam a capa, a ficha, a apresentação e o sumário; depois, a
    contracapa e a página em branco — nada disso tem resolução, e a lista de capítulos do sumário
    teria cara de capítulo se fosse varrida.
  */
  zones(pages: readonly PageModel[]): readonly DocumentZone[] {
    const withHeader = pages.filter((page) => page.lines.some(isRunningHeader)).map((page) => page.pageNumber);
    const first = withHeader[0];
    const last = withHeader.at(-1);
    if (first === undefined || last === undefined) return [{ label: "corpo", from: 1 }];

    const zones: DocumentZone[] = [];
    if (first > 1) zones.push({ label: "abertura", from: 1, skip: true });
    zones.push({ label: "resoluções", from: first });
    if (pages.some((page) => page.pageNumber > last)) zones.push({ label: "contracapa", from: last + 1, skip: true });
    return zones;
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const style = measureStyle(sample.flatMap((page) => page.lines));
    let cabecalhos = 0;
    let numeros = 0;
    for (const page of sample) {
      if (page.lines.some(isRunningHeader)) cabecalhos++;
      numeros += page.lines.filter((line) => isNumberLine(line, style)).length;
    }
    // O cabeçalho é a assinatura; os números na margem confirmam que é uma lista de resoluções.
    const sinais = cabecalhos * 3 + Math.min(numeros, paginas * 2);
    return {
      score: Math.min(1, sinais / (paginas * 2)),
      evidence: `${cabecalhos} páginas com o cabeçalho do Complemento e ${numeros} números de resolução na margem em ${paginas} páginas`,
    };
  },

  classifyLine(context) {
    return classify(context) ?? classifyItem(context);
  },

  /**
   * O texto de cada resolução vem da geometria da página (`resolution-layout.ts`): a faixa que tem
   * o número é a da primeira conta, a fração e a raiz se remontam, e só a faixa que a geometria não
   * explica vai à visão.
   */
  refineDrafts(drafts, context) {
    return layoutResolutions(drafts, context, {
      isNumber: (line) => isNumberLine(line, context.doc.style),
      isChapter: (line) => ehCapitulo(line, context.doc.style),
    });
  },

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  /** O capítulo e o número da resolução são estrutura: nenhuma figura os engole como rótulo de desenho. */
  isProtected(line, style) {
    return ehCapitulo(line, style) || isNumberLine(line, style);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o Complemento para o Professor do Fundamentos de Matemática Elementar: uma lista de resoluções, cada uma começando pelo número do exercício. Distinga resolução (RESOLUTION), subitem (ITEM) e capítulo (CHAPTER).",
    ),
};
