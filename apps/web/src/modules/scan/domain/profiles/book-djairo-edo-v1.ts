import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { stretchRegions, titleOf, withVisionAlways } from "./alglin-kit";
import { captionFigures } from "./edoesc-figures";
import { foldCompact } from "./edoesc-kit";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-djairo-edo-v1` — *Equações Diferenciais Aplicadas* (Djairo G. de Figueiredo e Aloisio F. Neves, IMPA, Projeto Euclides),
 * PDF **só imagem** (322 páginas): o app reconhece o texto (ADR 0014, `ocrmypdf`) e a camada serve só à estrutura — ela erra os
 * números (o "1." sai "ft.", o "4.4.1" sai "44.1") e a matemática inteira. Toda a matemática vem da visão.
 *
 * O livro: capítulo (o algarismo sozinho no alto à direita e o título em corpo grande), seção "2.2. Equações Separáveis" e subseção
 * "2.5.1 Resfriamento de um corpo" (a camada erra o número, então o título é achado **na ordem do sumário**), "Exemplo 3:", e as
 * listas "N.M. Exercícios" (2.4, 4.3, 5.4, 6.5 e 7.4), numeradas 1, 2, 3… com as letras a), b) e, às vezes, uma lista aninhada
 * (mais recuada). O livro **não tem gabarito**; algumas resoluções (`Resposta:`) ficam no texto das aplicações.
 *
 * **A chave estável** é o endereço do livro: `CHAPTER:<n>`, `SECTION:<n.m>`, `SUBSECTION:<n.m.k>`, `GROUP:<n.m>` (a lista de exercícios),
 * `QUESTION:<n.m>:<número>`, `EXAMPLE:<seção ou subseção>:<n>`.
 */

const CHAPTER_TITLES: Readonly<Record<string, string>> = {
  "1": "O Teorema Fundamental do Cálculo",
  "2": "Equações Diferenciais de Primeira Ordem",
  "3": "Propriedades Gerais das Equações",
  "4": "Equações Diferenciais de Segunda Ordem",
  "5": "Transformada de Laplace",
  "6": "Sistemas Autônomos no Plano",
  "7": "Sistemas de Equações Diferenciais",
};

interface TocEntry {
  readonly code: string;
  readonly title: string;
  readonly kind: "SECTION" | "SUBSECTION" | "EXERCISE_GROUP";
}

const s = (code: string, title: string): TocEntry => ({ code, title, kind: code.split(".").length === 3 ? "SUBSECTION" : title === "Exercícios" ? "EXERCISE_GROUP" : "SECTION" });

/** O sumário do livro, na ordem: os títulos que o `classifyLine` procura, um a um, a partir do último achado. */
const TOC: readonly TocEntry[] = [
  s("2.1", "Equações Diferenciais Lineares de Primeira Ordem"),
  s("2.2", "Equações Separáveis"),
  s("2.3", "Dinâmica de uma População e Noções de Estabilidade"),
  s("2.4", "Exercícios"),
  s("2.5", "Aplicações"),
  s("2.5.1", "Resfriamento de um corpo"),
  s("2.5.2", "Diluição de soluções"),
  s("2.5.3", "Por que uma corda simplesmente enrolada num poste sustenta um barco?"),
  s("2.5.4", "Atractriz"),
  s("2.5.5", "A catenária"),
  s("2.5.6", "Espelho parabólico"),
  s("2.5.7", "As curvas de perseguição"),
  s("3.1", "Interpretação Geométrica da equação y' = f(x, y)"),
  s("3.2", "Existência, Unicidade e Dependência Contínua"),
  s("3.3", "Campos Vetoriais e Formas Diferenciais"),
  s("3.4", "Equações Exatas"),
  s("3.4.1", "Um método prático de integração"),
  s("3.4.2", "Existência do fator integrante"),
  s("3.5", "Famílias de Curvas Planas"),
  s("3.5.1", "Envoltória"),
  s("3.5.2", "Trajetórias ortogonais"),
  s("4.1", "Equações Lineares de Segunda Ordem"),
  s("4.2", "Obtenção de Soluções"),
  s("4.2.1", "Método de variação dos parâmetros"),
  s("4.2.2", "Equações lineares com coeficientes constantes homogêneas"),
  s("4.2.3", "Método de redução da ordem da equação diferencial"),
  s("4.2.4", "Método dos coeficientes a determinar"),
  s("4.2.5", "A equação de Euler-Cauchy"),
  s("4.2.6", "Método das séries de potências"),
  s("4.2.7", "Método de Frobenius"),
  s("4.3", "Exercícios"),
  s("4.4", "A Dinâmica de uma partícula"),
  s("4.4.1", "Queda livre de corpos"),
  s("4.4.2", "Queda de corpos considerando a resistência do ar"),
  s("4.4.3", "Movimento de projéteis"),
  s("4.4.4", "Movimento em planos inclinados"),
  s("4.4.5", "Velocidade de escape"),
  s("4.4.6", "Movimento de um foguete"),
  s("4.4.7", "Energia cinética e potencial"),
  s("4.5", "O Oscilador Harmônico"),
  s("4.5.1", "Oscilador harmônico simples"),
  s("4.5.2", "Oscilador harmônico amortecido"),
  s("4.5.3", "Oscilador forçado"),
  s("4.5.4", "Comentários sobre a energia do oscilador harmônico"),
  s("4.6", "Campos Centrais de Forças"),
  s("4.6.1", "Movimento central com força atrativa proporcional à distância ao centro"),
  s("4.6.2", "Movimento central com força atrativa inversamente proporcional ao quadrado da distância ao centro"),
  s("4.6.3", "Lei da Gravitação Universal"),
  s("4.6.4", "Leis de Kepler"),
  s("4.6.5", "A Lei da Gravitação Universal e as Leis de Kepler"),
  s("4.6.6", "A equação das órbitas dos planetas na Teoria Geral da Relatividade"),
  s("4.6.7", "Satélites artificiais da Terra"),
  s("5.1", "Definição da Transformada de Laplace"),
  s("5.2", "Propriedades da Transformada de Laplace"),
  s("5.3", "Produto de Transformadas e Convolução"),
  s("5.3.1", "Obtenção de uma solução particular de uma equação não homogênea"),
  s("5.4", "Exercícios"),
  s("5.5", "Aplicações"),
  s("5.5.1", "Funções descontínuas"),
  s("5.5.2", "Funções impulso"),
  s("5.5.3", "Comportamento da derivada"),
  s("6.1", "Conseqüências do Teorema de Existência e Unicidade"),
  s("6.2", "Pontos de equilíbrio ou singularidades"),
  s("6.2.1", "O sistema linear"),
  s("6.2.2", "O sistema não linear"),
  s("6.3", "O Teorema de Poincaré-Bendixon"),
  s("6.3.1", "Conseqüências do Teorema de Poincaré-Bendixon"),
  s("6.4", "Usando o software Mathematica"),
  s("6.5", "Exercícios"),
  s("6.6", "Aplicações"),
  s("6.6.1", "O pêndulo"),
  s("6.6.2", "O modelo predador-presa"),
  s("7.1", "Sistemas Lineares de Equações Diferenciais"),
  s("7.1.1", "Definições e propriedades"),
  s("7.1.2", "Sistemas com coeficientes constantes"),
  s("7.1.3", "Exponencial de matrizes"),
  s("7.2", "Equação Adjunta e a Alternativa de Fredholm"),
  s("7.3", "Linearização, Estabilidade e Funções de Liapunov"),
  s("7.4", "Exercícios"),
];

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "EXERCISE_GROUP", "CONTENT", "EXAMPLE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "CONTENT", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

/** As letras do título, sem acento nem pontuação: o que o OCR erra pouco. */
const lettersOf = (text: string): string => foldCompact(text).replace(/[^A-Z]/g, "");

/** O mesmo prefixo, com uma tolerância de 20% de letras trocadas (o OCR confunde `l`, `i`, `u`, `n`). */
function similar(line: string, title: string): boolean {
  const n = Math.min(14, title.length, line.length);
  if (n < 8) return false;
  let wrong = 0;
  for (let i = 0; i < n; i++) if (line[i] !== title[i]) wrong++;
  return wrong <= Math.floor(n * 0.2);
}

/** O número da frente do título: "2.2.", "34. 3" (3.4), "44.1" (4.4.1), "6.5.": algarismos e o ruído do OCR (`l`, `I`, `i`, `O`). */
const NUMERIC_LEAD = /^[^\p{L}\d]{0,3}\d{1,2}(?:[\s.,]{0,2}\d{1,2}){0,2}[\s.,\u2014\u2013-]*(?=\p{L})/u;
const leadOf = (text: string): string | null => NUMERIC_LEAD.exec(text)?.[0] ?? null;

/**
 * Onde a leitura está no sumário. O estado é do documento, não da pilha de elementos abertos: o título que a camada perdeu
 * não pode travar os seguintes, e o capítulo novo reposiciona o ponteiro no fim do anterior.
 */
interface TocState {
  last: number;
  chapter: number;
  readonly memo: Map<number, TocEntry | null>;
}
const states = new WeakMap<object, TocState>();
const tocState = (doc: object): TocState => {
  let state = states.get(doc);
  if (!state) states.set(doc, (state = { last: -1, chapter: 0, memo: new Map() }));
  return state;
};

/** A margem esquerda do texto corrido da página: o `columnLeft` do documento oscila em página de fórmula (vai a 0). */
const lefts = new WeakMap<PageModel, number>();
function bodyLeft(page: PageModel): number {
  const known = lefts.get(page);
  if (known !== undefined) return known;
  const xs = page.lines.filter((line) => line.text.trim().length > 30).map((line) => line.x0).sort((a, b) => a - b);
  const left = xs[Math.floor(xs.length * 0.25)] ?? 90;
  lefts.set(page, left);
  return left;
}

const medianSizeOf = (page: PageModel): number => {
  const sizes = page.lines.map((line) => line.size).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] ?? 12;
};

const MARKER = /^(?:\(\s?[a-z]\s?\)|[a-z]\s?\))/;
/** O começo de um exercício: o número (às vezes lido como "ft.", "t.", "n)") e uma maiúscula; ou o número sozinho na linha. */
const EXERCISE_START = /^[^\p{L}\d]{0,3}(\d{1,2})\s*[.,)]\s*(?=\p{Lu}|\(|\$)/u;
/** O "1" que o OCR lê como "f", "t", "l" ou "I" ("ft." é 1., "t0." é 10.). */
const MISREAD = /^[ftlIF]{1,2}(\d?)\s*[.,]\s*(?=\p{Lu})/u;
const ALONE = /^[^\p{L}\d]{0,3}(\d{1,2})\s*[.,)]\s*$/u;

const openOf = (context: WalkContext, kind: ScanKind) => [...context.open].reverse().find((element) => element.kind === kind);

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.trim().normalize("NFC");
  const page = context.doc.pages.find((entry) => entry.pageNumber === line.pageNumber);
  if (!page) return null;
  const median = medianSizeOf(page);

  // O capítulo: o algarismo sozinho no alto à direita, e o título em corpo grande logo abaixo.
  if (/^[1-7]$/.test(text) && line.x0 > page.width * 0.6 && line.y0 < page.height * 0.2) {
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < median * 1.1 || next.y0 > page.height * 0.4) break;
      title.push(next.text.trim());
    }
    if (title.length > 0) {
      const number = text;
      const state = tocState(context.doc);
      if (!state.memo.has(-line.order)) {
        state.memo.set(-line.order, null);
        const before = TOC.map((entry) => entry.code.split(".")[0]).lastIndexOf(String(Number(number) - 1));
        state.last = Math.max(before, -1);
        state.chapter = Number(number);
      }
      return {
        kind: "CHAPTER",
        label: `Capítulo ${number}`,
        number,
        title: CHAPTER_TITLES[number] ?? titleOf(title.join(" ")),
        extent: "heading",
        lines: 1 + title.length,
        confidence: { pattern: 0.9, typography: 0.9 },
        evidence: ["o número do capítulo sozinho no alto da página, com o título em corpo grande logo abaixo"],
      };
    }
  }

  // O capítulo cujo algarismo a camada perdeu: o título em corpo grande no alto da página, o do próximo capítulo.
  const nextChapter = tocState(context.doc).chapter + 1;
  const expected = CHAPTER_TITLES[String(nextChapter)];
  if (expected !== undefined && line.y0 < page.height * 0.4 && line.size >= median * 1.1 && similar(lettersOf(text), lettersOf(expected))) {
    const state = tocState(context.doc);
    if (!state.memo.has(-line.order)) {
      state.memo.set(-line.order, null);
      state.last = Math.max(TOC.map((entry) => entry.code.split(".")[0]).lastIndexOf(String(nextChapter - 1)), -1);
      state.chapter = nextChapter;
    }
    let extra = 0;
    for (let offset = 1; offset <= 2; offset++) {
      const more = context.peek(offset);
      if (!more || more.pageNumber !== line.pageNumber || more.size < line.size * 0.9 || more.y0 > page.height * 0.4) break;
      extra++;
    }
    return {
      kind: "CHAPTER",
      label: `Capítulo ${nextChapter}`,
      number: String(nextChapter),
      title: expected,
      extent: "heading",
      lines: 1 + extra,
      confidence: { pattern: 0.85, typography: 0.85, continuity: 0.9 },
      evidence: ["o título do capítulo em corpo grande no alto da página (o algarismo não veio da camada)"],
    };
  }

  const left = bodyLeft(page);

  // Seção, subseção ou lista de exercícios: o título é procurado entre os próximos do sumário (a camada erra os números).
  // O número às vezes é uma linha própria ("4.3." e, ao lado, "Exercícios").
  const next = context.peek(1);
  const split = /^[^\p{L}]{0,3}[\dIl|Oo.\s]{2,8}$/u.test(text) && next !== undefined && next.pageNumber === line.pageNumber && Math.abs(next.y0 - line.y0) < 14 && next.x0 > line.x0;
  const full = split ? `${text} ${next!.text.trim().normalize("NFC")}` : text;
  const lead = leadOf(full);
  // Sem número (a camada o perdeu), vale o título grande que é o seguinte do sumário.
  const bare = lead === null && line.size >= median * 0.9 && /^[^\p{L}\d]{0,3}\p{Lu}/u.test(full);
  if ((lead !== null || bare) && full.length <= 120 && line.x0 <= left + 120) {
    const rest = lettersOf(lead === null ? full : full.slice(lead.length));
    const state = tocState(context.doc);
    let entry: TocEntry | null | undefined = state.memo.get(line.order);
    if (entry === undefined) {
      const from = state.last + 1;
      entry = TOC.slice(from, bare ? from + 2 : from + 5).find((candidate) => similar(rest, lettersOf(candidate.title))) ?? null;
      state.memo.set(line.order, entry);
      if (entry) state.last = TOC.indexOf(entry);
    }
    if (entry) {
      const heading = entry.kind;
      return {
        kind: heading,
        label: entry.code,
        number: entry.code,
        title: heading === "EXERCISE_GROUP" ? "Exercícios" : entry.title,
        extent: heading === "EXERCISE_GROUP" ? "until-boundary" : "heading",
        lines: split ? 2 : 1,
        confidence: { pattern: 0.85, continuity: 0.9, layout: 0.8 },
        evidence: ["o título está no sumário do livro, na ordem", `a camada leu "${full.slice(0, 40)}"`],
        ...(heading === "EXERCISE_GROUP" ? { metadata: { exercise: entry.code } } : {}),
      };
    }
  }

  // O exemplo: "Exemplo 3:" no começo da linha — ou "Exemplo" numa linha e "2: ..." ao lado, que a camada parte em duas.
  const lone = /^Exemplo$/.test(text) && next !== undefined && next.pageNumber === line.pageNumber && Math.abs(next.y0 - line.y0) < 14 && /^\d{1,2}\s*[:.]/.test(next.text.trim());
  // A ordem de leitura pode trazer o "2: ..." antes do "Exemplo" que está uns pontos mais abaixo.
  const swapped = /^\d{1,2}\s*:/.test(text) && next !== undefined && next.pageNumber === line.pageNumber && Math.abs(next.y0 - line.y0) < 18 && /^Exemplo$/.test(next.text.trim());
  const example = lone ? /^Exemplo\s*(\d{1,2})?\s*[:.]/.exec(`Exemplo ${next!.text.trim()}`) : swapped ? /^Exemplo\s*(\d{1,2})?\s*[:.]/.exec(`Exemplo ${text}`) : /^Exemplo\s*(\d{1,2})?\s*[:.]/.exec(text);
  if (example && !openOf(context, "EXERCISE_GROUP")) {
    const previous = context.lastSibling("EXAMPLE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const printed = example[1] === undefined ? null : Number.parseInt(example[1], 10);
    // "como no Exemplo 1:" que quebra a linha não é o exemplo: o número de um exemplo novo só cresce dentro da seção.
    if (printed !== null && printed <= before && printed !== 1) return null;
    if (printed === 1 && before >= 1) return null;
    const number = printed !== null && printed >= 1 && printed <= before + 3 ? printed : before + 1;
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${number}`,
      number: String(number),
      title: null,
      extent: "block",
      lines: lone || swapped ? 2 : 1,
      confidence: { pattern: 0.9, layout: 0.85 },
      evidence: ["Exemplo N:"],
    };
  }

  // O exercício da lista: o número (lido, ou o que a camada estragou) e uma maiúscula, na margem do corpo.
  const group = openOf(context, "EXERCISE_GROUP");
  if (group && line.x0 <= left + 16 && !MARKER.test(text)) {
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    const alone = ALONE.exec(text);
    const start = alone ?? EXERCISE_START.exec(text);
    const misread = start === null ? MISREAD.exec(text) : null;
    const guess = misread === null ? null : misread[1] === "" ? 1 : Number.parseInt(`1${misread[1]}`, 10);
    if (start || (misread && guess !== null && guess > before && guess <= before + 3)) {
      const printed = start?.[1] === undefined ? guess : Number.parseInt(start[1], 10);
      // "11) O número…" no meio do enunciado é um subitem, não o exercício 11: o número impresso tem de estar ao alcance do seguinte.
      if (printed !== null && printed > before + 3) return null;
      const number = printed !== null && printed > before ? printed : before + 1;
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        extent: "until-boundary",
        title: null,
        lines: 1,
        confidence: { pattern: 0.8, continuity: printed === number ? 0.95 : 0.7, layout: 0.85 },
        evidence: ["número e maiúscula na margem do bloco de exercícios", printed === number ? "o número está na camada" : "o número foi lido de outro jeito: conta como o seguinte"],
        metadata: { printedNumber: printed ?? 0, ...(printed === number ? {} : { numberInferred: 1 }) },
      };
    }
  }
  return null;
}

