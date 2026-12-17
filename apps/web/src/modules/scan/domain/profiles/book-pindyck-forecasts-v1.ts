import type { AnchorMatch, CaptureProfile, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-pindyck-forecasts-v1` — *Econometric Models and Economic Forecasts*, de Robert S. Pindyck e Daniel L. Rubinfeld (trecho:
 * capítulos 13 a 19), **só imagem**: 75 folhas duplas (duas páginas por imagem), que `pindyck-separa.py` separa em 150 páginas
 * simples antes do OCR (ADR 0014); a camada acerta a prosa e o número do exercício, e erra a matemática.
 *
 * O livro, como o OCR o entrega:
 *
 *     CHAPTER                  abertura de capítulo (corpo 8 pt no canto) e o título em maiúsculas (19 pt); o número é um desenho
 *                              que a camada perde ou lê mal ("i"): vem da sequência, a partir do 14 (a abertura do 13 não está no trecho)
 *     EXERCISES                o bloco de exercícios, ao fim do capítulo; o do capítulo 13 abre na página 1 do trecho
 *     14.1 Go back to …        exercícios com o número do capítulo, "N.k", seguidos; as partes "(a)", "(b)" mais à direita
 *
 * O trecho **não tem respostas**. O texto teórico não é capturado. **A chave estável**: `CHAPTER:<n>`, `GROUP:<n>` e `QUESTION:<N.k>`
 * (o número impresso, único no livro); as partes `(a)`, `(b)` seguem a divisão em subquestões de sempre (ADR 0012).
 */

const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const NUMBERED = /^(\d{2})\.(\d{1,2})\s+(\S.*)$/;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "FIGURE"],
  CHAPTER: ["EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = squash(line.text.normalize("NFC"));

  if (/^CHAPTER\b/.test(text) && text.length <= 12) {
    const title: string[] = [];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 14 || next.y0 - line.y0 > 140) break;
      title.push(squash(next.text));
    }
    const previous = context.lastSibling("CHAPTER");
    const code = String(previous?.number && /^\d+$/.test(previous.number) ? Number.parseInt(previous.number, 10) + 1 : 14);
    return {
      kind: "CHAPTER",
      label: `Chapter ${code}`,
      number: code,
      title: title.length > 0 ? title.join(" ") : `Chapter ${code}`,
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.9, typography: 0.9, continuity: 0.9 },
      evidence: ['"CHAPTER" na abertura', "o número é a sequência dos capítulos"],
    };
  }

  if (/^EXERCISES?$/.test(text)) {
    const first = context.peek(1);
    const lead = first ? NUMBERED.exec(squash(first.text)) : null;
    // "EXERCISES" no alto da página é cabeça corrente quando o bloco já está aberto; o bloco novo abre com o "N.1".
    if (lead && lead[2] === "1" && !context.open.some((element) => element.kind === "EXERCISE_GROUP" && element.number === lead[1])) {
      return {
        kind: "EXERCISE_GROUP",
        label: lead[1]!,
        number: lead[1]!,
        title: "Exercises",
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, continuity: 0.9 },
        evidence: [`bloco de exercícios do capítulo ${lead[1]}`],
        metadata: { chapter: lead[1]! },
      };
    }
  }

  const group = context.open.find((element) => element.kind === "EXERCISE_GROUP");
  const numbered = NUMBERED.exec(text);
  if (numbered && group && numbered[1] === group.number) {
    const k = Number.parseInt(numbered[2]!, 10);
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number.split(".")[1]!, 10) : 0;
    if (k === before + 1 || (k > before && k <= before + 2 && before > 0)) {
      return {
        kind: "EXERCISE",
        label: `${numbered[1]}.${k}`,
        number: `${numbered[1]}.${k}`,
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: k === before + 1 ? 0.97 : 0.7, typography: 0.8 },
        evidence: ["número N.k seguido, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${numbered[1]}.${before}`],
      };
    }
  }
  return null;
}

/**
 * A página que abre uma **parte** do livro ("TIME-SERIES MODELS" em corpo de título, sem o "CHAPTER" dos capítulos) fica entre o
 * último exercício do bloco e o capítulo seguinte: a introdução da parte não é do exercício. O exercício para antes dela.
 */
function partOpeners(pages: readonly PageModel[]): Map<number, string> {
  const found = new Map<number, string>();
  for (const page of pages) {
    if (page.lines.some((line) => /^CHAPTER\b/.test(squash(line.text)) && squash(line.text).length <= 12)) continue;
    if (!page.lines.some((line) => line.size >= 20 && line.y0 < 100)) continue;
    const first = [...page.lines].sort((a, b) => a.y0 - b.y0)[0];
    if (first) found.set(page.pageNumber, squash(first.text));
  }
  return found;
}

function cutAtPartOpener(drafts: readonly DraftItem[], parts: ReadonlyMap<number, string>): DraftItem[] {
  if (parts.size === 0) return [...drafts];
  return drafts.map((draft) => {
    if (draft.kind !== "EXERCISE") return draft;
    const at = draft.regions.findIndex((region, index) => index > 0 && parts.has(region.pageNumber));
    if (at < 0) return draft;
    const marker = parts.get(draft.regions[at]!.pageNumber)!;
    const squashed = draft.text.replace(/[ \t]+/g, " ");
    const cut = marker === "" ? -1 : squashed.indexOf(marker);
    return { ...draft, regions: draft.regions.slice(0, at), text: cut > 0 ? squashed.slice(0, cut).trimEnd() : draft.text };
  });
}

export const bookPindyckForecastsV1: CaptureProfile = {
  id: "book-pindyck-forecasts-v1",
  version: 2,
  label: "Pindyck e Rubinfeld — Econometric Models and Economic Forecasts (caps. 13–19)",
  documentKind: "BOOK",
  description:
    'Trecho (capítulos 13 a 19) de Econometric Models and Economic Forecasts, só imagem, com as folhas duplas separadas em páginas simples: capítulo, bloco "EXERCISES" e exercício "N.k", com a chave "N.k". O texto vem da camada; a visão lê o exercício com sinal de matemática. O trecho não tem respostas.',
  kinds: ["CHAPTER", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  score(sample) {
    const pages = Math.max(1, sample.length);
    let groups = 0;
    for (const page of sample) for (const line of page.lines) if (/^EXERCISES?$/.test(squash(line.text))) groups++;
    return { score: Math.min(1, (groups * 10) / pages), evidence: `${groups} blocos "EXERCISES" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const parts = partOpeners(context.pages);
    const keyed = rekey(cutAtPartOpener(drafts, parts), (draft) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return draft.number === null ? null : `QUESTION:${draft.number}`;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed)), context.pages);
    return filled.map((draft) => withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "maddala-item" : null, gapped.has(draft.key) ? ["display formula (gap)"] : []));
  },

  isProtected(line) {
    const text = squash(line.text.normalize("NFC"));
    return (/^CHAPTER\b/.test(text) && text.length <= 12) || /^EXERCISES?$/.test(text);
  },

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é um trecho de Econometric Models and Economic Forecasts (Pindyck e Rubinfeld): capítulo, bloco "EXERCISES" e exercício "N.k".'),
};
