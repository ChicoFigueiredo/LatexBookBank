import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { fillGaps, mergeDangling, trimHeadRegions, withVisionCriterionEn } from "./alglin-en-kit";
import { inkFigureGraphics } from "../ink-figures";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-simon-blume-v1` — *Mathematics for Economists* (Simon e Blume, Norton, 1994), PDF **só imagem** reconhecido pelo OCR do app
 * (ADR 0014, tesseract, inglês). Livro-texto da prova de Matemática da ANPEC: a camada do OCR acerta as palavras, os números e a
 * ordem, e erra a matemática; então a estrutura vem do texto da camada e cada exercício vai inteiro à visão.
 *
 * O livro:
 *  - capítulo: "C H A P T E R 2" no alto da página de abertura, com o título em corpo grande logo abaixo; o número é a sequência;
 *  - seção: "2.1 FUNCTIONS ON R¹" (número `capítulo.seção` e título em maiúsculas), na sequência do capítulo;
 *  - exercícios: o título "EXERCISES" no fim da seção e os exercícios numerados `capítulo.número` (**o número corre pelo capítulo todo,
 *    não recomeça a cada seção**: "2.7", "2.8", … "2.14"), com partes `a)`, `b)`;
 *  - as respostas dos ímpares ("Selected Answers", "Chapter 8 Answers", "8.1 c) …") têm perfil próprio (`book-simon-blume-respostas-v1`).
 *
 * **A chave estável**: `CHAPTER:<n>`, `SECTION:<n.m>`, `GROUP:<n>` (um grupo por capítulo, juntando os "EXERCISES" das seções, porque as
 * respostas do fim se casam por capítulo e número), `QUESTION:<n>:<número>` e `…:<letra>`.
 * Teoria, exemplos e teoremas não são capturados (o que a prova pede é o exercício e a resposta).
 */

/**
 * Os capítulos do sumário: o número que o OCR lê no alto da abertura some ou erra (a página reconhecida perde o algarismo da borda), e o PDF
 * deste livro não tem os capítulos 3 e 4, então a sequência também não serve. O título, em corpo grande, é o que identifica o capítulo.
 */
const CHAPTERS: readonly (readonly [number, string])[] = [
  [1, "Introduction"], [2, "One-Variable Calculus: Foundations"], [3, "One-Variable Calculus: Applications"], [4, "One-Variable Calculus: Chain Rule"],
  [5, "Exponents and Logarithms"], [6, "Introduction to Linear Algebra"], [7, "Systems of Linear Equations"], [8, "Matrix Algebra"],
  [9, "Determinants: An Overview"], [10, "Euclidean Spaces"], [11, "Linear Independence"], [12, "Limits and Open Sets"],
  [13, "Functions of Several Variables"], [14, "Calculus of Several Variables"], [15, "Implicit Functions and Their Derivatives"],
  [16, "Quadratic Forms and Definite Matrices"], [17, "Unconstrained Optimization"], [18, "Constrained Optimization I: First Order Conditions"],
  [19, "Constrained Optimization II"], [20, "Homogeneous and Homothetic Functions"], [21, "Concave and Quasiconcave Functions"],
  [22, "Economic Applications"], [23, "Eigenvalues and Eigenvectors"], [24, "Ordinary Differential Equations: Scalar Equations"],
  [25, "Ordinary Differential Equations: Systems of Equations"], [26, "Determinants: The Details"], [27, "Subspaces Attached to a Matrix"],
  [28, "Applications of Linear Independence"], [29, "Limits and Compact Sets"], [30, "Calculus of Several Variables II"],
];

/**
 * Os títulos que a camada de OCR não entrega na forma "n.m TÍTULO EM MAIÚSCULAS": os de "(optional)", os de caixa mista ("14.9 Epilogue"), o
 * número sozinho na margem ("14.6", o título na linha de baixo), o número mal lido ("124" por "12.4", "5.38" por "5.3") e as "NOTES" do fim do
 * capítulo 21. Sem eles o último exercício da lista anterior engole a teoria que vem depois. Página do PDF, topo da linha (pontos) e o texto
 * que a linha começa a ter; este livro é um PDF fixo, como o sumário de `CHAPTERS`.
 */
const LOST_HEADS: readonly { readonly page: number; readonly y: number; readonly code: string; readonly starts: RegExp; readonly title: string }[] = [
  { page: 65, y: 31, code: "5.3", starts: /^5\.3/, title: "Logarithms" },
  { page: 155, y: 261, code: "8.6", starts: /^8\.6/, title: "Partitioned Matrices (optional)" },
  { page: 158, y: 30, code: "8.7", starts: /^8\.7/, title: "Decomposing Matrices (optional)" },
  { page: 242, y: 467, code: "12.4", starts: /^12\.?4/, title: "Closed Sets" },
  { page: 295, y: 350, code: "14.6", starts: /^14\.6/, title: "Directional Derivatives and Gradients" },
  { page: 309, y: 28, code: "14.9", starts: /^14\.9/, title: "Epilogue" },
  { page: 340, y: 258, code: "15.5", starts: /^15\.5/, title: "The Inverse Function Theorem (optional)" },
  { page: 517, y: 36, code: "notes", starts: /^NOTES$/, title: "Notes" },
  { page: 630, y: 505, code: "24.4", starts: /^24\.4/, title: "Existence of Solutions" },
  { page: 745, y: 481, code: "27.7", starts: /^27\.7/, title: "Appendix" },
];

/**
 * Os exercícios cujo número a camada de OCR perdeu ("73" por "7.3", "§.11" por "5.11", nada no lugar de "25.29") ou leu errado ("11.18" por
 * "11.15", "19.18" por "19.15", "6.1" por "6.7", "1.25" por "7.25"): página do PDF, topo da linha que o começa (pontos) e o número impresso,
 * conferidos na imagem da página. Sem eles o exercício some (vai dentro do anterior) ou fica com o número errado, e a resposta não casa.
 */
const LOST_NUMBERS: readonly (readonly [page: number, y: number, chapter: number, number: number])[] = [
  [79, 414, 5, 11], [96, 230, 6, 7], [104, 30, 7, 3], [104, 137, 7, 5], [108, 535, 7, 9], [116, 411, 7, 18], [126, 445, 7, 25],
  [127, 29, 7, 26], [161, 289, 8, 42], [169, 364, 9, 1], [174, 173, 9, 17], [225, 383, 11, 15], [443, 92, 19, 15], [581, 78, 23, 16],
  [683, 404, 25, 29], [683, 470, 25, 30],
];

const wordsOf = (text: string): string[] => (text.normalize("NFC").toLowerCase().match(/[a-z]{4,}/g) ?? []);

/** Distância de edição entre duas palavras (o OCR troca ou perde uma letra: "Ligenvectors"). */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * O capítulo cujo título as linhas em corpo grande dizem, entre os que vêm depois do aberto: as palavras do título do sumário (de quatro letras ou mais)
 * que aparecem nas linhas, a menos de uma troca de letra. Vale o capítulo que o algarismo lido confirma ("Constrained Optimization I" e "II" só se
 * distinguem pelo fim); senão o primeiro da sequência que casa.
 */
function chapterByTitle(titles: string, after: number, digit: number | null): number | null {
  const read = wordsOf(titles);
  if (read.length === 0) return null;
  const fits = CHAPTERS.filter(([n, title]) => {
    if (n <= after) return false;
    const known = wordsOf(title);
    const hit = known.filter((word) => read.some((candidate) => distance(candidate, word) <= (word.length >= 7 ? 2 : word.length >= 5 ? 1 : 0))).length;
    return known.length > 0 && hit / known.length >= 0.6 && hit >= Math.min(known.length, 2) && read.length <= known.length + 2;
  });
  return fits.find(([n]) => n === digit)?.[0] ?? fits[0]?.[0] ?? null;
}

/** O texto sem espaços: o tesseract espaça as letras do corpo pequeno ("2 . 1 0 a ) U s e"), e o número só se lê assim. */
const squash = (text: string): string => text.replace(/\s+/g, "");
const CHAPTER_HEAD = /^C\s*H\s*A\s*P\s*T\s*E\s*R([^A-Za-z]*)$/i;
const SECTION_HEAD = /^\W{0,2}(\d{1,2})[.,](\d{1,2})(\D.*)$/;
const EXERCISE_HEAD = /^\W{0,2}(\d{1,2})[.,](\d{1,3})(.*)$/;
const EXERCISES_HEAD = /^E[XK]ERC[I1L]SES$/;
const LETTER = /^\(?\s?([a-h])\s?[).]\s*(.*)$/;

const letters = (text: string): string => text.normalize("NFC").toUpperCase().replace(/[^A-Z]/g, "");
const upperRatio = (text: string): number => {
  const all = text.match(/\p{L}/gu) ?? [];
  return all.length === 0 ? 0 : all.filter((char) => char === char.toUpperCase() && char !== char.toLowerCase()).length / all.length;
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  SECTION: ["EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["ITEM", "FIGURE"],
};

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";
const sectionOf = (context: WalkContext): string | null => [...context.open].reverse().find((element) => element.kind === "SECTION")?.number ?? null;

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.normalize("NFC").replace(/\s+/g, " ").trim();
  const page = context.doc.pages.find((entry) => entry.pageNumber === line.pageNumber);
  if (page === undefined || text === "") return null;
  const chapter = chapterOf(context);
  const topOfPage = line.y0 <= page.height * 0.35;

  // O capítulo: "C H A P T E R 2" no alto da página de abertura (o número às vezes vai para a linha de baixo); o título são as linhas seguintes em corpo
  // grande (22 pt, contra 10 do texto). O número que o OCR leu vale quando sobe (o PDF não tem os capítulos 3 e 4); o que não sobe é a página repetida.
  const head = CHAPTER_HEAD.exec(text);
  if (topOfPage && head) {
    let consumed = 0;
    let digits = (head[1] ?? "").replace(/\D/g, "");
    const alone = context.peek(1);
    if (digits === "" && alone && alone.pageNumber === line.pageNumber && /^[\d\s]{1,6}$/.test(alone.text.trim())) {
      digits = alone.text.replace(/\s+/g, "");
      consumed = 1;
    }
    const current = Number.parseInt(chapter, 10);
    const titles: string[] = [];
    for (let offset = consumed + 1; offset <= consumed + 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < line.size * 1.4) break;
      titles.push(next.text.replace(/\s+/g, " ").trim());
    }
    // O título decide; o algarismo lido vale só quando o título não casa com nenhum do sumário. A página repetida (mesmo número) não abre capítulo.
    const read = digits === "" ? null : Number.parseInt(digits, 10);
    const byTitle = chapterByTitle(titles.join(" "), current, read);
    const number = byTitle ?? (read !== null && read > current && read <= current + 8 ? read : null);
    if (number === null || number <= current) return null;
    return {
      kind: "CHAPTER",
      label: `Chapter ${number}`,
      number: String(number),
      title: titles.length > 0 ? titles.join(" ") : null,
      extent: "heading",
      lines: 1 + consumed + titles.length,
      confidence: { pattern: 0.9, typography: 0.8, continuity: byTitle === number ? 0.95 : 0.8 },
      evidence: ["C H A P T E R no alto da página", byTitle === number ? `o título é o do capítulo ${number} no sumário` : `número ${number} lido na camada`],
    };
  }

  // A abertura sem o "C H A P T E R" na camada (o OCR perde a linha da borda): o título em corpo grande no alto da página, que é o de um capítulo
  // que vem depois do aberto, abre o capítulo.
  if (!head && line.y0 <= page.height * 0.2 && line.size >= 11) {
    const titles = [text];
    for (let offset = 1; offset <= 2; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < line.size * 0.85) break;
      titles.push(next.text.replace(/\s+/g, " ").trim());
    }
    const after = context.peek(titles.length);
    const number = after && after.pageNumber === line.pageNumber && after.size <= line.size * 0.75 ? chapterByTitle(titles.join(" "), Number.parseInt(chapter, 10), null) : null;
    if (number !== null) {
      return {
        kind: "CHAPTER",
        label: `Chapter ${number}`,
        number: String(number),
        title: titles.join(" "),
        extent: "heading",
        lines: titles.length,
        confidence: { pattern: 0.8, typography: 0.8, continuity: 0.85 },
        evidence: ["título em corpo grande no alto da página, o de um capítulo do sumário (a camada perdeu o C H A P T E R)"],
      };
    }
  }

  const lost = LOST_HEADS.find((entry) => entry.page === line.pageNumber && Math.abs(line.y0 - entry.y) <= 4 && entry.starts.test(squash(text)));
  if (lost !== undefined && chapter !== "0") {
    return {
      kind: "SECTION",
      label: lost.code,
      number: lost.code,
      title: lost.title,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8, continuity: 0.9 },
      evidence: ["título de seção que a camada não entrega em maiúsculas (lista do perfil)"],
      closes: ["EXERCISE_GROUP"],
    };
  }

  const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
  const open = context.open.at(-1)?.kind;

  // O título EXERCISES no fim da seção.
  if (EXERCISES_HEAD.test(letters(text)) && squash(text).length <= 12 && chapter !== "0") {
    const code = chapter;
    return {
      kind: "EXERCISE_GROUP",
      label: code,
      number: code,
      title: "Exercises",
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.7 },
      evidence: ["título EXERCISES no fim da seção"],
    };
  }

  const flat = squash(text);
  const inMargin = line.x0 > page.width * 0.55;

  // A seção: "2.1 FUNCTIONS ON R¹", o número seguinte da sequência do capítulo, título em maiúsculas.
  const sectionHead = SECTION_HEAD.exec(flat);
  if (sectionHead && !inMargin && chapter !== "0" && line.y0 > page.height * 0.045) {
    const body = sectionHead[3]!;
    const current = sectionOf(context);
    const before = current === null ? 0 : Number.parseInt(current.split(".")[1]!, 10);
    const read = Number.parseInt(sectionHead[2]!, 10);
    if (upperRatio(body) >= 0.8 && (body.match(/\p{L}/gu) ?? []).length >= 4 && read > before && read <= before + 2 && sectionHead[1] === chapter) {
      const code = `${chapter}.${read}`;
      // O título volta com as palavras quando a camada as tem inteiras; espaçado letra a letra, fica sem espaço.
      const spaced = /^\W{0,2}\d{1,2}\s?[.,]\s?\d{1,2}\s+(?:\S\s){3,}/.test(text);
      const title = spaced ? body : text.replace(/^\W{0,2}\d{1,2}\s?[.,]\s?\d{1,2}\s*/, "").trim();
      return {
        kind: "SECTION",
        label: code,
        number: code,
        title,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.8, continuity: 0.9 },
        evidence: ["título da seção em maiúsculas, na sequência do capítulo", `seção ${code}`],
        closes: ["EXERCISE_GROUP"],
      };
    }
  }

  // O exercício de número perdido ou mal lido (lista do perfil).
  if (group !== undefined && (open === "EXERCISE_GROUP" || open === "EXERCISE" || open === "ITEM")) {
    const fixed = LOST_NUMBERS.find(([p, y, c]) => p === line.pageNumber && Math.abs(line.y0 - y) <= 6 && String(c) === chapter);
    const before = Number.parseInt(context.lastSibling("EXERCISE")?.number ?? "0", 10);
    if (fixed !== undefined && fixed[3] > before) {
      return {
        kind: "EXERCISE",
        label: `${fixed[3]}.`,
        number: String(fixed[3]),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.8, continuity: 0.9, typography: 0.7 },
        evidence: [`número ${chapter}.${fixed[3]} da lista do perfil (a camada o perdeu ou leu errado)`],
        metadata: { printed: `${chapter}.${fixed[3]}` },
      };
    }
  }

  // O exercício "2.7 …": o número do capítulo, e o número do exercício que corre pelo capítulo todo.
  const numbered = EXERCISE_HEAD.exec(flat);
  if (numbered && !inMargin && group !== undefined && (open === "EXERCISE_GROUP" || open === "EXERCISE" || open === "ITEM") && numbered[1] === chapter) {
    const previous = context.lastSibling("EXERCISE");
    const before = previous?.number ? Number.parseInt(previous.number, 10) : 0;
    // Os algarismos que o OCR colou ao texto ("2.23Suppose"): vale o maior número que continua a sequência.
    const digits = numbered[2]!;
    let read = -1;
    for (let take = Math.min(3, digits.length); take >= 1; take--) {
      const candidate = Number.parseInt(digits.slice(0, take), 10);
      if (before > 0 ? candidate > before && candidate <= before + 4 : candidate >= 1 && candidate <= 400) {
        read = candidate;
        break;
      }
    }
    const rest = (numbered[2]!.slice(String(read).length) + numbered[3]!).trim();
    // O número sozinho na linha ("17.4", e o enunciado recuado ao lado): vale se o enunciado vem logo depois, na mesma página.
    const next = context.peek(1);
    const alone = rest.length === 0 && next !== undefined && next.pageNumber === line.pageNumber && next.y0 - line.y0 < page.height * 0.06;
    if (read > 0 && (rest.length > 0 || alone) && upperRatio(rest) < 0.9) {
      return {
        kind: "EXERCISE",
        label: `${read}.`,
        number: String(read),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, continuity: read === before + 1 ? 0.95 : 0.7, typography: 0.7 },
        evidence: [`número ${chapter}.${read} no começo da linha, na sequência do capítulo`],
        metadata: { printed: `${chapter}.${read}` },
      };
    }
  }

  const letter = LETTER.exec(text);
  if (letter && open === "EXERCISE") {
    const previous = context.lastSibling("ITEM");
    const expected = previous?.number ? String.fromCharCode(previous.number.charCodeAt(0) + 1) : "a";
    if (letter[1] === expected) {
      return {
        kind: "ITEM",
        label: `${letter[1]})`,
        number: letter[1] ?? null,
        title: null,
        extent: "paragraph",
        lines: 1,
        confidence: { pattern: 0.85, layout: 0.8 },
        evidence: ["letra da parte, na sequência do exercício"],
      };
    }
  }
  return null;
}

/**
 * O número do exercício fica numa linha própria na margem, um ou dois pontos **abaixo** da primeira linha do enunciado: lida na ordem da página, a
 * primeira linha do enunciado vinha antes do número e ficava no exercício anterior (o recorte saía só com o número, e a visão inventava o
 * enunciado). A linha do número sobe até o topo da linha de texto ao lado dela.
 */
export function alignMarginNumbers(page: PageModel): PageModel {
  const marks = page.lines.filter((line) => line.x0 < page.width * 0.25 && line.x1 - line.x0 < page.width * 0.1 && /^\W{0,2}\d{1,2}[.,]?\d{0,3}$/.test(squash(line.text)));
  if (marks.length === 0) return page;
  const moved = new Map<TextLine, number>();
  for (const mark of marks) {
    const beside = page.lines.filter((line) => line !== mark && line.x0 >= mark.x1 && line.y0 < mark.y0 && mark.y0 - line.y0 <= 5);
    if (beside.length > 0) moved.set(mark, Math.min(...beside.map((line) => line.y0)));
  }
  return moved.size === 0 ? page : { ...page, lines: page.lines.map((line) => (moved.has(line) ? { ...line, y0: moved.get(line)! } : line)) };
}

/** Antes do capítulo 1 (capa, sumário, prefácio) e depois do último capítulo (respostas, índice) não há estrutura a propor. */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const isChapterOne = (page: PageModel) => page.lines.some((line) => line.y0 <= page.height * 0.35 && /^C\s*H\s*A\s*P\s*T\s*E\s*R\s*[1lI|]$/i.test(line.text.replace(/\s+/g, " ").trim()));
  const first = pages.find(isChapterOne);
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  return zones;
}

/**
 * Junta os "EXERCISES" de um capítulo num grupo só (`GROUP:<n>`, filho do capítulo): o número do exercício corre pelo capítulo e as
 * respostas do fim se casam por capítulo + número. O primeiro grupo é o do capítulo; os exercícios dos outros passam para ele.
 */
function mergeGroups(drafts: readonly DraftItem[]): DraftItem[] {
  const canonical = new Map<string, DraftItem>();
  const redirect = new Map<string, string>();
  const out: DraftItem[] = [];
  for (const draft of drafts) {
    if (draft.kind !== "EXERCISE_GROUP" || draft.number === null) {
      out.push(draft);
      continue;
    }
    const known = canonical.get(draft.number);
    if (known === undefined) {
      const chapter = drafts.find((entry) => entry.kind === "CHAPTER" && entry.number === draft.number);
      const grouped: DraftItem = { ...draft, parentKey: chapter?.key ?? draft.parentKey };
      canonical.set(draft.number, grouped);
      out.push(grouped);
    } else {
      redirect.set(draft.key, known.key);
    }
  }
  return out.map((draft) => (draft.parentKey !== null && redirect.has(draft.parentKey) ? { ...draft, parentKey: redirect.get(draft.parentKey)! } : draft));
}

export const bookSimonBlumeV1: CaptureProfile = {
  id: "book-simon-blume-v1",
  version: 1,
  label: "Simon & Blume — Mathematics for Economists",
  documentKind: "BOOK",
  description:
    'Mathematics for Economists (Simon e Blume), só imagem, reconhecida pelo OCR do app: capítulo ("C H A P T E R n"), seção ("n.m TÍTULO") e exercícios "n.k" que correm pelo capítulo, num grupo por capítulo; cada exercício vai à visão. As respostas dos ímpares do fim têm perfil próprio.',
  kinds: ["CHAPTER", "SECTION", "EXERCISE_GROUP", "EXERCISE", "ITEM", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.8 },

  zones: zonesOf,
  prepare: (pages) => pages.map(alignMarginNumbers),

  // A página é uma imagem só: o gráfico está nos pixels, não em traços do PDF (como no Ross).
  pixelGraphics: { dpi: 100, analyze: inkFigureGraphics },

  score(sample) {
    const pages = Math.max(1, sample.length);
    let sections = 0;
    let chapters = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (CHAPTER_HEAD.test(text)) chapters++;
        else if (SECTION_HEAD.test(text) && upperRatio(text) > 0.7) sections++;
      }
    }
    return { score: Math.min(1, (sections + chapters * 3) / (pages * 1.5)), evidence: `${chapters} capítulos "C H A P T E R" e ${sections} seções "n.m TÍTULO" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const keyed = rekey(mergeGroups(drafts), (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      if (draft.kind === "ITEM") return parent !== null && draft.number !== null ? `${parent.key}:${draft.number}` : null;
      return null;
    });
    // As "NOTES" só servem para fechar o exercício anterior.
    const { drafts: filled, gapped } = fillGaps(trimHeadRegions(mergeDangling(keyed.filter((draft) => draft.key !== "SECTION:notes"))), context.pages);
    return filled.map((draft) => withVisionCriterionEn(draft, draft.kind === "EXERCISE" ? "simon-item" : null, gapped.has(draft.key) ? ["display formula (gap)"] : [], { allToVision: true }));
  },

  isProtected(line) {
    const text = line.text.replace(/\s+/g, " ").trim();
    return EXERCISES_HEAD.test(letters(text)) || CHAPTER_HEAD.test(text);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, "O documento é o livro Mathematics for Economists, de Simon e Blume: capítulo, seção, bloco de exercícios (EXERCISE_GROUP) e exercício numerado capítulo.número com partes a), b)."),
};
