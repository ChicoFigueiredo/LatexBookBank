import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, type AlglinSpec } from "./alglin-layout";
import { marginOf } from "./estat-layout";

/**
 * O que as apostilas de Equações Diferenciais (e de Cálculo com equações diferenciais) têm em comum: o esqueleto
 * capítulo ▸ seção ▸ (teoria, exemplo, lista de exercícios ▸ exercício), o item numerado em sequência, o parágrafo de teoria
 * e o critério de visão do `alglin-layout` (a camada de texto dessas apostilas perde a fração, a derivada e o expoente).
 *
 * Cada apostila é uma `EdoConfig`: o que muda de uma para outra é só o **reconhecimento** da linha (`recognize`): em qual fonte
 * e tamanho está o capítulo, como se escreve o rótulo do exemplo, onde começa a lista de exercícios. O resto é daqui.
 *
 * **A chave estável** é a do livro (ver `restampAlglin`): `CHAPTER:3`, `SECTION:3.2`, `GROUP:3.11`, `QUESTION:3.11:5`,
 * `EXAMPLE:3.2:4`.
 */

export type EdoTag =
  | { readonly t: "chapter"; readonly number: string; readonly title: string; readonly lines?: number }
  | { readonly t: "section"; readonly level: "SECTION" | "SUBSECTION"; readonly number: string; readonly title: string; readonly lines?: number }
  /** O título de uma lista de exercícios; `code` é o código que a resposta do fim do livro cita. */
  | { readonly t: "group"; readonly code: string; readonly title: string; readonly lines?: number; readonly loose?: boolean }
  /** O item numerado "N." (validado em sequência dentro da lista). */
  | { readonly t: "question"; readonly n: number }
  /** O item sem número impresso (o "Faça você mesmo" da apostila): ganha o próximo número da lista. */
  | { readonly t: "auto-question" }
  | { readonly t: "example"; readonly number: string | null; readonly label: string; readonly lines?: number }
  /** O bloco de teoria rotulado ("Definição 3", "Teorema 2", "Prova"). */
  | { readonly t: "block"; readonly label: string; readonly title: string }
  /** O trecho fora do escopo (a caixa de leitura sugerida, o link), que não vira item. */
  | { readonly t: "drop" }
  /** A instrução que vale para uma faixa de exercícios. */
  | { readonly t: "instruction" };

export interface ParagraphOptions {
  /** O passo da linha (distância do topo da anterior, em corpos) que abre um parágrafo; `null` ignora o vão (o texto de entrelinha dupla). */
  readonly gap: number | null;
  /** O recuo (em corpos) que abre um parágrafo; `null` ignora o recuo. */
  readonly indent: readonly [number, number] | null;
  /** A linha de corpo depois de uma linha de conta em destaque abre um parágrafo. */
  readonly afterMath: boolean;
  /** Dentro de qual elemento aberto o parágrafo existe. */
  readonly inside?: readonly ScanKind[];
  /** O corpo do texto (pt); sem isto vale o do livro. */
  readonly body?: readonly [number, number];
}

export interface EdoConfig {
  readonly id: string;
  readonly version: number;
  readonly label: string;
  readonly description: string;
  readonly bookPrompt: string;
  readonly prompts?: { readonly item: string; readonly teoria: string; readonly exemplo: string };
  readonly contains?: Readonly<Record<string, readonly ScanKind[]>>;
  readonly recognize: (line: TextLine, context: WalkContext) => EdoTag | null;
  /** A linha é um título ou um rótulo (nunca é continuação do item anterior). Sem contexto. */
  readonly isHeading: (line: TextLine) => boolean;
  readonly zones: (pages: readonly PageModel[]) => readonly DocumentZone[];
  readonly score: (sample: readonly PageModel[]) => { score: number; evidence: string };
  readonly paragraph: ParagraphOptions | null;
  readonly extend?: { readonly topMargin: number; readonly bottomMargin: number };
  readonly prepare?: (pages: readonly PageModel[]) => readonly PageModel[];
  readonly tidy?: (drafts: readonly DraftItem[], pages: readonly PageModel[]) => readonly DraftItem[];
  /** Todo item de texto vai à visão (a camada perde letras: a ligatura "fi" some no PDF do LaTeX com fontes Type 3). */
  readonly alwaysVision?: boolean;
  /** Livro sem exercício: a teoria e os exemplos. */
  readonly theoryOnly?: boolean;
}

export const DEFAULT_PROMPTS = { item: "apostilas-item", teoria: "apostilas-texto", exemplo: "apostilas-exemplo" } as const;

export const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();

/** A fonte do primeiro trecho com texto: é a que dá o estilo ao título (a linha pode misturar fontes de matemática). */
export const firstSpan = (line: TextLine) => line.spans.find((span) => span.text.trim() !== "");

