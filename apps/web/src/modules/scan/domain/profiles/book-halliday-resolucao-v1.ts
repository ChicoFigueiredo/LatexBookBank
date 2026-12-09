import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { assembleDocument, positionOf, type DocLine, type Position } from "../document";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { segmentsBetween, segmentsOfLines, type Segment } from "../regions";
import { stripAccents } from "../text";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-halliday-resolucao-v1` — a *Resolução* (material suplementar do professor) do *Fundamentos de
 * Física*, de Halliday, Resnick e Walker, 9ª ed., em português (LTC): os quatro volumes, 1 a 4. É o livro
 * de resoluções (ADR 0013) dos Problemas dos quatro volumes do livro-texto.
 *
 * **A chave de casamento** é `<capítulo>:<número>`. Os problemas do Halliday são numerados por capítulo
 * (1 a N em cada um), e a numeração dos capítulos segue de um volume ao outro: o vol. 1 tem os capítulos
 * 1 a 11, o vol. 2 os 12 a 20, o vol. 3 os 21 a 32 e o vol. 4 os 33 a 44. A resolução leva o capítulo
 * em `metadata.chapter` ("5") e o número do problema em `number` ("12"); a aprovação procura o problema
 * "12" do capítulo "5" do livro resolvido. Não há grupo de seção nem `resolutionGroup`: o capítulo basta.
 *
 * Medido nos PDFs reais (`Fundamentos De Fisica_ … - David Halliday.pdf`, Calibre 14, 17, 16 e 15):
 *
 * 1. **Uma coluna**, corpo 10,5, com o número do problema colado ao texto — "12. Como a massa…" — na
 *    margem esquerda (x ≈ 40), em tipo comum, **não** em negrito. Só a sequência (1, 2, 3, …) separa o
 *    número de um "2." que calhasse no começo de uma linha: o número aceito é sempre o seguinte ao do
 *    problema anterior do capítulo, ou um pouco adiante (o manual salta alguns problemas).
 * 2. **O título do capítulo** ("Capítulo 5", negrito, corpo 14) abre a primeira página do capítulo, no
 *    alto e centrado; o texto dos problemas começa logo abaixo. O sumário usa outra fonte e não conta.
 * 3. **O cabeçalho corrente** ("N SOLUÇÕES DOS PROBLEMAS", corpo 9) fica na faixa de cima, y < 50; não há
 *    rodapé nem marca d'água.
 * 4. **A camada de texto não serve para a conta.** O manual é a conversão de um PDF de editoração: a vírgula
 *    decimal sai em outro trecho ("6 37 , × 10 6 m"), o expoente e o índice têm o mesmo corpo da linha, a
 *    fração empilhada vira três linhas. Toda solução com número, símbolo ou conta vai à visão
 *    (`needsMath`); só a prosa pura (sem dígito, sem símbolo, sem desenho) leva o texto da camada.
 */

/** O número do problema, no começo da linha: "12." — não "2,54" nem "2.54". */
const NUMBER = /^(\d{1,3})\.(?!\d)\s*/;
const CHAPTER_HEAD = /^Capitulo\s+(\d{1,2})$/;
const LETTER_ROW = /^\(?[a-z]\)/;

/** O cabeçalho corrente ocupa a faixa de cima (y ≈ 32); a primeira linha do corpo começa em y ≈ 60. */
export const TOP_FURNITURE = 50;
/** O número do problema fica na margem esquerda do corpo (x ≈ 40). */
const MARGIN_MAX = 46;
/** Quantos problemas o manual pode saltar entre dois números seguidos (ele não resolve todos). */
const MAX_JUMP = 10;

const fold = (line: TextLine): string => stripAccents(line.text).replace(/\s+/g, " ").trim();

/** A página sem o cabeçalho corrente: o que o perfil e a detecção das figuras leem. */
export function cleanPage(page: PageModel): PageModel {
  return { ...page, lines: page.lines.filter((line) => line.y0 >= TOP_FURNITURE) };
}

/** O título do capítulo: negrito, corpo grande, "Capítulo 5". */
export function chapterOf(line: TextLine): string | null {
  const first = line.spans[0];
  if (!first || !first.bold || first.size < 12) return null;
  return CHAPTER_HEAD.exec(fold(line))?.[1] ?? null;
}

/** O candidato a número de problema: o primeiro "N." do texto da linha, na margem esquerda. */
export function numberOf(line: TextLine): number | null {
  if (line.x0 > MARGIN_MAX || line.size > 12) return null;
  const match = NUMBER.exec(line.text.trim());
  return match ? Number.parseInt(match[1]!, 10) : null;
}

/* ------------------------------------------------------------------------------------------------
 * O item
 * ---------------------------------------------------------------------------------------------- */

interface RawItem {
  readonly chapter: string;
  readonly number: number;
  readonly lines: DocLine[];
  readonly start: Position;
  readonly continuity: number;
}

/** Uma faixa de texto: as linhas que se sobrepõem na vertical, na ordem do x. */
function rowsOf(lines: readonly DocLine[]): { text: string; y0: number; y1: number }[] {
  const sorted = [...lines].sort((a, b) => a.slot - b.slot || a.y0 - b.y0 || a.x0 - b.x0);
  const rows: { members: DocLine[]; y0: number; y1: number; slot: number }[] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    const overlap = row ? Math.min(row.y1, line.y1) - Math.max(row.y0, line.y0) : 0;
    const smaller = row ? Math.min(row.y1 - row.y0, line.y1 - line.y0) : 0;
    if (row && row.slot === line.slot && overlap >= 0.4 * smaller) {
      row.members.push(line);
      row.y0 = Math.min(row.y0, line.y0);
      row.y1 = Math.max(row.y1, line.y1);
    } else rows.push({ members: [line], y0: line.y0, y1: line.y1, slot: line.slot });
  }
  return rows.map((row) => {
    const members = [...row.members].sort((a, b) => a.x0 - b.x0);
    return {
      text: members.map((member) => member.text.trim()).join(" ").replace(/\s+/g, " ").trim(),
      y0: row.y0,
      y1: row.y1,
    };
  });
}

/** Um desenho ou imagem na região: gráfico, circuito, fração desenhada — a camada de texto não os lê. */
const MIN_GRAPHIC = 24;
const hasGraphic = (segment: Segment, doc: ReturnType<typeof assembleDocument>): boolean =>
  doc.graphics.some(
    (graphic) =>
      graphic.pageNumber === segment.pageNumber &&
      graphic.x1 - graphic.x0 >= MIN_GRAPHIC &&
      graphic.y1 - graphic.y0 >= MIN_GRAPHIC &&
      (graphic.y0 + graphic.y1) / 2 >= segment.rect.y0 - 1 &&
      (graphic.y0 + graphic.y1) / 2 <= segment.rect.y1 + 1 &&
      (graphic.x0 + graphic.x1) / 2 >= segment.rect.x0 &&
      (graphic.x0 + graphic.x1) / 2 <= segment.rect.x1,
  );

/**
 * A prosa pura: só letras, espaço e pontuação de frase. Dígito, "=", "×", letra grega, expoente: nada disso
 * a camada de texto lê direito neste PDF, e a visão lê.
 */
const PURE_PROSE = /^[\p{L}\s.,;:!?()\-–—“”"'«»[\]/]*$/u;

function buildItems(source: readonly PageModel[]): readonly DraftItem[] {
  const pages = source.map(cleanPage);
  const doc = assembleDocument(pages, {
    singleColumn: true,
    protect: (line) => numberOf(line) !== null || chapterOf(line) !== null,
    pageDividers: () => [],
  });
  const ordered = doc.lines;

  const raws: RawItem[] = [];
  const events: Position[] = [];
  let chapter: string | null = null;
  let last = 0;
  let current: RawItem | null = null;
  for (const line of ordered) {
    const heading = chapterOf(line);
    if (heading !== null) {
      chapter = heading;
      last = 0;
      current = null;
      events.push(positionOf(line));
      continue;
    }
    if (chapter === null) continue;
    const number = numberOf(line);
    // O seguinte da sequência (ou um pouco adiante, se o manual saltou): o que não segue é texto da resolução aberta.
    if (number !== null && number > last && number <= last + (last === 0 ? MAX_JUMP : MAX_JUMP)) {
      current = {
        chapter,
        number,
        lines: [line],
        start: positionOf(line),
        continuity: number === last + 1 ? 0.95 : 0.6,
      };
      raws.push(current);
      events.push(current.start);
      last = number;
      continue;
    }
    if (current) current.lines.push(line);
  }

  const items: DraftItem[] = [];
  const used = new Set<string>();
  const bySlot = new Map<number, DocLine[]>();
  for (const line of doc.lines) bySlot.set(line.slot, [...(bySlot.get(line.slot) ?? []), line]);
  const pageSize = new Map(doc.pages.map((page) => [page.pageNumber, page]));

  for (const raw of raws) {
    const stop = nextEvent(events, raw.start);
    const own = new Set(raw.lines.map((line) => line.id));
    const between = segmentsBetween(doc, raw.start, stop, bySlot, own);
    // Uma linha só, colada na seguinte, não abre faixa: o recorte é o da própria linha.
    const segments = between.length > 0 ? between : segmentsOfLines(doc, raw.lines, bySlot);
    const rows = rowsOf(raw.lines);

    // O texto: sem o número, as linhas coladas em prosa, a letra de cada parte numa linha.
    const paragraphs: string[] = [];
    rows.forEach((row, index) => {
      const piece = (index === 0 ? row.text.replace(NUMBER, "") : row.text).trim();
      if (piece === "") return;
      if (paragraphs.length === 0 || LETTER_ROW.test(piece)) paragraphs.push(piece);
      else paragraphs[paragraphs.length - 1] += ` ${piece}`;
    });
    const text = paragraphs.join("\n");

    const picture = segments.some((segment) => hasGraphic(segment, doc));
    // Linha que a camada partiu em mais de uma faixa (expoente, índice, fração): a conta não é prosa.
    const split = raw.lines.length > rows.length;
    const prose = PURE_PROSE.test(text);
    const needsMath = picture || split || !prose;
    if (segments.length === 0 && text === "") continue;

    const regions: ProposedRegion[] = segments.flatMap((segment, index) => {
      const page = pageSize.get(segment.pageNumber);
      if (!page) return [];
      return [
        {
          pageNumber: segment.pageNumber,
          box: {
            x: Math.max(0, segment.rect.x0 / page.width),
            y: Math.max(0, segment.rect.y0 / page.height),
            width: Math.min(1, (segment.rect.x1 - segment.rect.x0) / page.width),
            height: Math.min(1, (segment.rect.y1 - segment.rect.y0) / page.height),
          },
          role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const),
        },
      ];
    });

    const baseKey = `RESOLUTION:${raw.chapter}:${raw.number}`;
    let key = baseKey;
    for (let n = 2; used.has(key); n++) key = `${baseKey}#${n}`;
    used.add(key);

    items.push({
      key,
      parentKey: null,
      kind: "RESOLUTION",
      originalLabel: `${raw.number}.`,
      number: String(raw.number),
      title: null,
      pageNumber: raw.lines[0]!.pageNumber,
      printedPage: null,
      regions,
      text,
      latex: needsMath ? null : paragraphs.map((p) => escapeLatexText(p)).join("\n\n"),
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.92, typography: 0.9, continuity: raw.continuity },
      evidence: [
        `capítulo ${raw.chapter}, problema ${raw.number}`,
        ...(needsMath
          ? [picture ? "a solução tem gráfico ou desenho" : "a camada de texto não lê a conta (vírgula decimal, expoente, fração)"]
          : ["solução em prosa, lida da camada de texto"]),
      ],
      // visionDpi: o expoente e o índice têm corpo 6 e somem a 200 dpi.
      metadata: { chapter: raw.chapter, visionDpi: 300 },
      lines: raw.lines,
    });
  }
  return items;
}

