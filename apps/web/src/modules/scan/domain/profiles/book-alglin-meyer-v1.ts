import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildAlglinItems, ENGLISH, rectOf, type AlglinContext, type AlglinDialect, type AlglinEvent, type AlglinOpening } from "./alglin-teo-kit";
import { titleCase } from "./book-alglin-friedberg-v1";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-alglin-meyer-v1` — *Matrix Analysis and Applied Linear Algebra*, de Carl D. Meyer (SIAM, 2000), 727 páginas, PDF de LaTeX
 * (Computer Modern + Times-Bold nos títulos, 468×612 pt). O livro não traz respostas: o manual de soluções é outro volume.
 *
 * O livro, como o PDF o entrega:
 *
 *     CHAPTER N / título       abertura: "CHAPTER N" em Times-Bold de 13,9 pt e o título em Times-Bold de 27,9 pt (uma ou duas
 *                              linhas); a primeira seção abre na mesma página
 *     N.M TÍTULO               seção: Times-Bold de 13,9 pt em maiúsculas, na margem esquerda (x ≈ 18)
 *     Título centrado          o enunciado do teorema ou da definição vem numa caixa desenhada (retângulo de 346 pt), com o nome
 *                              em Times-Bold de 13,9 pt centrado; a caixa fecha o bloco
 *     Proof. / Proof of (…).   a demonstração, até o quadradinho desenhado no fim da linha
 *     Example N.M.K            o exemplo, na margem (Times-Bold de 12 pt), vai até o fim do parágrafo "Solution"
 *     Exercises for section N.M   o bloco de exercícios da seção; cada um é "N.M.K." na margem do texto (x ≈ 105), recuo pendente
 *     Index                    fecha o livro
 *
 * **A chave estável** do exercício é a seção + o número: `QUESTION:1.5:3` (o exercício 1.5.3); o grupo é `GROUP:1.5`.
 */

const TIMES = /^Times-Bold$/;
const QUESTION = /^(\d{1,2}\.\d{1,2})\.(\d{1,3})\.\s/;
const SECTION = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const EXAMPLE = /^Example\s+(\d{1,2}\.\d{1,2}\.\d{1,3})$/;
const EXERCISES = /^Exercises for section\s+(\d{1,2}\.\d{1,2})$/;
const PROOF = /^Proof(?:\s+of\b[^.]*)?\./;

const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();
const isHeading = (s: TextSpan): boolean => TIMES.test(s.fontName) && s.size >= 13 && s.size <= 14.5;

function openingOf(_page: PageModel, spans: readonly TextSpan[]): AlglinOpening | null {
  const marker = spans.find((s) => TIMES.test(s.fontName) && s.size >= 13 && s.size <= 14.5 && textOf(s) === "CHAPTER");
  if (!marker) return null;
  const big = spans.filter((s) => TIMES.test(s.fontName) && s.size >= 25 && s.text.trim() !== "").sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const numberSpan = big.find((s) => /^\d{1,2}$/.test(textOf(s)) && Math.abs(s.baseline - marker.baseline) <= 4);
  if (!numberSpan) return null;
  const title = big.filter((s) => s !== numberSpan);
  if (title.length === 0) return null;
  const text = title.map(textOf).join(" ").replace(/\s+/g, " ").trim();
  return { number: textOf(numberSpan), title: text, spans: [marker, numberSpan, ...title], rect: rectOf([marker, numberSpan, ...title]) };
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => openingOf(page, page.lines.flatMap((line) => line.spans)) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]!.pageNumber;
  if (opener.pageNumber > first) zones.push({ label: "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const index = sorted.find((page) => page.pageNumber > opener.pageNumber && page.lines.some((line) => line.size >= 13 && line.text.trim() === "Index" && line.x0 > 150 && line.y0 < 30));
  if (index) zones.push({ label: "Índice remissivo", from: index.pageNumber, skip: true });
  return zones;
}

/** A caixa desenhada do teorema ou da definição que contém o título centrado. */
function boxAround(page: PageModel, heading: TextSpan): { y1: number } | null {
  const hit = page.graphics.find(
    (g) => g.kind === "drawing" && g.x0 >= 96 && g.x0 <= 108 && g.x1 - g.x0 >= 300 && g.y1 - g.y0 >= 20 && g.y0 <= heading.y0 + 4 && g.y0 >= heading.y0 - 45 && g.y1 >= heading.y1,
  );
  return hit ? { y1: hit.y1 } : null;
}

function classify(context: AlglinContext): AlglinEvent | null {
  const { band, plain, first, section, mode, page } = context;
  const lead = textOf(first);
  if (TIMES.test(first.fontName) && first.x0 < 40) {
    if (isHeading(first)) {
      const m = SECTION.exec(plain);
      if (m) {
        const next = context.next[0];
        const wraps = next !== undefined && next.spans.some((s) => isHeading(s) && s.x0 < 40) && next.y0 - band.y1 < 8 && !SECTION.test(next.spans.map(textOf).join(" ").trim());
        const title = wraps ? `${m[2]} ${next!.spans.map(textOf).join(" ").trim()}` : m[2]!;
        return { t: "section", level: "SECTION", number: m[1]!, title: /[a-z]{2}/.test(title) ? title : titleCase(title), ...(wraps ? { extraBands: 1 } : {}) };
      }
    }
    const ex = EXERCISES.exec(plain);
    if (ex) return { t: "exercises", group: ex[1]! };
    if (mode === "theory") {
      const example = EXAMPLE.exec(plain);
      if (example) return { t: "label", label: { role: "example", label: `Example ${example[1]}`, number: example[1]!, title: null, unique: example[1]! } };
    }
  }
  if (mode === "exercises") {
    const m = QUESTION.exec(plain);
    if (m && first.x0 >= 98 && first.x0 <= 114 && lead.length > 0) {
      const n = Number.parseInt(m[2]!, 10);
      const last = context.lastQuestion;
      const inGroup = context.group === null || m[1] === context.group;
      if (inGroup && ((last === null && n <= 2) || (last !== null && ((n > last && n <= last + 3) || (n === 1 && last > 1))))) return { t: "question", number: String(n), label: `${m[1]}.${n}.` };
    }
    return null;
  }
  if (mode !== "theory") return null;
  if (isHeading(first) && first.x0 >= 110 && (first.x0 + first.x1) / 2 > 200 && band.spans.length <= 3) {
    const box = boxAround(page, first);
    const name = plain.replace(/\s+/g, " ").trim();
    return { t: "label", label: { role: "statement", label: name, number: null, title: name, unique: null, ...(box ? { endY: box.y1 } : {}) } };
  }
  if (PROOF.test(plain) && first.x0 >= 98 && first.x0 <= 130) return { t: "label", label: { role: "proof", label: "Proof", number: null, title: "Proof", unique: null } };
  void section;
  return null;
}

export const MEYER: AlglinDialect = {
  code: "meyer",
  lang: ENGLISH,
  headerBaseline: 30,
  left: 102,
  right: 448,
  indent: 14,
  geometry: true,
  proseFont: /^(CMR10|CMTI10|CMBX10|CMSL10|CMBXTI10|CMR9|Times-Roman)$/,
  zones: zonesOf,
  opening: openingOf,
  classify,
  spansParagraphs: (label) => label.role !== "statement" || label.endY !== undefined,
  prompts: { item: "alglin-teo-item", teoria: "alglin-teo-teoria", exemplo: "alglin-teo-exemplo" },
  // A camada de texto do Meyer perde as chaves e os parênteses altos das matrizes; a trava devolvia esse texto no lugar da leitura certa.
  digitalGuard: false,
  figure: { minWidth: 36, minHeight: 30, maxWidth: 330 },
  proofEndsAtMark: true,
  answerless: true,
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
};

export const bookAlglinMeyerV1: CaptureProfile = {
  id: "book-alglin-meyer-v1",
  version: 1,
  label: "Meyer — Matrix Analysis and Applied Linear Algebra",
  documentKind: "BOOK",
  description:
    'Matrix Analysis and Applied Linear Algebra (Meyer), PDF de LaTeX: capítulos "CHAPTER N", seções "N.M TÍTULO", teoremas e definições em caixas com nome, demonstrações até o quadradinho, exemplos "Example N.M.K" até o parágrafo "Solution", exercícios "N.M.K." por seção. Sem respostas no livro. Conta refeita pela geometria dos glifos; a visão lê só o que a geometria não explica.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let rotulos = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.normalize("NFC").trim();
        if (TIMES.test(line.fontName) && /^CHAPTER(\s+\d{1,2})?$/.test(text) && line.size >= 13) aberturas++;
        else if (TIMES.test(line.fontName) && line.size >= 13 && SECTION.test(text) && !/[a-z]{3,}/.test(text)) secoes++;
        else if (TIMES.test(line.fontName) && (EXAMPLE.test(text) || EXERCISES.test(text))) rotulos++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 4 + secoes * 2 + rotulos) / (paginas * 1.5)),
      evidence: `${aberturas} aberturas "CHAPTER N", ${secoes} seções "N.M TÍTULO" e ${rotulos} rótulos "Example N.M.K" / "Exercises for section N.M" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: (pages) => buildAlglinItems(pages, MEYER),

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Matrix Analysis and Applied Linear Algebra de Meyer, em inglês: capítulo (CHAPTER), seção "N.M" (SECTION), teoria (CONTENT, EXAMPLE), bloco "Exercises for section N.M" (EXERCISE_GROUP) e exercício "N.M.K." (QUESTION).',
    ),
};
