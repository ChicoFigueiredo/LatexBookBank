import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { inkFigureGraphics } from "../ink-figures";
import { isDisplaced, restoreRegions, splitPairBands, stretchRegions } from "./alglin-kit";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-hadley-linear-algebra-v1` — *Linear Algebra* (G. Hadley, Addison-Wesley, 1961), PDF **só imagem** reconhecido pelo OCR (ocrmypdf, inglês).
 * Livro-texto com 7 capítulos ("CHAPTER 2" e o título em maiúsculas, "VECTORS"), seções "2-1 Physical motivation…" (título corrido, sem estrutura útil
 * para a prova, por isso não viram nó) e **problemas numerados `capítulo-número`** ("7-55.") que correm pelo capítulo todo, em listas "PROBLEMS" no fim das
 * seções, com partes "(a)", "(b)". O livro NÃO tem respostas.
 *
 * **A chave estável**: `CHAPTER:<n>`, `GROUP:<n>` (um grupo por capítulo, nascido no primeiro problema), `QUESTION:<n>:<número>` e `…:<letra>`.
 * Cada problema vai inteiro à visão (a camada acerta as palavras, não a matemática).
 */

const CHAPTER_HEAD = /^CHAPTER\s*(\d)\s*$/i;
// O OCR troca o hífen por "~" ("3~33.") e o capítulo por outro dígito ("9-35." e "29-43." no lugar de "2-35." e "2-43."): o número conta.
const PROBLEM = /^\W{0,2}(\d{1,2})\s?[-–—~]{1,2}\s?(\d{1,3})\s?[.,](.*)$/;
/** O marcador de problema, para partir a linha de dois problemas lado a lado ("5-11. …      5-12. …"). */
const PAIR_MARK = /^\W{0,2}\d\s?[-–—~]{1,2}\s?\d{1,3}\s?[.,]/;
const LETTER = /^\(\s?([a-h])\s?\)\s*(.*)$/;
const squash = (text: string): string => text.replace(/\s+/g, "");

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

/** O número que o OCR deixa sozinho na linha ("5-17."), com o enunciado logo à direita, na mesma altura. */
const sameRow = (line: TextLine, next: TextLine | undefined): boolean => next !== undefined && next.pageNumber === line.pageNumber && Math.abs(next.y0 - line.y0) < 4 && next.x0 >= line.x1;

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.normalize("NFC").replace(/\s+/g, " ").trim();
  const page = context.doc.pages.find((entry) => entry.pageNumber === line.pageNumber);
  if (page === undefined || text === "") return null;
  const chapter = chapterOf(context);

  const head = CHAPTER_HEAD.exec(squash(text));
  if (head && line.y0 <= page.height * 0.2 && Number.parseInt(head[1]!, 10) > Number.parseInt(chapter, 10) && Number.parseInt(head[1]!, 10) <= Number.parseInt(chapter, 10) + 8) {
    const title = context.peek(1);
    const hasTitle = title !== undefined && title.pageNumber === line.pageNumber && title.size >= line.size * 0.9 && /^[A-Z\s.,:'-]{3,}$/.test(title.text.trim());
    return {
      kind: "CHAPTER",
      label: `Chapter ${head[1]}`,
      number: head[1]!,
      title: hasTitle ? title!.text.replace(/\s+/g, " ").trim() : null,
      extent: "heading",
      lines: hasTitle ? 2 : 1,
      confidence: { pattern: 0.95, typography: 0.8, continuity: 0.95 },
      evidence: ["CHAPTER n no alto da página", "o número é a sequência dos capítulos"],
    };
  }

  // O problema "7-55.": o capítulo é o aberto, e o número sobe dentro do capítulo (corre pelo capítulo todo).
  const flat = squash(text);
  const problem = PROBLEM.exec(flat);
  if (problem && chapter !== "0" && line.y0 > page.height * 0.06 && (line.x0 < page.width * 0.5 || isDisplaced(line)) && (problem[3]!.length > 0 || sameRow(line, context.peek(1)))) {
    const open = context.open.at(-1)?.kind;
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const digits = problem[2]!;
    let read = -1;
    for (let take = Math.min(3, digits.length); take >= 1; take--) {
      const candidate = Number.parseInt(digits.slice(0, take), 10);
      if (before > 0 ? candidate > before && candidate <= before + 8 : candidate >= 1 && candidate <= 120) {
        read = candidate;
        break;
      }
    }
    // O capítulo lido errado só vale quando o número é exatamente o seguinte da sequência.
    const chapterRead = problem[1] === chapter || (before > 0 && read === before + 1);
    if (read > 0 && chapterRead && (open === "CHAPTER" || open === "EXERCISE_GROUP" || open === "EXERCISE" || open === "ITEM")) {
      return {
        kind: "EXERCISE",
        label: `${read}.`,
        number: String(read),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: read === before + 1 ? 0.95 : 0.7, typography: 0.7 },
        evidence: [`problema ${chapter}-${read} no começo da linha, na sequência do capítulo`],
        metadata: { printed: `${chapter}-${read}` },
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && context.open.at(-1)?.kind === "EXERCISE") {
    const previous = context.lastSibling("ITEM");
    const expected = previous?.number ? String.fromCharCode(previous.number.charCodeAt(0) + 1) : "a";
    if (letter[1] === expected) {
      return {
        kind: "ITEM",
        label: `(${letter[1]})`,
        number: letter[1] ?? null,
        title: null,
        extent: "paragraph",
        lines: 1,
        confidence: { pattern: 0.85, layout: 0.8 },
        evidence: ["letra da parte, na sequência do problema"],
      };
    }
  }
  return null;
}

/** Antes do capítulo 1 (capa, sumário, prefácio) e do índice em diante não há estrutura. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => line.y0 <= page.height * 0.2 && /^CHAPTER\s*1$/i.test(squash(line.text))));
  const index = pages.find((page) => page.lines.some((line) => line.y0 <= page.height * 0.2 && /^INDEX$/i.test(line.text.trim())) && page.pageNumber > (first?.pageNumber ?? 0) + 100);
  const start = pages[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (index) zones.push({ label: "Índice", from: index.pageNumber, skip: true });
  return zones;
}

/** O grupo de problemas do capítulo nasce no primeiro problema (o título "PROBLEMS" não é confiável na camada). */
function withGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  const groups = new Map<string, DraftItem>();
  for (const draft of drafts) {
    if (draft.kind !== "EXERCISE") {
      out.push(draft);
      continue;
    }
    const chapter = drafts.find((entry) => entry.key === draft.parentKey && entry.kind === "CHAPTER");
    if (!chapter) {
      out.push(draft);
      continue;
    }
    let group = groups.get(chapter.key);
    if (group === undefined) {
      group = {
        ...draft,
        key: `GROUP:${chapter.number}`,
        parentKey: chapter.key,
        kind: "EXERCISE_GROUP",
        originalLabel: chapter.number,
        number: chapter.number,
        title: "Problems",
        text: "Problems",
        latex: null,
        needsMath: false,
        regions: draft.regions.slice(0, 1),
        evidence: ["o primeiro problema do capítulo abre o grupo"],
        confidenceParts: { continuity: 0.85, layout: 0.6 },
        metadata: { synthetic: 1 },
        lines: [],
      } satisfies DraftItem;
      groups.set(chapter.key, group);
      out.push(group);
    }
    out.push({ ...draft, parentKey: group.key });
  }
  return out;
}

export const bookHadleyLinearAlgebraV1: CaptureProfile = {
  id: "book-hadley-linear-algebra-v1",
  version: 2,
  label: "Hadley — Linear Algebra",
  documentKind: "BOOK",
  description:
    'Linear Algebra (Hadley), só imagem, reconhecida pelo OCR: capítulo ("CHAPTER n") e os problemas "n-k." que correm pelo capítulo, num grupo por capítulo; cada problema vai à visão. O livro não tem respostas.',
  kinds: ["CHAPTER", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.8 },

  zones: zonesOf,
  prepare: (pages) => pages.map((page) => splitPairBands(page, { mark: PAIR_MARK })),
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },

  score(sample) {
    const pages = Math.max(1, sample.length);
    let chapters = 0;
    let problems = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const flat = squash(line.text);
        if (CHAPTER_HEAD.test(flat)) chapters++;
        else if (PROBLEM.test(flat)) problems++;
      }
    }
    return { score: Math.min(1, (problems + chapters * 3) / (pages * 1.5)), evidence: `${chapters} capítulos e ${problems} problemas "n-k." em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const keyed = rekey(withGroups(drafts), (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(restoreRegions(keyed, context.pages))), context.pages);
    // O OCR perde a última linha de uma página ("7-34. … semidefinite," sem o "then |A| = 0…"): o último problema da página desce até a folga do rodapé.
    const stretched = stretchRegions(filled, context.pages, new Set(["EXERCISE"]), true, 0.975);
    return stretched.map((draft) => withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "hadley-item" : null, gapped.has(draft.key) ? ["display formula (gap)"] : [], { allToVision: true }));
  },

  isProtected(line) {
    const flat = squash(line.text);
    return CHAPTER_HEAD.test(flat) || (PROBLEM.test(flat) && flat.length > 6);
  },

  buildSemanticPrompt: (input) => semanticPrompt(input, "O documento é o livro Linear Algebra, de G. Hadley: capítulo, problemas numerados capítulo-número (7-55.) que correm pelo capítulo, com partes (a), (b); não há respostas."),
};
