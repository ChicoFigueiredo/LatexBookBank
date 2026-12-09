import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { composePage } from "./book-edo-reginaldo-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-edo-reginaldo-respostas-v1` — as seções "N.M Respostas dos Exercícios" do fim de cada um dos quatro capítulos do
 * *Introdução às Equações Diferenciais Ordinárias* de Reginaldo J. Santos, na publicação do próprio livro (ADR 0017).
 *
 * **Todos os exercícios estão resolvidos** (não só os ímpares): cada resolução abre com o rótulo do exercício em negrito
 * ("2.3.", o 3º da seção 1.2) e segue passo a passo, com várias equações em destaque e as partes (a), (b) recuadas, até o rótulo
 * seguinte. Uma resolução passa de uma página para outra, e por isso o item tem **uma região por página**.
 *
 * Cada seção de respostas começa no título "N.M Respostas dos Exercícios" (Helvetica-Bold de 15,7 pt) e vai até a abertura do capítulo
 * seguinte (ou até a "Bibliografia"); o resto do livro é ignorado. A **chave** é a do livro: `metadata.answerGroup` é a lista
 * ("1.2": o capítulo do título mais o primeiro número do rótulo) e o número é o segundo número do rótulo; a aprovação grava a
 * resolução na Resposta da questão `QUESTION:1.2:3`.
 */

const ANSWERS_TITLE = /^(\d{1,2})\.\d{1,2}\s+Respostas dos Exerc[ií]cios$/;
const CHAPTER_OPENER = /^Cap[ií]tulo\s+\d{1,2}$/;
const LABEL = /^(\d{1,2})\.(\d{1,3})\.(?:\s|$)/;
const HELV_BOLD = /Helvetica-Bold/i;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();
const isBold = (line: TextLine): boolean => HELV_BOLD.test(line.spans.find((span) => span.text.trim() !== "")?.fontName ?? "");
const isBig = (line: TextLine): boolean => isBold(line) && line.size >= 15;

const PAD_X = 4;
const PAD_Y = 3;
const TOP = 36;
const BOTTOM = 32;

interface Open {
  readonly group: string;
  readonly number: string;
  readonly label: string;
  readonly pageNumber: number;
  readonly lines: TextLine[];
  /** Os trechos por página: onde a resolução está em cada uma. */
  readonly pieces: { pageNumber: number; y0: number; y1: number }[];
}

function buildItems(rawPages: readonly PageModel[]): DraftItem[] {
  const pages = rawPages.map(composePage).sort((a, b) => a.pageNumber - b.pageNumber);
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const used = new Set<string>();
  const items: DraftItem[] = [];
  let chapter: string | null = null;
  let current: Open | null = null;
  let lastSection = 0;
  let lastNumber = 0;

  const regionsOf = (open: Open): ProposedRegion[] =>
    open.pieces.flatMap((piece, index) => {
      const page = byPage.get(piece.pageNumber);
      if (!page) return [];
      const rect = { x0: PAD_X, x1: page.width - PAD_X, y0: Math.max(0, piece.y0 - PAD_Y), y1: Math.min(page.height, piece.y1 + PAD_Y) };
      return [{ pageNumber: piece.pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });

  const flush = (): void => {
    if (!current) return;
    const open = current;
    current = null;
    const base = `ANSWER:${open.group}:${open.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    items.push({
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: open.label,
      number: open.number,
      title: null,
      pageNumber: open.pageNumber,
      printedPage: null,
      regions: regionsOf(open),
      text: open.lines.map((line) => textOf(line)).join("\n"),
      latex: null,
      needsMath: true,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: 0.7, continuity: open.pieces.length > 1 ? 0.8 : 0.95 },
      evidence: [`resolução do exercício ${open.label} (lista ${open.group}, número ${open.number}), ${open.pieces.length} trecho(s)`],
      metadata: { answerGroup: open.group, exercise: open.group, answersTo: "QUESTION", visionPrompt: `nagreg-resolucao:${open.group}`, visionDpi: 200, captureNeedsVision: 1 },
      lines: [],
    });
  };

  for (const page of pages) {
    const lines = page.lines.filter((line) => line.y0 >= TOP && line.y1 <= page.height - BOTTOM && textOf(line) !== "").sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const title = lines.find((line) => isBig(line) && ANSWERS_TITLE.test(textOf(line)));
    const opener = page.lines.some((line) => isBig(line) && CHAPTER_OPENER.test(textOf(line)));
    const bibliography = page.lines.some((line) => isBold(line) && line.size >= 20 && /^Bibliografia$/.test(textOf(line)));
    if (title) {
      flush();
      chapter = ANSWERS_TITLE.exec(textOf(title))![1]!;
      lastSection = 0;
      lastNumber = 0;
    } else if (opener || bibliography) {
      flush();
      chapter = null;
      continue;
    }
    if (chapter === null) continue;
    const startY = title ? title.y1 : -1;
    for (const line of lines) {
      if (line.y0 <= startY) continue;
      const label = isBold(line) && !isBig(line) && line.x0 >= 58 && line.x0 <= 70 ? LABEL.exec(textOf(line)) : null;
      if (label) {
        const section = Number.parseInt(label[1]!, 10);
        const number = Number.parseInt(label[2]!, 10);
        const inSequence = section === lastSection ? number > lastNumber && number <= lastNumber + 3 : section > lastSection && number === 1;
        if (inSequence) {
          flush();
          lastSection = section;
          lastNumber = number;
          current = { group: `${chapter}.${section}`, number: String(number), label: `${section}.${number}.`, pageNumber: page.pageNumber, lines: [line], pieces: [{ pageNumber: page.pageNumber, y0: line.y0, y1: line.y1 }] };
          continue;
        }
      }
      if (!current) continue;
      current.lines.push(line);
      let piece = current.pieces.at(-1)!;
      if (piece.pageNumber !== page.pageNumber) {
        piece = { pageNumber: page.pageNumber, y0: line.y0, y1: line.y1 };
        current.pieces.push(piece);
      }
      piece.y0 = Math.min(piece.y0, line.y0);
      piece.y1 = Math.max(piece.y1, line.y1);
    }
  }
  flush();
  return items;
}

export const bookEdoReginaldoRespostasV1: CaptureProfile = {
  id: "book-edo-reginaldo-respostas-v1",
  version: 1,
  label: "Reginaldo J. Santos — Respostas dos Exercícios (resolvidos)",
  documentKind: "BOOK",
  description:
    'As seções "N.M Respostas dos Exercícios" do fim dos quatro capítulos do Introdução às Equações Diferenciais Ordinárias: cada exercício está resolvido passo a passo; a resolução é lida pela chave "lista + número" ("1.2", 3) e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    for (const page of sample.map(composePage)) titulos += page.lines.filter((line) => isBig(line) && ANSWERS_TITLE.test(textOf(line))).length;
    return { score: Math.min(1, (titulos * 6) / paginas), evidence: `${titulos} títulos "N.M Respostas dos Exercícios" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as seções de resolução dos exercícios do Introdução às Equações Diferenciais Ordinárias de Reginaldo J. Santos: cada resolução (ANSWER) leva a lista ("1.2") e o número do exercício.'),
};
