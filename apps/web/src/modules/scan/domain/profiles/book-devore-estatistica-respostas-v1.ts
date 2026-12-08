import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DraftItem } from "../capture-profile";
import { renderEstat, vocabularyOf } from "../estat-render";
import { decodeDevoreText } from "../estat-symbols";
import type { Graphic, PageModel, TextLine, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { stripPrefix } from "./estat-kit-larson-devore";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-devore-estatistica-respostas-v1` — as *Respostas dos Exercícios de Numeração Ímpar* do fim do *Probabilidade e
 * Estatística para Engenharia e Ciências* de Devore (PDF pp. 680–699), no mesmo PDF do livro (ADR 0017).
 *
 * Duas colunas; o "Capítulo N" em Frutiger black abre cada capítulo e o item é o número em Times bold de 10 pt ("17.", "19. a.") e
 * a resposta, em Times de 10 pt, até o próximo número. **A numeração do livro é do capítulo** (continua de uma seção para a
 * seguinte), então a chave é o capítulo e o número: `metadata.answerGroup` é "3" e o número, "17" — e a lista de exercícios do
 * livro (`book-devore-estatistica-v1`) leva o rótulo "Capítulo 3". A letra da parte vira "(a)" dentro do texto. A aprovação não
 * cria nó: grava a resposta na questão já aprovada do mesmo livro (`answer-approval-plan.ts`). A resposta que traz uma tabela
 * (várias linhas curtas alinhadas) vai à visão.
 */

const PAD_X = 2;
const PAD_Y = 1.5;
const NUMBER = /^(\d{1,3})\.(?:\s*([a-h]\.))?$/;

const isHead = (line: TextLine): boolean => /^Frutiger-Black/.test(stripPrefix(line.spans[0]?.fontName ?? "")) && line.size >= 11.5;
const isBoldTimes = (span: TextSpan): boolean => /^Times-Bold$/.test(stripPrefix(span.fontName));

/** O número que a resposta abre: o "17." em negrito (com ou sem a letra "a." na mesma peça). */
function leadNumber(span: TextSpan | undefined): { number: string; rest: string } | null {
  if (!span || !isBoldTimes(span)) return null;
  const text = span.text.trim();
  const m = NUMBER.exec(text);
  if (m) return { number: String(Number.parseInt(m[1]!, 10)), rest: m[2] ?? "" };
  // O cabeçalho de tabela em negrito na mesma peça do número: "17. a. # Não-conformidade" (a letra "a." garante que é o número).
  const rich = /^(\d{1,3})\.\s*([a-h]\.)\s+(\S.*)$/.exec(text);
  return rich ? { number: String(Number.parseInt(rich[1]!, 10)), rest: `${rich[2]} ${rich[3]}` } : null;
}

interface Open {
  readonly chapter: string;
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

/** Linhas curtas e empilhadas (a tabela de frequências): o texto da camada não a entrega em ordem. */
const looksTabular = (lines: readonly TextLine[]): boolean => lines.filter((line) => line.text.trim().length <= 9).length >= 6;

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const graphics = new Map<number, Graphic[]>(pages.map((page) => [page.pageNumber, [...page.graphics]]));
  const vocabulary = vocabularyOf(pages.flatMap((page) => page.lines));
  const used = new Set<string>();
  const items: DraftItem[] = [];
  let chapter: string | null = null;
  let current: Open | null = null;

  const flush = (): void => {
    if (!current) return;
    const open = current;
    current = null;
    const rendered = renderEstat(open.lines, (page) => graphics.get(page) ?? [], vocabulary);
    const tabular = looksTabular(open.lines);
    const needsMath = rendered.needsMath || tabular;
    const reasons = tabular ? [...rendered.reasons, "tabela na resposta"] : rendered.reasons;
    const base = `ANSWER:${open.chapter}:${open.number}`;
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
      evidence: [`Capítulo ${open.chapter}, número ${open.number}`, needsMath ? `visão: ${reasons.join("; ")}` : "texto da camada, com a variável, o índice e o expoente refeitos pela linha de base"],
      metadata: {
        answerGroup: open.chapter,
        exercise: open.chapter,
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
    const mid = page.width / 2;
    const body = page.lines.filter((line) => line.y0 >= 46 && line.size >= 8.4);
    // O "Capítulo N" que abre na coluna da esquerda, no meio da página, com o fim do capítulo anterior ainda na coluna da direita
    // acima dele: a leitura é esquerda de cima, direita de cima, e só então o título e o que vem abaixo. Sem isso o "Capítulo 2" era
    // lido antes das respostas 79, 81 e 83 do capítulo 1, que passavam a ser do 2 (e o 1 ficava sem elas).
    const breaks = body
      .filter((line) => line.x0 < mid && isHead(line) && /^Cap[ií]tulo\s+\d{1,2}$/.test(line.text.trim()) && body.some((other) => other.x0 >= mid && other.y0 < line.y0 - 2))
      .map((line) => line.y0)
      .sort((a, b) => a - b);
    const bandOf = (line: TextLine) => breaks.filter((y) => line.y0 >= y - 2).length;
    const columns: TextLine[][] = [];
    for (let band = 0; band <= breaks.length; band++) {
      columns.push(body.filter((line) => line.x0 < mid && bandOf(line) === band), body.filter((line) => line.x0 >= mid && bandOf(line) === band));
    }
    for (const column of columns) {
      const ordered = [...column].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      for (const line of ordered) {
        const text = line.text.trim();
        if (text === "") continue;
        if (isHead(line)) {
          const chap = /^Cap[ií]tulo\s+(\d{1,2})$/.exec(text);
          if (chap) {
            flush();
            chapter = chap[1]!;
          }
          continue;
        }
        if (chapter === null) continue;
        const lead = leadNumber(line.spans[0]);
        if (lead) {
          flush();
          const spans = lead.rest === "" ? line.spans.slice(1) : [{ ...line.spans[0]!, text: lead.rest }, ...line.spans.slice(1)];
          const first = { ...line, spans };
          current = { chapter, number: lead.number, lines: [first], pieces: [{ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 }], pageNumber: page.pageNumber };
          continue;
        }
        if (current) {
          current.lines.push(line);
          const last = current.pieces.at(-1)!;
          if (last.pageNumber === page.pageNumber && line.y0 - last.y1 < 20 && line.y0 >= last.y0) {
            last.x0 = Math.min(last.x0, line.x0);
            last.x1 = Math.max(last.x1, line.x1);
            last.y1 = Math.max(last.y1, line.y1);
          } else current.pieces.push({ pageNumber: page.pageNumber, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1 });
        }
      }
    }
  }
  flush();
  return items;
}

export const bookDevoreEstatisticaRespostasV1: CaptureProfile = {
  id: "book-devore-estatistica-respostas-v1",
  version: 1,
  label: "Devore — Probabilidade e Estatística (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respostas dos Exercícios de Numeração Ímpar" do fim do Probabilidade e Estatística de Devore: cada resposta é lida pela chave "capítulo + número" (3, 17) e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  decodeSpanText: decodeDevoreText,

  /* A nota: o título "Respostas dos Exercícios de Numeração Ímpar" (Frutiger de 24 pt) e os "Capítulo N" de Frutiger black seguidos de itens "17." em Times bold. */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let abertura = 0;
    let capitulos = 0;
    let itens = 0;
    for (const page of sample) {
      if (page.lines.some((line) => /^Respostas dos Exerc[ií]cios$/i.test(line.text.trim()) && line.size >= 20)) abertura++;
      capitulos += page.lines.filter((line) => isHead(line) && /^Cap[ií]tulo\s+\d/.test(line.text.trim())).length;
      itens += page.lines.filter((line) => leadNumber(line.spans[0]) !== null).length;
    }
    return {
      score: Math.min(1, (abertura * 3 + capitulos + Math.min(itens, paginas * 10) / 5) / (paginas * 2)),
      evidence: `${abertura} páginas de abertura das respostas, ${capitulos} títulos de capítulo e ${itens} itens numerados em Times bold em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas dos exercícios ímpares do Probabilidade e Estatística de Devore: cada resposta (ANSWER) leva o capítulo e o número do exercício.'),
};
