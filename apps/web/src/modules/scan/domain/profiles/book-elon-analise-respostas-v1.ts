import type { CaptureProfile, DraftItem } from "../capture-profile";
import { decodeElonText } from "../elon-symbols";
import type { PageModel, TextSpan } from "../page";
import { joinText, plainOf, type Band } from "./algebra-layout";
import { grow, hasUnreadable, isChapterFont, leftmost, live, openingOf, regionsOf, SECTION_HEADING } from "./book-elon-analise-v1";
import { fixHyphens, readElonPage } from "./elon-layout";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";
import { renderStewart, stewartBands, tidyLatex } from "./stewart-layout";

/**
 * `book-elon-analise-respostas-v1` — o capítulo "Sugestões e Respostas" do fim da *Análise Real* de Elon Lages Lima.
 *
 * O capítulo tem uma seção por capítulo do livro ("1 Conjuntos Finitos e Infinitos", …) e, em cada uma, as sugestões e
 * respostas dos exercícios daquele capítulo, em corpo de 9 pt, com o rótulo "p.q." (o q-ésimo exercício da Seção p) na
 * margem e o texto recuado:
 *
 *     1 Conjuntos Finitos e Infinitos           a seção: o capítulo C
 *     2.1. Podemos supor Y ⊂ X = I_n …           o exercício 1 da Seção 2 do capítulo 1
 *
 * A **chave** é a da questão (`book-elon-analise-v1`): `metadata.answerGroup` é "C.p" (o bloco "Seção p" do capítulo C) e o
 * número é q. A aprovação não cria nó: grava a resposta na questão já aprovada (`answer-approval-plan.ts`).
 */

const PAD = 2;
const LABEL = /^(\d{1,2})\.(\d{1,3})\.?(?=\s|$)/;

interface Acc {
  readonly group: string;
  readonly number: number;
  readonly pageNumber: number;
  readonly bands: Band[];
  readonly pages: number[];
  readonly slices: Map<number, Extent>;
}

