import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { measureStyle } from "../typography";
import { restoreRegions, splitPairBands, stretchRegions, titleOf, withVisionAlways } from "./alglin-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-steinbruch-v1` — *Introdução à Álgebra Linear* (Steinbruch e Winterle, Makron/McGraw-Hill), PDF escaneado SEM
 * camada de texto: o app reconhece o texto (ADR 0014) e a camada serve à estrutura; toda a matemática vem da visão.
 *
 * O livro: "Capítulo N" com o título em maiúsculas na linha de baixo, seções "1.3 — SUBESPAÇOS VETORIAIS", subseções
 * "1.4.1 — Problemas Resolvidos", "Exemplos" com "1)", "2)" no corpo, e, no fim de cada capítulo, "N.M — PROBLEMAS
 * PROPOSTOS" (numeração 1), 2), … recomeçando em 1, os primeiros em duas colunas) seguidos de "N.M.1 — Respostas dos
 * Problemas Propostos". O apêndice (A.5, A.6, … "A.14 — Problemas propostos") tem numeração própria, de letra A.
 *
 * **A chave estável** é o bloco + o número: `QUESTION:<bloco>:<número>` ("QUESTION:1.11:5"; o bloco é a seção, "6.4" no
 * capítulo 6, "A.14" no apêndice), `GROUP:<bloco>`, `SECTION:<n.m>`, `SUBSECTION:<n.m.k>`, `CHAPTER:<n>` e
 * `EXAMPLE:<seção ou subseção>:<n>` (o "1)" de "Exemplos", o "1)" de "Problemas Resolvidos"). A chave não depende da página.
 * A letra da subquestão nasce na aprovação (ADR 0012), do texto que a visão leu. As respostas são
 * `book-steinbruch-respostas-v1`, e o que vem sob o título "Respostas" não é capturado aqui.
 */

const DASH = "\\s*[—–\\-_~]+\\s*";
const NUM = "(\\d{1,2}|A)";
const CHAPTER = /^Cap\S?tulo\s+(\d{1,2}|\S)\s*(?:[—–\-]+\s*(.*))?$/i;
const APPENDIX = /^Ap[eê]ndice$/i;
const SECTION = new RegExp(`^${NUM}\\.\\s?(\\d{1,2})${DASH}(\\p{Lu}.{2,90})$`, "u");
const SUBSECTION = new RegExp(`^${NUM}\\.\\s?(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{1,2}))?${DASH}(\\p{L}.{2,160})$`, "u");
/** O item do apêndice: "A.6 — Matriz triangular — A matriz quadrada…". O OCR perde o ponto ("A13", "A41") ou lê o 5 como S. */
const APPENDIX_ITEM = /^A\.?\s?(\d{1,2})\s*[—–\-_~]+\s*(\p{Lu}.{2,200})$/u;
const EXAMPLES = /^Exemplos?\s*:?$/i;
const INTRO = /^(Nos|Os|No|Na|As|Em|Para|Seja|Sejam|Considere|Dad[oa]s?)\s|^problemas?\b/iu;
const NUMBERED = /^(\d{1,3})\s*\)\s*(\S.*)?$/;
const UPPER_CONT = /^[\p{Lu}\s,.\-—–]{4,70}$/u;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);

/** O "capítulo" do número impresso: o OCR lê "5.2.1" como "9.2.1", e o capítulo aberto sabe o certo. */
function chapterToken(context: WalkContext, printed: string): string {
  const chapter = openOf(context, "CHAPTER")?.number ?? null;
  if (chapter === null) return printed;
  return chapter;
}

/** Linhas de continuação do título (maiúsculas, na linha de baixo, logo depois). */
const DANGLING = /\b(e|da|de|do|das|dos|a|o|um|uma|à|às|em|para|por|com|na|no)$/iu;

function continuation(context: WalkContext, max: number, gap = 1.1, anyCase = false): string[] {
  const rest: string[] = [];
  for (let offset = 1; offset <= max; offset++) {
    const next = context.peek(offset);
    const previous = offset === 1 ? context.line : context.peek(offset - 1)!;
    if (!next || next.pageNumber !== context.line.pageNumber) break;
    if (next.y0 - previous.y1 > Math.max(previous.size, 10) * gap) break;
    const text = next.text.trim().normalize("NFC");
    if ((!anyCase && !UPPER_CONT.test(text)) || /^\d/.test(text) || (anyCase && text.length > 60)) break;
    rest.push(text);
  }
  return rest;
}

