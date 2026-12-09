import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildAlglinItems, ENGLISH, rectOf, type AlglinContext, type AlglinDialect, type AlglinEvent, type AlglinOpening } from "./alglin-teo-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-alglin-axler-v1` — *Linear Algebra Done Right*, 3ª ed., de Sheldon Axler (Springer, 2015), 352 páginas, PDF de LaTeX
 * (Times + MathTime, 375×636 pt). A camada de texto da prosa é boa, mas a fonte de matemática vem com o mapa de glifos trocado
 * (a "∈" sai como "2", a "=" como "D", a "+" como "C"): toda faixa com um trecho de matemática vai à visão, e o `digitalGuard` não
 * serve (a camada não é referência). O livro não traz respostas.
 *
 * O livro, como o PDF o entrega:
 *
 *     CHAPTER / N / título     abertura: "CHAPTER" de 13,8 pt, o número de 70 a 80 pt e o título itálico de 24,8 pt
 *     N.A  Título              seção: 17,2 pt (o capítulo 4 não tem seções)
 *     Título                   subseção: Medi de 12 pt na margem
 *     N.M Definition nome      item numerado em negrito na margem: Definition, Notation, nome do teorema…; o enunciado vai numa
 *                              caixa sombreada (retângulo de 333 pt); "N.M Example" abre entre dois filetes e vai até o de baixo
 *     Proof                    a demonstração, até o quadradinho desenhado na margem direita
 *     EXERCISES N.A            o bloco de exercícios da seção; cada um é "N" na margem, sem ponto
 *     Photo Credits            fecha o livro (índices ficam de fora)
 *
 * As notas de margem (itálico de 10 pt) não entram: são comentários, não teoria.
 *
 * **A chave estável** do exercício é a seção + o número: `QUESTION:1.A:3`; o grupo é `GROUP:1.A`.
 */

const SECTION = /^(\d{1,2}\.[A-F])\s+(\S.*)$/;
const ITEM = /^(\d{1,2}\.\d{1,3})\s+([A-Z]\S*.*)$/;
const EXERCISES = /^EXERCISES\s+(\d{1,2}(?:\.[A-F])?)$/;
const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();
const isMedi = (s: TextSpan): boolean => /Medi$/.test(s.fontName);
const isMath = (s: TextSpan): boolean => /MT2/.test(s.fontName) || (isMedi(s) && s.text.trim().length <= 3 && s.size < 11.5 === false && /^[A-Za-z0-9]{1,3}$/.test(s.text.trim()) && s.size >= 10.5) || /[Ā-˿∀-⋿]/u.test(s.text);

