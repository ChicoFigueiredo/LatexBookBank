import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { blockRect, bodyLinesOf, dehyphenate, flowText, mathSignals } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-morgado-solucoes-v1` — o capítulo 8, "Soluções dos Exercícios" (pp. 177–317 do livro), de *Análise
 * Combinatória e Probabilidade*, no mesmo PDF escaneado do livro.
 *
 * Cada seção ("Seção 2.1", 14 pt) traz a solução de cada exercício, "1) A primeira letra da palavra…", com as
 * partes `a)`, `b)` recuadas e a numeração recomeçando em cada seção. É o **caminho**, e não só o resultado: a
 * aprovação cruzada (ADR 0013, com o livro resolvendo a si mesmo) grava na **Resolução** da questão
 * `QUESTION:<seção>:<número>` do próprio livro, e na da subquestão pela letra. A chave da resolução é
 * `RESOLUTION:<seção>:<número>`, e `metadata.resolutionGroup` é a seção.
 *
 * A camada de OCR separa às vezes o número da primeira linha ("6)" ao lado de "a) Vamos contar…"): o número é
 * um evento próprio, posto na altura da linha de texto que está ao lado dele.
 */

const HEADING = /^Se[cç][aã]o\s+(\d{1,2}\.\d{1,2})$/;
const MARKER_ALONE = /^(\d{1,3})\)$/;
/** O número do marcador em Arial negrito que o OCR leu mal ("i)", "l)", "2.)"): vale a sequência. */
const MARKER_GARBLED = /^[^\s)]{1,3}\)\s*(.*)$/;
const MARKER_TEXT = /^(\d{1,3})\)\s*(\S.*)$/;
/** Quanto o número de uma solução pode pular e ainda ser a sequência (o OCR perdeu um marcador). */
const MAX_JUMP = 3;

type Event =
  | { readonly type: "heading"; readonly y: number; readonly page: number; readonly code: string; readonly line: TextLine }
  | { readonly type: "marker"; readonly y: number; readonly page: number; readonly number: number; readonly line: TextLine; readonly rest: string }
  | { readonly type: "line"; readonly y: number; readonly page: number; readonly line: TextLine };

function eventsOf(page: PageModel): Event[] {
  const lines = bodyLinesOf(page);
  if (lines.length === 0) return [];
  const left = Math.min(...lines.map((line) => line.x0));
  const events: Event[] = [];
  for (const line of lines) {
    const text = line.text.trim().normalize("NFC");
    const heading = HEADING.exec(text);
    if (heading && line.size >= 12) {
      events.push({ type: "heading", y: line.y0, page: page.pageNumber, code: heading[1]!, line });
      continue;
    }
    // O marcador está na margem; a parte "a)" recuada e o "(1)" dentro do texto não são marcador.
    const atMargin = line.x0 <= left + 16;
    const alone = MARKER_ALONE.exec(text);
    if (alone && atMargin) {
      // O número fica um pouco abaixo da primeira linha, quando o OCR o separa dela: ele sobe para a altura dela.
      const beside = lines.find((other) => other !== line && other.x0 > line.x1 && Math.abs(other.y0 - line.y0) <= 6);
      events.push({ type: "marker", y: Math.min(line.y0, beside?.y0 ?? line.y0) - 0.01, page: page.pageNumber, number: Number.parseInt(alone[1]!, 10), line, rest: "" });
      continue;
    }
    const arial = /Arial/i.test(line.spans[0]?.fontName ?? line.fontName);
    const garbled = arial && atMargin && line.size <= 10.5 ? MARKER_GARBLED.exec(text) : null;
    if (garbled && !alone) {
      const beside = lines.find((other) => other !== line && other.x0 > line.x1 && Math.abs(other.y0 - line.y0) <= 6);
      events.push({ type: "marker", y: Math.min(line.y0, beside?.y0 ?? line.y0) - 0.01, page: page.pageNumber, number: -1, line, rest: garbled[1] ?? "" });
      continue;
    }
    const withText = MARKER_TEXT.exec(text);
    if (withText && atMargin) {
      events.push({ type: "marker", y: line.y0, page: page.pageNumber, number: Number.parseInt(withText[1]!, 10), line, rest: withText[2]! });
      continue;
    }
    events.push({ type: "line", y: line.y0, page: page.pageNumber, line });
  }
  return events.sort((a, b) => a.y - b.y || a.line.x0 - b.line.x0);
}

interface Solution {
  readonly group: string;
  readonly number: number;
  readonly pageNumber: number;
  readonly lines: TextLine[];
  readonly byPage: Map<number, TextLine[]>;
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const geometry = new Map(sorted.map((page) => [page.pageNumber, page]));
  const solutions: Solution[] = [];
  let group: string | null = null;
  let current: Solution | null = null;
  let last = 0;

  for (const page of sorted) {
    for (const event of eventsOf(page)) {
      if (event.type === "heading") {
        group = event.code;
        current = null;
        last = 0;
        continue;
      }
      if (event.type === "marker") {
        // Seguir a sequência é a evidência de que "12)" é o marcador e não o item de uma lista dentro da solução.
        const number = event.number === -1 ? last + 1 : event.number;
        if (group !== null && number > last && number <= last + MAX_JUMP) {
          current = { group, number, pageNumber: page.pageNumber, lines: [], byPage: new Map() };
          solutions.push(current);
          last = number;
          const own = [event.line];
          current.lines.push(...own);
          current.byPage.set(page.pageNumber, [...own]);
          continue;
        }
      }
      if (current === null) continue;
      current.lines.push(event.line);
      current.byPage.set(page.pageNumber, [...(current.byPage.get(page.pageNumber) ?? []), event.line]);
    }
  }

  const used = new Set<string>();
  return solutions.map((solution) => {
    const regions: ProposedRegion[] = [...solution.byPage.keys()].sort((a, b) => a - b).flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      return page ? [{ pageNumber, box: toNormalizedBox(blockRect(solution.byPage.get(pageNumber)!), page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }] : [];
    });
    const raw = solution.lines.map((line) => line.text.trim()).join("\n");
    const text = dehyphenate(raw);
    const reasons = mathSignals(flowText(text));
    const needsMath = reasons.length > 0;
    const baseKey = `RESOLUTION:${solution.group}:${solution.number}`;
    let key = baseKey;
    for (let n = 2; used.has(key); n++) key = `${baseKey}#${n}`;
    used.add(key);
    return {
      key,
      parentKey: null,
      kind: "RESOLUTION" as const,
      originalLabel: `${solution.number}.`,
      number: String(solution.number),
      title: null,
      pageNumber: solution.pageNumber,
      printedPage: null,
      regions,
      text,
      latex: needsMath ? null : escapeLatexText(flowText(text)),
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: 0.85, continuity: 0.9 },
      evidence: [
        `seção ${solution.group}, solução ${solution.number}`,
        needsMath ? `visão: a camada de OCR tem sinal de matemática (${reasons.join(", ")})` : "solução em prosa, lida da camada de OCR",
      ],
      metadata: {
        resolutionGroup: solution.group,
        ...(needsMath ? { visionPrompt: "estat-mr-resolucao", visionReasons: [...reasons] } : {}),
      },
      lines: [],
    };
  });
}

