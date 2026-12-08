import type { CaptureProfile, DraftItem } from "../capture-profile";
import { decodeElonText } from "../elon-symbols";
import type { PageModel, TextSpan } from "../page";
import { joinText, plainOf, type Band, type Rendered } from "./algebra-layout";
import { grow, hasUnreadable, leftmost, regionsOf } from "./book-elon-analise-v1";
import { fixHyphens, readElonPage } from "./elon-layout";
import { type Extent } from "./ocr-kit";
import { semanticPrompt } from "./semantic-prompt";
import { renderStewart, stewartBands, tidyLatex } from "./stewart-layout";

/**
 * `book-elon-solucoes-uff-v1` — as *Soluções dos exercícios de Análise* de Rodrigo Carlos Silva de Lima (UFF, 2011) para a
 * *Análise Real, vol. 1* de Elon Lages Lima: o livro de resoluções (ADR 0013) do volume 1.
 *
 * O texto é um LaTeX (corpo de 12 pt, A4): cada capítulo do Elon é uma seção "1.k Capítulo C-Título" (17,2 pt), cada seção
 * do capítulo é uma subseção "1.k.s Título" (14,3 pt) e cada solução abre com "Questão N" (ou "Questão N a)") em negrito,
 * seguida de "Propriedade …" (o enunciado, às vezes reescrito) e "Demonstração." Esse é o mesmo endereço do exercício do
 * livro: capítulo C, bloco "Seção s", número N.
 *
 * **A chave de casamento** é a da aprovação das resoluções (`resolution-approval-plan.ts`):
 *
 *     metadata.resolutionGroup  "1.1"   o capítulo.seção dos exercícios (o capítulo C e o último número da subseção)
 *     number                    "3"     o número do exercício dentro do grupo
 *
 * "Questão 1 a)", "Questão 1 b)" são uma resolução só (o número 1), com a linha "Questão 1 b)" mantida no texto. "Questões 2 e 3"
 * fica no número 2.
 *
 * A camada traz as fontes Computer Modern (a conta é refeita pela geometria, como nos outros livros do Elon), e alguns
 * trechos em Type3 (as notações do começo) sem a posição dos índices: toda resolução com um trecho Type3 vai à visão.
 */

const HEADER_BASELINE = 72;
const FOOTER_BASELINE = 745;
const BODY_LEFT = 85;

const isBold = (s: TextSpan): boolean => /^CMBX/.test(s.fontName);
const CHAPTER_HEAD = /^\d{1,2}\.\d{1,2}\s+Cap[ií]tulo\s+(\d{1,2})\s*-\s*(.*)$/;
const SECTION_HEAD = /^\d{1,2}\.\d{1,2}\.(\d{1,2})\s+(.*)$/;
const QUESTION_HEAD = /^Quest(?:ão|ões)\s+(\d{1,3})(?:\s*-?\s*([a-z])\))?/;
const END_HEAD = /^\d{1,2}\.\d{1,2}\s+(Agradecimentos|Refer[êe]ncias|Bibliografia)/;

interface Acc {
  readonly group: string;
  readonly number: number;
  readonly pageNumber: number;
  readonly bands: Band[];
  readonly pages: number[];
  readonly slices: Map<number, Extent>;
}