/** As páginas que a varredura recebe são só as das respostas; o fim do capítulo é a abertura seguinte ("Sugestões de Leitura"). */
function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const geometry = new Map(pages.map((page) => [page.pageNumber, { width: page.width, height: page.height }]));
  const accs: Acc[] = [];
  let chapter = 0;
  let last: Acc | null = null;
  let stopped = false;

  for (const page of pages) {
    if (stopped) break;
    const read = readElonPage(page);
    // A abertura de um capítulo ("Sugestões de Leitura") fecha a lista.
    const opening = openingOf(read);
    if (opening && !/^(Sugest[õo]es e Respostas|Solu[çc][õo]es dos exerc)/i.test(opening.title)) {
      stopped = true;
      break;
    }
    const taken = new Set<TextSpan>(opening?.spans ?? []);
    const bands = stewartBands(read.spans.filter((s) => !taken.has(s)), page.pieces ?? []);
    for (const band of bands) {
      const first = leftmost(band);
      if (!first) continue;
      const plain = plainOf(band.spans).trim();
      if (/^(Sugest[õo]es de Leitura|Refer[êe]ncias Bibliogr|Índice Remissivo)/i.test(plain)) {
        stopped = true;
        break;
      }
      if (isChapterFont(first) && first.size >= 11.5 && first.size <= 12.6) {
        const m = SECTION_HEADING.exec(plain);
        if (m) {
          chapter = Number.parseInt(m[1]!, 10);
          last = null;
          continue;
        }
      }
      // O título de seção em corpo de 9 pt e negrito: "1.Integrais curvilíneas" (o ponto e logo a letra, sem número depois).
      const small = /^CMBX|^CMSSBX/.test(first.fontName) ? /^(\d{1,2})\.\s*[^\d\s]/.exec(plain) : null;
      if (small && band.x1 - band.x0 < 300) {
        chapter = Number.parseInt(small[1]!, 10);
        last = null;
        continue;
      }
      const label = LABEL.exec(first.text.trim());
      if (label && chapter > 0 && first.x0 < 90) {
        const acc: Acc = { group: `${chapter}.${label[1]}`, number: Number.parseInt(label[2]!, 10), pageNumber: page.pageNumber, bands: [], pages: [], slices: new Map() };
        accs.push(acc);
        last = acc;
        acc.bands.push(band);
        acc.pages.push(page.pageNumber);
        grow(acc.slices, page.pageNumber, band);
        continue;
      }
      if (last) {
        last.bands.push(band);
        last.pages.push(page.pageNumber);
        grow(last.slices, page.pageNumber, band);
      }
    }
  }

  const used = new Set<string>();
  const drafts: DraftItem[] = [];
  const previous = new Map<string, number>();
  for (const acc of accs) {
    const bands = acc.bands.map((band, index) => {
      if (index > 0) return band;
      let removed = false;
      const spans = [...band.spans].sort((a, b) => a.x0 - b.x0).map((s) => {
        if (removed || s.text.trim() === "") return s;
        removed = true;
        return { ...s, text: s.text.replace(/^(\s*)\d{1,2}\.\d{1,3}\.?\s*/, "$1") };
      });
      return { ...band, spans };
    });
    const bars = (pageNumber: number) => pages.find((p) => p.pageNumber === pageNumber)?.pieces ?? [];
    const views = bands.map((band, index) => renderStewart(band, bars(acc.pages[index]!)));
    if (views.every((v) => v.plain.trim() === "")) continue;
    const failed = views.some((v) => v.failed || hasUnreadable(v.plain));
    const plain = fixHyphens(joinText(views.map((v) => v.plain)));
    const latex = fixHyphens(tidyLatex(joinText(views.map((v) => v.latex ?? v.plain))));
    const base = `ANSWER:${acc.group}:${acc.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    const label = `${acc.group.split(".")[1]}.${acc.number}.`;
    const before = previous.get(acc.group) ?? 0;
    previous.set(acc.group, acc.number);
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
        `bloco ${acc.group}, item ${acc.number}`,
        follows ? "numeração segue a do item anterior do bloco" : `item ${acc.number} depois do ${before}: confira`,
        failed ? `visão: a geometria da resposta não se explica (${views.map((v) => v.reason).filter((r) => r).join(", ") || "ilegível"}): a visão lê o recorte` : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: {
        answerGroup: acc.group,
        exercise: acc.group,
        answersTo: "QUESTION",
        digitalGuard: 1,
        ...(failed ? { visionPrompt: "elon-resposta", captureNeedsVision: 1 } : {}),
      },
      lines: [],
    });
  }
  void PAD;
  void live;
  return drafts;
}

export const bookElonAnaliseRespostasV1: CaptureProfile = {
  id: "book-elon-analise-respostas-v1",
  version: 1,
  label: "Elon Lages Lima — Análise Real (sugestões e respostas)",
  documentKind: "BOOK",
  description:
    'O capítulo "Sugestões e Respostas" do fim da Análise Real de Elon Lages Lima: cada item "p.q." é lido pela chave "capítulo.seção, número" e gravado, na aprovação, como a Resposta da questão já aprovada do mesmo livro. Rode sobre as páginas do capítulo, na publicação do próprio livro.',
  kinds: ["ANSWER"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let rotulos = 0;
    let secoes = 0;
    for (const page of sample) {
      const spans = page.lines.flatMap((line) => line.spans);
      rotulos += spans.filter((s) => s.size >= 8.5 && s.size <= 9.5 && LABEL.test(s.text.trim())).length;
      secoes += spans.filter((s) => isChapterFont(s) && s.size >= 11.5 && s.size <= 12.6).length;
    }
    return {
      score: Math.min(1, (Math.min(rotulos, paginas * 8) / 2 + secoes) / (paginas * 5)),
      evidence: `${rotulos} rótulos "p.q." em corpo de 9 pt e ${secoes} títulos de seção em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "ANSWER",
  decodeSpanText: decodeElonText,
  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é o capítulo "Sugestões e Respostas" da Análise Real do Elon: cada resposta (ANSWER) leva o bloco ("1.2") e o número do item.'),
};
