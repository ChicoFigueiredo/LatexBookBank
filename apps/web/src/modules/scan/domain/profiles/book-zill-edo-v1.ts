import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { stretchRegions, titleOf, withVisionAlways } from "./alglin-kit";
import { captionFigures, sortExercises } from "./edoesc-figures";
import { columnBands, foldCompact, isRunningHead, upperRatio } from "./edoesc-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-zill-edo-v1` — *Equações Diferenciais*, vol. 1 (Zill e Cullen, 3ª ed., Makron Books, caps. 1 a 7), PDF escaneado com uma
 * camada de OCR do ABBYY: a camada acerta a estrutura (o título, o "EXEMPLO N", o número do exercício) e perde a matemática, e as
 * letras dos títulos vêm partidas ("EX ERCÍCIO S"). A estrutura sai da camada, **toda a matemática vem da visão**.
 *
 * O livro: capítulo ("Capítulo" em corpo 13 e o título em 14,5), seção "2.2 VARIÁVEIS SEPARÁVEIS" (o número às vezes se perde:
 * "2 / TEORIA…", e o "1.2" vem numa caixa), "EXEMPLO N" (o número recomeça em cada seção), "N.M EXERCÍCIOS" no fim de cada seção,
 * "Capítulo N REVISÃO" e "Capítulo N EXERCÍCIOS DE REVISÃO". A lista de exercícios corre em DUAS COLUNAS pareadas (1 à esquerda, 2 à
 * direita), com instruções ("Nos Problemas 1-10, …") entre os grupos e problemas longos de largura inteira.
 *
 * **A chave estável** é o endereço do livro: `CHAPTER:<n>`, `SECTION:<n.m>` (a revisão do capítulo é `<n>.RE`), `GROUP:<seção>`,
 * `QUESTION:<seção>:<número>`, `EXAMPLE:<seção>:<n>`. As respostas dos ímpares (pp. 439–466 do livro) são
 * `book-zill-edo-respostas-v1`; o que vem depois do título "APÊNDICES" e os ensaios ficam de fora.
 */

const CHAPTER_TITLES: Readonly<Record<string, string>> = {
  "1": "Introdução às Equações Diferenciais",
  "2": "Equações Diferenciais de Primeira Ordem",
  "3": "Aplicações de Equações Diferenciais de Primeira Ordem",
  "4": "Equações Diferenciais Lineares de Ordem Superior",
  "5": "Aplicações de Equações Diferenciais de Segunda Ordem: Modelos Vibratórios",
  "6": "Equações Diferenciais com Coeficientes Variáveis",
  "7": "Transformada de Laplace",
};

/** As seções do sumário do volume 1: o número vem da sequência (o OCR perde o "2.1" e o "1.2"), o título, daqui. */
const SECTION_TITLES: Readonly<Record<string, string>> = {
  "1.1": "Terminologia e Definições Básicas",
  "1.2": "Alguns Modelos Matemáticos",
  "2.1": "Teoria Preliminar",
  "2.2": "Variáveis Separáveis",
  "2.3": "Equações Homogêneas",
  "2.4": "Equações Exatas",
  "2.5": "Equações Lineares",
  "2.6": "Equações de Bernoulli, Ricatti e Clairaut",
  "2.7": "Substituição",
  "2.8": "Método de Picard",
  "3.1": "Trajetórias Ortogonais",
  "3.2": "Aplicações de Equações Lineares",
  "3.3": "Aplicações de Equações Não-lineares",
  "4.1": "Teoria Preliminar",
  "4.2": "Construindo uma Segunda Solução a Partir de uma Solução Conhecida",
  "4.3": "Equações Lineares Homogêneas com Coeficientes Constantes",
  "4.4": "Coeficientes Indeterminados — Abordagem por Superposição",
  "4.5": "Operadores Diferenciais",
  "4.6": "Coeficientes Indeterminados — Abordagem por Anuladores",
  "4.7": "Variação dos Parâmetros",
  "5.1": "Movimento Harmônico Simples",
  "5.2": "Movimento Amortecido",
  "5.3": "Movimento Forçado",
  "5.4": "Circuitos Elétricos e Outros Sistemas Análogos",
  "6.1": "Equação de Cauchy-Euler",
  "6.2": "Revisão de Séries de Potências: Soluções por Séries de Potências",
  "6.3": "Soluções em Torno de Pontos Ordinários (Não-singulares)",
  "6.4": "Soluções em Torno de Pontos Singulares",
  "6.5": "Duas Equações Especiais",
  "7.1": "Transformada de Laplace",
  "7.2": "Transformada Inversa",
  "7.3": "Teoremas de Translação e Derivada de uma Transformada",
  "7.4": "Transformada de Derivadas, Integrais e Funções Periódicas",
  "7.5": "Aplicações",
  "7.6": "Função Delta de Dirac",
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "CONTENT", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "CONTENT", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const SECTION_SIZE = 10.9;
const COMPACT_EXERCISES = /^[^A-Z]{0,8}EXERC[IÍ]CIOS$/;
const COMPACT_REVIEW = /^CAP[IÍ]TULO[\dIl|]{0,2}REVIS[AÃ]O$/;
const COMPACT_REVIEW_EXERCISES = /^CAP[IÍ]TULO[\dIl|]{0,2}EXERC[IÍ]CIOSDEREVIS[AÃ]O$/;
const INSTRUCTION = /^N[OA]S?(PROBLEMAS?|EXERC[IÍ]CIOS?)\d/;
const NUMBERED = /^(\d{1,3})\s*[.)]\s*(\S.*)?$/;
/** "2 2 . v'": o OCR separa os algarismos de um número de dois dígitos. */
const SPLIT_NUMBER = /^(\d)\s(\d)\s*([.)])\s*(.*)$/;

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);
const chapterNumber = (context: WalkContext): number => Number.parseInt(openOf(context, "CHAPTER")?.number ?? "0", 10);

