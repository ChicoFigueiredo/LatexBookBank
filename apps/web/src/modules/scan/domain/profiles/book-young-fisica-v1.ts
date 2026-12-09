import type { AnchorMatch, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { alglinProfile, type AlglinSpec } from "./alglin-layout";
import { isExampleEnd, prepareYoung, youngReasons } from "./young-kit";

/**
 * `book-young-fisica-v1` — *Sears and Zemansky's University Physics with Modern Physics* (Young e Freedman, 13ª ed., Pearson),
 * 1.598 páginas, PDF digital em inglês (Times, Eurostile Bold Condensed, `WWDOC08` e as fontes de símbolo). O layout comum está em
 * `alglin-layout.ts`, e o que é do livro em `young-kit.ts` (marca d'água, faixas da página, motivos de visão).
 *
 * **A chave de casamento** (o que o ajudante do *Solutions Manual* usa para ligar a resolução à questão): o livro numera os
 * exercícios e problemas **por capítulo, sem recomeçar por seção** — "2.15" é o item 15 do capítulo 2, e os Exercises, os Problems e
 * os Challenge Problems de um capítulo seguem a mesma contagem. Então:
 *
 *     grupo   = o capítulo ("2")                    `originalLabel` do grupo; as três listas (Exercises, Problems, Challenge) levam "2"
 *     número  = o do item dentro do capítulo ("15")   `number` da questão; o rótulo impresso ("2.15") fica em `originalLabel`
 *     chave   = `QUESTION:2:15`
 *
 * Fora dessa contagem, com grupo próprio (e número recomeçando em 1):
 *
 *     `2.Q`   as Discussion Questions ("Q2.1" → `QUESTION:2.Q:1`)
 *     `2.BP`  o Bridging Problem do capítulo, sem número impresso → `QUESTION:2.BP:1`
 *
 * O resto também tem chave de livro: `CHAPTER:2`, `SECTION:2.1`, `EXAMPLE:2.3` (os exemplos são numerados por capítulo),
 * `EXAMPLE:2.4:PSS2.1` (o Problem-Solving Strategy).
 *
 * Estrutura que o perfil reconhece (medida no PDF real):
 *
 *     2 (88 pt) + MOTION ALONG A STRAIGHT LINE (21 pt)   abertura do capítulo
 *     2.1 Displacement, Time, and Average Velocity       seção (Eurostile Bold Condensed, 15 pt)
 *     Finding Velocity on an x-t Graph                   subseção (12 pt)
 *     Example 2.1 Average and instantaneous velocities   exemplo (11 pt); fecha na régua verde de largura inteira
 *     CHAPTER 2 SUMMARY                                  fora do escopo (resumo, até o Bridging Problem)
 *     BRIDGING PROBLEM / DISCUSSION QUESTIONS / EXERCISES / PROBLEMS / CHALLENGE PROBLEMS   as listas
 *     2.13 •• The Fastest Car!                           item: número (Eurostile Bold Condensed) + pontos de dificuldade + título em negrito
 *     Answers                                            as respostas dos Test Your Understanding: fora do escopo
 *
 * As respostas dos ímpares (pp. 1557–1570) são outra varredura (`book-young-fisica-respostas-v1`, ADR 0017). Fora do escopo:
 * a abertura do livro, os apêndices, o índice.
 */

const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const EXAMPLE = /^Example\s+(\d{1,2}\.\d{1,2})\s*(.*)$/;
const STRATEGY = /^Problem-Solving Strategy\s+(\d{1,2}\.\d{1,2})\s*(.*)$/;
const ITEM = /^(\d{1,2})\.(\d{1,3})$/;
const DISCUSSION = /^Q(\d{1,2})\.(\d{1,3})$/;
const LISTS: Readonly<Record<string, { code: (chapter: string) => string; title: string }>> = {
  EXERCISES: { code: (chapter) => chapter, title: "Exercises" },
  PROBLEMS: { code: (chapter) => chapter, title: "Problems" },
  "CHALLENGE PROBLEMS": { code: (chapter) => chapter, title: "Challenge Problems" },
  "DISCUSSION QUESTIONS": { code: (chapter) => `${chapter}.Q`, title: "Discussion Questions" },
};

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();
const isCondensed = (line: TextLine): boolean => /BoldCondensed/i.test(line.spans[0]?.fontName ?? line.fontName);
/** O número da seção ("2.1") vem em Eurostile Bold Extended Two de 12 pt e o título em Condensed de 15: qualquer trecho condensado vale. */
const hasCondensed = (line: TextLine): boolean => line.spans.some((span) => /BoldCondensed/i.test(span.fontName));
const between = (value: number, low: number, high: number): boolean => value >= low && value <= high;

/** O algarismo de abertura do capítulo: 88 pt, sozinho, no alto da página. */
const isOpenerDigit = (line: TextLine): boolean => line.size >= 80 && /^\d{1,2}$/.test(textOf(line));
const isOpenerTitle = (line: TextLine): boolean => between(line.size, 20, 22) && /ExtendedTwo/i.test(line.fontName) && line.x0 < 100;
const isOpener = (page: PageModel): boolean => page.lines.some(isOpenerDigit);

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find(isOpener);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: "Abertura do livro", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const after = (page: PageModel): boolean => page.pageNumber > opener.pageNumber;
  const appendix = sorted.find((page) => after(page) && page.lines.some((line) => line.size >= 14 && /^APPENDIX\s+[A-F]$/.test(textOf(line))));
  const answers = sorted.find((page) => after(page) && page.lines.some((line) => line.size >= 14 && /^ANSWERS TO ODD-NUMBERED$/.test(textOf(line))));
  if (appendix) zones.push({ label: "Apêndices", from: appendix.pageNumber, skip: true });
  if (answers) zones.push({ label: "Respostas dos problemas ímpares", from: answers.pageNumber, skip: true, answersTo: "QUESTION" });
  return zones;
}

