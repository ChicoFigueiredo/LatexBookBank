import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { stripAccents } from "../text";
import { inkFigureGraphics } from "../ink-figures";
import { measureStyle, relativeSize } from "../typography";
import { rekey, withVisionCriterion } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-ross-v1` — *Probabilidade: Um Curso Moderno com Aplicações* (Sheldon Ross, 8ª ed., Bookman, 2010), PDF
 * **escaneado** com camada de OCR (ABBYY).
 *
 * O livro: capítulo ("Capítulo" em 14,6 pt e o título em 23,6 pt, sem o número na camada), seções com título em
 * negrito e sem número impresso na página, "Exemplo 2b" (a seção "2", a letra "b"), teoremas e proposições,
 * "RESUMO", e três blocos de exercícios por capítulo, numerados `capítulo.número` e cada um recomeçando em 1:
 *
 *     P  PROBLEMAS                              (as respostas dos selecionados ficam no fim do livro)
 *     T  EXERCÍCIOS TEÓRICOS
 *     A  PROBLEMAS DE AUTOTESTE E EXERCÍCIOS    (as soluções completas ficam no fim do livro)
 *
 * **A chave estável** é capítulo + bloco + número: `QUESTION:<capítulo>.<bloco>:<número>`, com o bloco P=1, T=2,
 * A=3 ("QUESTION:3.1:12" é o problema 3.12; "QUESTION:3.3:12" é o 3.12 do autoteste, que é outro). A letra da
 * subquestão vem depois ("QUESTION:3.1:12:a", "3.1.12.a" no acervo). O bloco é `GROUP:<capítulo>.<bloco>`, cujo
 * `originalLabel` ("3.1") é o que o plano de respostas e o de resoluções ligam ao exercício; o título do grupo é o
 * do livro ("Problemas"). O número impresso ("3.12") fica em `metadata.printed`, e o rótulo da questão é o número
 * dentro do bloco ("12."), porque o plano casa pelo número. O exemplo é `EXAMPLE:<capítulo>.<seção><letra>`.
 *
 * O bloco que a camada de OCR não leu como título (só "PROBLEMAS" aparece em todo capítulo) é achado pelo
 * recomeço da numeração: o `3.1` depois do `3.40` abre o bloco seguinte.
 *
 * A camada acerta as palavras e erra a matemática, e a visão lê o item que a camada não representa (`estat-kit-morgado-ross.ts`).
 */

const EXAMPLE = /^Exemplo\s+(\d{1,2})\s?([a-z])\b/i;
const PROBLEM = /^(\d{1,2})\.(\d{1,3})\s*(.*)$/;
const LETTER = /^\(([a-z])\)\s*(.*)$/i;
const THEORY = /^(Proposi[cç][aã]o|Teorema|Defini[cç][aã]o|Corol[aá]rio|Lema|Axioma|Lei)\s*(\d{1,2}\.\d{1,2})?\b/i;
const NUMBERED_SECTION = /^(\d{1,2})\.(\d{1,2})\.?\s+(\p{L}[\p{L} ,:'’()-]{2,80})$/u;

const fold = (line: TextLine) => stripAccents(line.text).normalize("NFC").replace(/[~]/g, "I").trim().toUpperCase();

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

/** O bloco de exercícios que o título anuncia: P (problemas), T (teóricos) ou A (autoteste). */
export function blockOf(upper: string): "P" | "T" | "A" | null {
  if (/^PROBLEMAS DE AUTOTESTE/.test(upper)) return "A";
  // "PROBLEMAS E EXERCÍCIOS / TEÓRICOS" (capítulos 9 e 10) é um bloco só, o dos problemas: a segunda linha do título não abre outro.
  if (/^PROBLEMAS E EXERC/.test(upper)) return "P";
  if (/^(EXERC[ÍI]CIOS TE.RICOS|TE.RICOS)$/.test(upper)) return "T";
  if (/^PROBLEMAS$/.test(upper)) return "P";
  return null;
}
/** Quanto o número pode pular dentro de um bloco e ainda ser o exercício seguinte. */
const MAX_JUMP = 12;
const BLOCK_NUMBER = { P: 1, T: 2, A: 3 } as const;
const BLOCK_TITLE = { P: "Problemas", T: "Exercícios teóricos", A: "Problemas de autoteste e exercícios" } as const;

const isBoldFace = (line: TextLine) => line.bold || /Bold/i.test(line.fontName);

const chapterNumberOf = (context: WalkContext): number => {
  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  return chapter?.number ? Number.parseInt(chapter.number, 10) : 0;
};

function classify(context: WalkContext): AnchorMatch | null {
  const { line, style } = context;
  const text = line.text.trim().normalize("NFC");
  const upper = fold(line);
  const ratio = relativeSize(line, style);

  // "Capítulo" em 14,6 pt, e o título logo abaixo em 23,6 pt; o número do capítulo não está na camada: é a sequência.
  if (/^CAP[ÍI]TULO$/.test(upper) && line.size >= 13) {
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 18) break;
      title.push(next.text.trim());
    }
    // O título do capítulo 10 ("Simulação") não está na camada de OCR: "Capítulo" sozinho, em corpo de título, ainda abre o capítulo.
    const previous = context.lastSibling("CHAPTER");
    const number = (previous?.number ? Number.parseInt(previous.number, 10) : 0) + 1;
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number: String(number),
      title: title.length > 0 ? title.join(" ") : `Capítulo ${number}`,
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: title.length > 0 ? 0.95 : 0.7, continuity: 0.9 },
      evidence: ['"Capítulo" em corpo de título', title.length > 0 ? "o nome logo abaixo" : "o nome não está na camada de OCR", "o número é a sequência dos capítulos"],
    };
  }

  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  const block = blockOf(upper);
  if (block !== null && line.size >= 10.5 && isBoldFace(line)) {
    const chapter = chapterNumberOf(context);
    return {
      kind: "EXERCISE_GROUP",
      label: `${chapter}.${BLOCK_NUMBER[block]}`,
      number: `${chapter}.${BLOCK_NUMBER[block]}`,
      title: /^PROBLEMAS E/.test(upper) ? "Problemas e exercícios teóricos" : BLOCK_TITLE[block],
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: [`bloco de exercícios: ${BLOCK_TITLE[block]}`],
      metadata: { block, ...(/^PROBLEMAS E/.test(upper) ? { combined: 1 } : {}) },
    };
  }

  const example = EXAMPLE.exec(text);
  if (example && isBoldFace(line)) {
    const chapter = chapterNumberOf(context);
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${example[1]}${example[2]!.toLowerCase()}`,
      number: `${chapter}.${example[1]}${example[2]!.toLowerCase()}`,
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.95, layout: 0.85 },
      evidence: ["\"Exemplo Na\" em negrito itálico, seguido da solução"],
    };
  }

  if (/^RESUMO$/.test(upper) && isBoldFace(line) && !inGroup) {
    return {
      kind: "SECTION",
      label: "Resumo",
      number: null,
      title: "Resumo",
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.85 },
      evidence: ["RESUMO do capítulo"],
    };
  }

  if (!inGroup && isBoldFace(line) && ratio >= 1.08 && line.size >= 11.2 && text.length >= 4 && text.length <= 90) {
    const numbered = NUMBERED_SECTION.exec(text);
    const letters = (text.match(/\p{L}/gu) ?? []).length;
    if (numbered || (letters / text.length >= 0.8 && !/^Solu[cç][aã]o\b/i.test(text) && !EXAMPLE.test(text) && !/[=∑∫]/.test(text))) {
      const rest: string[] = [];
      for (let offset = 1; offset <= 2; offset++) {
        const next = context.peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || !isBoldFace(next) || Math.abs(next.size - line.size) > 0.5 || next.y0 - context.peek(offset - 1)!.y1 > line.size) break;
        rest.push(next.text.trim());
      }
      const code = numbered ? `${Number.parseInt(numbered[1]!, 10)}.${Number.parseInt(numbered[2]!, 10)}` : null;
      return {
        kind: "SECTION",
        label: code,
        number: code,
        title: [numbered ? numbered[3]!.trim() : text, ...rest].join(" "),
        extent: "heading",
        lines: 1 + rest.length,
        confidence: { pattern: 0.8, typography: 0.85 },
        evidence: ["título em negrito, em corpo de título", `corpo ${ratio.toFixed(2)}× o do livro`],
      };
    }
  }

  const problem = PROBLEM.exec(text);
  if (problem && inGroup && !/^\p{Ll}/u.test(problem[3]!)) {
    const chapter = chapterNumberOf(context);
    const printedChapter = Number.parseInt(problem[1]!, 10);
    const number = Number.parseInt(problem[2]!, 10);
    const previous = context.lastSibling("EXERCISE");
    // A sequência mesma é decidida em `withBlocks`: a camada embaralha as colunas (o 4.12 vem antes do 4.9), e título de
    // página inteira dentro de duas colunas põe o fim dos problemas depois do começo dos teóricos.
    if (printedChapter === chapter && number >= 1 && number <= 250 && number !== Number.parseInt(previous?.number ?? "0", 10)) {
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.85, continuity: 0.8, typography: 0.85 },
        evidence: [`número ${printedChapter}.${number} do capítulo, no começo da linha`],
        metadata: { printed: `${printedChapter}.${number}` },
        closes: ["EXERCISE"],
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && context.open.at(-1)?.kind === "EXERCISE") {
    const exercise = context.open.at(-1)!;
    const previous = context.lastSibling("ITEM");
    // A letra "a" muitas vezes está na linha do número ("1.7 (a) De quantas…"): o item seguinte é o "b".
    const expected = previous?.number ? String.fromCharCode(previous.number.charCodeAt(0) + 1) : /\(a\)/i.test(exercise.anchor.text) ? "b" : "a";
    if (letter[1]!.toLowerCase() === expected) {
      return {
        kind: "ITEM",
        label: `(${letter[1]!.toLowerCase()})`,
        number: letter[1]!.toLowerCase(),
        title: null,
        extent: "paragraph",
        lines: 1,
        confidence: { pattern: 0.9, layout: 0.85 },
        evidence: ["letra entre parênteses, na sequência do exercício"],
      };
    }
  }

  const theory = THEORY.exec(text);
  if (theory && isBoldFace(line) && !inGroup) {
    const title = theory[2] ? `${theory[1]} ${theory[2]}` : theory[1]!;
    return {
      kind: "SUBSECTION",
      label: `${title}.`,
      number: theory[2] ?? null,
      title,
      extent: "paragraph",
      lines: 1,
      confidence: { pattern: 0.85, typography: 0.8 },
      evidence: [`item de teoria: ${title}`],
    };
  }
  return null;
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const style = measureStyle(pages.flatMap((page) => page.lines));
  const first = pages.find((page) => page.lines.some((line) => /^Cap[íi]tulo$/.test(line.text.trim()) && line.size >= 13 && relativeSize(line, style) >= 1.3));
  const answers = pages.find((page) => page.lines.some((line) => /^Respostas para Problemas$/i.test(line.text.trim()) && line.size >= 20));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, créditos, prefácio, sumário)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (answers) zones.push({ label: "Respostas, soluções e índice", from: answers.pageNumber, skip: true });
  return zones;
}