/** Os números de exercício de um bloco: o último aceito, para a janela de aceitação. */
function exerciseNumberOf(text: string): { number: number; rest: string } | null {
  const merged = SPLIT_NUMBER.test(text) ? text.replace(SPLIT_NUMBER, "$1$2$3 $4") : text;
  const match = NUMBERED.exec(merged);
  return match ? { number: Number.parseInt(match[1]!, 10), rest: match[2] ?? "" } : null;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.trim().normalize("NFC");
  const fold = foldCompact(text);
  const size = line.size;

  // O capítulo: "Capítulo" em corpo 13 e o título em caixa-alta, em corpo grande, logo abaixo.
  if (fold === "CAPITULO" && size >= 12) {
    const title: string[] = [];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 13.5 || upperRatio(next.text) < 0.7) break;
      title.push(next.text.trim());
    }
    const previous = context.lastSibling("CHAPTER");
    const number = String((previous?.number ? Number.parseInt(previous.number, 10) : 0) + 1);
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title: CHAPTER_TITLES[number] ?? titleOf(title.join(" ")),
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: 0.9, continuity: 0.9 },
      evidence: ['"Capítulo" em corpo de título, com o nome em caixa-alta logo abaixo', "o número é a sequência dos capítulos"],
    };
  }

  const chapter = chapterNumber(context);

  // "Capítulo 1 REVISÃO" e "Capítulo 1 EXERCÍCIOS DE REVISÃO": a revisão do capítulo é a seção `N.R`, e a lista dela o grupo.
  if (COMPACT_REVIEW.test(fold) && size >= 9.5) {
    const code = `${chapter}.RE`;
    return { kind: "SECTION", label: code, number: code, title: "Revisão do capítulo", extent: "heading", lines: 1, confidence: { pattern: 0.9, layout: 0.85 }, evidence: ["Capítulo N REVISÃO"] };
  }
  if (COMPACT_REVIEW_EXERCISES.test(fold) && size >= 9.5) {
    const code = `${chapter}.RE`;
    return { kind: "EXERCISE_GROUP", label: code, number: code, title: "Exercícios de revisão", extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, layout: 0.9 }, evidence: ["Capítulo N EXERCÍCIOS DE REVISÃO"], metadata: { exercise: code } };
  }

  // "2.2 EXERCÍCIOS": o bloco de exercícios da seção aberta.
  if (COMPACT_EXERCISES.test(fold) && size >= 9.5 && openOf(context, "SECTION")) {
    const code = openOf(context, "SECTION")!.number!;
    return { kind: "EXERCISE_GROUP", label: code, number: code, title: "Exercícios", extent: "until-boundary", lines: 1, confidence: { pattern: 0.95, layout: 0.9 }, evidence: ["N.M EXERCÍCIOS"], metadata: { exercise: code } };
  }

  // A seção: caixa-alta em corpo de título; o número é a sequência dentro do capítulo, o título, o do sumário.
  if (size >= SECTION_SIZE && upperRatio(text) >= 0.75 && fold.replace(/[^A-Z]/g, "").length >= 8 && chapter > 0 && !/EXERC[IÍ]CIOS/.test(fold)) {
    const previous = context.lastSibling("SECTION");
    const lastInChapter = previous?.number && previous.number.startsWith(`${chapter}.`) ? Number.parseInt(previous.number.split(".")[1]!, 10) : 0;
    const number = `${chapter}.${lastInChapter + 1}`;
    if (SECTION_TITLES[number] !== undefined && !/^\d+\.RE$/.test(previous?.number ?? "")) {
      // O título pode ocupar duas ou três linhas, no mesmo corpo e em caixa-alta.
      let extra = 0;
      for (let offset = 1; offset <= 3; offset++) {
        const next = context.peek(offset);
        const above = context.peek(offset - 1);
        if (!next || !above || next.pageNumber !== line.pageNumber || Math.abs(next.size - size) > 0.6 || upperRatio(next.text) < 0.7) break;
        if (next.y0 - above.y1 > size * 1.3 || /^\s*\d/.test(next.text)) break;
        extra++;
      }
      return {
        kind: "SECTION",
        label: number,
        number,
        title: SECTION_TITLES[number]!,
        extent: "heading",
        lines: 1 + extra,
        confidence: { pattern: 0.9, typography: 0.9, continuity: 0.9 },
        evidence: ["título de seção em caixa-alta, em corpo de título", "o número é a sequência das seções do capítulo"],
      };
    }
  }

  // O exemplo: "E X E M P L O 3" (o número às vezes se perde: é o seguinte).
  const example = /^EXEMPLO(\d{1,2})?$/.exec(fold);
  if (example && size >= 7 && size <= 9.5 && openOf(context, "SECTION")) {
    const previous = context.lastSibling("EXAMPLE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const printed = example[1] === undefined ? null : Number.parseInt(example[1], 10);
    const number = printed !== null && printed >= 1 && printed <= before + 3 ? printed : before + 1;
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${number}`,
      number: String(number),
      title: null,
      extent: "block",
      lines: 1,
      confidence: { pattern: 0.9, layout: 0.85 },
      evidence: ["EXEMPLO N em letras espaçadas"],
    };
  }

  const group = openOf(context, "EXERCISE_GROUP");
  if (group) {
    // A instrução do grupo ("Nos Problemas 1-10, classifique…") é um texto próprio, e fecha o exercício de cima.
    if (INSTRUCTION.test(fold)) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "paragraph", lines: 1, confidence: { pattern: 0.8, layout: 0.8 }, evidence: ["instrução de um grupo de exercícios"] };
    }
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const numbered = exerciseNumberOf(text);
    if (numbered && numbered.number >= 1 && numbered.number <= 400) {
      const { number } = numbered;
      // Os dois lados da lista se alternam (1, 2, 3…), e o OCR perde alguns: aceita o próximo, uma lacuna curta e o vizinho que subiu.
      const accepts = before === 0 ? number <= 12 : number > before - 3 && number !== before && number <= before + 12;
      if (accepts) {
        return {
          kind: "EXERCISE",
          label: `${number}.`,
          number: String(number),
          extent: "until-boundary",
          title: null,
          lines: 1,
          confidence: { pattern: 0.9, continuity: number === before + 1 ? 0.97 : 0.7, layout: 0.85 },
          evidence: ["número seguido de ponto, no bloco de exercícios", before === 0 ? "primeiro do bloco" : `segue o ${before}`],
        };
      }
    }
    // O número que o OCR não leu (a lista de problemas longos, de largura inteira): um parágrafo novo — respiro em cima, recuo da
    // margem, maiúscula, não é letra (a), (b) — conta como o seguinte. Só nas páginas sem a coluna da direita.
    const above = context.peek(-1);
    const gap = above && above.pageNumber === line.pageNumber ? line.y0 - above.y1 : 0;
    if (gap >= line.size * 0.5 && line.x0 <= context.columnLeft + 8 && /^\p{Lu}/u.test(text) && !/^\(?[a-z]\)/.test(text) && !hasRightColumn(context, line.pageNumber) && text.length > 12) {
      const number = before + 1;
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        extent: "until-boundary",
        title: null,
        lines: 1,
        confidence: { pattern: 0.55, continuity: 0.75, layout: 0.8 },
        evidence: ["o número não foi lido: parágrafo novo no bloco de exercícios", `conta como o ${number}`],
        metadata: { numberInferred: 1 },
      };
    }
  }
  return null;
}

const rightColumnCache = new WeakMap<PageModel, boolean>();
/** A página tem exercício numerado na coluna da direita (a lista pareada)? */
function hasRightColumn(context: WalkContext, pageNumber: number): boolean {
  const page = context.doc.pages.find((entry) => entry.pageNumber === pageNumber);
  if (!page) return false;
  const known = rightColumnCache.get(page);
  if (known !== undefined) return known;
  const value = page.lines.some((line) => line.x0 > page.width * 0.45 && line.x0 < page.width * 0.65 && exerciseNumberOf(line.text.trim().normalize("NFC")) !== null);
  rightColumnCache.set(page, value);
  return value;
}

/** A abertura (capa, sumário, prefácio), os ensaios e, do título "APÊNDICES" em diante, os apêndices e as respostas. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const ordered = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const isOpener = (page: PageModel) => page.lines.some((line) => foldCompact(line.text) === "CAPITULO" && Math.max(...line.spans.map((span) => span.size), 0) >= 12);
  const isEssay = (page: PageModel) => page.lines.some((line) => foldCompact(line.text) === "ENSAIO" && Math.max(...line.spans.map((span) => span.size), 0) >= 13);
  const isAppendix = (page: PageModel) => page.lines.some((line) => /^AP[EÊ]NDICES$/.test(foldCompact(line.text)) && Math.max(...line.spans.map((span) => span.size), 0) >= 13);
  const first = ordered.find(isOpener);
  const zones: DocumentZone[] = [];
  const start = ordered[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, tabelas, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  let skipping = false;
  for (const page of ordered) {
    if (first && page.pageNumber <= first.pageNumber) continue;
    if (isAppendix(page)) {
      zones.push({ label: "Apêndices e respostas", from: page.pageNumber, skip: true });
      break;
    }
    if (!skipping && isEssay(page)) {
      zones.push({ label: "Ensaio", from: page.pageNumber, skip: true });
      skipping = true;
    } else if (skipping && isOpener(page)) {
      zones.push({ label: "Texto", from: page.pageNumber });
      skipping = false;
    }
  }
  return zones;
}

const RUNNING_HEAD = /(Volume\s*[1Il]|Equa.{0,6}Diferenciais\s+Cap|Cap\.\s*[\dIl]\b)/;
const ANSWER_NOTE = /^As\s*resp.{0,8}stas\s*dos\s*exerc/i;

export const bookZillEdoV1: CaptureProfile = {
  id: "book-zill-edo-v1",
  version: 1,
  label: "Zill e Cullen — Equações Diferenciais (vol. 1)",
  documentKind: "BOOK",
  description:
    'Equações Diferenciais, volume 1 (Zill e Cullen, 3ª ed.), escaneada com camada de OCR: a camada dá a estrutura — capítulo, seção N.M, "EXEMPLO N", o bloco "N.M EXERCÍCIOS" em duas colunas pareadas e os exercícios de revisão —, e toda a matemática vem da visão. A chave é "seção + número". As respostas dos ímpares têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  prepare(pages) {
    // O cabeçalho corrente ("Equações Diferenciais Cap. 1 Volume 1") e o aviso das respostas não são texto do livro.
    return pages.map((page) => ({
      ...page,
      lines: page.lines.filter((line) => !isRunningHead(line, page, RUNNING_HEAD) && !ANSWER_NOTE.test(line.text.trim().normalize("NFC").replace(/\s+/g, " "))),
    }));
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let exemplos = 0;
    let exercicios = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const fold = foldCompact(line.text);
        if (/^EXEMPLO\d{0,2}$/.test(fold)) exemplos++;
        if (/^[\dIl|.,/]{0,4}EXERC[IÍ]CIOS$/.test(fold)) exercicios++;
      }
    }
    return { score: Math.min(1, (exemplos + exercicios * 3) / (paginas * 1.2)), evidence: `${exemplos} "EXEMPLO N" e ${exercicios} blocos "N.M EXERCÍCIOS" em ${paginas} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const keyed = rekey(drafts, (draft, parent) => {
      const parentNumber = parent?.number ?? null;
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") return draft.number !== null && parentNumber !== null ? `EXAMPLE:${parentNumber}:${draft.number}` : null;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parentNumber !== null && draft.number !== null ? `QUESTION:${parentNumber}:${draft.number}` : null;
      return null;
    });
    const stretched = stretchRegions(keyed, context.pages);
    return captionFigures(sortExercises(columnBands(stretched, context.pages)), context.pages, (kind) => CONTAINS[kind]?.includes("FIGURE") === true).map((draft) => {
      const prompt = draft.kind === "EXERCISE" ? "edoesc-item" : "edoesc-teoria";
      return draft.kind === "EXERCISE_GROUP" ? { ...draft, needsMath: false } : withVisionAlways(draft, prompt);
    });
  },

  isProtected(line) {
    const fold = foldCompact(line.text);
    return fold === "CAPITULO" || COMPACT_REVIEW.test(fold) || COMPACT_REVIEW_EXERCISES.test(fold) || /^[\dIl|.,/]{0,4}EXERC[IÍ]CIOS$/.test(fold) || /^EXEMPLO\d{0,2}$/.test(fold);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Equações Diferenciais (Zill e Cullen, vol. 1): capítulo, seção N.M, exemplos numerados, bloco de exercícios (EXERCISE_GROUP) em duas colunas e exercício numerado."),
};