/** A abertura (o algarismo de 88 pt) fica no alto da página, na faixa que o motor trataria como cabeçalho: protegida. */
const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";
const sectionOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? chapterOf(context);

const seenNumbers = new WeakMap<object, Set<string>>();

function dropped(label: string, closes: readonly ScanKind[], extent: AnchorMatch["extent"] = "until-boundary"): AnchorMatch {
  return { kind: "CONTENT", label: null, number: null, title: null, extent, lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: [label], metadata: { dropped: 1 }, closes };
}

function groupMatch(code: string, title: string, evidence: string): AnchorMatch {
  return { kind: "EXERCISE_GROUP", label: code, number: code, title, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [evidence], closes: ["EXERCISE_GROUP", "QUESTION", "EXAMPLE", "SUBSECTION", "CONTENT"] };
}

function questionMatch(context: WalkContext, code: string, number: string, label: string, evidence: string): AnchorMatch | null {
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (!group) return null;
  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  const scope = chapter?.anchor ?? group.anchor;
  const seen = seenNumbers.get(scope) ?? new Set<string>();
  seenNumbers.set(scope, seen);
  const mark = `${code}:${number}`;
  if (seen.has(mark)) return null;
  seen.add(mark);
  return {
    kind: "QUESTION",
    label,
    number,
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.92, continuity: 0.9, layout: 0.9 },
    evidence: [evidence],
    closes: ["QUESTION"],
  };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);
  const first = line.spans[0];
  const condensedBold = isCondensed(line) && line.bold;

  if (isExampleEnd(line)) return dropped("régua que fecha o exemplo", ["EXAMPLE"], "heading");

  // A abertura do capítulo: o título de 21 pt abre; o algarismo de 88 pt dá o número e sai.
  if (isOpenerDigit(line)) return dropped("algarismo de abertura do capítulo", [], "heading");
  if (isOpenerTitle(line)) {
    const previous = context.doc.lines[line.order - 1];
    if (previous && previous.pageNumber === line.pageNumber && isOpenerTitle(previous)) return null;
    const digit = context.doc.lines.find((other) => other.pageNumber === line.pageNumber && isOpenerDigit(other));
    if (!digit) return null;
    const parts = [text];
    let lines = 1;
    for (let offset = 1; offset <= 2; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !isOpenerTitle(next)) break;
      parts.push(textOf(next));
      lines++;
    }
    const number = textOf(digit);
    return { kind: "CHAPTER", label: `Chapter ${number}`, number, title: parts.join(" ").replace(/\s+/g, " "), extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.95 }, evidence: ["abertura do capítulo: algarismo de 88 pt e título de 21 pt"] };
  }

  // O que encerra a parte do texto e não entra: o resumo e as respostas dos Test Your Understanding.
  if (/^CHAPTER\s+\d{1,2}\s+SUMMARY$/.test(text) && line.size >= 14) return dropped("resumo do capítulo, fora do escopo", ["SECTION", "SUBSECTION", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "CONTENT"]);
  if (condensedBold && between(line.size, 13.5, 14.5) && text === "Answers") return dropped("respostas dos Test Your Understanding, fora do escopo", ["SECTION", "SUBSECTION", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "CONTENT"]);
  if (condensedBold && between(line.size, 13.5, 14.5) && text === "Problems") return dropped("faixa azul \"Problems\"", ["EXERCISE_GROUP", "QUESTION", "CONTENT"]);
  if (condensedBold && /^SOLUTION GUIDE$/.test(text)) return dropped("o guia de solução do Bridging Problem não é enunciado", ["EXERCISE_GROUP", "QUESTION"]);

  // As listas do fim do capítulo.
  if (condensedBold && between(line.size, 11, 12.2) && LISTS[text] !== undefined) {
    const list = LISTS[text]!;
    return groupMatch(list.code(chapterOf(context)), list.title, `lista "${text}" do capítulo ${chapterOf(context)}`);
  }
  if (condensedBold && between(line.size, 10.5, 12) && /^BRIDGING PROBLEM\b/.test(text)) {
    return groupMatch(`${chapterOf(context)}.BP`, "Bridging Problem", "Bridging Problem do capítulo");
  }
  // O enunciado do Bridging Problem: a primeira linha de texto depois do título (a de baixo dele, na coluna da esquerda).
  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  if (group?.number?.endsWith(".BP") && !open.includes("QUESTION") && between(line.size, 8.5, 9.6) && /Times/i.test(line.fontName)) {
    const match = questionMatch(context, group.number, "1", "BP", "enunciado do Bridging Problem");
    if (match) return match;
  }

  // Os cabeçalhos "Section 2.1 …" dentro de Exercises/Problems separam os itens por seção: não são itens.
  if (condensedBold && between(line.size, 9.5, 10.6) && /^Section\s+\d{1,2}\.\d{1,2}\b/.test(text)) return dropped("seção dentro da lista de exercícios", ["QUESTION"], "heading");

  // Os itens: o número em Eurostile Bold Condensed de 9 pt, depois os pontos de dificuldade.
  if (group !== undefined && first !== undefined && between(first.size, 8.5, 9.5) && /BoldCondensed/i.test(first.fontName)) {
    const number = first.text.trim();
    const item = ITEM.exec(number);
    if (item && item[1] === chapterOf(context) && !group.number?.includes(".")) {
      return questionMatch(context, group.number!, String(Number.parseInt(item[2]!, 10)), number, 'item numerado "N.M" na margem da coluna');
    }
    const discussion = DISCUSSION.exec(number);
    if (discussion && discussion[1] === chapterOf(context) && group.number?.endsWith(".Q")) {
      return questionMatch(context, group.number, String(Number.parseInt(discussion[2]!, 10)), number, 'questão de discussão "QN.M"');
    }
  }

  // Seção, subseção, exemplo e estratégia: Eurostile Bold Condensed.
  if (line.bold && hasCondensed(line) && between(line.size, 14.2, 15.6)) {
    const section = SECTION.exec(text);
    if (section && open.includes("CHAPTER")) {
      const parts = [section[2]!];
      let lines = 1;
      const next = context.peek(1);
      if (next && next.pageNumber === line.pageNumber && hasCondensed(next) && next.bold && between(next.size, 14.2, 15.6) && !SECTION.test(textOf(next)) && next.y0 - line.y0 < 22) {
        parts.push(textOf(next));
        lines++;
      }
      return {
        kind: "SECTION",
        label: section[1]!,
        number: section[1]!,
        title: parts.join(" "),
        extent: "heading",
        lines,
        confidence: { pattern: 0.95, typography: 0.92 },
        evidence: ['seção "N.M" em Eurostile Bold Condensed de 15 pt'],
        closes: ["EXAMPLE", "QUESTION", "EXERCISE_GROUP", "SUBSECTION", "CONTENT"],
      };
    }
  }
  if (condensedBold && between(line.size, 10.5, 11.6)) {
    const example = EXAMPLE.exec(text);
    if (example) {
      return { kind: "EXAMPLE", label: `Example ${example[1]}`, number: example[1]!, title: example[2] ?? null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['rótulo "Example N.M" em Eurostile Bold Condensed'], closes: ["QUESTION", "EXERCISE_GROUP", "EXAMPLE", "CONTENT"] };
    }
    const strategy = STRATEGY.exec(text);
    if (strategy) {
      return {
        kind: "EXAMPLE",
        label: `Problem-Solving Strategy ${strategy[1]}`,
        number: `PSS${strategy[1]}`,
        title: strategy[2] ?? null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.9 },
        evidence: ['rótulo "Problem-Solving Strategy N.M"'],
        closes: ["QUESTION", "EXERCISE_GROUP", "EXAMPLE", "CONTENT"],
      };
    }
  }
  if (condensedBold && between(line.size, 11.6, 12.6) && !open.includes("EXERCISE_GROUP") && open.includes("CHAPTER") && /^\p{Lu}/u.test(text) && text.length >= 6 && !/^(?:Chapter Opening Question|Test Your Understanding)/.test(text)) {
    return { kind: "SUBSECTION", label: null, number: null, title: text, extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ["subtítulo em Eurostile Bold Condensed de 12 pt"], closes: ["EXAMPLE", "CONTENT"] };
  }

  // Test Your Understanding e CAUTION: parágrafos de 9 pt com rótulo próprio, no corpo do texto.
  if (!open.includes("EXAMPLE") && !open.includes("EXERCISE_GROUP") && (open.includes("SECTION") || open.includes("CHAPTER"))) {
    const head = line.spans[0]?.text.trim() ?? "";
    if (/Eurostile-Bold$/i.test(first?.fontName ?? "") && /^Test Your Understanding of Section/.test(text) && between(line.size, 8.5, 9.5)) {
      return { kind: "CONTENT", label: null, number: null, title: "Test Your Understanding", extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.85 }, evidence: ["pergunta Test Your Understanding da seção"] };
    }
    if (/BoldCondensed/i.test(first?.fontName ?? "") && head === "CAUTION" && between(line.size, 8.5, 9.5)) {
      return { kind: "CONTENT", label: null, number: null, title: "Caution", extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.85 }, evidence: ["caixa CAUTION"] };
    }
  }

  // O texto corrido da seção: Times de 10 pt; o parágrafo novo abre depois de um vão ou com recuo.
  if ((open.includes("SECTION") || open.includes("SUBSECTION") || open.includes("CHAPTER")) && !open.includes("EXERCISE_GROUP") && !open.includes("EXAMPLE") && between(line.size, 9.8, 10.4) && /Times/i.test(line.fontName)) {
    const previous = context.doc.lines[line.order - 1];
    const samePage = previous !== undefined && previous.pageNumber === line.pageNumber;
    const sameColumn = samePage && previous!.slot === line.slot;
    const previousText = previous === undefined ? "" : textOf(previous);
    const starts = !previous || (!sameColumn ? /[.?!:)]$/.test(previousText) || previous.size < 9.8 || previous.size > 10.4 : line.y0 - previous.y0 > 17 || (previous.x0 < line.x0 - 8 && line.x0 - previous.x0 < 22));
    if (starts && /^[\p{Lu}\d(“"‘']/u.test(text) && text.length >= 12) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.7, layout: 0.8 }, evidence: ["recuo ou vão antes da linha: abre um parágrafo de teoria"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE", "EXAMPLE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

const spec: AlglinSpec = {
  id: "book-young-fisica-v1",
  version: 1,
  label: "Young e Freedman — University Physics",
  description:
    'University Physics with Modern Physics (Young e Freedman, 13ª ed.), PDF digital em inglês: capítulos com algarismo de 88 pt, seções "N.M" e exemplos "Example N.M" em Eurostile Bold Condensed, listas Exercises/Problems/Challenge Problems numeradas por capítulo ("2.15"). A física (vetor, unidade, potência de dez) vai à visão; a chave da questão é capítulo + número.',
  prompts: { item: "young-item", teoria: "young-teoria", exemplo: "young-exemplo" },
  bookPrompt: 'The document is Young and Freedman\'s University Physics: chapter (CHAPTER), section "N.M" (SECTION), subsection (SUBSECTION), example (EXAMPLE), list Exercises/Problems/Challenge Problems/Discussion Questions (EXERCISE_GROUP) and item "N.M" (QUESTION).',
  extend: { topMargin: 50, bottomMargin: 38 },
  contains: CONTAINS,
  singleColumn: false,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let itens = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (isOpenerDigit(line)) aberturas++;
        else if (isCondensed(line) && between(line.size, 14.5, 15.6) && SECTION.test(text)) secoes++;
        else if (line.spans[0] !== undefined && /BoldCondensed/i.test(line.spans[0].fontName) && ITEM.test(line.spans[0].text.trim())) itens++;
      }
    }
    return { score: Math.min(1, (aberturas * 4 + secoes * 2 + itens) / (paginas * 1.5)), evidence: `${aberturas} aberturas, ${secoes} seções "N.M" e ${itens} itens "N.M" em ${paginas} páginas` };
  },
  classify,
  isProtected(line) {
    const first = line.spans[0];
    if (isExampleEnd(line) || isOpenerDigit(line) || isOpenerTitle(line)) return true;
    if (first !== undefined && /BoldCondensed/i.test(first.fontName) && (ITEM.test(first.text.trim()) || DISCUSSION.test(first.text.trim()))) return true;
    return isCondensed(line) && line.bold && (SECTION.test(textOf(line)) || EXAMPLE.test(textOf(line)) || LISTS[textOf(line)] !== undefined);
  },
  zones: zonesOf,
  prepare: prepareYoung,
  reasons: youngReasons,
  tidy: (drafts) => drafts.filter((draft) => draft.metadata["dropped"] !== 1),
  // O prompt do exercício leva o rótulo impresso ("2.15", "Q2.1"), e não só o número dentro do capítulo.
  finish: (drafts) =>
    drafts.map((draft) =>
      draft.kind === "QUESTION" && draft.metadata["visionPrompt"] === "young-item" && draft.originalLabel !== null && draft.originalLabel !== "BP"
        ? { ...draft, metadata: { ...draft.metadata, visionPrompt: `young-item:${draft.originalLabel}` } }
        : draft,
    ),
};

export const bookYoungFisicaV1 = alglinProfile(spec);
