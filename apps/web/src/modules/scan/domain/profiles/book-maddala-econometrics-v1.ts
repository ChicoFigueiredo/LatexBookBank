import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { dehyphenate, flowText, rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";
import { MADDALA_MARKS, marginMarkGraphics } from "../margin-marks";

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
const NUMBERED = /^\W{0,2}(\d{1,2})\s*[.]\s+(\S.*)$/;
const BIG_NUMBER = 36;
const TITLE_SIZE = 19;
const FIRST_SECTION = /^(\d{1,2})\s*[.,]\s*1\b/;

/** A abertura de capítulo que começa nesta linha: o título (uma ou mais linhas de 19 pt ou mais) e o "N.1" do sumário abaixo. */
interface TitleLine {
  readonly text: string;
  readonly size: number;
  readonly pageNumber: number;
}

function openingOf(context: { readonly line: TitleLine; peek(offset: number): TitleLine | undefined }): { number: string; title: string; lines: number } | null {
  const title = [squash(context.line.text)];
  let lines = 1;
  for (let offset = 1; offset <= 10; offset++) {
    const next = context.peek(offset);
    if (!next || next.pageNumber !== context.line.pageNumber) return null;
    const text = squash(next.text);
    if (next.size >= TITLE_SIZE && next.size < BIG_NUMBER && offset === lines) {
      title.push(text);
      lines++;
      continue;
    }
    const first = FIRST_SECTION.exec(text);
    if (first && next.size < 11) return { number: first[1]!, title: title.join(" "), lines };
  }
  return null;
}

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

  // A abertura do capítulo: o título em corpo grande (21 pt) e, logo abaixo, o sumário do capítulo ("N.1 Introduction", em 7 pt).
  // O número grande ("10") nem sempre vem na camada (nos capítulos 1 a 9 o OCR o perde): o capítulo é o N do "N.1".
  if (line.size >= TITLE_SIZE && line.size < BIG_NUMBER && line.y0 < 330) {
    const opening = openingOf(context);
    if (opening !== null && opening.number !== context.lastSibling("CHAPTER")?.number) {
      return {
        kind: "CHAPTER",
        label: `Chapter ${opening.number}`,
        number: opening.number,
        title: opening.title,
        extent: "heading",
        lines: opening.lines,
        confidence: { pattern: 0.95, typography: 0.95, continuity: 0.9 },
        evidence: ["título de capítulo em corpo grande", `o sumário do capítulo começa em ${opening.number}.1`],
      };
    }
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

  const group = context.open.find((element) => element.kind === "EXERCISE_GROUP");
  // Só linha de prosa abre exercício: as tabelas de dados do fim do capítulo (páginas giradas) saem do OCR como dígitos soltos.
  const prose = /\b(?:the|of|and|is|are|to|in|for|that|with|on|by|this|if|from|what|how|when|which|given|let|suppose|consider|find|show|estimate|test|compute|explain|data|exercise|use|using|state|derive|prove|examine|model|regression|equation)\b/i.test(text) && /\b[a-z]{3,}\b/.test(text) && (text.match(/[A-Za-z]/g) ?? []).length >= text.replace(/\s/g, "").length * 0.35;
  if (group && !/^\(\w{1,2}\)/.test(text) && !/^More difficult exercises/i.test(text)) {
    // O número ("3.", "12.") nem sempre sai na camada: a tinta o acha na margem, à esquerda do começo do enunciado.
    const mid = (line.y0 + line.y1) / 2;
    const numbered = NUMBERED.exec(text);
    // O OCR pode juntar o número ao enunciado ("12. A student obtains…") ou lê-lo como lixo ("|. Explain the meaning"): a marca
    // então começa onde a linha começa.
    const token = text.split(" ")[0] ?? "";
    const own = numbered !== null || (/^[^A-Za-z]{1,4}$/.test(token) && /[.,:]$/.test(token));
    const mark = context.doc.graphics.find(
      (graphic) =>
        graphic.kind === "color-tab" &&
        graphic.pageNumber === line.pageNumber &&
        graphic.x1 <= line.x0 + (own ? 16 : 3) &&
        graphic.x0 <= line.x0 + (own ? 4 : 3) &&
        line.x0 - graphic.x0 <= 28 &&
        graphic.x0 >= line.x0 - 28 &&
        Math.abs((graphic.y0 + graphic.y1) / 2 - mid) <= 8,
    );
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    // Duas linhas na mesma altura (o OCR parte a linha em dois trechos) não abrem dois exercícios.
    if (previous && previous.anchor.pageNumber === line.pageNumber && Math.abs((previous.anchor.y0 + previous.anchor.y1) / 2 - mid) <= 6) return null;
    const read = numbered ? Number.parseInt(numbered[1]!, 10) : null;
    // O número lido que não passa do anterior é a lista dentro do enunciado ("1. Annual data … 2. Moving average data" do 19), não exercício novo.
    if (previous && read !== null && read <= before) return null;
    // O número lido que segue o anterior vale; pular até 3 é o exercício que a tinta e o OCR perderam (a numeração volta ao impresso,
    // em vez de herdar o atraso de um exercício perdido para todos os seguintes).
    const readFits = read !== null && read > before && read <= before + 3;
    // O número fica na coluna dos exercícios: a tinta de um "Y =" ou "x =" da lista de variáveis, bem à direita dela, não é número.
    if ((mark && prose && line.x0 <= context.columnLeft + 40) || (numbered && line.x0 <= context.columnLeft + 40 && readFits && /[a-z]{3,}/.test(text))) {
      const number = readFits ? read! : before + 1;
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.85, layout: 0.9, continuity: readFits && read === before + 1 ? 0.97 : 0.8 },
        evidence: [mark ? "número do exercício na margem (tinta da página)" : "número seguido de ponto, no bloco de exercícios", previous ? `segue o ${previous.number}` : "primeiro do bloco"],
      };
    }
  }
  return null;
}