const ROLE = (title: string): string | null => {
  const t = stripAccents(title).toLowerCase();
  if (/^respostas?\b/.test(t)) return "respostas";
  if (/^problemas? resolvidos?/.test(t)) return "resolvidos";
  if (/^problemas? propostos?/.test(t)) return "propostos";
  return null;
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.trim().normalize("NFC");

  const chapter = CHAPTER.exec(text);
  if (chapter && chapter[2] === undefined) {
    const rest = continuation(context, 3, 6);
    // O número que o OCR não leu ("Capítulo &") é o do capítulo seguinte ao aberto.
    const previous = Number.parseInt(openOf(context, "CHAPTER")?.number ?? context.lastSibling("CHAPTER")?.number ?? "0", 10);
    const number = /^\d+$/.test(chapter[1]!) ? chapter[1]! : String((Number.isFinite(previous) ? previous : 0) + 1);
    return {
      kind: "CHAPTER",
      label: number,
      number,
      title: titleOf(rest.join(" ")),
      extent: "heading",
      lines: 1 + rest.length,
      confidence: { pattern: 0.95, layout: 0.9 },
      evidence: ["Capítulo N, com o título em maiúsculas logo abaixo"],
    };
  }
  if (APPENDIX.test(text)) {
    const rest = continuation(context, 5, 4);
    return {
      kind: "CHAPTER",
      label: "Apêndice",
      number: "A",
      title: titleOf(rest.join(" ") || "Apêndice"),
      extent: "heading",
      lines: 1 + rest.length,
      confidence: { pattern: 0.9, layout: 0.85 },
      evidence: ["abertura do apêndice"],
    };
  }

  const sub = SUBSECTION.exec(text);
  if (sub) {
    const head = chapterToken(context, sub[1]!);
    const code = [head, String(Number.parseInt(sub[2]!, 10)), String(Number.parseInt(sub[3]!, 10)), ...(sub[4] ? [String(Number.parseInt(sub[4], 10))] : [])].join(".");
    const rest = DANGLING.test(sub[5]!.trim()) ? continuation(context, 1, 1.6, true) : [];
    const title = titleOf([sub[5]!, ...rest].join(" "));
    const role = ROLE(title);
    const group = role === "propostos" ? `${head}.${Number.parseInt(sub[2]!, 10)}` : null;
    if (group !== null) {
      return {
        kind: "EXERCISE_GROUP",
        label: group,
        number: group,
        title: "Problemas Propostos",
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, layout: 0.85 },
        evidence: ["subseção de problemas propostos"],
      };
    }
    return {
      kind: "SUBSECTION",
      label: code,
      number: code,
      title,
      extent: title.length > 70 ? "paragraph" : "heading",
      lines: 1 + rest.length,
      confidence: { pattern: 0.9, layout: 0.85 },
      evidence: ["subseção N.M.K"],
      metadata: role === null ? {} : { role },
    };
  }

  const section = SECTION.exec(text);
  if (section) {
    const head = chapterToken(context, section[1]!);
    const code = `${head}.${Number.parseInt(section[2]!, 10)}`;
    const letters = section[3]!.replace(/[^\p{L}]/gu, "");
    const upper = letters.replace(/[^\p{Lu}]/gu, "").length;
    // O título de seção é todo em maiúsculas; "1.3 - ..." no meio de uma conta não é.
    const plainGroup = /^problemas propostos$/i.test(stripAccents(titleOf(section[3]!)));
    if (letters.length >= 3 && (upper / letters.length >= 0.7 || plainGroup)) {
      const rest = continuation(context, 2);
      const title = titleOf([section[3]!, ...rest].join(" "));
      if (/^PROBLEMAS PROPOSTOS$/i.test(stripAccents(title))) {
        return {
          kind: "EXERCISE_GROUP",
          label: code,
          number: code,
          title: "Problemas Propostos",
          extent: "until-boundary",
          lines: 1 + rest.length,
          confidence: { pattern: 0.95, layout: 0.9 },
          evidence: ["seção PROBLEMAS PROPOSTOS"],
        };
      }
      return {
        kind: "SECTION",
        label: code,
        number: code,
        title,
        extent: "heading",
        lines: 1 + rest.length,
        confidence: { pattern: 0.95, layout: 0.9 },
        evidence: ["seção N.M em maiúsculas"],
      };
    }
  }

  // O apêndice: "A.14 — Problemas propostos" abre o bloco, "A.14.1 — Respostas…" as respostas, "A.6 — Título — texto" é um item.
  const appendix = APPENDIX_ITEM.exec(text);
  if (appendix && openOf(context, "CHAPTER")?.number === "A") {
    // "A81" é o A.8.1: o apêndice vai só até A.41, e o OCR perde o ponto.
    const digits = appendix[1]!;
    const code = digits.length === 2 && Number(digits) > 41 ? `A.${digits[0]}.${digits[1]}` : `A.${Number.parseInt(digits, 10)}`;
    const title = titleOf(appendix[2]!.split(/\s+[—–\-]\s+/u)[0]!);
    if (/^problemas propostos/i.test(stripAccents(title))) {
      return { kind: "EXERCISE_GROUP", label: code, number: code, title: "Problemas Propostos", extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.85 }, evidence: ["problemas propostos do apêndice"] };
    }
    return { kind: "SUBSECTION", label: code, number: code, title, extent: "paragraph", lines: 1, confidence: { pattern: 0.85, layout: 0.8 }, evidence: ["item do apêndice"] };
  }

  if (EXAMPLES.test(text) && !openOf(context, "EXERCISE_GROUP")) {
    return {
      kind: "SUBSECTION",
      label: "Exemplos",
      number: null,
      title: text.replace(/[:\s]+$/, ""),
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.85, layout: 0.8 },
      evidence: ["título Exemplo(s)"],
      metadata: { role: "exemplos" },
    };
  }

  // O marcador que o OCR leu como "D", "ID)" ou perdeu: a linha que começa na posição do marcador do problema anterior (e não é a
  // apresentação "Nos problemas 1 a 4…" nem uma letra) é o próximo problema.
  if (!NUMBERED.test(text) && openOf(context, "EXERCISE_GROUP")) {
    const previous = context.lastSibling("EXERCISE");
    if (!INTRO.test(text) && !/^\(?[a-z]\)/.test(text) && text.length >= 3) {
      const tolerance = previous && previous.anchor.pageNumber === context.line.pageNumber ? 5 : 9;
      const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
      const indent = context.line.x0 - context.columnLeft;
      const sameBand = previous ? Math.abs(context.line.x0 - previous.anchor.x0) <= tolerance : indent >= 20 && indent <= 70;
      // Um problema novo vem depois de um respiro; a continuação do anterior cola na linha de cima.
      const above = context.peek(-1);
      const height = Math.max(1, context.line.y1 - context.line.y0);
      const spaced = above === undefined || above.pageNumber !== context.line.pageNumber || context.line.y0 - above.y1 >= height * 0.45;
      if (sameBand && spaced) {
        const number = before + 1;
        return {
          kind: "EXERCISE",
          label: `${number})`,
          number: String(number),
          extent: "until-boundary",
          title: null,
          lines: 1,
          confidence: { pattern: 0.6, continuity: 0.8, layout: 0.85 },
          evidence: ["o número não foi lido: a linha começa onde o marcador do problema anterior", `conta como o ${number}`],
          metadata: { numberInferred: 1 },
        };
      }
    }
  }

  const numbered = NUMBERED.exec(text);
  if (numbered) {
    const number = Number.parseInt(numbered[1]!, 10);
    const group = openOf(context, "EXERCISE_GROUP");
    if (group) {
      const previous = context.lastSibling("EXERCISE");
      const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
      // A numeração recomeça em 1 em cada bloco. Perto do anterior (até 3 para cada lado): o OCR que perdeu um número, e as duas colunas, que vêm 1, 3, 2, 4.
      if (number !== before && number >= 1 && number >= before - 3 && number <= before + 3) {
        return {
          kind: "EXERCISE",
          label: `${number})`,
          number: String(number),
          extent: "until-boundary",
          title: null,
          lines: 1,
          confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, layout: 0.85 },
          evidence: ["número seguido de parêntese, no bloco de problemas propostos", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
        };
      }
      return null;
    }
    const heading = [...context.open].reverse().find((element) => element.kind === "SUBSECTION" && (element.metadata["role"] === "exemplos" || element.metadata["role"] === "resolvidos"));
    if (heading) {
      const previous = context.lastSibling("EXAMPLE");
      const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
      if (number === before + 1 || (before === 0 && number <= 2)) {
        return {
          kind: "EXAMPLE",
          label: `${number})`,
          number: String(number),
          title: null,
          extent: "until-boundary",
          lines: 1,
          confidence: { pattern: 0.85, continuity: number === before + 1 ? 0.95 : 0.6, layout: 0.8 },
          evidence: [heading.metadata["role"] === "resolvidos" ? "problema resolvido numerado" : "exemplo numerado"],
        };
      }
    }
  }
  return null;
}