/**
 * O bloco de cada exercício, e se o "N.M" do começo da linha é mesmo o exercício M.
 *
 * Cada bloco (P, T, A) numera de 1 em diante, e a camada de OCR embaralha a leitura: a página com título de largura
 * inteira ("EXERCÍCIOS TEÓRICOS" no meio de duas colunas) põe o fim da coluna direita dos problemas (5.39) depois do começo dos
 * teóricos (5.1). Por isso o número decide: ele vai para o bloco do capítulo que está esperando exatamente esse número
 * (último + 1; o bloco corrente primeiro), depois para o que o pula de 1 a 3, e o `1` depois de um bloco com exercícios abre o
 * bloco seguinte. O "N.M" que nenhum bloco espera (uma referência no começo de linha, "5.5 para deduzir…") é só texto: o
 * rascunho some e os filhos dele passam ao exercício anterior. O bloco cujo título a camada não leu ganha um grupo
 * sintético, com a região do primeiro exercício; o título que chega depois de um grupo sintético do mesmo bloco só o confirma.
 */
function withBlocks(drafts: readonly DraftItem[]): DraftItem[] {
  const order = ["P", "T", "A"] as const;
  type Block = (typeof order)[number];
  interface State {
    group: DraftItem | null;
    last: number;
  }
  const out: DraftItem[] = [];
  const dropped = new Map<string, string | null>();
  let chapter = 0;
  let blocks = new Map<Block, State>();
  let current: Block = "P";
  let lastKept: DraftItem | null = null;
  let groupParent: string | null = null;

  const state = (block: Block): State => {
    let found = blocks.get(block);
    if (!found) blocks.set(block, (found = { group: null, last: 0 }));
    return found;
  };
  const syntheticFor = (block: Block, from: DraftItem, parentKey: string | null): DraftItem => {
    const code = `${chapter}.${BLOCK_NUMBER[block]}`;
    return {
      ...from,
      key: `GROUP:${code}`,
      parentKey,
      kind: "EXERCISE_GROUP",
      originalLabel: code,
      number: code,
      title: BLOCK_TITLE[block],
      text: BLOCK_TITLE[block],
      latex: null,
      needsMath: false,
      regions: from.regions.slice(0, 1),
      evidence: ["o título do bloco não está na camada de OCR; a numeração recomeçou em 1"],
      confidenceParts: { continuity: 0.85, layout: 0.6 },
      metadata: { block, synthetic: 1 },
      lines: [],
    };
  };

  for (const original of drafts) {
    // O filho de um rascunho que sumiu passa ao grupo corrente (ou ao exercício anterior), e segue o caminho do seu tipo.
    const draft: DraftItem =
      original.parentKey !== null && dropped.has(original.parentKey)
        ? { ...original, parentKey: dropped.get(original.parentKey) ?? state(current).group?.key ?? groupParent }
        : original;
    if (draft.kind === "CHAPTER") {
      chapter = draft.number ? Number.parseInt(draft.number, 10) : chapter;
      blocks = new Map();
      current = "P";
      lastKept = null;
      groupParent = draft.key;
      out.push(draft);
      continue;
    }
    if (draft.kind === "EXERCISE_GROUP") {
      const declared = draft.metadata["block"] as Block;
      const known = state(declared);
      const combinedHere = state(current).group?.metadata["combined"] === 1 && state(current).last === 0;
      if (known.group !== null || (declared === "T" && combinedHere)) {
        // O título confirma o grupo que já existe (sintético) ou é a segunda linha do título combinado.
        dropped.set(draft.key, null);
        if (known.group !== null) current = declared;
        continue;
      }
      // Os blocos de exercícios são do capítulo, e não da seção que estiver aberta (o RESUMO, no fim).
      known.group = groupParent === draft.parentKey ? draft : { ...draft, parentKey: groupParent };
      current = declared;
      out.push(known.group);
      continue;
    }
    if (draft.kind === "EXERCISE") {
      const number = draft.number ? Number.parseInt(draft.number, 10) : 0;
      const candidates: Block[] = [current, ...order.filter((block) => block !== current && state(block).group !== null)];
      let chosen: Block | null = candidates.find((block) => number === state(block).last + 1) ?? null;
      // Duas colunas embaralhadas e linhas que juntam as duas (o "4.9" some dentro da linha do "4.1") fazem o número pular.
      chosen ??= candidates.find((block) => number > state(block).last && number <= state(block).last + MAX_JUMP && state(block).last > 0) ?? null;
      if (chosen === null && number === 1 && state(current).last > 1) {
        // Os capítulos 9 e 10 só têm o bloco dos problemas e o do autoteste: depois do primeiro vem o autoteste.
        chosen = current === "P" && chapter >= 9 ? "A" : order[Math.min(order.indexOf(current) + 1, 2)]!;
      }
      if (chosen === null && state(current).last === 0 && number <= 3) chosen = current;
      if (chosen === null) {
        dropped.set(draft.key, lastKept?.key ?? draft.parentKey);
        continue;
      }
      const target = state(chosen);
      if (target.group === null) {
        target.group = syntheticFor(chosen, draft, groupParent);
        out.push(target.group);
      }
      if (chosen === current || state(current).last === 0 || number === 1) current = chosen;
      target.last = number;
      const kept = target.group.key !== draft.parentKey ? { ...draft, parentKey: target.group.key } : draft;
      lastKept = kept;
      out.push(kept);
      continue;
    }
    if (draft.kind === "ITEM" && lastKept !== null && draft.parentKey === null) {
      out.push({ ...draft, parentKey: lastKept.key });
      continue;
    }
    out.push(draft);
  }
  return out;
}