/** A abertura do livro (capa, sumário, prefácio) sai, e as tabelas estatísticas e os índices (a partir de "Tables"). */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.pageNumber > 12 && page.lines.some((line, index) => line.size >= TITLE_SIZE && line.size < BIG_NUMBER && line.y0 < 330 && openingOf({ line, peek: (offset) => page.lines[index + offset] }) !== null));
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
  version: 5,
  label: "Maddala — Introduction to Econometrics",
  documentKind: "BOOK",
  description:
    'Introduction to Econometrics, 2ª ed. (G. S. Maddala), só imagem: capítulo e o bloco "Exercises" de cada capítulo, com a chave "capítulo + número". O texto vem da camada; a visão lê o exercício com sinal de matemática. O texto teórico não é capturado e o livro não tem respostas.',
  kinds: ["CHAPTER", "SECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },

  pixelGraphics: { dpi: 150, analyze: (pixels, page) => marginMarkGraphics(pixels, page as Parameters<typeof marginMarkGraphics>[1], MADDALA_MARKS) },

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
    return filled.map((draft) => {
      // O bloco "Exercises" é só o recipiente (todo o texto dele está nos exercícios, que a visão lê um a um): sem ele a aprovação
      // não fica esperando uma leitura que ninguém faz (o do capítulo 13 tinha a fórmula da série e ficava "sem leitura").
      if (draft.kind === "EXERCISE_GROUP") return { ...draft, needsMath: false, latex: escapeLatexText(flowText(dehyphenate(draft.text))) };
      return withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "maddala-item" : null, gapped.has(draft.key) ? ["display formula (gap)"] : []);
    });
  },

  isProtected(line) {
    const text = squash(line.text.normalize("NFC"));
    return (/^\d{1,2}$/.test(text) && line.size >= BIG_NUMBER) || (line.size >= TITLE_SIZE && line.y0 < 330) || (/^Exercises$/.test(text) && line.size >= 11);
  },

  buildSemanticPrompt: (input) => semanticPrompt(input, 'O documento é o livro Introduction to Econometrics (Maddala): capítulo, bloco "Exercises" (EXERCISE_GROUP) e exercício numerado.'),
};