/** O próximo título ou número depois de uma posição, na ordem das vagas. */
function nextEvent(events: readonly Position[], from: Position): Position | null {
  let best: Position | null = null;
  for (const event of events) {
    const after = event.slot > from.slot || (event.slot === from.slot && event.y > from.y + 0.5);
    if (!after) continue;
    if (best === null || event.slot < best.slot || (event.slot === best.slot && event.y < best.y)) best = event;
  }
  return best;
}

/**
 * O pedido de leitura da visão para a Resolução (o modo "misto" de sempre, mais o formato do gabarito com unidade combinado com
 * o Math Derive, #209/#210): número primeiro e a unidade em letra reta logo depois (`12\,\mathrm{m/s}`), escrita como no livro, sem
 * converter nem arredondar; a variável fica em itálico; a constante física, como símbolo. Quem lê o recorte (o script de captura)
 * manda este texto; ele entra na chave do cache da leitura.
 */
export const HALLIDAY_VISION_PROMPT =
  "Transcreva a imagem em LaTeX: texto em português, fórmulas entre `$` (a conta em destaque, entre `$$`). Só a transcrição, sem explicação. " +
  "Física: número e, logo depois, a unidade em letra reta (`12\\,\\mathrm{m/s}`, `3{,}0 \\times 10^{5}\\,\\mathrm{N}`; nunca `\\text`); " +
  "os mesmos algarismos da imagem, sem converter nem arredondar; vírgula decimal como `{,}`; variável (m, v, t) em itálico e constante " +
  "(`c`, `G`, `\\hbar`, `k_B`, `g`) como símbolo. Imagem cortada: só o que está visível.";

