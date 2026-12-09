import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { fillGaps, mergeDangling, trimHeadRegions } from "./alglin-en-kit";
import { withoutLines } from "./estat-kit-larson-devore";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";
import { fisItem } from "./halliday-pt-kit";

/**
 * `book-halliday-fundamentos-v1` — *Fundamentos de Física* (Halliday, Resnick e Walker, 9ª ed. brasileira, LTC), os quatro volumes.
 * Os PDFs são escaneados com uma camada de OCR que acerta as palavras e erra os números (`6,37 X 106` é `6,37 × 10^6`), e o
 * volume 2 é só imagem (o OCR do app, ADR 0014). A estrutura vem da camada; toda a matemática vem da visão.
 *
 * **A chave estável** (é com ela que o livro de Resolução liga a resolução ao problema e que as respostas do fim ligam a resposta):
 *
 *  - capítulo: `CHAPTER:<n>` — o número é o do livro inteiro (o volume 2 abre no 12, o 3 no 21, o 4 no 33);
 *  - seção: `SECTION:<n>-<m>` ("2-3");
 *  - problemas: grupo `GROUP:<n>` e questão `QUESTION:<n>:<número>` — **`<capítulo>:<número>`, o número do problema como impresso**
 *    (`•14`, `••9`, `•••19`: os pontos são só o grau de dificuldade e não entram), com as partes `(a)`, `(b)` como subquestões;
 *  - perguntas (a lista curta antes dos problemas, que também recomeça em 1): grupo `GROUP:<n>.P` e questão `QUESTION:<n>.P:<número>`;
 *  - testes (as perguntas dentro do capítulo, "TESTE 2"): grupo `GROUP:<n>.T` e questão `QUESTION:<n>.T:<número>`;
 *  - exemplos: `EXAMPLE:<n>:<k>` — o k-ésimo "Exemplo" do capítulo ("Exemplo 2-1" é o `EXAMPLE:2:1`);
 *  - revisão e resumo: `SUBSECTION:<n>.RR`.
 *
 * Os números das perguntas e dos problemas seguem a sequência: o OCR perde pontinhos e dígitos, e o número vale quando é o seguinte
 * (ou um dos dois seguintes). A lista que a camada não titula (volume 3) abre quando o "1" aparece de novo, e o primeiro item
 * depois do título abre a lista mesmo com o número ilegível.
 * As respostas do fim de cada volume têm perfil próprio (`book-halliday-fundamentos-respostas-v1`).
 */

/** Os capítulos do livro inteiro, por número, com o título do sumário. */
export const HALLIDAY_CHAPTERS: Readonly<Record<number, string>> = {
  1: "Medição",
  2: "Movimento Retilíneo",
  3: "Vetores",
  4: "Movimento em Duas e Três Dimensões",
  5: "Força e Movimento — I",
  6: "Força e Movimento — II",
  7: "Energia Cinética e Trabalho",
  8: "Energia Potencial e Conservação da Energia",
  9: "Centro de Massa e Momento Linear",
  10: "Rotação",
  11: "Rolamento, Torque e Momento Angular",
  12: "Equilíbrio e Elasticidade",
  13: "Gravitação",
  14: "Fluidos",
  15: "Oscilações",
  16: "Ondas — I",
  17: "Ondas — II",
  18: "Temperatura, Calor e a Primeira Lei da Termodinâmica",
  19: "A Teoria Cinética dos Gases",
  20: "Entropia e a Segunda Lei da Termodinâmica",
  21: "Cargas Elétricas",
  22: "Campos Elétricos",
  23: "Lei de Gauss",
  24: "Potencial Elétrico",
  25: "Capacitância",
  26: "Corrente e Resistência",
  27: "Circuitos",
  28: "Campos Magnéticos",
  29: "Campos Magnéticos Produzidos por Correntes",
  30: "Indução e Indutância",
  31: "Oscilações Eletromagnéticas e Corrente Alternada",
  32: "Equações de Maxwell; Magnetismo da Matéria",
  33: "Ondas Eletromagnéticas",
  34: "Imagens",
  35: "Interferência",
  36: "Difração",
  37: "Relatividade",
  38: "Fótons e Ondas de Matéria",
  39: "Mais Ondas de Matéria",
  40: "Tudo sobre os Átomos",
  41: "Condução de Eletricidade nos Sólidos",
  42: "Física Nuclear",
  43: "Energia Nuclear",
  44: "Quarks, Léptons e o Big Bang",
};

/** O texto só com as letras, em maiúsculas e sem acento: o título do capítulo sai do OCR com espaço entre as letras e sem til. */
export const lettersOf = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");

