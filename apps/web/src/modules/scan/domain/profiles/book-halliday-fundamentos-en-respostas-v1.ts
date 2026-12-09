import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { colOf, isFurniture, leadFont, stripSubset } from "./halliday-en-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-halliday-fundamentos-en-respostas-v1` — o *Answers to Checkpoints and Odd-Numbered Questions and Problems* do fim do *Fundamentals of
 * Physics* (PDF pp. 1412–1424), no mesmo PDF do livro (ADR 0017).
 *
 * Duas colunas de texto corrido. A estrutura se lê pelas fontes, sem ambiguidade:
 *
 *     Chapter N              Helvetica Bd 9 pt: abre o capítulo
 *     CP / Q / P             Helvetica Bd 9 pt: abre a lista de Checkpoints, de Questions ou de Problems do capítulo
 *     13.                    TimesTen Bold: o número do item; a resposta vai até o próximo número (ou rótulo), atravessando linha, coluna e página
 *
 * Vários itens dividem a mesma linha ("3. (a) 109 μm; (b) 10−4 5. (a) 160 rods; (b) 40"), e a unidade e o expoente estão em trechos de
 * corpo menor: o item leva o retângulo das linhas que ocupa e a visão lê só a resposta do número pedido. A leitura é conferida contra a
 * camada (`digitalGuard`).
 *
 * A **chave** é a da lista do livro (`book-halliday-fundamentos-en-v1`): `metadata.answerGroup` é `N.CP`, `N.Q` ou `N.P`, e o número é o
 * impresso. A aprovação não cria nó: grava a Resposta na questão já aprovada.
 */

const PAD_X = 2;
const PAD_Y = 1.5;
const LIST = /^(CP|Q|P)$/;
const CHAPTER = /^Chapter (\d{1,2})$/;
const NUMBER = /^(\d{1,3})\.$/;
const SYMBOL = /[∫∑√∞≤≥≠≈±×÷∂∈∼∆Δ°′″·⋅→αβγδεζηθικλμνξπρστυφχψωΓΘΛΞΠΣΦΨΩ𝜃𝜙𝛼𝛽𝛾𝛿𝜇𝜆𝜌𝜎𝜏𝜔−�]/u;

interface Piece {
  readonly pageNumber: number;
  readonly col: 0 | 1;
  readonly span: TextSpan;
  readonly line: TextLine;
}

interface Open {
  readonly chapter: string;
  readonly list: "CP" | "Q" | "P";
  readonly number: string;
  readonly pieces: Piece[];
}