/**
 * Conserto determinístico da leitura da visão, para as contas em destaque. (1) O modelo põe `$$` em cada linha de um `aligned`:
 * tira os de dentro e deixa o ambiente num `\\[ ... \\]`. (2) Esquece o `$$` que abre (ou o que fecha) a linha: a linha com número
 * ímpar de `$$` ganha o que falta, e a linha só de matemática, sem nenhum `$`, é embrulhada. (3) As travas do scan não conhecem
 * `$$` (tratam como dois `$`), então a conta em destaque sai como `\\[ ... \\]`. Prosa e linhas já balanceadas não são tocadas.
 */
export function repairDisplayMath(latex: string): string {
  const aligned = latex.replace(
    /(?:\$\$\s*)+\\begin\{(aligned|align\*?|gathered|cases|array)\}([\s\S]*?)\\end\{\1\}(?:\s*\$\$)*/g,
    (_all, env: string, body: string) => `\\[\n\\begin{${env}}${body.replace(/\$\$/g, "")}\\end{${env}}\n\\]`,
  );
  const balanced = aligned
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (t === "") return line;
      const marks = (t.match(/\$\$/g) ?? []).length;
      const singles = (t.replace(/\$\$/g, "").match(/\$/g) ?? []).length;
      if (marks % 2 === 1 && singles % 2 === 0) {
        if (t.startsWith("$$")) return `${t}$$`;
        if (t.endsWith("$$")) return `$$${t}`;
        return line;
      }
      if (marks === 0 && singles === 0 && /\\(?:mathrm|frac|left|times|vec|sqrt|Delta|cdot)/.test(t) && /=/.test(t)) {
        const rest = t.replace(/\\[A-Za-z]+/g, " ").replace(/\{[^{}]*\}/g, " ");
        if (!/[A-Za-zÀ-ÿ]{4,}/.test(rest)) return `$$${t}$$`;
      }
      return line;
    })
    .join("\n");
  return balanced.replace(/\$\$([\s\S]+?)\$\$/g, (_all, body: string) => `\\[${body.trim()}\\]`);
}