export const bookRossV1: CaptureProfile = {
  id: "book-ross-v1",
  version: 4,
  label: "Ross — Probabilidade: um curso moderno",
  documentKind: "BOOK",
  description:
    "Probabilidade: Um Curso Moderno com Aplicações (Ross, 8ª ed.), escaneado com camada de OCR: capítulo, seções, exemplos, proposições, e os três blocos de exercícios de cada capítulo (problemas, exercícios teóricos, autoteste), com a chave \"capítulo.bloco + número + letra\". O texto vem da camada; a visão lê só o item com sinal de matemática. As respostas e as soluções do fim têm perfis próprios.",
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  // A página é uma imagem só: o desenho (diagrama de Venn, gráfico, árvore, malha) está nos pixels, não em traços do PDF.
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let exemplos = 0;
    let capitulos = 0;
    let blocos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim();
        if (/^Exemplo\s+\d{1,2}\s?[a-z]$/i.test(text)) exemplos++;
        else if (/^Cap[íi]tulo$/.test(text) && line.size >= 13) capitulos++;
        else if (/^(PROBLEMAS|PROBLEMAS DE AUTOTESTE.*|RESUMO)$/.test(text)) blocos++;
      }
    }
    return {
      score: Math.min(1, (exemplos + capitulos * 4 + blocos * 3) / (paginas * 1.2)),
      evidence: `${exemplos} exemplos "Na", ${capitulos} aberturas de capítulo e ${blocos} blocos PROBLEMAS/RESUMO em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts) {
    // A página de abertura do capítulo tem a lista de seções num fundo pontilhado: a tinta a lê como desenho, mas não é figura.
    const openers = new Set(drafts.filter((draft) => draft.kind === "CHAPTER").map((draft) => draft.pageNumber));
    const blocked = withBlocks(drafts.filter((draft) => !(draft.kind === "FIGURE" && openers.has(draft.pageNumber))));
    const keyed = rekey(blocked, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return `SECTION:${draft.pageNumber}:${(draft.title ?? "").toLowerCase().replace(/[^\p{L}\d]+/gu, "-").slice(0, 40)}`;
      if (draft.kind === "EXAMPLE") return draft.number === null ? null : `EXAMPLE:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    return keyed.map((draft) => withVisionCriterion(draft, draft.kind === "EXERCISE" ? "estat-mr-item" : "estat-mr-teoria"));
  },

  isProtected(line, style) {
    const upper = fold(line);
    const ratio = relativeSize(line, style);
    return (
      (/^CAP[ÍI]TULO$/.test(upper) && line.size >= 13) ||
      blockOf(upper) !== null ||
      EXAMPLE.test(line.text.trim()) ||
      (ratio >= 1.08 && isBoldFace(line) && line.size >= 11.2 && line.text.trim().length <= 90 && (line.text.match(/\p{L}/gu) ?? []).length / Math.max(1, line.text.trim().length) >= 0.8)
    );
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Probabilidade: Um Curso Moderno com Aplicações: capítulo, seção, exemplo, item de teoria, blocos de exercícios (problemas, exercícios teóricos, autoteste) e exercício numerado capítulo.número com partes (a), (b)."),
};