export const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE", "EXAMPLE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

// ---------------------------------------------------------------------------------------------------------------
// A sequência dos exercícios de uma lista
// ---------------------------------------------------------------------------------------------------------------

const seenNumbers = new WeakMap<object, Set<number>>();

const groupOf = (context: WalkContext) => [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");

/** O número é o seguinte da lista (ou, no começo, o 1)? Aceita saltos de até 4 (um item que o OCR não leu). */
export function nextInSequence(context: WalkContext, n: number): boolean {
  const group = groupOf(context);
  if (!group) return false;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const top = seen.size === 0 ? 0 : Math.max(...seen);
  if (seen.has(n) || n < 1 || (seen.size === 0 ? n !== 1 : n > top + 4 || n < top - 4)) return false;
  seen.add(n);
  return true;
}

/** O próximo número de uma lista de itens sem número impresso. */
export function autoNumber(context: WalkContext): number | null {
  const group = groupOf(context);
  if (!group) return null;
  const seen = seenNumbers.get(group.anchor) ?? new Set<number>();
  seenNumbers.set(group.anchor, seen);
  const next = seen.size === 0 ? 1 : Math.max(...seen) + 1;
  seen.add(next);
  return next;
}

export const inGroup = (context: WalkContext): boolean => groupOf(context) !== undefined;
export const sectionNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? "0.0";
export const chapterNumberOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

const ordinals = new WeakMap<object, Map<string, number>>();

/** O ordinal do item sem número impresso dentro da seção aberta (o "Exemplos:" da apostila): 1, 2, 3… */
function ordinalOf(context: WalkContext, kind: string): string {
  const counts = ordinals.get(context.doc) ?? new Map<string, number>();
  ordinals.set(context.doc, counts);
  const scope = `${kind}:${[...context.open].reverse().find((element) => element.kind === "SECTION" || element.kind === "CHAPTER")?.number ?? "0"}`;
  const next = (counts.get(scope) ?? 0) + 1;
  counts.set(scope, next);
  return String(next);
}

// ---------------------------------------------------------------------------------------------------------------
// Do reconhecimento à âncora
// ---------------------------------------------------------------------------------------------------------------

function anchorOf(tag: EdoTag, context: WalkContext): AnchorMatch | null {
  switch (tag.t) {
    case "chapter":
      return { kind: "CHAPTER", label: `Capítulo ${tag.number}`, number: tag.number, title: tag.title, extent: "heading", lines: tag.lines ?? 1, confidence: { pattern: 0.95, typography: 0.95 }, evidence: ["abertura do capítulo"] };
    case "section":
      return { kind: tag.level, label: tag.number, number: tag.number, title: tag.title, extent: "heading", lines: tag.lines ?? 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`título "${tag.number}" na fonte das seções`] };
    case "group":
      return {
        kind: "EXERCISE_GROUP",
        label: tag.code,
        number: tag.code,
        title: tag.title,
        extent: "heading",
        lines: tag.lines ?? 1,
        confidence: { pattern: 0.95, typography: 0.9 },
        evidence: [`lista de exercícios ${tag.code}`],
        ...(tag.loose === true ? { metadata: { loose: 1 } } : {}),
        closes: ["EXERCISE_GROUP", "QUESTION", "EXAMPLE"],
      };
    case "question": {
      if (!inGroup(context) || !nextInSequence(context, tag.n)) return null;
      return { kind: "QUESTION", label: `${tag.n}.`, number: String(tag.n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, continuity: 0.9, layout: 0.9 }, evidence: ['item numerado "N." na margem'] };
    }
    case "auto-question": {
      const n = autoNumber(context);
      if (n === null) return null;
      return { kind: "QUESTION", label: `${n}.`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.85 }, evidence: ["item sem número impresso, numerado na ordem da lista"] };
    }
    case "example":
      return { kind: "EXAMPLE", label: tag.label, number: tag.number ?? ordinalOf(context, "EXAMPLE"), title: null, extent: "until-boundary", lines: tag.lines ?? 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`rótulo "${tag.label}"`], closes: ["QUESTION", "EXERCISE_GROUP"] };
    case "block":
      return { kind: "CONTENT", label: tag.label, number: null, title: tag.title, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: [`bloco de teoria "${tag.label}"`], closes: ["QUESTION", "EXERCISE_GROUP"] };
    case "drop":
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["trecho fora do escopo"], metadata: { dropped: 1 }, closes: ["QUESTION", "EXERCISE_GROUP", "EXAMPLE"] };
    case "instruction":
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de exercícios"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
  }
}