function buildItems(pages: readonly PageModel[]): DraftItem[] {
  const geometry = new Map(pages.map((page) => [page.pageNumber, { width: page.width, height: page.height }]));
  const barsOf = (pageNumber: number) => pages.find((p) => p.pageNumber === pageNumber)?.pieces ?? [];
  const accs: Acc[] = [];
  let chapter = 0;
  let section = 0;
  let last: Acc | null = null;
  let stopped = false;

  for (const page of pages) {
    if (stopped) break;
    const read = readElonPage(page, HEADER_BASELINE);
    const body = read.spans.filter((s) => s.baseline < FOOTER_BASELINE);
    for (const band of stewartBands(body, page.pieces ?? [])) {
      const first = leftmost(band);
      if (!first) continue;
      const plain = plainOf(band.spans).trim();
      if (isBold(first) && first.size >= 16) {
        if (END_HEAD.test(plain)) {
          stopped = true;
          break;
        }
        const m = CHAPTER_HEAD.exec(plain);
        chapter = m ? Number.parseInt(m[1]!, 10) : 0;
        section = 0;
        last = null;
        continue;
      }
      if (isBold(first) && first.size >= 13.5 && first.size < 16) {
        const m = SECTION_HEAD.exec(plain);
        if (m) section = Number.parseInt(m[1]!, 10);
        last = null;
        continue;
      }
      const head = isBold(first) && first.size >= 11 ? QUESTION_HEAD.exec(plain) : null;
      if (head && chapter > 0 && section > 0) {
        const number = Number.parseInt(head[1]!, 10);
        const group = `${chapter}.${section}`;
        // "Questão 1 b)" depois de "Questão 1 a)": a mesma resolução, com a linha do rótulo no texto.
        if (last && last.group === group && last.number === number) {
          last.bands.push(band);
          last.pages.push(page.pageNumber);
          grow(last.slices, page.pageNumber, band);
          continue;
        }
        const acc: Acc = { group, number, pageNumber: page.pageNumber, bands: [], pages: [], slices: new Map() };
        accs.push(acc);
        last = acc;
        // O título "Questão N" fica fora do texto, mas dentro do recorte da visão.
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
  for (const acc of accs) {
    if (acc.bands.length === 0) continue;
    const views: Rendered[] = acc.bands.map((band, index) => renderStewart(band, barsOf(acc.pages[index]!)));
    const type3 = acc.bands.some((band) => band.spans.some((s) => /^Type3/.test(s.fontName)));
    const failed = type3 || views.some((v) => v.failed || hasUnreadable(v.plain));
    const plainLines: string[] = [];
    const latexLines: string[] = [];
    let plainRun: string[] = [];
    let latexRun: string[] = [];
    const close = () => {
      if (plainRun.length > 0) {
        plainLines.push(joinText(plainRun));
        latexLines.push(joinText(latexRun));
      }
      plainRun = [];
      latexRun = [];
    };
    for (const view of views) {
      if (view.onlyMath && view.bare !== undefined) {
        close();
        plainLines.push(view.plain);
        latexLines.push(`\\[ ${view.bare} \\]`);
      } else {
        plainRun.push(view.plain);
        latexRun.push(view.latex ?? view.plain);
      }
    }
    close();
    const plain = fixHyphens(plainLines.join("\n"));
    const latex = fixHyphens(tidyLatex(latexLines.join("\n")));
    const base = `RESOLUTION:${acc.group}:${acc.number}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    drafts.push({
      key,
      parentKey: null,
      kind: "RESOLUTION",
      originalLabel: `${acc.number}.`,
      number: String(acc.number),
      title: null,
      pageNumber: acc.pageNumber,
      printedPage: null,
      regions: regionsOf(acc.slices, geometry),
      text: plain,
      latex: failed ? null : latex,
      needsMath: failed,
      confidence: 0,
      confidenceParts: { pattern: 0.9, layout: failed ? 0.6 : 0.9, continuity: 0.9 },
      evidence: [
        `seção ${acc.group}, exercício ${acc.number}`,
        failed
          ? type3
            ? "a resolução tem trecho em fonte Type3 (sem a posição dos índices): a visão lê o recorte"
            : `visão: a geometria da resolução não se explica (${views.map((v) => v.reason).filter((r) => r).join(", ") || "ilegível"})`
          : "texto da camada e conta refeita pela geometria dos glifos",
      ],
      metadata: { resolutionGroup: acc.group, chapter: Number.parseInt(acc.group.split(".")[0]!, 10), digitalGuard: 1, ...(failed ? { visionPrompt: "elon-teoria" } : {}) },
      lines: [],
    });
  }
  void BODY_LEFT;
  return drafts;
}

export const bookElonSolucoesUffV1: CaptureProfile = {
  id: "book-elon-solucoes-uff-v1",
  version: 1,
  label: "Soluções da Análise Real vol. 1 (UFF)",
  documentKind: "BOOK",
  description:
    'As "Soluções dos exercícios de Análise" de Rodrigo Carlos Silva de Lima (UFF) para a Análise Real vol. 1 de Elon Lages Lima: cada "Questão N" é a resolução do exercício N do bloco "Seção s" do capítulo C. A aprovação escreve a solução na questão de mesmo número do livro resolvido.',
  kinds: ["RESOLUTION"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let questoes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const first = line.spans.find((s) => s.text.trim() !== "");
        if (first && isBold(first) && QUESTION_HEAD.test(line.spans.map((s) => s.text).join("").trim())) questoes++;
      }
    }
    return { score: Math.min(1, questoes / paginas), evidence: `${questoes} títulos "Questão N" em ${paginas} páginas` };
  },

  classifyLine: () => null,
  canContain: (parent, child) => parent === null && child === "RESOLUTION",
  decodeSpanText: decodeElonText,
  buildItems,
  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é o livro de soluções dos exercícios da Análise Real vol. 1 do Elon: cada resolução (RESOLUTION) leva o bloco ("1.2") e o número da questão.'),
};