export const bookMorgadoSolucoesV1: CaptureProfile = {
  id: "book-morgado-solucoes-v1",
  version: 2,
  label: "Morgado — Soluções dos Exercícios",
  documentKind: "BOOK",
  description:
    'O capítulo 8 ("Soluções dos Exercícios") de Análise Combinatória e Probabilidade: cada solução "N)" de cada "Seção N.M" é lida pela camada de OCR (e pela visão, quando há matemática) e gravada, na aprovação, na Resolução da questão do mesmo livro. Rode sobre as páginas das soluções, na publicação do próprio livro, que resolve a si mesma.',
  kinds: ["RESOLUTION"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const secoes = sample.reduce((sum, page) => sum + page.lines.filter((line) => HEADING.test(line.text.trim())).length, 0);
    const marcadores = sample.reduce((sum, page) => sum + page.lines.filter((line) => MARKER_TEXT.test(line.text.trim()) || MARKER_ALONE.test(line.text.trim())).length, 0);
    return { score: Math.min(0.5, (secoes + marcadores / 4) / paginas), evidence: `${secoes} títulos "Seção N.M" e ${marcadores} marcadores "N)" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as soluções do fim de "Análise Combinatória e Probabilidade": cada solução (RESOLUTION) leva a seção e o número do exercício.'),
};
