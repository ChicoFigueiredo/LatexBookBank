import { zoneOfPage, type AnchorMatch, type CaptureProfile, type DocumentZone, type DraftItem, type WalkContext } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { decodeMorettinText } from "./estatistica-symbols";
import { tableRows } from "../tables";
import { letterIndex } from "../text";
import { pageTools, relatex, splitRuns, tableFromLayer } from "./estatistica-kit";
import { restampKeys } from "./estatistica-keys";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-morettin-estatistica-v1` — *Estatística Básica*, de Pedro A. Morettin e Wilton de O. Bussab (Saraiva, 6ª ed.),
 * lida do **PDF digital** (Acrobat Distiller, 557 páginas; a página impressa é a do PDF menos 16).
 *
 * O livro: capítulo (abertura com "Capítulo" em 22 pt e o número em 32 pt, o título em 32 pt abaixo), seção "N.M" e
 * subseção "N.M.K" em Futura Heavy, o exemplo "Exemplo N.M." em Times Bold no corpo do texto, e o bloco de exercícios
 * "N.M Problemas e Complementos" no fim do capítulo, com os problemas numerados em sequência no capítulo ("10.",
 * "11." …) e as partes "(a)", "(b)" em itálico — cada parte vira subquestão na aprovação (ADR 0012). As respostas
 * ficam no fim do volume, por capítulo (perfil `book-morettin-estatistica-respostas-v1`, ADR 0017).
 *
 * O texto vem exato da camada e a conta é refeita pela geometria dos glifos (`estatistica-kit.ts`); a fonte de
 * símbolos (MathematicalPi) é traduzida por `decodeSymbolFontText`. O que a geometria não explica (a barra de x̄, a
 * fração sem traço, o somatório) vai à visão, no recorte do item.
 *
 * As tabelas do fim (conjuntos de dados e as dez tabelas estatísticas) são `tabular` pela camada de texto: todas as
 * células são exatas e a visão trocava célula.
 *
 * Chave estável: `QUESTION:<N.M>:<número>` (+ `.a` na parte), `EXAMPLE:<N.M>`, `SECTION:<N.M>`, `CHAPTER:<N>`.
 */

const FRONT_LABEL = "Capa e prefácio";
const REFERENCES_LABEL = "Referências";
const DATA_LABEL = "Conjuntos de dados e tabelas";
const ANSWERS_LABEL = "Respostas dos problemas";
const INDEX_LABEL = "Índice remissivo";

const pageStarts = (page: PageModel, pattern: RegExp, minSize = 0): boolean =>
  page.lines.slice(0, 6).some((line) => line.size >= minSize && pattern.test(line.text.replace(/\s+/g, " ").trim()));

/** O título espaçado ("R E S P O S T A S") sem os espaços entre as letras. */
const squeezed = (text: string): string => (/^(?:\S ){3,}\S/.test(text) ? text.replace(/ (?=\S)/g, "").replace(/\s+/g, "") : text.replace(/\s+/g, " "));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) => page.lines.some((line) => line.size >= 20 && /^Cap[íi]tulo\s*1$/.test(line.text.trim())));
  if (opening && opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opening) zones.push({ label: "Texto", from: opening.pageNumber });
  const after = (page: PageModel): boolean => opening !== undefined && page.pageNumber > opening.pageNumber;
  const find = (pattern: RegExp): PageModel | undefined => pages.find((page) => after(page) && page.lines.some((line) => line.y0 < 130 && line.size >= 11 && pattern.test(squeezed(line.text.trim()))));
  const references = find(/^REFER[ÊE]NCIAS$/);
  const data = find(/^CONJUNTOSDEDADOS$/);
  const answers = find(/^RESPOSTAS$/);
  const index = find(/^[ÍI]NDICEREMISSIVO$/);
  if (references) zones.push({ label: REFERENCES_LABEL, from: references.pageNumber, skip: true });
  if (data) zones.push({ label: DATA_LABEL, from: data.pageNumber });
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  if (index) zones.push({ label: INDEX_LABEL, from: index.pageNumber, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// A classificação das linhas
// ---------------------------------------------------------------------------------------------

const SECTION = /^(\d{1,2})\.(\d{1,2})\s+(\p{L}.*)$/u;
const SUBSECTION = /^(\d{1,2})\.(\d{1,2})\.(\d{1,2})\s+(\p{L}.*)$/u;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,2})\.?\s*(.*)$/;
const PROBLEM = /^(\d{1,3})\s?\.\s+(\S.*)$/;
const LETTER_ITEM = /^\(([a-z])\)\s*(.*)$/;
const GROUP_TITLE = /^problemas e complementos$/i;
const APPENDIX_TITLE = /^(?:CONJUNTOSDEDADOS|TABELAS)$/i;
const TABLE_TITLE = /^(Tabela\s+[IVX]+)\s*[—–-]\s*(.+)$/;
const DATASET_TITLE = /^(\d{1,2})\.\s+(\p{Lu}[^.]{3,60})$/u;

const isHeavy = (line: { readonly spans: readonly { readonly fontName: string }[] }): boolean => line.spans.some((span) => /heavy|bold|black/i.test(span.fontName));
const match = (kind: ScanKind, label: string | null, number: string | null, title: string | null, extent: AnchorMatch["extent"], evidence: string, lines = 1): AnchorMatch => ({
  kind,
  label,
  number,
  title,
  extent,
  lines,
  confidence: { pattern: 0.93, typography: 0.9 },
  evidence: [evidence],
});

/**
 * O rótulo de todos os blocos de problemas do capítulo: "Problemas 3". A resposta do fim do livro é por capítulo
 * ("Capítulo 3, 1. (a) 0,66"), e a aprovação a liga ao problema pelo número do capítulo no rótulo do bloco
 * (`groupKeyOf` devolve "3" para "Problemas 3"): os problemas de seções diferentes do mesmo capítulo se numeram em
 * sequência, então o número é único no capítulo.
 */
const groupLabel = (context: WalkContext): string => `Problemas ${[...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? ""}`.trim();

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.replace(/\s+/g, " ").trim();
  const zone = context.zone;

  // A abertura do capítulo: "Capítulo" (22 pt) e o número (32 pt) na mesma linha, o título em 32 pt abaixo.
  const big = line.spans.find((span) => span.size >= 30 && /^\d{1,2}$/.test(span.text.trim()));
  if (big && line.spans.some((span) => span.size >= 20 && /^Cap[íi]tulo$/.test(span.text.trim()))) {
    const next = context.peek(1);
    const title = next && next.size >= 28 ? next.text.replace(/\s+/g, " ").trim() : null;
    return match("CHAPTER", `Capítulo ${big.text.trim()}`, big.text.trim(), title, "heading", "abertura de capítulo: \"Capítulo\" em 22 pt, o número em 32 pt e o título em 32 pt", title === null ? 1 : 2);
  }

  if (zone?.label === DATA_LABEL) {
    const spaced = squeezed(text);
    if (line.size >= 11 && APPENDIX_TITLE.test(spaced)) {
      return match("CHAPTER", null, null, /CONJUNTOS/i.test(spaced) ? "Conjuntos de Dados" : "Tabelas", "heading", "título do apêndice, em letras espaçadas");
    }
    const table = TABLE_TITLE.exec(text);
    if (table && line.size >= 11) return match("SECTION", table[1]!, table[1]!.replace(/\s+/g, " "), table[2]!, "heading", "título de tabela estatística");
    const dataset = DATASET_TITLE.exec(text);
    if (dataset && line.size >= 11 && isHeavy(line)) return match("SECTION", `${dataset[1]}.`, dataset[1]!, dataset[2]!, "heading", "título de conjunto de dados");
    return null;
  }

  // Os problemas que o capítulo traz no fim de cada seção, sob o título "Problemas" (em negrito, sozinho na linha).
  // (Em alguns capítulos a mesma palavra vem numa fonte TrueType sem marca de negrito: a linha só com "Problemas" já basta.)
  if (/^Problemas$/.test(text) && line.size >= 9.5) {
    return match("EXERCISE_GROUP", groupLabel(context), null, "Problemas", "heading", "título \"Problemas\" em negrito, no fim da seção");
  }

  const sub = SUBSECTION.exec(text);
  if (sub && line.size >= 11.5 && isHeavy(line) && text.length <= 90) {
    return match("SUBSECTION", `${sub[1]}.${sub[2]}.${sub[3]}`, `${sub[1]}.${sub[2]}.${sub[3]}`, sub[4]!, "heading", "subseção \"N.M.K\" em Futura Heavy");
  }
  const section = SECTION.exec(text);
  if (section && line.size >= 13 && isHeavy(line) && text.length <= 90) {
    const code = `${section[1]}.${section[2]}`;
    // O número do grupo fica vazio: o nó toma o rótulo "Problemas <capítulo>", que a resposta do fim do livro casa; o código "N.M" vai no título.
    if (GROUP_TITLE.test(section[3]!.trim())) return match("EXERCISE_GROUP", groupLabel(context), null, `${code} Problemas e Complementos`, "heading", "bloco \"Problemas e Complementos\" do capítulo");
    return match("SECTION", code, code, section[3]!, "heading", "seção \"N.M\" em Futura Heavy de 14 pt");
  }

  const example = EXAMPLE.exec(text);
  // (Um "Exemplo N.M." dentro de um problema — como o 17 do Capítulo 2 — é texto dele: não fecha o bloco de problemas.)
  if (example && line.spans[0]?.bold === true && !context.open.some((element) => element.kind === "QUESTION")) {
    return { ...match("EXAMPLE", `Exemplo ${example[1]}`, example[1]!, null, "block", "rótulo \"Exemplo N.M.\" em Times Bold"), confidence: { pattern: 0.95, typography: 0.9 } };
  }

  const open = new Set(context.open.map((element) => element.kind));
  const problem = PROBLEM.exec(text);
  if (problem && open.has("EXERCISE_GROUP") && line.x0 <= context.columnLeft + (problem[1] === "1" && context.lastSibling("QUESTION") === null ? 34 : 22)) {
    const n = Number.parseInt(problem[1]!, 10);
    const last = context.lastSibling("QUESTION");
    const previous = last === null ? 0 : Number.parseInt(last.number ?? "0", 10);
    // (O Capítulo 3 imprime 17, 18, 19 onde é 7, 8, 9, e depois 10: a queda de 19 para 10 ainda é o mesmo bloco.)
    const wrapped = previous >= 11 && previous <= 19 && n === previous - 9;
    if ((last === null && n <= 60) || (n > previous && n <= previous + 4) || wrapped) {
      return {
        kind: "QUESTION",
        label: `${n}.`,
        number: String(n),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.88, continuity: n === previous + 1 ? 0.97 : 0.7, layout: 0.9 },
        evidence: ["número do problema no começo da linha, dentro de \"Problemas e Complementos\"", last === null ? "primeiro do bloco" : `segue o ${previous}`],
      };
    }
  }

  const item = LETTER_ITEM.exec(text);
  if (item && open.has("QUESTION")) {
    const previous = context.lastSibling("ITEM");
    const expected = previous === null ? 0 : letterIndex(previous.number ?? "a") + 1;
    if (letterIndex(item[1]!) === expected) {
      return { kind: "ITEM", label: `(${item[1]})`, number: item[1]!, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.88, continuity: 0.95 }, evidence: ["parte \"(a)\" em sequência dentro do problema"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE", "EXERCISE_GROUP"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE", "CONTENT"],
  QUESTION: ["ITEM", "FIGURE"],
  EXAMPLE: ["CONTENT", "FIGURE"],
  ITEM: ["FIGURE"],
};

// ---------------------------------------------------------------------------------------------
// O que se refaz depois do percurso: chave, conta, tabela
// ---------------------------------------------------------------------------------------------

/** O cabeçalho corrido (número da página e título do capítulo, no alto) e o rodapé de gráfica ("cap03e.p65 43 21/9/2009"). */
const furnitureSpan = (span: TextSpan): boolean => span.baseline < 45 || span.baseline > 640 || /\.p65\b|\d{1,2}\/\d{1,2}\/20\d\d,\s*\d/i.test(span.text);

const CHAPTER_OF = (draft: DraftItem): string => draft.number ?? "";

/**
 * O livro imprime "17." (e 18., 19.) onde a sequência do capítulo pede 7 (8, 9) — um erro de gráfica
 * nos problemas 7 a 10 do Capítulo 3. O número que vale é o que continua a sequência do capítulo:
 * um problema "1x" cujo "x" é o próximo esperado volta a "x", no número, no rótulo e no começo do texto.
 */
function fixPrintedNumbers(drafts: readonly DraftItem[]): readonly DraftItem[] {
  let previous = 0;
  return drafts.map((draft) => {
    if (draft.kind === "CHAPTER") {
      previous = 0;
      return draft;
    }
    if (draft.kind !== "QUESTION" || draft.number === null) return draft;
    const printed = Number.parseInt(draft.number, 10);
    const expected = previous + 1;
    if (printed >= 11 && printed <= 19 && printed - 10 === expected) {
      previous = expected;
      const fixed = `${expected}.`;
      const first = draft.lines[0];
      return {
        ...draft,
        number: String(expected),
        originalLabel: fixed,
        text: draft.text.replace(/^\d{1,3}\s?\./, fixed),
        lines: first === undefined ? draft.lines : [{ ...first, text: first.text.replace(/^\d{1,3}\s?\./, fixed), spans: first.spans.map((span, index) => (index === 0 ? { ...span, text: span.text.replace(/^\d{1,3}(\s?\.)/, `${expected}$1`) } : span)) }, ...draft.lines.slice(1)],
      };
    }
    previous = printed;
    return draft;
  });
}

function refine(drafts: readonly DraftItem[], context: { readonly pages: readonly PageModel[] }): readonly DraftItem[] {
  const tools = pageTools(context.pages);
  const zones = zonesOf(context.pages);
  const inAppendix = (draft: DraftItem): boolean => zoneOfPage(zones, draft.pageNumber)?.label === DATA_LABEL;

  const read = fixPrintedNumbers(drafts).flatMap((draft): DraftItem[] => {
    if (draft.kind === "FIGURE") return [tableFromLayer(draft)];
    if (inAppendix(draft) && draft.kind === "CONTENT") {
      const rows = tableRows(draft.lines);
      if (rows !== null) {
        const asTable: DraftItem = { ...draft, kind: "FIGURE", metadata: { ...draft.metadata, figureKind: "vector", widthFraction: 1, tableRows: rows.map((row) => row.join("\t")) } };
        return [tableFromLayer(asTable)];
      }
      return [{ ...draft, kind: "FIGURE", needsMath: false, latex: null, metadata: { ...draft.metadata, figureKind: "raster", widthFraction: 1 } }];
    }
    if (draft.kind === "CONTENT" || draft.kind === "EXAMPLE") {
      const whole = relatex(draft, tools, furnitureSpan);
      return whole.needsMath ? (splitRuns(draft, tools, furnitureSpan) ?? [whole]) : [whole];
    }
    if (draft.kind === "QUESTION" || draft.kind === "ITEM") return [relatex(draft, tools, furnitureSpan)];
    return [draft];
  });

  let chapter = "";
  /** O código N.M de cada bloco de problemas: o da seção "Problemas e Complementos", ou o da seção que o contém. */
  const groupCode = new Map<string, string>();
  return restampKeys(read, (draft, at) => {
    if (draft.kind === "CHAPTER") {
      chapter = CHAPTER_OF(draft);
      return draft.number === null ? `CHAPTER:${draft.title ?? at.ordinal}` : `CHAPTER:${draft.number}`;
    }
    if (draft.kind === "SECTION") return `SECTION:${draft.number ?? `${chapter}.${at.ordinal}`}`;
    if (draft.kind === "SUBSECTION") return `SUBSECTION:${draft.number ?? `${at.parentKey}.${at.ordinal}`}`;
    if (draft.kind === "EXERCISE_GROUP") {
      const code = draft.number ?? /^(\d+\.\d+)\s/.exec(draft.title ?? "")?.[1] ?? at.parent?.number ?? `${chapter}.${at.ordinal}`;
      groupCode.set(draft.key, code);
      return `GROUP:${code}`;
    }
    if (draft.kind === "EXAMPLE") return `EXAMPLE:${draft.number ?? `${at.parentKey}.${at.ordinal}`}`;
    if (draft.kind === "QUESTION") return `QUESTION:${(at.parent && groupCode.get(at.parent.key)) ?? chapter}:${draft.number ?? at.ordinal}`;
    if (draft.kind === "ITEM") return `${at.parentKey}.${draft.number ?? at.ordinal}`;
    return `${draft.kind}:${at.parentKey ?? "ROOT"}:${at.ordinal}`;
  });
}

export const bookMorettinEstatisticaV1: CaptureProfile = {
  id: "book-morettin-estatistica-v1",
  version: 1,
  label: "Morettin e Bussab — Estatística Básica",
  documentKind: "BOOK",
  description:
    'A Estatística Básica de Morettin e Bussab (Saraiva, 6ª ed.) em PDF digital: capítulos, seções "N.M", exemplos, blocos "Problemas e Complementos" com os problemas numerados e as partes (a), (b)…, figuras e tabelas (as estatísticas do fim viram tabular pela camada de texto). A conta é refeita pela geometria dos glifos; só o que ela não explica vai à visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ITEM", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  /*
    A nota: as assinaturas do livro — "Capítulo" em 22 pt com o número em 32 pt, seção "N.M" em Futura Heavy e o bloco
    "Problemas e Complementos".
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (line.spans.some((s) => s.size >= 30 && /^\d{1,2}$/.test(s.text.trim())) && line.spans.some((s) => s.size >= 20 && /^Cap[íi]tulo$/.test(s.text.trim()))) aberturas++;
        else if (SECTION.test(text) && line.size >= 13 && isHeavy(line)) {
          secoes++;
          if (/problemas e complementos/i.test(text)) blocos++;
        }
      }
    }
    return {
      score: Math.min(1, (aberturas * 6 + secoes * 2 + blocos * 4) / (paginas * 2)),
      evidence: `${aberturas} aberturas de capítulo (22/32 pt), ${secoes} seções em Futura Heavy e ${blocos} blocos "Problemas e Complementos" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: (line) => /^Cap[íi]tulo\s*\d{1,2}$/.test(line.text.trim()) || (/^Problemas$/.test(line.text.trim()) && line.size >= 9.5) || (/^\d{1,2}\.\d{1,2}\s+\p{L}/u.test(line.text.trim()) && line.size >= 13 && isHeavy(line)),
  singleColumn: true,
  decodeSpanText: decodeMorettinText,
  zones: zonesOf,
  refineDrafts: refine,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Estatística Básica de Morettin e Bussab em PDF digital, em português: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo resolvido (EXAMPLE), bloco "Problemas e Complementos" (EXERCISE_GROUP), problema numerado (QUESTION) e suas partes (a), (b) (ITEM).',
    ),
};