const headOf = (chapter: number, size = 7): string => lettersOf(HALLIDAY_CHAPTERS[chapter] ?? "").slice(0, size);
/** O título que o OCR corta ("MOVIMENTO I" sem o "FORÇA E"): o que sobra dele, para o capítulo que é o próximo da sequência. */
const TAIL: Readonly<Record<number, string>> = { 5: "MOVIMENTO", 6: "MOVIMENTO", 17: "ONDAS", 16: "ONDAS" };
const norm = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** "2-3 Posição e Deslocamento", "1 -5 Comprimento", "2-1O Integração…" (o zero lido como O). */
const SECTION = /^(\d{1,2})\s?[-–—]\s?(\d{1,2}|1[Oo])\s*(?:[.:]\s*)?(\p{L}.*)?$/u;
/** O número do problema: pontos de dificuldade (ou o que o OCR faz deles) e o número, seguido de texto. */
const NUMBERED = /^[•·.*"“'‘~:°«»]{0,3}[oO]?\s?(\d{1,3})\s+(?=[\p{L}(“"'‘\d−-])/u;
/** Os pontinhos de dificuldade (o OCR os lê como `•`, `·`, `.`) e o número, às vezes partido ("1 8", "1 O" é o 10). */
const BULLET_NUMBER = /^([•·]{1,3}|[.]{2}|[*«»]{1,2}[oO]?)\s?(\d{1,3})?(?:\s?([\dOoIl]))?(?=\s|$)\s*/u;
const EXAMPLE_HEAD = /^Exemplo\b\s*(\d{1,2}\s?[-–.]\s?\d{1,2})?\s*(.*)$/;
const TEST_HEAD = /^[^\p{L}\d]{0,3}TESTE\s*(\d{1,2})\b\s*(.*)$/u;
const ADDITIONAL = /^Problemas\s+Adic/i;
const SECTION_TAG = /^Se[çc][ãa]o\s+\d{1,2}\s?[-–]\s?\d{1,2}\b/i;
const GARBLED_NUMBER = /^(?:e\s?)?[~\\][^\p{L}\s]{0,2}\s|^\((?![a-f]\))[.\w]{1,3}\)(?=\p{Lu})/u;
const DIFFICULTY = /grau de dificuldade do\s*probl\s?ema/i;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXERCISE_GROUP", "EXERCISE", "EXAMPLE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "SUBSECTION", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