/** O parágrafo de teoria: a linha de corpo que abre depois de um vão, de um recuo ou de uma conta em destaque. */
function paragraphMatch(context: WalkContext, options: ParagraphOptions, isHeading: (line: TextLine) => boolean): AnchorMatch | null {
  const { line } = context;
  const open = context.open.map((element) => element.kind);
  const inside = options.inside ?? ["SECTION", "SUBSECTION", "CHAPTER"];
  if (!inside.some((kind) => open.includes(kind)) || open.includes("EXERCISE_GROUP") || open.includes("EXAMPLE")) return null;
  const body = options.body ?? [context.doc.style.bodySize * 0.88, context.doc.style.bodySize * 1.12];
  if (line.size < body[0] || line.size > body[1]) return null;
  const text = textOf(line);
  if (text.length < 12 || !/^[\p{L}\d(“"«]/u.test(text) || line.mathRatio >= 0.35) return null;
  // Prosa de verdade: pelo menos três palavras de duas letras ou mais (a linha de conta em destaque não abre parágrafo).
  if (text.split(" ").filter((word) => /^\p{L}{2,}[.,;:)]?$/u.test(word)).length < 3) return null;
  const previous = context.peek(-1);
  const samePage = previous !== undefined && previous.pageNumber === line.pageNumber;
  // O texto logo depois do rótulo ("Definição 3.") é do bloco que o rótulo abriu.
  if (samePage && previous && isHeading(previous)) return null;
  let starts = !samePage;
  const evidence: string[] = [];
  if (samePage && previous) {
    if (options.gap !== null && line.y0 - previous.y0 > options.gap * line.size) starts = true;
    if (options.afterMath && previous.mathRatio >= 0.3 && line.mathRatio < 0.3) starts = true;
    if (options.indent !== null) {
      const indent = (line.x0 - marginOf(context)) / line.size;
      if (indent >= options.indent[0] && indent <= options.indent[1]) starts = true;
    }
  }
  if (!starts) return null;
  evidence.push("vão, recuo ou conta em destaque antes da linha: abre um parágrafo de teoria");
  return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence };
}

// ---------------------------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------------------------

export function edoProfile(config: EdoConfig): CaptureProfile {
  const prompts = config.prompts ?? DEFAULT_PROMPTS;
  const spec: AlglinSpec = {
    id: config.id,
    version: config.version,
    label: config.label,
    description: config.description,
    prompts,
    bookPrompt: config.bookPrompt,
    extend: config.extend ?? { topMargin: 50, bottomMargin: 40 },
    contains: config.contains ?? CONTAINS,
    singleColumn: true,
    score: config.score,
    classify(context) {
      const tag = config.recognize(context.line, context);
      if (tag !== null) return anchorOf(tag, context);
      return config.paragraph === null ? null : paragraphMatch(context, config.paragraph, config.isHeading);
    },
    isProtected: (line) => config.isHeading(line),
    zones: config.zones,
    ...(config.prepare ? { prepare: config.prepare } : {}),
    tidy: (drafts, pages) => {
      const kept = drafts.filter((draft) => draft.metadata["dropped"] !== 1);
      return config.tidy ? config.tidy(kept, pages) : kept;
    },
  };
  const base = alglinProfile(spec);
  if (config.alwaysVision !== true) return base;
  return {
    ...base,
    refineDrafts(drafts, context) {
      const refined = base.refineDrafts!(drafts, context);
      return refined.map((draft) => {
        if (draft.needsMath || (draft.kind !== "QUESTION" && draft.kind !== "CONTENT" && draft.kind !== "EXAMPLE")) return draft;
        return {
          ...draft,
          needsMath: true,
          latex: null,
          evidence: [...draft.evidence, "visão: a camada deste PDF perde letras (ligatura) e símbolos"],
          metadata: { ...draft.metadata, captureNeedsVision: 1, visionPrompt: draft.kind === "QUESTION" ? prompts.item : draft.kind === "EXAMPLE" ? prompts.exemplo : prompts.teoria },
        };
      });
    },
  };
}

/** A zona de texto (do primeiro marcador à última página) e as zonas de fora (capa, respostas, bibliografia). */
export function zonesFrom(
  pages: readonly PageModel[],
  options: {
    readonly isOpener: (page: PageModel) => boolean;
    readonly isAnswers?: (page: PageModel) => boolean;
    readonly isBack?: (page: PageModel) => boolean;
    readonly frontLabel?: string;
  },
): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => options.isOpener(page));
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]?.pageNumber ?? 1;
  if (opener.pageNumber > first) zones.push({ label: options.frontLabel ?? "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const answers = options.isAnswers ? sorted.find((page) => after(page) && options.isAnswers!(page)) : undefined;
  const back = options.isBack ? sorted.find((page) => after(page) && (answers === undefined || page.pageNumber > answers.pageNumber) && options.isBack!(page)) : undefined;
  if (answers) zones.push({ label: "Respostas dos exercícios", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (back) zones.push({ label: "Bibliografia", from: back.pageNumber, skip: true });
  return zones;
}
