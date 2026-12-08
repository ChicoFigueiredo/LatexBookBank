import type { CaptureProfile, DraftItem } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ProposedRegion } from "../proposal";
import { decodeStewartText } from "../stewart-symbols";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";
import { isBold, joinText } from "./algebra-layout";
import type { Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";
import { readStewartPage, renderStewart, stewartBands, tidyLatex } from "./stewart-layout";

/**
 * `book-stewart-calculo-respostas-v1` — as *Respostas para os Exercícios Ímpares* do *Cálculo* de Stewart (Apêndice I,
 * pp. A58–A91 do volume 1 e A58–A89 do volume 2), no mesmo PDF digital (ADR 0017).
 *
 * O apêndice é uma lista corrida em duas colunas, com vários itens por linha ("3. Não 5. Não 7. Sim") e a numeração
 * reiniciando a cada bloco:
 *
 *     CAPÍTULO 1                      abre o capítulo
 *     EXERCÍCIOS 1.1                  o bloco da seção 1.1 (ou "EXERCÍCIOS A", dos apêndices: sem questão no acervo)
 *     1. Sim   3. (a) 3 (b) −0,2 …    o número em Univers bold de 8,5 pt e a resposta, em Times de 9 pt
 *     CAPÍTULO 1 REVISÃO              depois dele, "Teste Verdadeiro-Falso" e "Exercícios" (9,5 pt)
 *     PRINCÍPIOS PARA A SOLUÇÃO DE PROBLEMAS, PROBLEMAS QUENTES
 *
 * A **chave** da resposta é a da questão (`book-stewart-calculo-v1`): `metadata.answerGroup` é o código do bloco —
 * "1.2" (seção), "1.VF", "1.RE", "1.PS", "1.PQ" — e o número do item. A aprovação não cria nó: grava a resposta na
 * questão já aprovada do mesmo livro (`answer-approval-plan.ts`). A resposta que é só gráfico (o número sem texto) não
 * vira item: não há o que transcrever.
 */

const PAD_X = 2;
const PAD_Y = 1.5;

function regionsOf(slices: ReadonlyMap<number, Extent>, pages: ReadonlyMap<number, { width: number; height: number }>): ProposedRegion[] {
  return [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = pages.get(pageNumber);
      const e = slices.get(pageNumber);
      if (!page || !e) return [];
      const rect = { x0: e.x0 - PAD_X, x1: e.x1 + PAD_X, y0: e.y0 - PAD_Y, y1: e.y1 + PAD_Y };
      return [{ pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

const ITEM = /^(\d{1,3})\.$/;
const COLUMN_SPLIT = 299;
const isUniversBold = (s: TextSpan): boolean => isBold(s) && /^UniversLTStd-B/.test(s.fontName);
const hasUnreadable = (text: string): boolean => /[-�]/u.test(text);

interface State {
  readonly chapter: number;
  /** O código do bloco ("1.2", "1.VF"), ou `null` fora de um bloco que o acervo tenha (apêndices, abertura do capítulo). */
  readonly code: string | null;
  readonly review: boolean;
}

/** O que um título do apêndice faz com o estado, ou `null` se o trecho não é título. */
function headOf(s: TextSpan, state: State): State | null {
  if (!isUniversBold(s)) return null;
  const text = s.text.trim();
  let m: RegExpExecArray | null;
  if (s.size >= 10.5) {
    if ((m = /^CAP[ÍI]TULO\s+(\d{1,2})$/.exec(text))) return { chapter: Number.parseInt(m[1]!, 10), code: null, review: false };
    if ((m = /^CAP[ÍI]TULO\s+(\d{1,2})\s+REVIS[ÃA]O$/.exec(text))) return { chapter: Number.parseInt(m[1]!, 10), code: null, review: true };
    if ((m = /^EXERC[ÍI]CIOS\s+(\d{1,2}\.\d{1,2})$/.exec(text))) return { chapter: state.chapter, code: m[1]!, review: false };
    if (/^EXERC[ÍI]CIOS\s+[A-H]$/.test(text)) return { chapter: state.chapter, code: null, review: false };
    if (/^PRINC[ÍI]PIOS PARA A SOLU[ÇC][ÃA]O DE PROBLEMAS$/.test(text)) return { chapter: state.chapter, code: `${state.chapter}.PS`, review: false };
    if (/^PROBLEMAS QUENTES$/.test(text)) return { chapter: state.chapter, code: `${state.chapter}.PQ`, review: false };
    if (/^AP[ÊE]NDICES$/i.test(text)) return { chapter: state.chapter, code: null, review: false };
  }
  if (s.size >= 9 && s.size <= 10.2) {
    if (/^(?:Teste|Quiz)\s+Verdadeiro-Falso$/i.test(text)) return { chapter: state.chapter, code: `${state.chapter}.VF`, review: true };
    if (/^Exerc[ií]cios$/.test(text) && state.review) return { chapter: state.chapter, code: `${state.chapter}.RE`, review: true };
  }
  return null;
}

interface Acc {
  readonly code: string;
  readonly number: number;
  readonly pageNumber: number;
  readonly pages: Map<number, TextSpan[]>;
  readonly slices: Map<number, Extent>;
}

function grow(target: Map<number, Extent>, pageNumber: number, rect: { x0: number; x1: number; y0: number; y1: number }): void {
  const e = target.get(pageNumber);
  target.set(
    pageNumber,
    e ? { x0: Math.min(e.x0, rect.x0), x1: Math.max(e.x1, rect.x1), y0: Math.min(e.y0, rect.y0), y1: Math.max(e.y1, rect.y1) } : { x0: rect.x0, x1: rect.x1, y0: rect.y0, y1: rect.y1 },
  );
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const geometry = new Map(pages.map((page) => [page.pageNumber, { width: page.width, height: page.height }]));
  const accs: Acc[] = [];
  const bars = new Map<number, readonly import("../page").Graphic[]>();
  let state: State = { chapter: 0, code: null, review: false };
  let last: Acc | null = null;

  for (const page of pages) {
    const read = readStewartPage(page);
    bars.set(page.pageNumber, read.bars);
    // "PROBLEMAS QUENTES" em Univers de 11 pt a leitura da página o tira dos trechos e o devolve como marca.
    const pqMarks = read.marks.filter((m): m is Extract<typeof m, { kind: "part" }> => m.kind === "part" && m.part === "PQ");

    for (const column of [0, 1] as const) {
      // O título da primeira página ("I  Respostas para os Exercícios Ímpares", em 14 pt) não é resposta.
      const inColumn = read.spans.filter((s) => s.size < 13 && (column === 0 ? s.x0 < COLUMN_SPLIT : s.x0 >= COLUMN_SPLIT));
      type Event = { y: number; span: TextSpan | null; pq: boolean };
      const events: Event[] = [
        ...inColumn.map((s) => ({ y: s.baseline, span: s, pq: false })),
        ...pqMarks.filter((m) => (column === 0 ? m.rect.x0 < COLUMN_SPLIT : m.rect.x0 >= COLUMN_SPLIT)).map((m) => ({ y: m.rect.y1 - 2, span: null, pq: true })),
      ].sort((a, b) => a.y - b.y);

      const owners: { marker: TextSpan; acc: Acc | null }[] = [];
      const headSpans = new Set<TextSpan>();
      const headYs: number[] = [];
      for (const event of events) {
        if (event.pq) {
          state = { chapter: state.chapter, code: `${state.chapter}.PQ`, review: false };
          headYs.push(event.y);
          continue;
        }
        const s = event.span!;
        const head = headOf(s, state);
        if (head) {
          state = head;
          headSpans.add(s);
          headYs.push(event.y);
          continue;
        }
        if (isUniversBold(s) && s.size >= 8 && s.size <= 9.4 && ITEM.test(s.text.trim())) {
          const number = Number.parseInt(ITEM.exec(s.text.trim())![1]!, 10);
          if (state.code === null) {
            owners.push({ marker: s, acc: null });
            continue;
          }
          const acc: Acc = { code: state.code, number, pageNumber: page.pageNumber, pages: new Map(), slices: new Map() };
          grow(acc.slices, page.pageNumber, s);
          accs.push(acc);
          owners.push({ marker: s, acc });
          last = acc;
        }
      }

      const markerSet = new Set(owners.map((o) => o.marker));
      const firstHead = headYs.length > 0 ? Math.min(...headYs) : Infinity;
      for (const s of inColumn) {
        if (markerSet.has(s) || headSpans.has(s)) continue;
        // O dono: o último número da coluna acima do trecho e à esquerda dele (o da mesma linha, ou o da linha de cima).
        const above = owners.filter((o) => o.marker.baseline - (s.size < 7 ? 5.5 : 2.5) <= s.baseline && o.marker.x0 <= s.x0 + 2);
        const owner = above.sort((a, b) => b.marker.baseline - a.marker.baseline || b.marker.x0 - a.marker.x0)[0];
        if (owner) {
          if (!owner.acc) continue;
          owner.acc.pages.set(page.pageNumber, [...(owner.acc.pages.get(page.pageNumber) ?? []), s]);
          grow(owner.acc.slices, page.pageNumber, s);
          continue;
        }
        // Antes do primeiro número da coluna e sem título no meio: continua a resposta da coluna ou da página anterior.
        if (last && s.baseline < Math.min(firstHead, owners[0]?.marker.baseline ?? Infinity)) {
          last.pages.set(page.pageNumber, [...(last.pages.get(page.pageNumber) ?? []), s]);
          grow(last.slices, page.pageNumber, s);
        }
      }
    }
  }

  const used = new Set<string>();
  const drafts: DraftItem[] = [];
  const previous = new Map<string, number>();
  for (const acc of accs) {
    const views = [];
    for (const pageNumber of [...acc.pages.keys()].sort((a, b) => a - b)) {
      const pageBars = bars.get(pageNumber) ?? [];
      for (const band of stewartBands(acc.pages.get(pageNumber)!, pageBars)) views.push(renderStewart(band, pageBars));
    }
    // Só o número: a resposta é o gráfico, e não há texto a transcrever.
    if (views.every((v) => v.plain.trim() === "")) continue;
    const failed = views.some((v) => v.failed || hasUnreadable(v.plain));
    const plain = joinText(views.map((v) => v.plain));
    const latex = tidyLatex(joinText(views.map((v) => v.latex ?? v.plain)));
    const base = `ANSWER:${acc.code}:${acc.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${acc.number}.`;
    const before = previous.get(acc.code) ?? 0;
    previous.set(acc.code, acc.number);
    const follows = acc.number > before;
    drafts.push({
      key,
      parentKey: null,
      kind: "ANSWER",
      originalLabel: label,
      number: String(acc.number),
      title: null,
      pageNumber: acc.pageNumber,
      printedPage: null,
      regions: regionsOf(acc.slices, geometry),
      text: `${label} ${plain}`.trim(),
      latex: failed ? null : `${label} ${latex}`.trim(),
      needsMath: failed,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: failed ? 0.6 : 0.9, continuity: follows ? 0.95 : 0.6 },
      evidence: [
        `bloco ${acc.code}, item ${acc.number}`,
        follows ? "numeração segue a do item anterior do bloco" : `item ${acc.number} depois do ${before}: confira`,
        failed ? `visão: a geometria da resposta não se explica (${views.map((v) => v.reason).filter((r) => r).join(", ") || "ilegível"}): a visão lê o recorte` : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        answerGroup: acc.code,
        exercise: acc.code,
        answersTo: "QUESTION",
        digitalGuard: 1,
        ...(failed ? { visionPrompt: "stewart-resposta", captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  }
  return drafts;
}

export const bookStewartCalculoRespostasV1: CaptureProfile = {
  id: "book-stewart-calculo-respostas-v1",
  version: 1,
  label: "Stewart — Cálculo (respostas)",
  documentKind: "BOOK",
  description:
    'As "Respostas para os Exercícios Ímpares" do Cálculo de Stewart (Apêndice I, pp. A58–A91): cada resposta é lida pela chave "bloco (1.2, 1.VF…), item k" e gravada, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas das respostas, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  singleColumn: false,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  /*
    A nota: os títulos "EXERCÍCIOS N.M" e "CAPÍTULO N" em Univers bold de 11 pt, com a lista de números em Univers bold de 8,5 pt.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let numeros = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      titulos += spans.filter((s) => isUniversBold(s) && s.size >= 10.5 && /^EXERC[ÍI]CIOS\s+\d{1,2}\.\d{1,2}$/.test(s.text.trim())).length;
      numeros += spans.filter((s) => isUniversBold(s) && s.size >= 8 && s.size <= 9.4 && ITEM.test(s.text.trim())).length;
    }
    return {
      score: Math.min(1, (Math.min(titulos, paginas * 2) * 3 + Math.min(numeros, paginas * 8) / 2) / (paginas * 8)),
      evidence: `${titulos} títulos "EXERCÍCIOS N.M" e ${numeros} números de resposta em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  decodeSpanText: decodeStewartText,
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento são as páginas de respostas do Cálculo de Stewart: cada resposta (ANSWER) leva o bloco ("1.2", "1.VF") e o número do item.'),
};