const chapterOf = (context: WalkContext): number => {
  const open = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  return open?.number ? Number.parseInt(open.number, 10) : 0;
};
const sectionOf = (context: WalkContext): number => {
  // A última seção do capítulo, aberta ou não: depois da "REVISÃO E RESUMO" ela já fechou, e ainda é a que conta.
  const last = context.lastSibling("SECTION");
  return last?.number ? Number.parseInt(last.number.split("-")[1] ?? "0", 10) : 0;
};
const groupOf = (context: WalkContext) => [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
const bigger = (line: TextLine, context: WalkContext, ratio: number): boolean => line.size >= context.style.bodySize * ratio;

/** A linha de baixo continua o título (mesmo corpo grande, logo abaixo, na mesma página). */
function titleLines(context: WalkContext, line: TextLine, max: number): number {
  let consumed = 0;
  for (let offset = 1; offset <= max; offset++) {
    const next = context.peek(offset);
    const before = offset === 1 ? line : context.peek(offset - 1)!;
    if (!next || next.pageNumber !== line.pageNumber || Math.abs(next.size - line.size) > line.size * 0.15 || next.y0 - before.y1 > line.size) break;
    consumed++;
  }
  return consumed;
}

/** Uma entrada do sumário: "13-2 A Lei da Gravitação de Newton 28", a seção e o número da página no fim da linha. */
const TOC_ENTRY = /^\d{1,2}\s?[-–—]\s?\d{1,2}\s+\S.*\s\d{1,3}$/;
const TOC_CACHE = new WeakMap<readonly PageModel[], number>();

/** A última página do sumário (com seis entradas ou mais, nas primeiras páginas): o primeiro capítulo só abre depois dela. */
function lastTocPage(pages: readonly PageModel[]): number {
  const known = TOC_CACHE.get(pages);
  if (known !== undefined) return known;
  const limit = Math.max(...pages.map((page) => page.pageNumber), 0) * 0.25;
  let last = 0;
  for (const page of pages) {
    if (page.pageNumber > limit) continue;
    if (page.lines.filter((line) => TOC_ENTRY.test(norm(line.text))).length >= 6) last = Math.max(last, page.pageNumber);
  }
  TOC_CACHE.set(pages, last);
  return last;
}

/** O primeiro capítulo do volume só vale se uma seção (N-M) ou o cabeçalho "CAPÍTULO N" do mesmo número aparece logo adiante: a capa também tem "FÍSICA". */
function confirmsChapter(context: WalkContext, n: number): boolean {
  const section = new RegExp(`^[^\\p{L}\\d]{0,3}${n}\\s?[-–—]\\s?[\\dOl]`, "u");
  const head = new RegExp(`^CAP[IÍ]\\s?TU\\s?LO\\s*${n}\\b`, "i");
  for (let offset = 1; offset <= 400; offset++) {
    const ahead = context.peek(offset);
    if (!ahead) return false;
    const text = norm(ahead.text);
    if (section.test(text) || head.test(text)) return true;
  }
  return false;
}

/** O capítulo que abre aqui: o título grande (do sumário) da página de abertura, o próximo da sequência. */
function chapterOpening(context: WalkContext, line: TextLine, text: string): AnchorMatch | null {
  const page = context.doc.pages.find((entry) => entry.pageNumber === line.pageNumber);
  if (!page || line.y0 > page.height * 0.45 || !bigger(line, context, 2.2) || lettersOf(text).length < 3) return null;
  const current = chapterOf(context);
  const joined = [text, ...[1, 2, 3].map((offset) => context.peek(offset)?.text ?? "")].map(lettersOf).join("");
  // O primeiro capítulo do volume: qualquer um, pelas quatro primeiras letras ("M E D I _AQ" é "MEDIÇÃO"); os seguintes, o próximo da sequência.
  const found =
    current === 0
      ? line.pageNumber <= lastTocPage(context.doc.pages)
        ? undefined
        : Object.keys(HALLIDAY_CHAPTERS).map(Number).find((chapter) => joined.startsWith(headOf(chapter, 4)) && confirmsChapter(context, chapter))
      : current < 44 && (joined.startsWith(headOf(current + 1, 5)) || (TAIL[current + 1] !== undefined && joined.startsWith(TAIL[current + 1]!)))
        ? current + 1
        : undefined;
  if (found === undefined) return null;
  return {
    kind: "CHAPTER",
    label: `Capítulo ${found}`,
    number: String(found),
    title: HALLIDAY_CHAPTERS[found] ?? null,
    extent: "heading",
    lines: 1 + titleLines(context, line, 3),
    confidence: { pattern: 0.9, typography: 0.9, continuity: current === 0 ? 0.85 : 0.95 },
    evidence: ["título do capítulo em corpo grande, o do sumário", "o número é a sequência dos capítulos"],
  };
}

/** O número do problema que a sequência aceita: o seguinte, ou um dos dois seguintes (o OCR perde número), e o 1 abre a lista. */
function nextNumber(read: number, last: number): number | null {
  if (read === last + 1) return read;
  if (last > 0 && read > last && read <= last + 3) return read;
  return null;
}

/** Até duas letras trocadas, perdidas ou a mais ("PROBLELIAS" é "PROBLEMAS", que o OCR leu com o M partido). */
function closeTo(letters: string, word: string): boolean {
  if (Math.abs(letters.length - word.length) > 2) return false;
  let previous = Array.from({ length: word.length + 1 }, (_, index) => index);
  for (let i = 1; i <= letters.length; i++) {
    const row = [i];
    for (let j = 1; j <= word.length; j++) row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (letters[i - 1] === word[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[word.length]! <= 2;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = norm(line.text);
  const letters = lettersOf(text);
  const chapter = chapterOf(context);
  const body = context.style.bodySize;

  const opening = chapterOpening(context, line, text);
  if (opening) return opening;
  if (chapter === 0) {
    // O volume cujo primeiro título não saiu na camada: a primeira seção numerada (N-2, N-1) abre o capítulo N.
    const first = SECTION.exec(text);
    const n = first ? Number.parseInt(first[1]!, 10) : 0;
    if (first && line.pageNumber > lastTocPage(context.doc.pages) && n >= 1 && n <= 44 && bigger(line, context, 1.18) && Number.parseInt(first[2]!, 10) <= 2 && HALLIDAY_CHAPTERS[n]) {
      return {
        kind: "CHAPTER",
        label: `Capítulo ${n}`,
        number: String(n),
        title: HALLIDAY_CHAPTERS[n] ?? null,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.7, typography: 0.7, continuity: 0.8 },
        evidence: [`o título do capítulo ${n} não está na camada; a seção ${n}-${first[2]} o abre`],
      };
    }
    return null;
  }

  // A seção: "2-3 Posição e Deslocamento" em corpo grande, na sequência.
  const section = SECTION.exec(text);
  if (section && bigger(line, context, 1.18)) {
    const n = Number.parseInt(section[1]!, 10);
    const m = Number.parseInt(section[2]!.replace(/[Oo]/, "0"), 10);
    const previous = sectionOf(context);
    if (n === chapter && m >= 1 && m <= previous + 2 && m > previous) {
      return {
        kind: "SECTION",
        label: `${n}-${m}`,
        number: `${n}-${m}`,
        title: (section[3] ?? "").trim() || null,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.85, continuity: m === previous + 1 ? 0.95 : 0.7 },
        evidence: [`seção ${n}-${m} em corpo grande`],
        closes: ["SUBSECTION", "EXERCISE_GROUP"],
      };
    }
    // O capítulo cujo título não saiu na camada: a seção N-1 abre o capítulo.
    if (m <= 2 && n === chapter + 1 && n <= 44) {
      return {
        kind: "CHAPTER",
        label: `Capítulo ${n}`,
        number: String(n),
        title: HALLIDAY_CHAPTERS[n] ?? null,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.75, typography: 0.7, continuity: 0.9 },
        evidence: [`o título do capítulo ${n} não está na camada; a seção ${n}-1 o abre`],
      };
    }
  }

  // A seção N-1 ("O QUE É FÍSICA?") da página de abertura: o número está na arte, e a camada só traz o título. Se o capítulo
  // anterior ainda está aberto, o título do capítulo novo não saiu na camada: este título o abre.
  if (sectionOf(context) >= 1 && bigger(line, context, 1.18) && letters.length <= 16 && /^(?:OQ?U|UE)/.test(letters) && letters.endsWith("FISICA") && chapter < 44) {
    return {
      kind: "CHAPTER",
      label: `Capítulo ${chapter + 1}`,
      number: String(chapter + 1),
      title: HALLIDAY_CHAPTERS[chapter + 1] ?? null,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.75, typography: 0.7, continuity: 0.9 },
      evidence: [`o título do capítulo ${chapter + 1} não está na camada; a seção "O que é Física?" o abre`],
    };
  }
  if (sectionOf(context) === 0 && bigger(line, context, 1.18) && letters.length <= 16 && /^(?:OQ?U|UE)/.test(letters) && letters.endsWith("FISICA")) {
    return {
      kind: "SECTION",
      label: `${chapter}-1`,
      number: `${chapter}-1`,
      title: "O que É Física?",
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.8, typography: 0.8, continuity: 0.9 },
      evidence: ['seção "O que é Física?", a primeira de todo capítulo'],
    };
  }

  // Revisão e resumo, perguntas e problemas: títulos em corpo grande (o OCR espaça as letras: "P E R G U N T A S").
  if (bigger(line, context, 1.3) && letters.length <= 24) {
    if ((letters.startsWith("REVISAOERESUMO") || closeTo(letters, "REVISAOERESUMO"))) {
      return {
        kind: "SUBSECTION",
        label: "Revisão e Resumo",
        number: `${chapter}.RR`,
        title: "Revisão e Resumo",
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.9 },
        evidence: ["REVISÃO E RESUMO no fim do capítulo"],
        closes: ["SECTION", "EXAMPLE", "EXERCISE_GROUP"],
      };
    }
    const questions = closeTo(letters, "PERGUNTAS");
    if (questions || closeTo(letters, "PROBLEMAS") || (letters.startsWith("PROBLEMAS") && letters.length <= 12)) {
      return {
        kind: "EXERCISE_GROUP",
        label: questions ? "Perguntas" : "Problemas",
        number: questions ? `${chapter}.P` : String(chapter),
        title: questions ? "Perguntas" : "Problemas",
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.9 },
        evidence: [`título ${questions ? "PERGUNTAS" : "PROBLEMAS"} no fim do capítulo`],
        closes: ["SECTION", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP"],
        metadata: { list: questions ? "P" : "PR" },
      };
    }
  }

  const group = groupOf(context);
  const lastSibling = context.lastSibling("EXERCISE");
  const lastList = lastSibling?.metadata["list"];
  // A lista aberta é a do grupo; sem grupo (a camada não titula a lista), é a das perguntas ou problemas que já começou.
  const listOf = group ? group.metadata["list"] : lastList === "P" || lastList === "PR" ? lastList : undefined;
  const before = lastSibling?.number && lastList === listOf && listOf !== undefined ? Number.parseInt(lastSibling.number, 10) : 0;
  const implicit = group === undefined;

  // O Exemplo: o rótulo, e o título na linha de baixo.
  const example = EXAMPLE_HEAD.exec(text);
  if (example && text.length <= 40 && bigger(line, context, 0.85) && group === undefined) {
    const inline = (example[2] ?? "").trim();
    const next = context.peek(1);
    const titleBelow = inline === "" && next !== undefined && next.pageNumber === line.pageNumber && next.y0 - line.y1 < line.size * 3 && next.text.trim().length <= 80;
    return {
      kind: "EXAMPLE",
      label: "Exemplo",
      number: null,
      title: inline !== "" ? inline : titleBelow ? norm(next!.text) : null,
      extent: "block",
      lines: titleBelow ? 2 : 1,
      confidence: { pattern: 0.85, typography: 0.8 },
      evidence: ["rótulo Exemplo"],
      closes: ["EXAMPLE"],
    };
  }

  // O teste: "TESTE 2", a pergunta de conferência dentro do capítulo.
  const test = TEST_HEAD.exec(text);
  if (test && group === undefined && bigger(line, context, 0.9)) {
    return {
      kind: "EXERCISE",
      label: `Teste ${test[1]}`,
      number: String(Number.parseInt(test[1]!, 10)),
      title: null,
      extent: "paragraph",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8 },
      evidence: [`TESTE ${test[1]}`],
      metadata: { list: "T" },
      closes: ["EXAMPLE"],
    };
  }

  // O que não é problema, mas está dentro da lista: "Seção 1-6 Tempo", "Problemas Adicionais".
  if (group && (SECTION_TAG.test(text) || ADDITIONAL.test(text)) && text.length <= 70) {
    return {
      kind: "SUBSECTION",
      label: text,
      number: `${chapter}.${SECTION_TAG.test(text) ? "S" : "A"}${line.pageNumber}`,
      title: text,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.8, typography: 0.7 },
      evidence: ["subtítulo da lista de problemas"],
      metadata: { drop: 1 },
    };
  }

  // A lista de problemas que a camada não titula: a nota "O número de pontos indica o grau de dificuldade" a abre.
  if (DIFFICULTY.test(text) && (group === undefined || listOf !== "PR")) {
    return {
      kind: "EXERCISE_GROUP",
      label: "Problemas",
      number: String(chapter),
      title: "Problemas",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.8, typography: 0.7 },
      evidence: ["a nota do grau de dificuldade abre os problemas"],
      closes: ["SECTION", "EXAMPLE", "SUBSECTION", "EXERCISE_GROUP"],
      metadata: { list: "PR", synthetic: 1 },
    };
  }

  // Pergunta ou problema numerado, dentro de uma lista aberta, no começo da coluna.
  const atColumn = Math.abs(line.x0 - context.columnLeft) <= body * 1.6;
  const numbered = NUMBERED.exec(text);
  if (atColumn && listOf !== undefined && !DIFFICULTY.test(text) && (group !== undefined || implicit)) {
    const found = numberOf(text, before, numbered, listOf === "PR");
    if (found !== null) return exerciseMatch(found.n, listOf as string, chapter, found.jumped);
  }

  // Lista sem título (volume 3): o "1" que reabre a numeração, com o "2" logo adiante, abre as perguntas.
  if (group === undefined && listOf === undefined && atColumn && numbered && Number.parseInt(numbered[1]!, 10) === 1 && bigger(line, context, 0.85)) {
    const hasTwo = [...Array(60).keys()].some((offset) => {
      const ahead = context.peek(offset + 1);
      return ahead !== undefined && ahead.pageNumber - line.pageNumber <= 1 && /^[•·.*"“'‘~:°]{0,3}\s?2\s+\p{L}/u.test(norm(ahead.text)) && Math.abs(ahead.x0 - context.columnLeft) <= body * 1.6;
    });
    if (hasTwo && /^\p{Lu}|^\(/u.test(text.replace(NUMBERED, "").trim())) {
      return { ...exerciseMatch(1, "P", chapter, false), evidence: ['o "1" da lista abre as perguntas (o título não está na camada)'], closes: ["SECTION", "EXAMPLE", "SUBSECTION"] };
    }
  }
  return null;
}

/**
 * O número do item da lista. Vale o seguinte da sequência, ou um dos três seguintes; com os pontinhos de dificuldade na frente (o
 * sinal de que a linha abre um problema) valem também os que o OCR lê partidos ("1 8" é o 18) e, se o número não se lê, o seguinte.
 */
function numberOf(text: string, before: number, plain: RegExpExecArray | null, problems = false): { readonly n: number; readonly jumped: boolean } | null {
  const bullet = BULLET_NUMBER.exec(text);
  const candidates: number[] = [];
  if (plain) candidates.push(Number.parseInt(plain[1]!, 10));
  // "1 3 (a) …" e "1O Uma bola" são o 13 e o 10 que o OCR partiu ou leu com o zero como letra.
  const split = /^[•·.*"“'‘~:°«»]{0,3}[oO]?\s?(\d)\s?([\dOoIl])(?=\s)/u.exec(text);
  if (split) candidates.push(Number.parseInt(`${split[1]}${split[2]!.replace(/[Oo]/, "0").replace(/[Il]/, "1")}`, 10));
  if (bullet?.[2]) {
    candidates.push(Number.parseInt(bullet[2], 10));
    if (bullet[3]) candidates.push(Number.parseInt(`${bullet[2]}${bullet[3].replace(/[OoIl]/, (c) => (c === "O" || c === "o" ? "0" : "1"))}`, 10));
  }
  const next = candidates.find((candidate) => candidate === before + 1);
  if (next !== undefined) return { n: next, jumped: false };
  // Com a marca de dificuldade na frente (\"*\", \"**\", \"•\"), o número lido é o do livro: vale mesmo que a camada tenha perdido os do meio.
  const marked = /^[•·.*«»]/u.test(text) && plain !== null;
  const reach = before === 0 ? 12 : marked ? 40 : 3;
  // O primeiro número lido da lista (os anteriores, ilegíveis): com os pontinhos na frente, vale um número pequeno.
  const ahead = candidates.find((candidate) => (before > 0 ? candidate > before && candidate <= before + reach : (bullet !== null || problems) && candidate <= 12));
  if (ahead !== undefined) return { n: ahead, jumped: true };
  // O vol. 3 perde o número e deixa um rabisco no lugar ("~ Qual deve ser…", "e ~ Na descarga…", "(.i)Uma partícula…"): nos problemas, é o seguinte.
  if (problems && GARBLED_NUMBER.test(text) && text.length >= 20 && !/Informa[çc]/i.test(text)) return { n: before + 1, jumped: true };
  if (bullet && text.length >= 20 && /\p{L}/u.test(text.slice(bullet[0].length))) return { n: before + 1, jumped: true };
  return null;
}

function exerciseMatch(n: number, list: string, chapter: number, jumped: boolean): AnchorMatch {
  return {
    kind: "EXERCISE",
    label: `${n}.`,
    number: String(n),
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.9, continuity: jumped ? 0.7 : 0.95, typography: 0.7 },
    evidence: [`número ${n} no começo da coluna, na sequência da lista`],
    metadata: { list, printed: `${chapter}${list === "P" ? ".P" : ""}:${n}` },
  };
}

/**
 * Abertura (capa, sumário, prefácio) e o que vem depois do último capítulo (apêndices, respostas, índice) saem. O fim do texto é a
 * primeira página "APÊNDICE A" depois do último capítulo.
 */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  // O OCR deixa riscos de corpo enorme, fora da página ("|" a 168 de corpo): não são título.
  const big = (page: PageModel) => Math.max(0, ...page.lines.filter((line) => line.size <= page.height * 0.07 && line.y0 >= 0).map((line) => line.size));
  const toc = lastTocPage(pages);
  const opens = sorted.find((page) => {
    if (page.pageNumber <= toc) return false;
    const top = page.lines.filter((line) => line.y0 <= page.height * 0.45 && line.size >= big(page) * 0.9 && big(page) > 30 * (page.height / 1605));
    const joined = top.map((line) => lettersOf(line.text)).join("");
    return top.length > 0 && Object.keys(HALLIDAY_CHAPTERS).some((chapter) => joined.startsWith(headOf(Number(chapter), 4)));
  });
  const appendix = sorted.find((page) => (opens ? page.pageNumber > opens.pageNumber + 20 : false) && page.lines.some((line) => /^AP.{1,2}NDICE\s*[A-Z]\b/i.test(norm(line.text)) && line.y0 <= page.height * 0.2 && line.size >= 18 * (page.height / 1605)));
  const zones: DocumentZone[] = [];
  const start = sorted[0]?.pageNumber ?? 1;
  if (opens && opens.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: opens?.pageNumber ?? start });
  if (appendix) zones.push({ label: "Apêndices, respostas e índice", from: appendix.pageNumber, skip: true });
  return zones;
}