/** A abertura (capa, sumário, prólogo), o fim (bibliografia e índice). */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const ordered = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const isOpener = (page: PageModel) => {
    const median = medianSizeOf(page);
    return page.lines.some((line) => /^1$/.test(line.text.trim()) && line.x0 > page.width * 0.6 && line.y0 < page.height * 0.2 && ordered.length > 0 && line.size <= median * 1.4) && page.lines.some((line) => /Teorema/.test(line.text));
  };
  const first = ordered.find(isOpener);
  const back = ordered.find((page) => page.pageNumber > 300 && page.lines.some((line) => /^Bibliografia$/.test(line.text.trim()) && line.y0 < page.height * 0.2));
  const start = ordered[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, conteúdo, prólogo)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (back) zones.push({ label: "Bibliografia e índice", from: back.pageNumber, skip: true });
  return zones;
}

export const bookDjairoEdoV1: CaptureProfile = {
  id: "book-djairo-edo-v1",
  version: 1,
  label: "Figueiredo e Neves — Equações Diferenciais Aplicadas",
  documentKind: "BOOK",
  description:
    'Equações Diferenciais Aplicadas (Figueiredo e Neves, IMPA), escaneada sem camada de texto: o app reconhece o texto (OCR) para achar a estrutura — capítulo, seção N.M, subseção N.M.K (achadas na ordem do sumário), exemplos e as listas "Exercícios" —, e toda a matemática vem da visão. A chave é "lista + número".',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  zones: zonesOf,

  prepare(pages) {
    // O cabeçalho corrente (número da página, "Cap. 2", título da seção) não é texto do livro.
    return pages.map((page) => ({ ...page, lines: page.lines.filter((line) => line.y0 >= page.height * 0.08) }));
  },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let exemplos = 0;
    let secoes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.trim().normalize("NFC");
        if (/^Exemplo\s*\d{0,2}\s*:/.test(text)) exemplos++;
        if (/^\d\.\d\.?\s+\p{Lu}/u.test(text)) secoes++;
      }
    }
    // sem "Exemplo N:" não é o Djairo: só o "N.M Título" casa também o "2.1. IDENTIFY" do manual do Young
    return { score: exemplos === 0 ? 0 : Math.min(1, (exemplos + secoes) / (paginas * 1.5)), evidence: `${exemplos} "Exemplo N:" e ${secoes} títulos "N.M" em ${paginas} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(rawDrafts, context) {
    const drafts = renumberExercises(rawDrafts);
    const keyed = rekey(drafts, (draft, parent) => {
      const parentNumber = parent?.number ?? null;
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "SUBSECTION") return draft.number === null ? null : `SUBSECTION:${draft.number}`;
      if (draft.kind === "EXAMPLE") return draft.number !== null && parentNumber !== null ? `EXAMPLE:${parentNumber}:${draft.number}` : draft.number !== null ? `EXAMPLE:${chapterNumberOf(parent)}:${draft.number}` : null;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parentNumber !== null && draft.number !== null ? `QUESTION:${parentNumber}:${draft.number}` : null;
      return null;
    });
    return captionFigures(stretchRegions(keyed, context.pages), context.pages, (kind) => CONTAINS[kind]?.includes("FIGURE") === true).map((draft) => {
      if (draft.kind === "FIGURE") return draft;
      const prompt = draft.kind === "EXERCISE" ? "edoesc-item" : "edoesc-teoria";
      return draft.kind === "EXERCISE_GROUP" ? { ...draft, needsMath: false } : withVisionAlways(draft, prompt);
    });
  },

  isProtected(line) {
    const text = line.text.trim().normalize("NFC");
    return /^Exemplo\s*\d{0,2}\s*[:.]/.test(text) || (leadOf(text) !== null && text.length <= 100 && /^\d/.test(text));
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Equações Diferenciais Aplicadas (Figueiredo e Neves): capítulo, seção N.M, subseção N.M.K, exemplos numerados, listas de exercícios (EXERCISE_GROUP) e exercício numerado."),
};

/**
 * Os exercícios de uma lista são numerados 1, 2, 3…: o número que a camada leu serve de evidência, não de verdade ("3" lido como
 * "4" não pode empurrar todos os seguintes). número
 * repetido ou fora de ordem conta como o seguinte da sequência.
 */
export function renumberExercises(drafts: readonly DraftItem[]): DraftItem[] {
  const result = [...drafts];
  const byParent = new Map<string | null, number[]>();
  drafts.forEach((draft, index) => {
    if (draft.kind === "EXERCISE") byParent.set(draft.parentKey, [...(byParent.get(draft.parentKey) ?? []), index]);
  });
  for (const indexes of byParent.values()) {
    const printed = indexes.map((index) => Number(drafts[index]!.metadata["printedNumber"] ?? 0));
    let current = 0;
    indexes.forEach((index, position) => {
      const read = printed[position]!;
      const next = printed[position + 1] ?? 0;
      let number = current + 1;
      if (read > current + 1 && read <= current + 3 && (next === 0 || next > read)) number = read;
      current = number;
      const draft = drafts[index]!;
      if (String(number) !== draft.number) result[index] = { ...draft, number: String(number), originalLabel: `${number}.`, metadata: { ...draft.metadata, numberInferred: 1 } };
    });
  }
  return result;
}

const chapterNumberOf = (parent: { number?: string | null } | null): string => (parent?.number ?? "0").split(".")[0] ?? "0";
