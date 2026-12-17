import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-maddala-econometrics-v1` — *Introduction to Econometrics*, 2ª ed., de G. S. Maddala (Macmillan), 637 páginas **só imagem**
 * (150 ppi, páginas de tamanhos diferentes): o app reconhece o texto (ADR 0014) e a camada serve só à estrutura. A prosa e o número
 * dos exercícios saem bem; a matemática, não: o texto vem da camada e a visão lê o exercício em que ela tem sinal de matemática
 * (`alglin-en-kit.ts`, ADR 0022).
 *
 * O livro, como o OCR o entrega:
 *
 *     10                      abertura de capítulo: o número sozinho (50 pt) e o título (21 pt); o sumário do capítulo vem abaixo
 *     N.k. Título             seção (só a camada de texto; o texto teórico não é capturado)
 *     Exercises               o bloco de exercícios do capítulo, depois de "Summary" (13 pt); "(More difficult exercises are marked with a *)"
 *     1. …  2. …              exercícios numerados, recomeçando em 1 em cada capítulo; partes "(a)", "(b)" mais à direita
 *     Appendix to Chapter N   fecha o bloco
 *
 * O livro **não tem respostas**. A numeração segue o anterior; pular até 2 é o OCR que perdeu um número. A tabela estatística do
 * fim (a partir de "Tables", páginas giradas) e os índices ficam fora (a execução termina na página 615).
 *
 * **A chave estável**: `CHAPTER:<n>`, `GROUP:<n>` (o bloco de exercícios do capítulo), `QUESTION:<n>:<número>`. As partes `(a)`, `(b)` não são
 * itens da captura: a divisão em subquestões é a de sempre (ADR 0012).
 */

const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const NUMBERED = /^(\d{1,2})\s*[.]\s+(\S.*)$/;
const BIG_NUMBER = 36;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "FIGURE"],
  CHAPTER: ["SECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = squash(line.text.normalize("NFC"));

  // O número do capítulo sozinho, em corpo enorme, e o título logo abaixo (até 3 linhas).
  if (/^\d{1,2}$/.test(text) && line.size >= BIG_NUMBER) {
    const title: string[] = [];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 15) break;
      title.push(squash(next.text));
    }
    const previous = context.lastSibling("CHAPTER");
    const sequence = previous?.number && /^\d+$/.test(previous.number) ? Number.parseInt(previous.number, 10) + 1 : 1;
    const printed = Number.parseInt(text, 10);
    // O número impresso vale quando segue o capítulo anterior (ou quando é o primeiro lido); fora disso, a sequência.
    const code = String(previous?.number === undefined || previous?.number === null || (printed >= sequence && printed <= sequence + 1) ? printed : sequence);
    return {
      kind: "CHAPTER",
      label: `Chapter ${code}`,
      number: code,
      title: title.length > 0 ? title.join(" ") : `Chapter ${code}`,
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: 0.95, continuity: printed === sequence ? 0.95 : 0.7 },
      evidence: ["número de capítulo em corpo de título", title.length > 0 ? "o título logo abaixo" : "sem o título na camada"],
    };
  }

  if (/^Exercises$/.test(text) && line.size >= 11) {
    const chapter = chapterOf(context);
    return {
      kind: "EXERCISE_GROUP",
      label: chapter,
      number: chapter,
      title: "Exercises",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: [`bloco de exercícios do capítulo ${chapter}`],
      metadata: { chapter },
    };
  }

  if (/^Appendix to Chapter\s*\d+/i.test(text) && line.size >= 11 && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    return {
      kind: "SECTION",
      label: text,
      number: `A${chapterOf(context)}`,
      title: text,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8 },
      evidence: ["apêndice do capítulo: fecha o bloco de exercícios"],
    };
  }

  const numbered = NUMBERED.exec(text);
  const group = context.open.find((element) => element.kind === "EXERCISE_GROUP");
  if (numbered && group && line.x0 <= context.columnLeft + 22) {
    const number = Number.parseInt(numbered[1]!, 10);
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    // A numeração recomeça em 1 em cada capítulo; seguir o anterior é a evidência forte, e pular até 2 é o OCR que perdeu um número.
    if (number === before + 1 || (number > before && number <= before + 2 && before > 0)) {
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, typography: 0.85 },
        evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
      };
    }
  }
  return null;
}

/** A abertura do livro (capa, sumário, prefácio) sai, e as tabelas estatísticas e os índices (a partir de "Tables"). */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => /^\d{1,2}$/.test(squash(line.text)) && line.size >= BIG_NUMBER && page.pageNumber > 12));
  const back = [...pages].reverse().find((page) => page.lines.length < 6 && page.lines.some((line) => /^Tables$/.test(squash(line.text)) && line.size >= 20));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, créditos, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (back) zones.push({ label: "Tabelas e índices", from: back.pageNumber, skip: true });
  return zones;
}

export const bookMaddalaEconometricsV1: CaptureProfile = {
  id: "book-maddala-econometrics-v1",
  version: 1,
  label: "Maddala — Introduction to Econometrics",
  documentKind: "BOOK",
  description:
    'Introduction to Econometrics, 2ª ed. (G. S. Maddala), só imagem: capítulo e o bloco "Exercises" de cada capítulo, com a chave "capítulo + número". O texto vem da camada; a visão lê o exercício com sinal de matemática. O texto teórico não é capturado e o livro não tem respostas.',
  kinds: ["CHAPTER", "SECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  score(sample) {
    const pages = Math.max(1, sample.length);
    let groups = 0;
    for (const page of sample) for (const line of page.lines) if (/^Exercises$/.test(squash(line.text)) && line.size >= 11) groups++;
    return { score: Math.min(1, (groups * 10) / pages), evidence: `${groups} blocos "Exercises" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const keyed = rekey(drafts, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed)), context.pages);
    return filled.map((draft) => withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "maddala-item" : null, gapped.has(draft.key) ? ["display formula (gap)"] : []));
  },

  isProtected(line) {
    const text = squash(line.text.normalize("NFC"));
    return (/^\d{1,2}$/.test(text) && line.size >= BIG_NUMBER) || (/^Exercises$/.test(text) && line.size >= 11);
  },

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é o livro Introduction to Econometrics (Maddala): capítulo, bloco "Exercises" (EXERCISE_GROUP) e exercício numerado.'),
};