/** As duas colunas dão 1, 3, 2, 4: os problemas de um bloco voltam à ordem numérica, nos mesmos lugares da lista. */
function inNumericOrder<T extends { kind: ScanKind; parentKey: string | null; number: string | null }>(drafts: readonly T[]): T[] {
  const result = [...drafts];
  const slots = new Map<string, number[]>();
  result.forEach((draft, index) => {
    if (draft.kind === "EXERCISE" && draft.parentKey !== null) slots.set(draft.parentKey, [...(slots.get(draft.parentKey) ?? []), index]);
  });
  for (const indexes of slots.values()) {
    const sorted = indexes.map((index) => result[index]!).sort((a, b) => Number(a.number) - Number(b.number));
    indexes.forEach((index, at) => {
      result[index] = sorted[at]!;
    });
  }
  return result;
}

/** O que a abertura (capa, sumário, prefácio) e o fim do livro (catálogo da editora) têm de fora do texto. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const opener = pages.find((page) => page.lines.some((line) => /^Cap[ií]tulo\s+1\s*$/i.test(line.text.trim())));
  const back = pages.find((page) => page.lines.some((line) => /OUTROS LIVROS NA/i.test(line.text)));
  const start = pages[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  if (opener && opener.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: opener?.pageNumber ?? start });
  if (back) zones.push({ label: "Catálogo da editora", from: back.pageNumber, skip: true });
  return zones;
}

export const bookSteinbruchV1: CaptureProfile = {
  id: "book-steinbruch-v1",
  version: 3,
  label: "Steinbruch e Winterle — Introdução à Álgebra Linear",
  documentKind: "BOOK",
  description:
    'Introdução à Álgebra Linear (Steinbruch e Winterle), escaneada sem camada de texto: o app reconhece o texto (OCR) para achar a estrutura — capítulo, seção N.M, exemplos, problemas resolvidos e o bloco "Problemas Propostos" de cada capítulo (os primeiros em duas colunas) —, e toda a matemática vem da visão. A chave é "bloco + número". As respostas têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,
  prepare: (pages) => pages.map((page) => splitPairBands(page)),

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let secoes = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim().normalize("NFC");
        if (SECTION.test(text)) secoes++;
        if (/PROBLEMAS PROPOSTOS/i.test(stripAccents(text))) blocos++;
      }
    }
    return { score: Math.min(1, (secoes + blocos * 3) / (paginas * 1.5)), evidence: `${secoes} seções "N.M — TÍTULO" e ${blocos} blocos de problemas propostos em ${paginas} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    // O que vem sob "Respostas…" é das respostas (outro perfil): fora daqui.
    const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
    const underAnswers = (draft: (typeof drafts)[number]): boolean => {
      let at: (typeof drafts)[number] | undefined = draft;
      while (at) {
        if (at.kind === "SUBSECTION" && at.metadata["role"] === "respostas") return true;
        at = at.parentKey === null ? undefined : byKey.get(at.parentKey);
      }
      return false;
    };
    const kept = drafts.filter((draft) => !underAnswers(draft));
    const keyed = rekey(kept, (draft, parent) => {
      const parentNumber = parent?.number ?? null;
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "SUBSECTION") return draft.number === null ? `EXEMPLOS:${parentNumber ?? `p${draft.pageNumber}`}` : `SUBSECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") {
        const where = parentNumber ?? parent?.key.split(":")[1] ?? null;
        return draft.number !== null && where !== null ? `EXAMPLE:${where}:${draft.number}` : null;
      }
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parentNumber !== null && draft.number !== null ? `QUESTION:${parentNumber}:${draft.number}` : null;
      return null;
    });
    const restored = inNumericOrder(stretchRegions(restoreRegions(keyed, context.pages), context.pages));
    return restored.map((draft) => {
      const prompt = draft.kind === "EXERCISE" ? "alglin-escan-item" : "alglin-escan-teoria";
      // O bloco de problemas é só o título: o texto de cada problema é do problema, e a introdução vai no problema de cima.
      const withCriterion = draft.kind === "EXERCISE_GROUP" ? { ...draft, needsMath: false } : withVisionAlways(draft, prompt);
      return draft.kind === "EXERCISE_GROUP" && draft.number !== null ? { ...withCriterion, metadata: { ...withCriterion.metadata, exercise: draft.number } } : withCriterion;
    });
  },

  isProtected(line) {
    const text = line.text.trim().normalize("NFC");
    return CHAPTER.test(text) || SECTION.test(text) || SUBSECTION.test(text) || APPENDIX.test(text) || EXAMPLES.test(text) || /^Solu[cç][aã]o$/i.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Introdução à Álgebra Linear: capítulo, seção N.M, subseção, exemplos numerados, problemas resolvidos, bloco de problemas propostos (EXERCISE_GROUP) e problema numerado com N)."),
};

/** O título de um bloco de respostas: "1.11.1 — Respostas dos Problemas Propostos", "A.14.1 — Respostas ou roteiros…". */
export const isAnswersHeading = (line: TextLine): boolean => /^\S{1,10}\s*[—–\-_~]+\s*Respostas\b/i.test(line.text.trim().normalize("NFC"));

/** O título de outra coisa — capítulo, apêndice, seção, subseção, item do apêndice —, que fecha as respostas. */
export function isOtherHeading(line: TextLine): boolean {
  const text = line.text.trim().normalize("NFC");
  if (isAnswersHeading(line)) return false;
  return CHAPTER.test(text) || APPENDIX.test(text) || SECTION.test(text) || SUBSECTION.test(text) || APPENDIX_ITEM.test(text);
}
