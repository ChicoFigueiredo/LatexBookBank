import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import { decodeDevoreText } from "../estat-symbols";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { splitBands, unshiftRegions } from "./estat-bands";
import { firstBigText, refineEstat, skipZone, stripPrefix, withoutLines } from "./estat-kit-larson-devore";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-devore-estatistica-v1` — *Probabilidade e Estatística para Engenharia e Ciências*, de Jay L. Devore (Cengage, 2010),
 * lido do **PDF digital** (QuarkXPress, Acrobat Distiller; Times de 11 pt para o texto, Frutiger para os títulos).
 *
 * O livro: capítulo (o número em Frutiger ultra-black de 48 pt e o título em 24 pt), seção "N.M" (14 pt), subtítulo (12 pt),
 * "Exemplo N.M" (Frutiger bold de 10 pt, fechado por um quadrado preto), a lista "Exercícios Seção N.M (a–b)" — o número em Times
 * bold de 10 pt, em duas colunas — e os "Exercícios Suplementares (a–b)" no fim do capítulo. **A numeração dos exercícios é do
 * capítulo**: continua de uma seção para a seguinte (1–9, 10–32, …) e só recomeça no capítulo seguinte.
 *
 * A **chave** do exercício é `QUESTION:<lista>:<número>` (`estat-kit-larson-devore.ts`): a lista é a seção ("1.2") ou "1.S" (suplementares).
 * As respostas dos ímpares (pp. 680–699, "Respostas dos Exercícios de Numeração Ímpar") são outra varredura
 * (`book-devore-estatistica-respostas-v1`, ADR 0017) e só trazem capítulo e número: por isso o `originalLabel` da lista é
 * "Capítulo N" (o plano de respostas casa pelo rótulo da lista, e o número é único no capítulo).
 *
 * A fonte de matemática (`MathematicalPi-*`, `MathPi*`) usa o nome de glifo `H<n>` do Distiller, e a tabela do Stewart a decodifica
 * (`estat-symbols.ts`). A conta empilhada, o somatório e a raiz vão à visão (`estat-render.ts`).
 */

const first = (line: TextLine) => line.spans[0];
const family = (line: TextLine) => stripPrefix(first(line)?.fontName ?? "");
const isFrutigerBlack = (line: TextLine) => /^Frutiger-(?:Black|UltraBlack)/.test(family(line));
const isTimesBold = (line: TextLine) => /^Times-Bold$/.test(family(line));

const SECTION = /^(\d{1,2})\.(\d{1,2})\s+(\S.*)$/;
const EXERCISES = /^Exerc[ií]cios\s+Se[çc][ãa]o\s+(\d{1,2}\.\d{1,2})\s*\((\d+)\s*[–-]\s*(\d+)\)/;
// "Exercícios Suplementares" vem em Frutiger Light e, em alguns capítulos, com "s" minúsculo ("Exercícios suplementares (90–116)").
const SUPPLEMENTARY = /^Exerc[ií]cios\s+Suplementares\s*\((\d+)\s*[–-]\s*(\d+)\)/i;
const isFrutiger = (line: TextLine) => /^Frutiger/.test(family(line));
const QUESTION_NUMBER = /^(\d{1,3})\.(?:\s*[a-h]\.)?$/;
const SEEN = new WeakMap<object, Set<number>>();

const chapterNumber = (context: WalkContext): string => context.open.find((element) => element.kind === "CHAPTER")?.number ?? "0";

function prepare(pages: readonly PageModel[]): PageModel[] {
  return withoutLines(pages, (line) => /\.qxd\b/.test(line.text) || (line.y0 < 42 && line.size <= 8.5)).map(splitBands);
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const opener = pages.find((page) => page.lines.some((line) => line.size >= 40 && isFrutigerBlack(line) && /^\d{1,2}$/.test(line.text.trim())));
  const firstPage = pages[0]?.pageNumber ?? 1;
  if (opener && opener.pageNumber > firstPage) zones.push({ label: "Capa e introdução", from: firstPage, skip: true });
  if (opener) zones.push({ label: "Texto", from: opener.pageNumber });
  const after = opener?.pageNumber ?? 0;
  zones.push(...skipZone("Respostas dos exercícios", firstBigText(pages, /^Respostas dos Exerc[ií]cios$/i, 18, after)));
  zones.push(...skipZone("Índice", firstBigText(pages, /^[ÍI]ndice$/i, 18, after)));
  return zones;
}

function supplementaryGroup(chapter: string, found: RegExpExecArray): AnchorMatch {
  return {
    kind: "EXERCISE_GROUP",
    label: `Capítulo ${chapter}`,
    number: chapter,
    title: `Exercícios Suplementares (${found[1]}–${found[2]})`,
    extent: "heading",
    lines: 1,
    confidence: { pattern: 0.95, typography: 0.95 },
    evidence: ["lista dos exercícios suplementares do capítulo"],
    metadata: { exercise: `${chapter}.S`, firstNumber: Number.parseInt(found[1]!, 10), lastNumber: Number.parseInt(found[2]!, 10) },
    closes: ["SUBSECTION", "EXAMPLE", "EXERCISE_GROUP"],
  };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const lead = first(line);
  if (!lead) return null;
  const text = line.text.trim();
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  // O capítulo: o número em 48 pt e o título em 24 pt, nas linhas de baixo.
  if (isFrutigerBlack(line) && lead.size >= 40 && /^\d{1,2}$/.test(text)) {
    const parts: string[] = [];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || !isFrutigerBlack(next) || next.size < 20 || next.size > 30) break;
      parts.push(next.text.trim());
    }
    return {
      kind: "CHAPTER",
      label: `Capítulo ${text}`,
      number: String(Number.parseInt(text, 10)),
      title: parts.join(" ") || null,
      extent: "heading",
      lines: 1 + parts.length,
      confidence: { pattern: 0.95, typography: 0.98 },
      evidence: ["abertura de capítulo: o número em Frutiger de 48 pt e o título em 24 pt"],
    };
  }

  if (isFrutiger(line) && !isFrutigerBlack(line)) {
    const supplementary = SUPPLEMENTARY.exec(text);
    if (supplementary) return supplementaryGroup(chapterNumber(context), supplementary);
  }

  if (isFrutigerBlack(line)) {
    const chapter = chapterNumber(context);
    const exercises = EXERCISES.exec(text);
    if (exercises) {
      return {
        kind: "EXERCISE_GROUP",
        label: `Capítulo ${chapter}`,
        // O número do grupo é o capítulo: a numeração do Devore é do capítulo, e a resposta do fim do livro só traz capítulo e número.
        number: chapter,
        title: `Exercícios Seção ${exercises[1]} (${exercises[2]}–${exercises[3]})`,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.95 },
        evidence: [`lista "Exercícios Seção ${exercises[1]}"`],
        metadata: { exercise: exercises[1]!, firstNumber: Number.parseInt(exercises[2]!, 10), lastNumber: Number.parseInt(exercises[3]!, 10) },
        closes: ["SUBSECTION", "EXAMPLE", "EXERCISE_GROUP"],
      };
    }
    const supplementary = SUPPLEMENTARY.exec(text);
    if (supplementary) return supplementaryGroup(chapter, supplementary);
    if (lead.size >= 13 && lead.size <= 15) {
      const section = SECTION.exec(text);
      if (section) {
        const parts = [section[3]!];
        for (let offset = 1; offset <= 2; offset++) {
          const next = context.peek(offset);
          if (!next || next.pageNumber !== line.pageNumber || !isFrutigerBlack(next) || next.size < 13 || next.size > 15 || /^\d/.test(next.text.trim())) break;
          parts.push(next.text.trim());
        }
        return {
          kind: "SECTION",
          label: `${section[1]}.${section[2]}`,
          number: `${section[1]}.${section[2]}`,
          title: parts.join(" "),
          extent: "heading",
          lines: parts.length,
          confidence: { pattern: 0.95, typography: 0.95 },
          evidence: ['seção "N.M" em Frutiger black de 14 pt'],
          closes: ["EXERCISE_GROUP", "SUBSECTION", "EXAMPLE"],
        };
      }
    }
    if (lead.size >= 11.5 && lead.size <= 14.5 && text.length <= 90 && !/^\d/.test(text) && !/^Figura|^Tabela|^Exerc/.test(text)) {
      return {
        kind: "SUBSECTION",
        label: null,
        number: null,
        title: text,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.85, typography: 0.9 },
        evidence: [`subtítulo em Frutiger black de ${lead.size.toFixed(0)} pt`],
        closes: ["SUBSECTION", "EXAMPLE", "EXERCISE_GROUP"],
      };
    }
  }

  // "Exemplo 1.3": Frutiger bold de 10 pt.
  if (/^Frutiger-Bold$/.test(family(line)) && Math.abs(lead.size - 10) < 0.6) {
    const example = /^Exemplo\s+(\d{1,2}\.\d{1,3})$/.exec(text);
    if (example) {
      return {
        kind: "EXAMPLE",
        label: `Exemplo ${example[1]}`,
        number: example[1]!,
        title: null,
        extent: "block",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.92 },
        evidence: ['rótulo "Exemplo N.M" em Frutiger bold de 10 pt'],
        closes: ["EXAMPLE"],
      };
    }
  }

  // O exercício: o número em Times bold de 10 pt dentro de uma lista; vale o número que a lista ainda não viu e que cabe na faixa dela.
  if (inGroup && isTimesBold(line) && lead.size >= 8.6 && lead.size <= 11.6) {
    const m = QUESTION_NUMBER.exec(lead.text.trim());
    if (m) {
      const number = Number.parseInt(m[1]!, 10);
      const group = context.open.find((element) => element.kind === "EXERCISE_GROUP")!;
      const lo = Number(group.metadata["firstNumber"] ?? 1);
      const hi = Number(group.metadata["lastNumber"] ?? 999);
      const seen = SEEN.get(group) ?? SEEN.set(group, new Set<number>()).get(group)!;
      if (!seen.has(number) && number >= lo && number <= hi) {
        seen.add(number);
        return {
          kind: "QUESTION",
          label: `${number}.`,
          number: String(number),
          title: null,
          extent: "until-boundary",
          lines: 1,
          confidence: { pattern: 0.92, layout: 0.9, continuity: 0.9 },
          evidence: ["número em Times bold de 10 pt, em duas colunas"],
          closes: ["QUESTION"],
        };
      }
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

export const bookDevoreEstatisticaV1: CaptureProfile = {
  id: "book-devore-estatistica-v1",
  version: 1,
  label: "Devore — Probabilidade e Estatística",
  documentKind: "BOOK",
  description:
    'A Probabilidade e Estatística para Engenharia e Ciências de Jay L. Devore (Cengage), lida do PDF digital: capítulos, seções "N.M" com a teoria e os exemplos como corpo, listas "Exercícios Seção N.M" e os suplementares, cada número uma questão (as partes "a." viram "(a)" no enunciado), figuras e tabelas. A numeração dos exercícios continua dentro do capítulo.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let secoes = 0;
    let itens = 0;
    let simbolos = 0;
    for (const page of sample) {
      if (page.lines.some((line) => isFrutigerBlack(line) && /^\d{1,2}\.\d{1,2}\s/.test(line.text.trim()))) secoes++;
      itens += page.lines.filter((line) => isTimesBold(line) && QUESTION_NUMBER.test(first(line)!.text.trim())).length;
      if (page.lines.some((line) => line.spans.some((s) => /^MathematicalPi|^MathPi/.test(stripPrefix(s.fontName))))) simbolos++;
    }
    return {
      score: Math.min(1, (secoes * 3 + Math.min(itens, paginas * 6) / 3 + simbolos) / (paginas * 2.5)),
      evidence: `${secoes} títulos de seção em Frutiger black de 14 pt, ${itens} itens numerados em Times bold e ${simbolos} páginas com a fonte MathematicalPi em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  decodeSpanText: decodeDevoreText,
  zones: zonesOf,
  prepare,

  refineDrafts(drafts, context) {
    const byPage = new Map<number, Graphic[]>();
    for (const g of context.full?.graphics ?? context.doc.graphics) (byPage.get(g.pageNumber) ?? byPage.set(g.pageNumber, []).get(g.pageNumber)!).push(g);
    return refineEstat(drafts.map(unshiftRegions), context, {
      profileId: "book-devore-estatistica-v1",
      visionItem: "estat-item",
      visionText: "estat-teoria",
      graphicsOf: (page) => byPage.get(page) ?? [],
    });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Probabilidade e Estatística para Engenharia e Ciências de Devore em PDF digital, em português: capítulo (CHAPTER), seção "N.M" (SECTION), subtítulo (SUBSECTION), exemplo (EXAMPLE), lista de exercícios (EXERCISE_GROUP) e item numerado (QUESTION).',
    ),
};
