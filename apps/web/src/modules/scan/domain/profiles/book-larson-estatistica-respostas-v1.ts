import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { renderEstat, vocabularyOf } from "../estat-render";
import { decodeLarsonEstatText } from "../estat-symbols";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { stripPrefix } from "./estat-kit-larson-devore";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-estatistica-respostas-v1` — as *Respostas dos exercícios selecionados* (os ímpares) do fim da *Estatística
 * Aplicada* de Larson e Farber (6ª ed., PDF pp. 605–658), no mesmo PDF do livro (ADR 0017).
 *
 * As páginas são duas colunas; um título em Univers de 12 pt abre cada bloco ("Seção 2.1", "Usos e abusos do Capítulo 2",
 * "Exercícios de revisão do Capítulo 2", "Problemas do Capítulo 2", "Estatísticas reais – Decisões reais do Capítulo 2",
 * "Revisão acumulada dos capítulos 1–2") e o "Capítulo N" de 18 pt, o capítulo. O item é o número em TimesTen bold de 9 pt
 * ("27.", ou "25" seguido de "a." quando a resposta é em partes) e a resposta, em TimesTen de 9 pt, até o próximo número.
 *
 * A **chave** é a da questão do livro (`book-larson-estatistica-v1`): `metadata.answerGroup` é o código do bloco — "2.1", "2.UA",
 * "2.R", "2.PR", "2.ER", "2.RA" — e o número do exercício; a letra da parte vira "(a)" dentro do texto da resposta. A aprovação
 * não cria nó: grava a resposta na questão já aprovada do mesmo livro (`answer-approval-plan.ts`).
 *
 * Ficam de fora, de propósito: as respostas do "Tente você mesmo" (pp. 586–604: são dos exemplos, e não de exercícios do livro),
 * as das "Atividade N.M" (sem questão no acervo) e o Apêndice.
 */

const PAD_X = 2;
const PAD_Y = 1.5;
const COLUMN_SPLIT = 0.5;
// "27.", "25" (com o "a." na peça seguinte) ou "1ab." (as partes juntas na mesma peça do número).
const NUMBER = /^(\d{1,3})(?:[a-h]{1,3}\.)?\.?$/;

const isUniversHead = (line: TextLine): boolean => /^UniversLTStd-BoldC?/.test(stripPrefix(line.spans[0]?.fontName ?? "")) && line.size >= 11.5;
const isNumberSpan = (text: string, bold: boolean): boolean => bold && NUMBER.test(text.trim());

/** O código do bloco que um título abre, `undefined` se o título não é de bloco, `null` se é um bloco que o acervo não tem. */
export function groupOfHeading(text: string, chapter: string): string | null | undefined {
  const t = text.trim();
  const section = /^Se[çc][ãa]o\s+(\d{1,2}\.\d{1,2})$/.exec(t);
  if (section) return section[1]!;
  if (/^Atividade\s+\d/.test(t)) return null;
  if (/^Usos e abusos/i.test(t)) return `${chapter}.UA`;
  if (/^Exerc[ií]cios de revis[ãa]o/i.test(t)) return `${chapter}.R`;
  if (/^Problemas/i.test(t)) return `${chapter}.PR`;
  if (/^Estat[ií]sticas reais/i.test(t)) return `${chapter}.ER`;
  const accumulated = /^Revis[ãa]o acumulada.*?(\d{1,2})\s*(?:[–-]|e)\s*(\d{1,2})$/i.exec(t);
  if (accumulated) return `${accumulated[2]}.RA`;
  if (/^Teste do cap/i.test(t)) return `${chapter}.T`;
  if (/^Ap[êe]ndice/i.test(t)) return null;
  return undefined;
}

/** Onde um número de resposta começa dentro da linha: o "3." em negrito, ou o "11" seguido de "a." em negrito. */
function numberStarts(line: TextLine): number[] {
  const starts: number[] = [];
  line.spans.forEach((span, index) => {
    if (!isNumberSpan(span.text, span.bold)) return;
    const next = line.spans[index + 1];
    if (/\.$/.test(span.text.trim()) || (next !== undefined && next.bold && /^[a-h]\.$/.test(next.text.trim()))) starts.push(index);
  });
  return starts;
}

/** A linha que traz várias respostas curtas ("1. 0,080. 3. 0,25. 5. 0,10.") vira uma linha por resposta. */
function splitLine(line: TextLine): TextLine[] {
  const starts = numberStarts(line);
  if (starts.length === 0 || (starts.length === 1 && starts[0] === 0)) return [line];
  const cuts = starts[0] === 0 ? starts : [0, ...starts];
  return cuts.map((from, k) => {
    const spans = line.spans.slice(from, cuts[k + 1] ?? line.spans.length);
    const text = spans.map((span) => span.text).join(" ").replace(/\s+/g, " ").trim();
    return { ...line, spans, text, x0: Math.min(...spans.map((span) => span.x0)), x1: Math.max(...spans.map((span) => span.x1)) };
  });
}

/** Linhas curtas e empilhadas (a tabela de frequências, os rótulos de um gráfico): o texto da camada não as entrega em ordem. */
const looksTabular = (lines: readonly TextLine[]): boolean => lines.filter((line) => line.text.trim().length <= 9).length >= 6;

/**
 * As colunas na ordem em que se lê. Quase sempre é a esquerda e depois a direita, mas na página em que o "Capítulo N" abre no
 * meio, na coluna da esquerda, com o fim do capítulo anterior ainda na direita acima dele, a leitura é a esquerda de cima, a direita
 * de cima, e só então o título e as duas colunas do capítulo novo (sem isso as respostas da direita de cima eram lidas como do capítulo novo).
 */
export function readingColumns(body: readonly TextLine[], mid: number): TextLine[][] {
  const left = body.filter((line) => line.x0 < mid);
  const right = body.filter((line) => line.x0 >= mid);
  const chapter = left.find((line) => isUniversHead(line) && /^Cap[ií]tulo\s+\d{1,2}$/.test(line.text.trim()) && right.some((other) => other.y0 < line.y0 - 2));
  if (!chapter) return [left, right];
  const above = (lines: readonly TextLine[]) => lines.filter((line) => line.y0 < chapter.y0 - 2);
  const below = (lines: readonly TextLine[]) => lines.filter((line) => line.y0 >= chapter.y0 - 2);
  return [above(left), above(right), below(left), below(right)];
}

interface Open {
  readonly group: string;
  readonly number: string;
  readonly lines: TextLine[];
  readonly pieces: { pageNumber: number; x0: number; y0: number; x1: number; y1: number }[];
  readonly pageNumber: number;
}

function regionsOf(open: Open, pages: ReadonlyMap<number, PageModel>): ProposedRegion[] {
  return open.pieces.flatMap((piece, index) => {
    const page = pages.get(piece.pageNumber);
    if (!page) return [];
    const rect = { x0: piece.x0 - PAD_X, x1: piece.x1 + PAD_X, y0: piece.y0 - PAD_Y, y1: piece.y1 + PAD_Y };
    return [{ pageNumber: piece.pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
  });
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const graphics = new Map<number, Graphic[]>(pages.map((page) => [page.pageNumber, [...page.graphics]]));
  const vocabulary = vocabularyOf(pages.flatMap((page) => page.lines));
  const used = new Set<string>();
  const items: DraftItem[] = [];
  let chapter = "0";
  let group: string | null = null;
  let current: Open | null = null;
  let stopped = false;
  const leadSpans = new WeakSet<object>();
  const lastNumber = new Map<string, number>();

  const flush = (): void => {
    if (!current) return;
    const open = current;
    current = null;
    const body = open.lines.map((line) => ({
      ...line,
      spans: line.spans.filter((span) => !leadSpans.has(span)),
    }));
    const rendered = renderEstat(body, (page) => graphics.get(page) ?? [], vocabulary);
    const tabular = looksTabular(open.lines);
    const needsMath = rendered.needsMath || tabular;
    const reasons = tabular ? [...rendered.reasons, "tabela ou gráfico na resposta"] : rendered.reasons;
    const base = `ANSWER:${open.group}:${open.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${open.number}.`;
    items.push({
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: open.number,
      title: null,
      pageNumber: open.pageNumber,
      printedPage: null,
      regions: regionsOf(open, byPage),
      text: `${label} ${rendered.plain}`.trim(),
      latex: needsMath ? null : rendered.latex,
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: needsMath ? 0.6 : 0.92, continuity: open.pieces.length > 1 ? 0.8 : 0.95 },
      evidence: [
        `Exercícios ${open.group}, número ${open.number}`,
        needsMath ? `visão: ${reasons.join("; ")}` : "texto da camada, com a variável, o índice e o expoente refeitos pela linha de base",
      ],
      metadata: {
        answerGroup: open.group,
        exercise: open.group,
        answersTo: "QUESTION",
        visionPrompt: "estat-resposta",
        digitalGuard: 1,
        visionDpi: 300,
        ...(needsMath ? { captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  };

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    if (stopped) break;
    const mid = page.width * COLUMN_SPLIT;
    const body = page.lines.filter((line) => line.y0 >= 46 && !/^https?:/.test(line.text.trim()));
    for (const column of readingColumns(body, mid)) {
      const ordered = column.flatMap(splitLine).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      for (const line of ordered) {
        const text = line.text.trim();
        if (text === "") continue;
        const lead = line.spans[0];
        if (isUniversHead(line)) {
          flush();
          const chap = /^Cap[ií]tulo\s+(\d{1,2})$/.exec(text);
          if (chap) {
            chapter = chap[1]!;
            group = null;
            continue;
          }
          const next = groupOfHeading(text, chapter);
          if (next === undefined) continue;
          if (/^Ap[êe]ndice/i.test(text)) {
            stopped = true;
            break;
          }
          group = next;
          continue;
        }
        if (group === null) continue;
        const second = line.spans[1];
        const starts =
          lead !== undefined && isNumberSpan(lead.text, lead.bold) && (/\.$/.test(lead.text.trim()) || (second !== undefined && second.bold && /^[a-h]\.$/.test(second.text.trim())));
        if (starts && lead !== undefined) {
          flush();
          let value = Number.parseInt(lead.text.trim(), 10);
          // O número com o último algarismo perdido na impressão ("1." no lugar de "13.", depois do "11."): as respostas vêm em ordem crescente.
          const lastOfGroup = lastNumber.get(group);
          if (lastOfGroup !== undefined && value <= lastOfGroup && used.has(`ANSWER:${group}:${value}`)) value = lastOfGroup + 2;
          lastNumber.set(group, value);
          const number = String(value);
          leadSpans.add(lead);
          current = { group, number, lines: [line], pieces: [{ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 }], pageNumber: page.pageNumber };
          continue;
        }
        if (current) {
          current.lines.push(line);
          const last = current.pieces.at(-1)!;
          if (last.pageNumber === page.pageNumber && Math.abs(line.x0 - last.x0) < 140 && line.y0 - last.y1 < 20 && line.y0 >= last.y0) {
            last.x0 = Math.min(last.x0, line.x0);
            last.x1 = Math.max(last.x1, line.x1);
            last.y1 = Math.max(last.y1, line.y1);
          } else current.pieces.push({ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
        }
      }
      if (stopped) break;
    }
  }
  flush();
  return items;
}

export const bookLarsonEstatisticaRespostasV1: CaptureProfile = {
  id: "book-larson-estatistica-respostas-v1",
  version: 1,
  label: "Larson e Farber — Estatística (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respostas dos exercícios selecionados" do fim da Estatística Aplicada de Larson e Farber: cada resposta é lida pela chave "bloco + número" ("2.1", 27) e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas dos exercícios selecionados, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  decodeSpanText: decodeLarsonEstatText,

  /* A nota: o título "Respostas dos exercícios selecionados" e os rótulos "Seção N.M" em Univers bold condensado de 12 pt. */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let rotulos = 0;
    for (const page of sample) {
      if (page.lines.some((line) => /Respostas dos exerc[ií]cios selecionados/i.test(line.text) || /^exerc[ií]cios selecionados$/i.test(line.text.trim()))) cabecalhos++;
      rotulos += page.lines.filter((line) => isUniversHead(line) && /^(?:Se[çc][ãa]o \d|Usos e abusos|Exerc[ií]cios de revis)/.test(line.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(cabecalhos, paginas) * 2 + Math.min(rotulos, paginas * 2)) / (paginas * 2.5)),
      evidence: `${cabecalhos} páginas com o cabeçalho das respostas selecionadas e ${rotulos} rótulos de bloco em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas dos exercícios selecionados da Estatística Aplicada de Larson: cada resposta (ANSWER) leva o bloco ("2.1") e o número do exercício.'),
};
