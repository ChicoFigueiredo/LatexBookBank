import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { semanticPrompt } from "./semantic-prompt";
import { decodeSymbolFontText } from "../symbol-fonts";

/**
 * `book-ramalho-fisica-respostas-v1` — as respostas do fim de cada volume d'*Os Fundamentos da Física* (Ramalho, Nicolau e
 * Toledo), no mesmo PDF digital (ADR 0017).
 *
 * As respostas ficam em duas colunas, por capítulo ("Capítulo 7 Vetores"): `P.12 …` (exercícios propostos, com continuação
 * recuada e partes `a)`, `b)`), a grade de `T.9 c` (testes, duas ou três por linha) e `L.1 c` (teste sua leitura). A numeração
 * é global por série, e a **chave** casa com a do corpo (`book-ramalho-fisica-v1`): `metadata.answerGroup` é `<capítulo>.<série>`
 * ("7.P", "7.T"; o "teste sua leitura" é "L.L") e o número é o da série. A aprovação grava a resposta na questão já aprovada.
 *
 * Cada entrada é um item: o `P.` passa pela visão (o expoente e o `×` se perdem na camada, e a figura vira letras soltas), e a letra do teste sai da camada.
 * Rode sobre as páginas das respostas, na publicação do próprio livro.
 */

const PAD = 2;
const MARKER = /^\s*([PTLptl])\.\s?(\d{1,4})\b\s*/;
const CHAPTER = /^Cap[ií]tulo\s+(\d{1,2})\b/;

interface Entry {
  readonly chapter: string;
  readonly series: "P" | "T" | "L";
  readonly number: number;
  readonly pageNumber: number;
  readonly lines: { readonly page: PageModel; readonly line: TextLine }[];
}

const textOf = (line: TextLine): string => line.text.normalize("NFC").trim();

/** Título, cabeçalho de unidade ou de lista: tudo o que é maior que o corpo da resposta (9 pt) e que não é marcador. */
const isHeading = (line: TextLine): boolean => line.size >= 9.7 && !MARKER.test(textOf(line));

/** As linhas da coluna em ordem de leitura: de cima para baixo, e, na mesma altura (±3,5 pt), da esquerda para a direita. */
function readingOrder(lines: readonly TextLine[]): TextLine[] {
  const sorted = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const rows: TextLine[][] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    if (row && line.y0 - row[0]!.y0 <= 3.5) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x0 - b.x0));
}

export function entriesOf(pages: readonly PageModel[]): Entry[] {
  const entries: Entry[] = [];
  let chapter = "0";
  let tail: Entry | null = null;
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const middle = page.width / 2;
    for (const side of [0, 1]) {
      const column = readingOrder(page.lines.filter((line) => (line.x0 < middle) === (side === 0)));
      let current: Entry | null = null;
      let seenBody = false;
      for (const line of column) {
        const text = textOf(line);
        const chapterHead = CHAPTER.exec(text);
        if (chapterHead && line.size >= 9.7) {
          chapter = chapterHead[1]!;
          current = null;
          tail = null;
          seenBody = true;
          continue;
        }
        const marker = MARKER.exec(text);
        if (marker && line.size < 9.7) {
          const series = marker[1]!.toUpperCase() as "P" | "T" | "L";
          const entry: Entry = { chapter, series, number: Number.parseInt(marker[2]!, 10), pageNumber: page.pageNumber, lines: [{ page, line }] };
          entries.push(entry);
          // A letra do teste e do "teste sua leitura" cabe na própria linha; só a resposta `P.` tem continuação.
          current = series === "P" ? entry : null;
          tail = current;
          seenBody = true;
          continue;
        }
        if (isHeading(line)) {
          current = null;
          tail = null;
          seenBody = true;
          continue;
        }
        if (current) current.lines.push({ page, line });
        // A resposta que passou da coluna (ou da página): o texto antes do primeiro marcador continua a anterior.
        else if (!seenBody && tail && line.y0 > 90) tail.lines.push({ page, line });
      }
    }
  }
  return entries;
}