export const bookHallidayResolucaoV1: CaptureProfile = {
  id: "book-halliday-resolucao-v1",
  version: 1,
  label: "Resolução do Halliday e Resnick, Fundamentos de Física (9ª ed.)",
  documentKind: "BOOK",
  description:
    "O material suplementar de soluções do Fundamentos de Física de Halliday, Resnick e Walker (vols. 1 a 4, em português): o livro de resoluções dos Problemas de cada capítulo. Cada resolução leva o capítulo e o número do problema; a aprovação escreve a solução na questão de mesmo número e capítulo do livro-texto.",
  kinds: ["RESOLUTION"],
  singleColumn: true,
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: false,
    autoAcceptThreshold: 0.85,
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let titulos = 0;
    let numeros = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        if (line.y0 < TOP_FURNITURE && /SOLUCOESDOSPROBLEMAS/.test(stripAccents(line.text).replace(/\s+/g, "").toUpperCase())) cabecalhos++;
        if (chapterOf(line) !== null) titulos++;
        if (numberOf(line) !== null) numeros++;
      }
    }
    const sinais = Math.min(cabecalhos, paginas) * 2 + Math.min(titulos, paginas) + Math.min(numeros, paginas * 4) / 4;
    return {
      score: Math.min(1, sinais / (paginas * 3)),
      evidence: `${cabecalhos} páginas com o cabeçalho "Soluções dos Problemas", ${titulos} títulos de capítulo e ${numeros} números de problema em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é a Resolução do Halliday e Resnick: uma lista de resoluções, cada uma com o número do problema, agrupadas por capítulo.",
    ),
};
