import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { blockRect, bodyLinesOf, dehyphenate, flowText, mathSignals } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-ross-solucoes-v1` — "Soluções para os Problemas de Autoteste e Exercícios" (pp. 539–597 do livro) de
 * *Probabilidade: Um Curso Moderno com Aplicações*, no mesmo PDF escaneado do livro.
 *
 * Cada solução abre com o número do problema no capítulo ("1.6 Há (7) = 35 escolhas…", "3.4 Seja T o evento…"), com
 * as partes `(a)`, `(b)` no corpo, e a numeração recomeça em 1 em cada capítulo. São as soluções completas dos
 * problemas de autoteste (bloco A, `book-ross-v1`, grupo `N.3`): a aprovação cruzada (ADR 0013, com o livro
 * resolvendo a si mesmo) grava na **Resolução** da questão `QUESTION:<N>.3:<número>` e na da subquestão pela letra.
 * A chave da resolução é `RESOLUTION:<N>.3:<número>`, e `metadata.resolutionGroup` é `N.3`.
 */

/** O marcador: "1.6 Há…", "3.4 Seja T…" — capítulo, ponto, número, e o texto na mesma linha. */
const MARKER = /^(\d{1,2})\.(\d{1,3})(?![\d.,])\s*(.*)$/;
/** Quanto o número pode pular e ainda ser a sequência (o OCR perdeu um marcador). */
const MAX_JUMP = 3;
/** O bloco de autoteste é o terceiro de cada capítulo (`book-ross-v1`): o grupo é `<capítulo>.3`. */
const GROUP_BLOCK = 3;

interface Marker {
  readonly y: number;
  readonly chapter: number;
  readonly number: number;
  readonly line: TextLine;
}

interface Solution {
  readonly chapter: number;
  readonly number: number;
  readonly pageNumber: number;
  readonly lines: TextLine[];
  readonly byPage: Map<number, TextLine[]>;
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const geometry = new Map(sorted.map((page) => [page.pageNumber, page]));
  const solutions: Solution[] = [];
  let current: Solution | null = null;
  let lastChapter = 0;
  let last = 0;

  for (const page of sorted) {
    const lines = bodyLinesOf(page);
    if (lines.length === 0) continue;
    const markers = new Map<TextLine, Marker>();
    for (const line of lines) {
      const match = MARKER.exec(line.text.trim().normalize("NFC"));
      // Não há como confiar na margem (fórmula solta à esquerda a desloca): a sequência é que diz se "3.9" é o marcador.
      if (match) markers.set(line, { y: line.y0, chapter: Number.parseInt(match[1]!, 10), number: Number.parseInt(match[2]!, 10), line });
    }
    for (const line of lines) {
      const marker = markers.get(line);
      if (marker) {
        // Seguir a sequência é a evidência de que "1.6" é o marcador e não um número dentro da solução.
        const sameChapter = marker.chapter === lastChapter && marker.number > last && marker.number <= last + MAX_JUMP;
        const nextChapter = marker.chapter === lastChapter + 1 && marker.number >= 1 && marker.number <= MAX_JUMP;
        if (sameChapter || nextChapter || (lastChapter === 0 && marker.chapter === 1 && marker.number <= MAX_JUMP)) {
          current = { chapter: marker.chapter, number: marker.number, pageNumber: page.pageNumber, lines: [], byPage: new Map() };
          solutions.push(current);
          lastChapter = marker.chapter;
          last = marker.number;
        }
      }
      if (current === null) continue;
      current.lines.push(line);
      current.byPage.set(page.pageNumber, [...(current.byPage.get(page.pageNumber) ?? []), line]);
    }
  }

  const used = new Set<string>();
  return solutions.map((solution) => {
    const regions: ProposedRegion[] = [...solution.byPage.keys()].sort((a, b) => a - b).flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      return page ? [{ pageNumber, box: toNormalizedBox(blockRect(solution.byPage.get(pageNumber)!), page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }] : [];
    });
    const text = dehyphenate(solution.lines.map((line) => line.text.trim()).join("\n"));
    const reasons = mathSignals(flowText(text));
    const needsMath = reasons.length > 0;
    const group = `${solution.chapter}.${GROUP_BLOCK}`;
    const baseKey = `RESOLUTION:${group}:${solution.number}`;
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
        `autoteste ${solution.chapter}.${solution.number}`,
        needsMath ? `visão: a camada de OCR tem sinal de matemática (${reasons.join(", ")})` : "solução em prosa, lida da camada de OCR",
      ],
      metadata: {
        resolutionGroup: group,
        printed: `${solution.chapter}.${solution.number}`,
        ...(needsMath ? { visionPrompt: "estat-mr-resolucao", visionReasons: [...reasons] } : {}),
      },
      lines: [],
    };
  });
}

export const bookRossSolucoesV1: CaptureProfile = {
  id: "book-ross-solucoes-v1",
  version: 2,
  label: "Ross — Soluções dos Problemas de Autoteste e Exercícios",
  documentKind: "BOOK",
  description:
    'As "Soluções para os Problemas de Autoteste e Exercícios" de Probabilidade: Um Curso Moderno: cada solução "capítulo.número" é lida pela camada de OCR (e pela visão, quando há matemática) e gravada, na aprovação, na Resolução da questão do bloco de autoteste do mesmo livro. Rode sobre as páginas das soluções, na publicação do próprio livro, que resolve a si mesma.',
  kinds: ["RESOLUTION"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    const cabecas = sample.reduce((sum, page) => sum + page.lines.filter((line) => /Solu..es para os Problemas de Autoteste/i.test(line.text)).length, 0);
    return { score: Math.min(0.5, cabecas / paginas), evidence: `${cabecas} cabeças "Soluções para os Problemas de Autoteste" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as soluções do fim de "Probabilidade: Um Curso Moderno": cada solução (RESOLUTION) leva o capítulo e o número do problema de autoteste.'),
};