/** O corpo da página: o tamanho da maioria dos caracteres. */
function pageBodySize(lines: readonly TextLine[]): number {
  const votes = new Map<number, number>();
  for (const line of lines) votes.set(Math.round(line.size), (votes.get(Math.round(line.size)) ?? 0) + line.text.length);
  return [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

/**
 * Os cortes da página: o título de largura inteira (capítulo, seção, "REVISÃO E RESUMO", "PERGUNTAS", "PROBLEMAS") e o rótulo
 * "Exemplo", cuja caixa abre em duas colunas por baixo de um texto que também as tem. Sem o corte, a coluna da direita do texto
 * de cima só seria lida depois da caixa inteira.
 */
export function bandsOf(lines: readonly TextLine[], page: PageModel): readonly number[] | null {
  const body = pageBodySize(lines);
  const cuts: number[] = [];
  for (const line of lines) {
    const text = norm(line.text);
    const letters = lettersOf(text);
    const big = line.size >= body * 1.3;
    const heading =
      (big && SECTION.test(text) && line.size >= body * 1.18) ||
      (big && letters.length <= 24 && ((letters.startsWith("REVISAOERESUMO") || closeTo(letters, "REVISAOERESUMO")) || closeTo(letters, "PERGUNTAS") || closeTo(letters, "PROBLEMAS") || letters.startsWith("PROBLEMAS"))) ||
      (line.size >= body * 1.18 && letters.length <= 16 && /^(?:OQ?U|UE)/.test(letters) && letters.endsWith("FISICA")) ||
      (line.size >= body * 2.2 && line.y0 <= page.height * 0.45 && letters.length >= 3 && cuts.length === 0 && lines.every((other) => other === line || other.y0 >= line.y0 - 2 || other.size < body * 1.5)) ||
      (/^Exemplo(?:\s*[\d.-]+)?$/.test(text) && line.size >= body * 0.9) ||
      DIFFICULTY.test(text);
    if (DIFFICULTY.test(text)) {
      // A nota de dificuldade vem logo abaixo do título PROBLEMAS, que a camada às vezes lê como lixo ("111111 1111111"): o corte é acima do título.
      const title = lines.filter((other) => other.size >= body * 1.8 && other.y1 <= line.y0 + 2 && other.y0 >= line.y0 - body * 6).sort((x, y) => y.y0 - x.y0)[0];
      const top = (title ?? line).y0 - 2;
      if (!cuts.some((cut) => Math.abs(cut - top) < body)) cuts.push(top, line.y1 + 2);
      continue;
    }
    if (!heading || cuts.some((cut) => Math.abs(cut - line.y0) < body)) continue;
    cuts.push(line.y0 - 2);
    if (/^Exemplo/.test(text)) {
      // O título do exemplo, centrado logo abaixo do rótulo, também atravessa a calha: fica na faixa do rótulo.
      const mid = (line.x0 + line.x1) / 2;
      const title = lines.filter((other) => other.y0 > line.y1 && other.y0 < line.y1 + body * 3 && Math.abs((other.x0 + other.x1) / 2 - mid) < page.width * 0.12 && other.text.length <= 80).sort((x, y) => x.y0 - y.y0)[0];
      if (title) cuts.push(title.y1 + 2);
    } else {
      cuts.push(line.y1 + 2);
    }
  }
  return cuts.length === 0 ? null : cuts;
}

/**
 * O texto do TESTE é de outro corpo (menor e recuado) que o rótulo "TESTE 1", e a camada o entrega como um trecho de teoria logo
 * depois: o teste fica só com o rótulo. O trecho que o segue (na mesma página ou na seguinte) é o enunciado, e passa a fazer parte dele.
 */
function absorbTestBodies(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  for (let at = 0; at < drafts.length; at++) {
    const draft = drafts[at]!;
    const next = drafts[at + 1];
    const isLabelOnly = draft.kind === "EXERCISE" && draft.metadata["list"] === "T" && draft.text.replace(/[^\p{L}\d]/gu, "").length <= 8;
    if (!isLabelOnly || next?.kind !== "CONTENT" || next.pageNumber - draft.pageNumber > 1) {
      out.push(draft);
      continue;
    }
    const last = draft.regions.at(-1);
    const first = next.regions[0];
    const same = last !== undefined && first !== undefined && last.pageNumber === first.pageNumber;
    const merged = same
      ? [
          ...draft.regions.slice(0, -1),
          {
            ...last,
            box: {
              x: Math.min(last.box.x, first.box.x),
              y: Math.min(last.box.y, first.box.y),
              width: Math.max(last.box.x + last.box.width, first.box.x + first.box.width) - Math.min(last.box.x, first.box.x),
              height: Math.max(last.box.y + last.box.height, first.box.y + first.box.height) - Math.min(last.box.y, first.box.y),
            },
          },
          ...next.regions.slice(1),
        ]
      : [...draft.regions, ...next.regions];
    out.push({ ...draft, text: `${draft.text}\n${next.text}`, regions: merged, lines: [...draft.lines, ...next.lines], evidence: [...draft.evidence, "o enunciado do teste, que a camada separou do rótulo"] });
    at++;
  }
  return out;
}

/** Os itens que a camada não deixou debaixo de um título de lista (os testes; as perguntas e problemas do volume 3) ganham o grupo do capítulo. */
const LISTS: Readonly<Record<string, { readonly suffix: string; readonly title: string; readonly evidence: string }>> = {
  T: { suffix: ".T", title: "Testes", evidence: "os testes do capítulo (as perguntas de conferência no meio do texto)" },
  P: { suffix: ".P", title: "Perguntas", evidence: "o título PERGUNTAS não está na camada; o primeiro item abre a lista" },
  PR: { suffix: "", title: "Problemas", evidence: "o título PROBLEMAS não está na camada; o primeiro item abre a lista" },
};

function withListGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const out: DraftItem[] = [];
  const groups = new Map<string, DraftItem>();
  const byKey = new Map(drafts.map((draft) => [draft.key, draft]));
  const chapterOfDraft = (draft: DraftItem): DraftItem | null => {
    for (let at: DraftItem | undefined = draft; at; at = at.parentKey === null ? undefined : byKey.get(at.parentKey)) if (at.kind === "CHAPTER") return at;
    return null;
  };
  for (const draft of drafts) {
    const list = String(draft.metadata["list"] ?? "");
    const parent = draft.parentKey === null ? undefined : byKey.get(draft.parentKey);
    if (draft.kind === "EXERCISE" && LISTS[list] && parent?.kind !== "EXERCISE_GROUP") {
      const chapter = chapterOfDraft(draft);
      const spec = LISTS[list]!;
      if (chapter?.number) {
        const id = `${chapter.number}${spec.suffix}`;
        let group = groups.get(id);
        if (!group) {
          group = {
            ...draft,
            key: `GROUP:${id}`,
            parentKey: chapter.key,
            kind: "EXERCISE_GROUP",
            originalLabel: spec.title,
            number: id,
            title: spec.title,
            text: spec.title,
            latex: null,
            needsMath: false,
            regions: draft.regions.slice(0, 1),
            evidence: [spec.evidence],
            confidenceParts: { continuity: 0.85, layout: 0.6 },
            metadata: { synthetic: 1, list },
            lines: [],
          };
          groups.set(id, group);
          out.push(group);
        }
        out.push({ ...draft, parentKey: group.key });
        continue;
      }
    }
    out.push(draft);
  }
  return out;
}

export const bookHallidayFundamentosV1: CaptureProfile = {
  id: "book-halliday-fundamentos-v1",
  version: 1,
  label: "Halliday e Resnick — Fundamentos de Física",
  documentKind: "BOOK",
  description:
    "Fundamentos de Física (Halliday, Resnick e Walker, 9ª ed. brasileira), os quatro volumes, escaneados: capítulo (número do livro inteiro), seção N-M, exemplos, testes, e as listas de perguntas e problemas com a chave capítulo:número do problema. A matemática vem da visão; as respostas do fim têm perfil próprio.",
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.8 },

  // A marca d'água do PDF do vol. 2 ("freebiblioteca.blogspot.com", em corpo grande) está em todas as páginas e não é texto do livro.
  prepare: (pages) => withoutLines(pages, (line) => /freebiblioteca|blogspot\.com/i.test(line.text)),
  zones: zonesOf,
  pageBands: bandsOf,

  score(sample) {
    const pages = Math.max(1, sample.length);
    let hits = 0;
    for (const page of sample) for (const line of page.lines) if (EXAMPLE_HEAD.test(norm(line.text)) || TEST_HEAD.test(norm(line.text)) || DIFFICULTY.test(line.text)) hits++;
    return { score: Math.min(1, hits / (pages * 0.5)), evidence: `${hits} exemplos, testes e notas de dificuldade em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const grouped = withListGroups(drafts.filter((draft) => draft.metadata["drop"] !== 1));
    const counters = new Map<string, number>();
    const keyed = rekey(grouped, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "SUBSECTION") return draft.number === null ? null : `SUBSECTION:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXAMPLE") {
        const chapter = chapterNumberOf(draft, grouped);
        const k = (counters.get(chapter) ?? 0) + 1;
        counters.set(chapter, k);
        return `EXAMPLE:${chapter}:${k}`;
      }
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    const { drafts: filled } = fillGaps(trimHeadRegions(mergeDangling(absorbTestBodies(keyed))), context.pages);
    // O rótulo da lista é o código que o fim do volume usa nas respostas ("5" os problemas, "5.P" as perguntas, "5.T" os testes).
    return filled.map((draft) => {
      const item = fisItem(draft, titled(draft));
      return draft.kind === "EXERCISE_GROUP" && draft.number !== null ? { ...item, originalLabel: draft.number.replace(/#\d+$/, "") } : item;
    });
  },

  isProtected(line) {
    const text = norm(line.text);
    return EXAMPLE_HEAD.test(text) && text.length <= 12 ? true : TEST_HEAD.test(text) || DIFFICULTY.test(text) || /^P ?E ?R ?G ?U ?N ?T ?A ?S$/.test(text) || /^P ?R ?O ?B ?L ?E ?M ?A ?S$/.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é um volume de Fundamentos de Física (Halliday e Resnick): capítulo, seção N-M, Exemplo, TESTE, e as listas PERGUNTAS e PROBLEMAS, cada uma com a numeração própria por capítulo."),
};

/** O capítulo (número) de um rascunho, subindo pelos pais. */
function chapterNumberOf(draft: DraftItem, all: readonly DraftItem[]): string {
  const byKey = new Map(all.map((entry) => [entry.key, entry]));
  for (let at: DraftItem | undefined = draft; at; at = at.parentKey === null ? undefined : byKey.get(at.parentKey)) if (at.kind === "CHAPTER" && at.number) return at.number;
  return "0";
}

const titled = (draft: DraftItem): string => (draft.kind === "EXERCISE" ? "halliday-pt-item" : draft.kind === "EXAMPLE" ? "halliday-pt-exemplo" : "halliday-pt-teoria");