const joinSpans = (pieces: readonly Piece[]): string => {
  let out = "";
  let previous: Piece | null = null;
  for (const piece of pieces) {
    const text = piece.span.text;
    const gap = previous !== null && previous.line === piece.line ? piece.span.x0 - previous.span.x1 : previous === null ? 0 : 3;
    out += (gap > 1.2 && out !== "" && !/\s$/.test(out) && !/^\s/.test(text) ? " " : "") + text;
    previous = piece;
  }
  return out.replace(/\s+/g, " ").trim();
};

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const items: DraftItem[] = [];
  const used = new Set<string>();
  let chapter: string | null = null;
  let list: "CP" | "Q" | "P" | null = null;
  const last: Record<string, number> = {};
  let open: Open | null = null;

  const regionsOf = (entry: Open): ProposedRegion[] => {
    const groups = new Map<string, { pageNumber: number; col: number; x0: number; y0: number; x1: number; y1: number }>();
    for (const piece of entry.pieces) {
      const key = `${piece.pageNumber}|${piece.col}`;
      const g = groups.get(key);
      const x0 = piece.span.x0;
      const x1 = piece.span.x1;
      groups.set(key, g ? { ...g, x0: Math.min(g.x0, x0), x1: Math.max(g.x1, x1), y0: Math.min(g.y0, piece.line.y0), y1: Math.max(g.y1, piece.line.y1) } : { pageNumber: piece.pageNumber, col: piece.col, x0, x1, y0: piece.line.y0, y1: piece.line.y1 });
    }
    return [...groups.values()]
      .sort((a, b) => a.pageNumber - b.pageNumber || a.col - b.col)
      .flatMap((g, index) => {
        const page = byNumber.get(g.pageNumber);
        if (!page) return [];
        const rect = { x0: g.x0 - PAD_X, x1: g.x1 + PAD_X, y0: g.y0 - PAD_Y, y1: g.y1 + PAD_Y };
        return [{ pageNumber: g.pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
      });
  };

  const flush = (): void => {
    if (open === null) return;
    const entry = open;
    open = null;
    const body = entry.pieces.filter((piece) => !(piece.span.bold && NUMBER.test(piece.span.text.trim())));
    const plain = joinSpans(body);
    const top = Math.max(0, ...body.map((piece) => piece.span.size));
    const scripted = body.some((piece) => piece.span.size < top * 0.8 && piece.span.text.trim() !== "");
    const stix = body.some((piece) => /STIX|Symbol|Mathematical/i.test(piece.span.fontName));
    const needsMath = plain === "" ? false : /\d|[=<>^]/.test(plain) || SYMBOL.test(plain) || scripted || stix;
    // O número sem texto (a resposta é uma figura ou foi cortada): não há o que transcrever.
    if (plain === "") return;
    const group = `${entry.chapter}.${entry.list}`;
    const base = `ANSWER:${group}:${entry.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${entry.number}.`;
    const first = entry.pieces[0]!;
    items.push({
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: entry.number,
      title: null,
      pageNumber: first.pageNumber,
      printedPage: null,
      regions: regionsOf(entry),
      text: `${label} ${plain}`,
      latex: needsMath ? null : `${label} ${escapeLatexText(plain)}`,
      needsMath,
      confidence: 0,
      confidenceParts: { pattern: 0.93, layout: needsMath ? 0.6 : 0.92, continuity: entry.pieces.length > 4 ? 0.8 : 0.95 },
      evidence: [`${entry.list === "CP" ? "Checkpoint" : entry.list === "Q" ? "Questão" : "Problema"} ${entry.number} do capítulo ${entry.chapter}`, needsMath ? "visão: número, unidade ou símbolo na resposta" : "texto da camada"],
      metadata: {
        answerGroup: group,
        exercise: group,
        answersTo: "QUESTION",
        digitalGuard: 1,
        visionPrompt: "halliday-en-resposta",
        visionDpi: 300,
        ...(needsMath ? { captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  };

  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const lines = page.lines.filter((line) => !isFurniture(line) && line.y0 >= 48 && line.y0 <= 735).sort((a, b) => colOf(a) - colOf(b) || a.y0 - b.y0 || a.x0 - b.x0);
    for (const line of lines) {
      const col = colOf(line);
      const heading = leadFont(line);
      if (/^HelveticaNeueLTStd-(BdEx|Cn)$/.test(heading) || /^To Checkpoints/.test(line.text.trim())) continue;
      const spans = [...line.spans].filter((span) => span.text.trim() !== "").sort((a, b) => a.x0 - b.x0);
      for (const span of spans) {
        const text = span.text.trim();
        const font = stripSubset(span.fontName);
        if (/^HelveticaNeueLTStd-Bd$/.test(font)) {
          const c = CHAPTER.exec(text);
          if (c) {
            flush();
            chapter = c[1]!;
            list = null;
            continue;
          }
          if (LIST.test(text) && chapter !== null) {
            flush();
            list = text as "CP" | "Q" | "P";
            continue;
          }
        }
        if (/^TimesTenLTStd-Bold$/.test(font) && chapter !== null && list !== null) {
          const m = NUMBER.exec(text);
          if (m) {
            const n = Number.parseInt(m[1]!, 10);
            const slot = `${chapter}.${list}`;
            const previous = last[slot] ?? 0;
            if (n > previous && n <= previous + 8) {
              flush();
              last[slot] = n;
              open = { chapter, list, number: String(n), pieces: [{ pageNumber: page.pageNumber, col, span, line }] };
              continue;
            }
          }
        }
        if (open !== null) open.pieces.push({ pageNumber: page.pageNumber, col, span, line });
      }
    }
  }
  flush();
  return items;
}

export const bookHallidayFundamentosEnRespostasV1: CaptureProfile = {
  id: "book-halliday-fundamentos-en-respostas-v1",
  version: 1,
  label: "Halliday, Resnick e Walker — Fundamentals of Physics (respostas)",
  documentKind: "BOOK",
  description:
    'O "Answers to Checkpoints and Odd-Numbered Questions and Problems" do fim do Fundamentals of Physics: cada resposta é lida pela chave "capítulo.lista + número" (2.P, 13) e gravada, na aprovação, como a Resposta da questão já aprovada. A resposta com número e unidade vai à visão.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let capitulos = 0;
    let listas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim();
        if (CHAPTER.test(text) && /HelveticaNeueLTStd-Bd$/.test(leadFont(line))) capitulos++;
        else if (LIST.test(text) && /HelveticaNeueLTStd-Bd$/.test(leadFont(line))) listas++;
      }
    }
    return {
      score: Math.min(1, (capitulos * 2 + listas) / (paginas * 4)),
      evidence: `${capitulos} rótulos "Chapter N" e ${listas} rótulos CP/Q/P em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento são as páginas de respostas dos checkpoints e das questões e problemas ímpares do Fundamentals of Physics: cada resposta (ANSWER) leva o capítulo, a lista (CP, Q ou P) e o número."),
};