function openingOf(_page: PageModel, spans: readonly TextSpan[]): AlglinOpening | null {
  const marker = spans.find((s) => s.size >= 13 && s.size <= 14.5 && textOf(s) === "CHAPTER" && s.baseline < 45);
  if (!marker) return null;
  const number = spans.find((s) => s.size >= 60 && /^\d{1,2}$/.test(textOf(s)));
  if (!number) return null;
  const title = spans.filter((s) => s.size >= 24 && s.size < 30 && s.text.trim() !== "").sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (title.length === 0) return null;
  const text = title.map(textOf).join(" ").replace(/\s+/g, " ").trim();
  return { number: textOf(number), title: text, spans: [marker, number, ...title], rect: rectOf([marker, number, ...title]) };
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => openingOf(page, page.lines.flatMap((line) => line.spans)) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]!.pageNumber;
  if (opener.pageNumber > first) zones.push({ label: "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const credits = sorted.find((page) => page.pageNumber > opener.pageNumber && page.lines.some((line) => line.size >= 20 && /^Photo Credits$/.test(line.text.trim())));
  if (credits) zones.push({ label: "Créditos e índices", from: credits.pageNumber, skip: true });
  return zones;
}

/** Onde o bloco acaba: o fundo da caixa sombreada do enunciado, ou o filete de baixo do exemplo. */
function endOf(page: PageModel, heading: TextSpan, example: boolean): number | undefined {
  const wide = page.graphics.filter((g) => g.kind === "drawing" && g.x1 - g.x0 >= 300);
  if (!example) {
    const box = wide.find((g) => g.y1 - g.y0 >= 20 && g.y0 <= heading.y0 + 4 && g.y0 >= heading.y0 - 30 && g.y1 >= heading.y1);
    return box?.y1;
  }
  const top = wide.find((g) => g.y1 - g.y0 <= 2 && g.y0 <= heading.y0 + 2 && g.y0 >= heading.y0 - 24);
  if (!top) return undefined;
  const bottom = wide.filter((g) => g.y1 - g.y0 <= 2 && g.y0 > heading.y1 + 4).sort((a, b) => a.y0 - b.y0)[0];
  return bottom?.y0;
}

/** A caixa da nota de margem (largura de uma coluna estreita): o que está dentro dela é comentário, não teoria. */
function noteBoxes(page: PageModel): readonly { x0: number; y0: number; x1: number; y1: number }[] {
  return page.graphics.filter((g) => g.kind === "drawing" && g.x1 - g.x0 >= 120 && g.x1 - g.x0 <= 162 && g.y1 - g.y0 >= 18 && g.x0 >= 15);
}
const inNote = (page: PageModel, span: TextSpan): boolean => {
  const cx = (span.x0 + span.x1) / 2;
  const cy = span.baseline - span.size * 0.3;
  return noteBoxes(page).some((g) => cx >= g.x0 - 2 && cx <= g.x1 + 2 && cy >= g.y0 - 2 && cy <= g.y1 + 2);
};

function classify(context: AlglinContext): AlglinEvent | null {
  const { band, plain, first, mode, page } = context;
  // Com uma nota de margem à esquerda, o texto recua para a coluna da direita.
  const note = noteBoxes(page).find((g) => g.x0 < 60 && g.y0 - 6 < band.y1 && g.y1 + 6 > band.y0);
  const margin = note ? note.x1 + 14 : 21;
  if (first.x0 > margin + 23) return null;
  const hasMath = band.spans.some(isMath);
  if (first.size >= 16 && first.size <= 18) {
    const m = SECTION.exec(plain);
    if (m) return { t: "section", level: "SECTION", number: m[1]!, title: m[2]!.replace(/\s+/g, " ") };
  }
  const ex = EXERCISES.exec(plain);
  if (ex) return { t: "exercises", group: ex[1]! };
  if (mode === "exercises") {
    // O delimitador alto da matriz do enunciado ("(" de várias linhas) pode vir antes do número na faixa: sai do começo.
    const text = plain.replace(/^[^A-Za-z0-9]+/, "");
    const m = /^(\d{1,3})(?:\s|$)/.exec(text);
    const numberSpan = m ? band.spans.find((s) => textOf(s).startsWith(m[1]!) && s.x0 <= 42) : undefined;
    if (m && numberSpan) {
      const n = Number.parseInt(m[1]!, 10);
      const last = context.lastQuestion;
      if ((last === null && n === 1) || (last !== null && (n === last + 1 || (n === 1 && last > 1)))) return { t: "question", number: String(n), label: String(n) };
    }
    return null;
  }
  if (mode !== "theory") return null;
  if (isMedi(first) && first.size >= 11.5 && first.size <= 12.6 && first.x0 <= 30 && plain.length <= 70 && !hasMath && !/^\d/.test(plain) && band.spans.every((s) => s.size >= 11 || textOf(s) === "")) {
    return { t: "section", level: "SUBSECTION", number: "", title: plain };
  }
  const item = ITEM.exec(plain);
  if (item && first.x0 <= margin + 11) {
    const [, number, rest] = item;
    const word = /^(\S+)/.exec(rest!)![1]!;
    if (word === "Example") {
      const endY = endOf(page, first, true);
      return { t: "label", label: { role: "example", label: `Example ${number}`, number: number!, title: null, unique: number!, ...(endY !== undefined ? { endY } : {}) } };
    }
    const endY = endOf(page, first, false);
    const named = word === "Definition" || word === "Notation" ? rest!.replace(/^(\S+)\s+/, "$1: ") : rest!;
    return { t: "label", label: { role: "statement", label: word, number: number!, title: hasMath ? null : `${number} ${named}`.replace(/\s+/g, " ").slice(0, 120), unique: null, ...(endY !== undefined ? { endY } : {}) } };
  }
  if (/^Proof\b/.test(plain) && first.x0 <= margin + 11) return { t: "label", label: { role: "proof", label: "Proof", number: null, title: "Proof", unique: null } };
  return null;
}

export const AXLER: AlglinDialect = {
  code: "axler",
  lang: ENGLISH,
  headerBaseline: 32,
  left: 21,
  right: 354,
  indent: 12,
  geometry: false,
  isMathSpan: isMath,
  zones: zonesOf,
  opening: openingOf,
  // A nota de margem e a legenda: itálico de 10 pt (o corpo do livro é de 10,9 pt).
  isSide: (span, page) => (/ReguItal$/.test(span.fontName) && span.size <= 10.2 && !(span.size >= 24)) || inNote(page, span),
  columnRight: (band, page) => {
    const box = noteBoxes(page).find((g) => g.x0 >= 150 && g.y0 - 6 < band.y1 && g.y1 + 6 > band.y0);
    return box ? box.x0 - 8 : 354;
  },
  classify,
  spansParagraphs: (label) => label.role !== "statement" || label.endY !== undefined,
  prompts: { item: "alglin-teo-item", teoria: "alglin-teo-teoria", exemplo: "alglin-teo-exemplo" },
  digitalGuard: false,
  figure: { minWidth: 36, minHeight: 30, maxWidth: 320 },
  proofEndsAtMark: true,
  answerless: true,
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookAlglinAxlerV1: CaptureProfile = {
  id: "book-alglin-axler-v1",
  version: 1,
  label: "Axler — Linear Algebra Done Right",
  documentKind: "BOOK",
  description:
    'Linear Algebra Done Right, 3ª ed. (Axler), PDF de LaTeX com a fonte de matemática de glifos trocados: capítulos "CHAPTER N", seções "N.A", itens numerados "N.M Definition / Example / nome do teorema" em caixas, demonstrações até o quadradinho, exercícios "N" por seção. Sem respostas no livro. A prosa vem da camada de texto; toda faixa com matemática é lida pela visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.normalize("NFC").trim();
        if (line.size >= 60 && /^\d{1,2}$/.test(text)) aberturas++;
        else if (line.size >= 16 && line.size <= 18 && SECTION.test(text)) secoes++;
        else if (ITEM.test(text) || EXERCISES.test(text)) rotulos++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 4 + secoes * 2 + rotulos) / (paginas * 1.5)),
      evidence: `${aberturas} aberturas (número de 70 pt), ${secoes} seções "N.A" e ${rotulos} itens "N.M …" / "EXERCISES N.A" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: (pages) => buildAlglinItems(pages, AXLER),

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Linear Algebra Done Right de Axler, em inglês: capítulo (CHAPTER), seção "N.A" (SECTION), teoria (CONTENT, EXAMPLE), bloco "EXERCISES N.A" (EXERCISE_GROUP) e exercício "N" (QUESTION).',
    ),
};