function regionsOf(entry: Entry): ProposedRegion[] {
  const byPage = new Map<number, { page: PageModel; x0: number; y0: number; x1: number; y1: number }>();
  for (const { page, line } of entry.lines) {
    const found = byPage.get(page.pageNumber);
    if (found) {
      found.x0 = Math.min(found.x0, line.x0);
      found.y0 = Math.min(found.y0, line.y0);
      found.x1 = Math.max(found.x1, line.x1);
      found.y1 = Math.max(found.y1, line.y1);
    } else byPage.set(page.pageNumber, { page, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
  }
  return [...byPage.values()]
    .sort((a, b) => a.page.pageNumber - b.page.pageNumber)
    .map((slice, index): ProposedRegion => ({
      pageNumber: slice.page.pageNumber,
      box: toNormalizedBox({ x0: slice.x0 - PAD, y0: slice.y0 - PAD, x1: slice.x1 + PAD, y1: slice.y1 + PAD }, slice.page),
      role: index === 0 ? "PRIMARY" : "CONTINUATION",
    }));
}

export function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const used = new Set<string>();
  const items: DraftItem[] = [];
  const last = new Map<string, number>();
  for (const entry of entriesOf(pages)) {
    // O "teste sua leitura" (L.) é numerado no volume todo e fica fora do capítulo a que responde: o grupo é "L.L" nos dois lados.
    const group = `${entry.series === "L" ? "L" : entry.chapter}.${entry.series}`;
    const body = entry.lines.map(({ line }, index) => (index === 0 ? textOf(line).replace(MARKER, "") : textOf(line))).filter((part) => part !== "");
    const plain = body.join(" ").replace(/\s+/g, " ").trim();
    if (plain === "") continue;
    const base = `ANSWER:${group}:${entry.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${entry.series}. ${entry.number}`;
    const before = last.get(entry.series) ?? 0;
    last.set(entry.series, entry.number);
    const follows = entry.number === before + 1;
    // A letra do teste e a resposta sem número saem da camada; a que tem número leva a visão (expoente, `×` e fração se perdem).
    const needsMath = entry.series === "P";
    items.push({
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: String(entry.number),
      title: null,
      pageNumber: entry.pageNumber,
      printedPage: null,
      regions: regionsOf(entry),
      text: plain,
      latex: needsMath ? null : plain,
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: 0.9, continuity: follows ? 0.95 : 0.6 },
      evidence: [`resposta ${label} do capítulo ${entry.chapter}`, follows ? "numeração segue a da resposta anterior da série" : `${label} depois do ${entry.series}. ${before}: confira`, needsMath ? "visão: a resposta do P. pode ter expoente, operador, fração ou desenho que a camada perde" : "texto da camada"],
      metadata: {
        answerGroup: group,
        exercise: group,
        answersTo: "QUESTION",
        digitalGuard: 1,
        ...(needsMath ? { visionPrompt: `ramalho-resposta:${entry.series}.${entry.number}`, captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  }
  return items;
}

export const bookRamalhoFisicaRespostasV1: CaptureProfile = {
  id: "book-ramalho-fisica-respostas-v1",
  version: 1,
  label: "Ramalho, Nicolau e Toledo — Respostas",
  documentKind: "BOOK",
  description:
    'As respostas do fim de cada volume d\'Os Fundamentos da Física: cada "P.12", "T.9" e "L.1" vira uma resposta com a chave "<capítulo>.<série>" e o número, gravada na questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  decodeSpanText: decodeSymbolFontText,

  /* A nota: as linhas "P.12 …" e "T.9 c" em quantidade, com o título "Respostas". Só impede que ele ganhe de um livro de verdade. */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    const marcadores = sample.reduce((sum, page) => sum + page.lines.filter((line) => MARKER.test(textOf(line)) && line.size < 9.7).length, 0);
    const titulos = sample.filter((page) => page.lines.some((line) => /^Respostas$/i.test(textOf(line)))).length;
    return { score: Math.min(0.5, (marcadores / paginas + titulos) / 30), evidence: `${marcadores} respostas P./T./L. e ${titulos} páginas com o título "Respostas" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as respostas d\'Os Fundamentos da Física: cada resposta (ANSWER) leva o grupo "<capítulo>.<série>" e o número.'),
};
