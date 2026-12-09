import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import { escapeTex } from "./algebra-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-alglin-friedberg-respostas-v1` — o *Answers to Selected Exercises* do fim do Friedberg, Insel e Spence (PDF pp. 586–610),
 * no mesmo PDF do livro (ADR 0017).
 *
 * O bloco de cada seção abre com "SECTION N.M" (CMSSBX de 9,9 pt); a resposta é o número ("12.") na margem e o texto em CMR9 /
 * CMBX9 de 8,9 pt, até o próximo número. A resposta com matriz, conjunto ou expressão vai à visão (a camada embaralha os
 * delimitadores altos); a resposta só de palavras e "T/F" vem da camada.
 *
 * A **chave** é a da questão do livro (`book-alglin-friedberg-v1`): `metadata.answerGroup` é o código da seção ("2.2") e o número
 * do exercício; a letra da parte vira "(a)" dentro do texto. A aprovação não cria nó: grava a resposta na questão já aprovada.
 * As páginas do índice remissivo ficam de fora.
 */

const PAD_X = 2;
const PAD_Y = 1.5;
const SECTION = /^SECTION\s+(\d{1,2}\.\d{1,2})$/;
const ANSWER = /^(\d{1,2})\.\s/;
const TEXT_ONLY = /^[A-Za-z0-9 .,;:'’“”?!\-–/()]*$/;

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

const isHeading = (line: TextLine): boolean => /^CMSSBX/.test(line.spans[0]?.fontName ?? "") && line.size >= 9.5;

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const used = new Set<string>();
  const items: DraftItem[] = [];
  let group: string | null = null;
  let last = 0;
  let current: Open | null = null;
  let stopped = false;

  const flush = (): void => {
    if (!current) return;
    const open = current;
    current = null;
    const first = open.lines[0]!;
    const plain = open.lines
      .map((line, index) => (index === 0 ? line.text.replace(ANSWER, "") : line.text))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const math = open.lines.some((line) => line.spans.some((span) => /CMMI|CMSY|CMEX|CMR[67]\b/.test(span.fontName))) || !TEXT_ONLY.test(plain);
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
      text: `${label} ${plain}`.trim(),
      latex: math ? null : `${label} ${escapeTex(plain)}`.trim(),
      needsMath: math,
      confidence: 0,
      confidenceParts: { pattern: 0.92, layout: math ? 0.6 : 0.92, continuity: open.pieces.length > 1 ? 0.8 : 0.95 },
      evidence: [`Exercícios ${open.group}, número ${open.number} (primeira linha: "${first.text.slice(0, 40)}")`, math ? "visão: matriz, conjunto ou expressão na resposta" : "texto da camada"],
      metadata: {
        answerGroup: open.group,
        exercise: open.group,
        answersTo: "QUESTION",
        visionPrompt: "alglin-teo-resposta",
        visionDpi: 300,
        ...(math ? { captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  };

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    if (stopped) break;
    if (page.lines.some((line) => line.y0 < 50 && line.text.trim() === "Index")) {
      flush();
      break;
    }
    const body = page.lines.filter((line) => line.y0 >= 50).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    for (const line of body) {
      const text = line.text.trim();
      if (text === "") continue;
      if (isHeading(line)) {
        const section = SECTION.exec(text);
        if (section) {
          flush();
          group = section[1]!;
          last = 0;
        }
        continue;
      }
      if (/^CHAPTER\s+\d/.test(text) || /^Answers$/i.test(text) || /^to Selected Exercises$/i.test(text)) {
        flush();
        continue;
      }
      if (group === null) continue;
      const m = ANSWER.exec(text);
      if (m && line.x0 >= 34 && line.x0 <= 48 && Number.parseInt(m[1]!, 10) > last) {
        flush();
        const number = String(Number.parseInt(m[1]!, 10));
        last = Number.parseInt(number, 10);
        current = { group, number, lines: [line], pieces: [{ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 }], pageNumber: page.pageNumber };
        continue;
      }
      if (current) {
        current.lines.push(line);
        const piece = current.pieces.at(-1)!;
        if (piece.pageNumber === page.pageNumber && line.y0 - piece.y1 < 40 && line.y0 >= piece.y0) {
          piece.x0 = Math.min(piece.x0, line.x0);
          piece.x1 = Math.max(piece.x1, line.x1);
          piece.y1 = Math.max(piece.y1, line.y1);
        } else current.pieces.push({ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
      }
    }
  }
  flush();
  return items;
}

export const bookAlglinFriedbergRespostasV1: CaptureProfile = {
  id: "book-alglin-friedberg-respostas-v1",
  version: 1,
  label: "Friedberg, Insel e Spence — Linear Algebra (respostas)",
  documentKind: "BOOK",
  description:
    'O "Answers to Selected Exercises" do fim do Friedberg, Insel e Spence: cada resposta é lida pela chave "seção + número" ("2.2", 3) e gravada, na aprovação, como a Resposta da questão já aprovada. A resposta com matriz ou expressão vai à visão.',
  kinds: ["ANSWER"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let cabecalhos = 0;
    let secoes = 0;
    for (const page of sample) {
      if (page.lines.some((line) => /^Answers to Selected Exercises$/.test(line.text.trim()))) cabecalhos++;
      secoes += page.lines.filter((line) => isHeading(line) && SECTION.test(line.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(cabecalhos, paginas) * 2 + Math.min(secoes, paginas * 2)) / (paginas * 2.5)),
      evidence: `${cabecalhos} páginas com o cabeçalho "Answers to Selected Exercises" e ${secoes} rótulos "SECTION N.M" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas dos exercícios selecionados do Friedberg, Insel e Spence: cada resposta (ANSWER) leva a seção ("2.2") e o número do exercício.'),
};
