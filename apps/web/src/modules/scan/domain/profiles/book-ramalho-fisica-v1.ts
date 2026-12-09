import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import type { DocLine } from "../document";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { decodeSymbolFontText } from "../symbol-fonts";
import { foldText } from "../text";
import { bodySizeOf, itemMath, marginOf, paragraphStart } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-ramalho-fisica-v1` — *Os Fundamentos da Física*, de Francisco Ramalho Júnior, Nicolau Gilberto Ferraro e Paulo Antônio de
 * Toledo Soares (Moderna Plus, vols. 1 a 3, ensino médio), PDF digital (iText, Caecília e United Sans), uma página de ~580 × 780 pt.
 *
 *     [90 pt] N + Capítulo        a abertura é um **spread** (a página tem o dobro da largura): o número do capítulo em 90 pt e o título em 28 pt
 *     Seção N.M + título 19 pt    a etiqueta "Seção N.M" fica na lateral (15,9 pt), e o título da seção, na coluna do texto
 *     "1 Posição numa trajetória" tópico numerado dentro da seção (12,5 pt)
 *     eXerCÍCIos resoLVIDos       lista dos exercícios resolvidos "R. N" (14,9 pt, versaletes); o enunciado, a "Solução:" e a "Resposta:" no mesmo item
 *     exercícios propostos        lista dos "P. N"; "exercícios propostos de recapitulação" e "exercícios especiais …" continuam a numeração P
 *     testes propostos            lista dos "T. N" de vestibular e do Enem, com alternativas a) a e) em grade
 *     teste sua leitura           lista dos "L. N" da leitura "A Física em nosso mundo"
 *
 * **A numeração** dos exercícios é do livro inteiro (o P. 406 está no capítulo 16), separada por série: R, P, T e L. O número do item é
 * a série com o número impresso (`P.406`), que é o que a resposta do fim do livro traz (`book-ramalho-fisica-respostas-v1`, ADR 0017).
 * **A chave** é o capítulo, a série e o número: `QUESTION:16.P:406`, `QUESTION:16.T:318`; o exemplo resolvido, `EXAMPLE:16:R.155`.
 *
 * **A conta** vem da fonte `MatheMath1` (e `MathTechnicalP05`, `MathematicalPi`), que entrega o código do glifo como se fosse caractere
 * ("=" sai "5", "−" sai "2", "×" sai "3", "⇒" sai "]"), e o expoente e o índice saem como trechos de 4,8 pt colados à palavra. Então a camada serve
 * à prosa e à ordem das linhas, e a visão lê o recorte de cada item que tem esses sinais; o resto (enunciado só com texto e unidade) vira LaTeX pela camada.
 *
 * O que não é do livro didático fica de fora: a abertura do capítulo e as páginas de leitura do Portal (História da Física, A Física em nosso
 * mundo) — destas só entra a lista "Teste sua leitura" —, a nota de margem, o rodapé e as faixas de conteúdo digital.
 */

export const RAMALHO_MATH_FONT = /(?:^|\+)(?:MatheMath\w*|MathTechnical\w*|MathematicalPi\w*|Symbol(?:MT)?)/i;

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();
const heavy = (line: TextLine): boolean => line.bold || /Heavy|Black/i.test(line.fontName);
const isSans = (line: TextLine): boolean => /UnitedSans/i.test(line.fontName);

/** O marcador de exercício: "R. 1", "P. 406", "T. 12", "L.3". O número do livro é global, separado por série. */
const MARKER = /^([RPTL])\.\s?(\d{1,4})(?=\s|$)/;
/** Em alguns capítulos (o 3 do vol. 1) o marcador do exercício resolvido sai em minúscula e em Caecília: "r. 11". */
const LOWER_R = /^r\.\s?(\d{1,4})(?=\s)/;

const GROUPS: readonly { readonly test: RegExp; readonly code: string }[] = [
  { test: /^exerc[ií]cios resolvidos$/, code: "R" },
  { test: /^exerc[ií]cios propostos de recapitula[cç][aã]o$/, code: "PR" },
  { test: /^exerc[ií]cios propostos$/, code: "P" },
  { test: /^exerc[ií]cios especiais\b/, code: "E" },
  { test: /^testes propostos$/, code: "T" },
  { test: /^teste sua leitura$/, code: "L" },
];

/** O texto de um título em versaletes ("eXerCÍCIos resoLVIDos"), sem acento e em minúsculas. */
const flat = (text: string): string => foldText(text).toLowerCase().replace(/\s+/g, " ").trim();

const groupCodeOf = (text: string): string | null => GROUPS.find((group) => group.test.test(flat(text)))?.code ?? null;

/** A série de cada tipo de lista: a recapitulação e os especiais continuam a numeração dos propostos. */
const seriesOf = (code: string): string => (code === "PR" || code === "E" ? "P" : code);

const SECTION_LABEL = /^Se[cç][aã]o\s+(\d{1,2}\.\d{1,2})$/;
/** A seção curta traz a etiqueta e o título na mesma linha: "Seção 1.2   Física e Matemática". */
const SECTION_LINE = /^Se[cç][aã]o\s+(\d{1,2}\.\d{1,2})\s+(\S.*)$/;
const TOPIC = /^(\d{1,2})\s+(\S.*)$/;
const DIGITAL = /^Conte[úu]do digital Moderna PLUS/i;
const PORTAL_FOOTER = /www\.modernaplus\.com\.br/i;

const isOpenerNumber = (line: TextLine): boolean => line.size >= 80 && /^\d{1,2}$/.test(textOf(line));
/** O título da abertura (28 pt): "Estudo do movimento" com o número em 90 pt ao lado, ou "10 Movimentos" com o número na frente. */
const isOpenerTitle = (line: TextLine): boolean => line.size >= 19.8 && line.size <= 30 && isSans(line) && heavy(line);
/** No capítulo 6 do vol. 1 a etiqueta, o número e o título saem fundidos numa linha: "Capítulo6 Gráficos do MU". */
const FUSED_OPENER = /^Cap[ií]tulo\s*(\d{1,2})\s*(\S.*)?$/;
/** A etiqueta "Capítulo" de 15 pt que todas as aberturas trazem. */
const isOpenerLabel = (line: TextLine): boolean => isSans(line) && heavy(line) && line.size >= 14 && line.size <= 16 && /^Cap[ií]tulo$/.test(textOf(line));

/** A página de abertura de capítulo: o spread, com a etiqueta "Capítulo" e o título em 28 pt. */
const isOpenerPage = (page: PageModel): boolean => page.lines.some(isOpenerTitle) && page.lines.some((line) => isOpenerLabel(line) || isOpenerNumber(line) || FUSED_OPENER.test(textOf(line)));

/** A página de leitura do Portal (História da Física, A Física em nosso mundo, Teste sua leitura): o rodapé do site, em 9 pt. */
const isPortalPage = (page: PageModel): boolean => page.lines.some((line) => PORTAL_FOOTER.test(line.text) && line.size >= 8.5);

/** O capítulo de uma página: o cabeçalho "Capítulo N" de 8 pt (nas páginas de leitura, "Capítulo N título" de 9 pt). */
function chapterOfPage(page: PageModel): string | null {
  for (const line of page.lines) {
    const found = /^Cap[ií]tulo\s+(\d{1,2})\b/.exec(textOf(line));
    if (found && line.size <= 9.2) return found[1]!;
  }
  return null;
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find(isOpenerPage);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > first) zones.push({ label: "Abertura do livro", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  // As respostas do fim: o título "Respostas" em página de duas colunas, com as respostas "P.1 …" e "T.1 a".
  const answers = sorted.find((page) => page.pageNumber > opener.pageNumber && page.lines.filter((line) => /^(?:\t)?[PT]\.\d{1,4}\b/.test(textOf(line))).length >= 6 && !page.lines.some((line) => /^[RPTL]\.\s\d/.test(textOf(line))));
  if (answers) zones.push({ label: "Respostas", from: answers.pageNumber, skip: true });
  return zones;
}

/** O rodapé corrente: "Unidade B", "Capítulo 3", "• título do capítulo" e o número da página, na base e na margem externa. */
function isRunningFooter(page: PageModel, line: TextLine): boolean {
  if (!isSans(line) || line.y0 < 640) return false;
  if (!(line.x0 < 70 || line.x0 > page.width - 60)) return false;
  return /^(?:Unidade\s+[A-F]|Cap[ií]tulo\s+\d{1,2}|•\s.+|\d{1,3})$/i.test(textOf(line));
}

/** O que é lixo do livro dentro da página: a nota de copyright, o cabeçalho de leitura do Portal e a pagina de abertura do capítulo. */
export function prepare(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page) => {
    if (isOpenerPage(page)) {
      // O spread da abertura: só o número do capítulo e o título contam; o resto (texto de apresentação, fotos) fica fora.
      // A página às vezes traz o texto em dobro (o spread desenhado duas vezes): cada linha entra uma vez.
      const seen = new Set<string>();
      const keep = page.lines.filter((line) => {
        if (!(isOpenerNumber(line) || isOpenerTitle(line))) return false;
        const id = `${Math.round(line.y0)}|${textOf(line)}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      return { ...page, lines: keep, graphics: [], pieces: [] };
    }
    const kept = page.lines.filter((line) => !(line.size <= 5.6 && /Helvetica|Universal|UniversLT/i.test(line.fontName)) && !isRunningFooter(page, line));
    if (isPortalPage(page)) {
      // A leitura do Portal: só a lista "Teste sua leitura" (títulos em 12 pt e os itens L. em Caecília de 9 pt) entra.
      const reading = kept.filter((line) => /Caecilia/i.test(line.fontName) || (heavy(line) && isSans(line) && line.size >= 11.5 && line.size <= 12.5));
      return { ...page, lines: reading, graphics: [], pieces: [] };
    }
    return { ...page, lines: kept };
  });
}

/** As linhas do documento que estão na página da âncora, na ordem de leitura. */
const pageLines = (context: WalkContext): readonly DocLine[] => context.doc.lines.filter((other) => other.pageNumber === context.line.pageNumber);

/** A etiqueta "Seção N.M" que a página trouxe: o título da seção a usa. */
const sectionSeen = new WeakMap<object, { page: number; number: string }>();

/** A linha de texto corrido da teoria: United Sans de 10 pt (médio, ou pesado na frase em destaque). */
const isTheory = (line: TextLine): boolean => isSans(line) && line.size >= 9.6 && line.size <= 10.6 && /Medium|Heavy/i.test(line.fontName) && !(heavy(line) && line.size > 10.2 && textOf(line).length < 30);

const margins = new WeakMap<object, Map<number, number>>();
/** A margem esquerda do corpo da teoria na página: o menor x das linhas de 10 pt (o recuo do parágrafo é a exceção). */
function theoryMargin(context: WalkContext): number {
  const cache = margins.get(context.doc) ?? new Map<number, number>();
  margins.set(context.doc, cache);
  const known = cache.get(context.line.pageNumber);
  if (known !== undefined) return known;
  const xs = pageLines(context)
    .filter((other) => isTheory(other) && /Medium/i.test(other.fontName) && textOf(other).length >= 25)
    .map((other) => other.x0)
    .sort((a, b) => a - b);
  const base = xs[0] ?? context.columnLeft;
  cache.set(context.line.pageNumber, base);
  return base;
}

/**
 * O marcador é o primeiro trecho da linha, em Serifa Heavy ("R. 1", "P. 406", "T. 12"); o "L. 3" da leitura vem em Caecília, no começo
 * da linha e recuado menos que o texto dele. A margem da coluna não serve de régua: o número da página cai na mesma coluna.
 */
function isMarkerSpan(context: WalkContext, series: string): boolean {
  const { line } = context;
  const first = line.spans[0];
  if (first && /UnitedSerif.*Heavy/i.test(first.fontName) && /^[RPTL]\.\s?\d{1,4}$/i.test(first.text.trim())) return true;
  if ((series !== "L" && series !== "R") || !/Caecilia/i.test(first?.fontName ?? "")) return false;
  const next = context.peek(1);
  return next === undefined || next.pageNumber !== line.pageNumber || next.x0 > line.x0 + 6 || MARKER.test(textOf(next));
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);
  const open = context.open.map((element) => element.kind);

  // A abertura: a primeira linha do spread (o número em 90 pt ou o título em 28 pt) abre o capítulo; as outras são dele.
  if (isOpenerNumber(line) || isOpenerTitle(line)) {
    const onPage = pageLines(context).filter((other) => isOpenerNumber(other) || isOpenerTitle(other));
    if (onPage[0]?.order !== line.order) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "heading", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["título da abertura, já no capítulo"], metadata: { dropped: 1 } };
    }
    const numberLine = onPage.find(isOpenerNumber);
    const titles = onPage.filter(isOpenerTitle).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0).map(textOf);
    let number = numberLine ? textOf(numberLine) : null;
    if (number === null) {
      const fused = FUSED_OPENER.exec(titles[0] ?? "");
      if (fused) {
        number = fused[1]!;
        titles[0] = fused[2] ?? "";
      }
    }
    if (number === null) {
      const lead = /^(\d{1,2})\s+(\S.*)$/.exec(titles[0] ?? "");
      if (lead) {
        number = lead[1]!;
        titles[0] = lead[2]!;
      }
    }
    if (number === null) return null;
    return { kind: "CHAPTER", label: `Capítulo ${number}`, number, title: titles.filter(Boolean).join(" ").replace(/\s+/g, " "), extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.95 }, evidence: ["abertura de capítulo: a etiqueta Capítulo, o número e o título em 28 pt"] };
  }

  // "Seção 2.1": a etiqueta fica na lateral; o título da seção (19 pt) vem na coluna do texto.
  if (isSans(line) && heavy(line) && line.size >= 15 && line.size <= 17 && SECTION_LABEL.test(text)) {
    sectionSeen.set(context.doc, { page: line.pageNumber, number: SECTION_LABEL.exec(text)![1]! });
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["etiqueta da seção e objetivos da lateral, fora do escopo"], metadata: { dropped: 1 }, closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
  }
  const whole = SECTION_LINE.exec(text);
  if (whole && isSans(line) && heavy(line) && line.size >= 12 && open.includes("CHAPTER")) {
    return { kind: "SECTION", label: whole[1]!, number: whole[1]!, title: whole[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.9 }, evidence: ['seção "Seção N.M título" em uma linha'], closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
  }
  if (isSans(line) && heavy(line) && line.size >= 18 && line.size <= 20 && open.includes("CHAPTER")) {
    const seen = sectionSeen.get(context.doc);
    const number = seen !== undefined && seen.page === line.pageNumber ? seen.number : null;
    const parts = [text];
    let lines = 1;
    // O título quebra em até quatro linhas de 19 pt, uma logo abaixo da outra.
    let last: TextLine = line;
    for (let k = 1; k <= 4; k++) {
      const next = context.peek(k);
      if (!next || next.pageNumber !== line.pageNumber || next.slot !== line.slot || !heavy(next) || next.size < 18 || next.size > 20 || next.y0 - last.y0 > 30) break;
      parts.push(textOf(next));
      lines++;
      last = next;
    }
    return { kind: "SECTION", label: number ?? parts.join(" "), number: number ?? "", title: parts.join(" "), extent: "heading", lines, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ['título da seção em 19 pt depois da etiqueta "Seção N.M"'], closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
  }

  // O tópico numerado da seção ("1 Posição numa trajetória", 12,5 pt).
  if (isSans(line) && heavy(line) && line.size >= 12 && line.size <= 13.2 && open.includes("SECTION")) {
    const topic = TOPIC.exec(text);
    if (topic && !/\d$/.test(topic[2]!) && topic[2]!.length >= 4) {
      return { kind: "SUBSECTION", label: topic[1]!, number: topic[1]!, title: topic[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.85, typography: 0.85 }, evidence: ["tópico numerado em 12,5 pt"], closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
    }
  }

  // As listas de exercícios: o título em versaletes de 14,9 pt, ou o "teste sua leitura" de 12 pt.
  if (isSans(line) && heavy(line) && line.size >= 11.5 && line.size <= 16) {
    let title = text;
    let lines = 1;
    const next = context.peek(1);
    // "exercícios propostos de / recapitulação" e "exercícios especiais sobre …" correm em duas linhas.
    if (next && next.pageNumber === line.pageNumber && Math.abs(next.size - line.size) < 0.6 && heavy(next) && Math.abs(next.x0 - line.x0) < 40 && /^exerc[ií]cios propostos de$/.test(flat(text))) {
      title = `${text} ${textOf(next)}`;
      lines = 2;
    }
    const code = groupCodeOf(title);
    if (code !== null) {
      return { kind: "EXERCISE_GROUP", label: title, number: code, title, extent: "heading", lines, confidence: { pattern: 0.95, typography: 0.9 }, evidence: [`lista "${title}"`], closes: ["QUESTION", "EXAMPLE", "EXERCISE_GROUP"] };
    }
  }

  // O marcador do exercício, na margem da coluna: "R. 1", "P. 406", "T. 12", "L.3".
  const lower = LOWER_R.exec(text);
  const marker = MARKER.exec(text) ?? (lower && /UnitedSerif|Caecilia/i.test(line.spans[0]?.fontName ?? "") ? ([lower[0], "R", lower[1]] as unknown as RegExpExecArray) : null);
  if (marker && line.size >= 7.5 && line.size <= 9.6 && isMarkerSpan(context, marker[1]!)) {
    const [series, digits] = [marker[1]!, marker[2]!];
    const number = `${series}.${Number.parseInt(digits, 10)}`;
    const label = `${series}. ${Number.parseInt(digits, 10)}`;
    return {
      kind: series === "R" ? "EXAMPLE" : "QUESTION",
      label,
      number,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, layout: 0.9, typography: 0.9 },
      evidence: [`marcador "${label}" na margem da coluna`],
      metadata: { series },
      closes: ["QUESTION", "EXAMPLE"],
    };
  }

  // As faixas que não são do livro-texto: o conteúdo digital e o que vem depois dele.
  if (DIGITAL.test(text) || /^Entre na rede\b/i.test(text)) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["faixa de conteúdo digital, fora do escopo"], metadata: { dropped: 1 }, closes: ["QUESTION", "EXAMPLE"] };
  }

  // O texto corrido da teoria: a primeira linha de um parágrafo do corpo (10 pt), recuada ou depois de algo que não é corpo, dentro da seção.
  if ((open.includes("SECTION") || open.includes("SUBSECTION")) && !open.includes("EXERCISE_GROUP") && !open.includes("QUESTION") && !open.includes("EXAMPLE") && isTheory(line)) {
    const base = theoryMargin(context);
    const indent = line.x0 - base;
    const starts = indent >= 8 && indent <= 24;
    if (starts && textOf(line).length >= 12 && /^[\p{L}\d(“"]/u.test(textOf(line))) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.85, layout: 0.9 }, evidence: ["primeira linha de um parágrafo do corpo da teoria"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE", "QUESTION", "EXAMPLE", "SUBSECTION"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE", "QUESTION"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE", "QUESTION"],
  EXERCISE_GROUP: ["QUESTION", "EXAMPLE", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
  EXAMPLE: ["FIGURE"],
};

const LETTER = /^\s*([a-e])\)/;

/** A questão tem a grade de alternativas: duas letras na mesma altura, ou "a)" a "d)/e)" em sequência. */
function hasAlternativeGrid(lines: readonly TextLine[]): boolean {
  const rows = new Map<number, string[]>();
  for (const line of lines) {
    const found = LETTER.exec(line.text.trim());
    if (found) rows.set(Math.round(line.y0 / 3), [...(rows.get(Math.round(line.y0 / 3)) ?? []), found[1]!]);
  }
  const letters = [...rows.values()].flat();
  const sameRow = [...rows.values()].some((row) => row.length >= 2);
  return sameRow && letters.includes("a") && letters.includes("b") && letters.length >= 4;
}

/** Tira o marcador "P. 12" do texto: o rótulo já está em `number` e `originalLabel`. */
const withoutMarker = (text: string): string => text.replace(/^\s*[RPTLr]\.\s?\d{1,4}\s*/, "");

/** Por que o item precisa da visão — vazio quando é prosa que a camada traz inteira. */
export function ramalhoReasons(draft: DraftItem): string[] {
  const lines = draft.lines as readonly DocLine[];
  const reasons = new Set<string>(itemMath(lines, bodySizeOf(lines)).reasons);
  if (lines.some((line) => line.spans.some((span) => RAMALHO_MATH_FONT.test(span.fontName)))) reasons.add("fonte de matemática");
  // O operador que a camada perdeu: dois espaços entre pedaços de conta.
  if (lines.some((line) => /[\p{L}\d] {2,}[\p{L}\d]/u.test(line.text) && !/\p{L}{4,} {2,}\p{L}{4,}/u.test(line.text))) reasons.add("operador perdido");
  return [...reasons];
}

export interface RamalhoPrompts {
  readonly item: string;
  readonly teoria: string;
  readonly exemplo: string;
}

/** As chaves do livro: capítulo, série e número (`QUESTION:16.P:406`, `EXAMPLE:16:R.155`, `GROUP:16.P`). */
export function restampRamalho(drafts: readonly DraftItem[]): DraftItem[] {
  const rekey = new Map<string, string>();
  const used = new Set<string>();
  const unique = (base: string): string => {
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
    return key;
  };
  let chapter = "0";
  let section = "0";
  const ordinals = new Map<string, number>();
  const nextOrdinal = (scope: string): number => {
    const value = (ordinals.get(scope) ?? 0) + 1;
    ordinals.set(scope, value);
    return value;
  };
  // O exercício que a diagramação deixou depois do cabeçalho de outra lista (P.48 e P.49, no fim da página, abaixo de "testes propostos")
  // pertence à lista da série dele: a chave do grupo da resposta é a da série, e a aprovação procura a questão pelo grupo.
  const seriesOfGroup = new Map<string, string>();
  const latestGroup = new Map<string, string>();
  const keyed = drafts.map((draft): DraftItem => {
    const number = draft.number ?? "";
    let key: string;
    let patch: Partial<DraftItem> = {};
    if (draft.kind === "QUESTION" || draft.kind === "EXAMPLE") {
      const own = number.split(".")[0] ?? "?";
      const current = draft.parentKey === null ? undefined : seriesOfGroup.get(draft.parentKey);
      const right = latestGroup.get(own);
      if (current !== undefined && current !== own && right !== undefined) patch = { parentKey: right };
    }
    if (draft.kind === "CHAPTER") {
      chapter = number;
      section = number;
      key = `CHAPTER:${number}`;
    } else if (draft.kind === "SECTION") {
      if (number !== "") section = number;
      key = number === "" ? `SECTION:${chapter}:${nextOrdinal(`SECTION:${chapter}`)}` : `SECTION:${number}`;
    } else if (draft.kind === "SUBSECTION") {
      const scope = `SUBSECTION:${section}`;
      key = `${scope}:${nextOrdinal(scope)}`;
    } else if (draft.kind === "EXERCISE_GROUP") {
      // O número do grupo é "<capítulo>.<série>": é o que a resposta do fim do livro leva em `answerGroup`.
      // As leituras do Portal ("teste sua leitura") ficam longe do capítulo a que respondem (a do GPS está no meio do 6 e é do 2): a numeração
      // L. é do volume inteiro, e o grupo é "L.L", o mesmo que a lista de respostas usa.
      const code = seriesOf(number);
      const where = code === "L" ? "L" : chapter;
      seriesOfGroup.set(draft.key, code);
      latestGroup.set(code, draft.key);
      patch = { number: `${where}.${code}`, originalLabel: draft.originalLabel };
      key = `GROUP:${where}.${code}`;
    } else if (draft.kind === "QUESTION") {
      const series = number.split(".")[0] ?? "?";
      key = `QUESTION:${series === "L" ? "L" : chapter}.${series}:${number.slice(series.length + 1)}`;
    } else if (draft.kind === "EXAMPLE") {
      key = `EXAMPLE:${chapter}:${number}`;
    } else {
      const scope = `${draft.kind}:${section}`;
      key = `${scope}:${nextOrdinal(scope)}`;
    }
    const next = unique(key);
    rekey.set(draft.key, next);
    return { ...draft, ...patch, key: next };
  });
  return keyed.map((draft) => ({ ...draft, parentKey: draft.parentKey === null ? null : (rekey.get(draft.parentKey) ?? draft.parentKey) }));
}

export function refineRamalho(drafts: readonly DraftItem[], pages: readonly PageModel[], prompts: RamalhoPrompts): DraftItem[] {
  const kept = drafts.filter((draft) => draft.metadata["dropped"] !== 1);
  // O grupo sem nenhum item não entra na proposta.
  const parents = new Set(kept.filter((draft) => draft.kind === "QUESTION" || draft.kind === "EXAMPLE").map((draft) => draft.parentKey));
  const grouped = kept.filter((draft) => draft.kind !== "EXERCISE_GROUP" || parents.has(draft.key));
  void pages;
  const marked = grouped.map((draft): DraftItem => {
    // O título (capítulo, seção, tópico) sai da camada, que o traz inteiro: a visão não gasta com ele.
    if (draft.kind === "CHAPTER" || draft.kind === "SECTION" || draft.kind === "SUBSECTION") return { ...draft, needsMath: false };
    if (draft.kind !== "QUESTION" && draft.kind !== "CONTENT" && draft.kind !== "EXAMPLE") return draft;
    let current = draft;
    if (draft.kind === "QUESTION" || draft.kind === "EXAMPLE") current = { ...current, text: withoutMarker(draft.text) };
    if (draft.kind === "QUESTION") {
      const series = String(draft.metadata["series"] ?? "");
      const lines = draft.lines as readonly DocLine[];
      // A lista de testes é de múltipla escolha; a das outras séries só quando a grade de alternativas aparece.
      // A leitura do Portal ("L.") é prova de vestibular: as alternativas a) a d) ou e) descem uma por linha.
      const letters = new Set(lines.flatMap((line) => LETTER.exec(line.text.trim())?.[1] ?? []));
      const run = series === "L" && ["a", "b", "c", "d"].every((letter) => letters.has(letter));
      if (series === "T" || run || (hasAlternativeGrid(lines) && !lines.every((line) => !LETTER.test(line.text)))) {
        current = { ...current, metadata: { ...current.metadata, questionType: "MULTIPLE_CHOICE" } };
      }
    }
    const reasons = ramalhoReasons(draft);
    const needsMath = draft.needsMath || reasons.length > 0;
    // Sem visão o LaTeX sai do texto: o `latex` que o motor montou traz o rótulo ("P. 2") e a hifenização de fim de linha.
    if (!needsMath) return { ...current, latex: null };
    return {
      ...current,
      needsMath: true,
      latex: null,
      evidence: [...draft.evidence, `visão: ${reasons.length > 0 ? reasons.join("; ") : "o motor achou matemática na linha"}`],
      metadata: { ...current.metadata, captureNeedsVision: 1, visionPrompt: draft.kind === "QUESTION" ? prompts.item : draft.kind === "EXAMPLE" ? prompts.exemplo : prompts.teoria },
    };
  });
  return restampRamalho(marked);
}

export const RAMALHO_PROMPTS: RamalhoPrompts = { item: "ramalho-item", teoria: "ramalho-teoria", exemplo: "ramalho-exemplo" };

export const bookRamalhoFisicaV1: CaptureProfile = {
  id: "book-ramalho-fisica-v1",
  version: 1,
  label: "Ramalho, Nicolau e Toledo — Os Fundamentos da Física",
  documentKind: "BOOK",
  description:
    'Os Fundamentos da Física (Ramalho, Nicolau e Toledo, Moderna Plus, vols. 1 a 3), PDF digital: capítulos com abertura em spread, seções "Seção N.M", listas "exercícios resolvidos" (R.), "propostos" (P.), "testes propostos" (T.) e "teste sua leitura" (L.), numeração global por série. A conta usa fontes de símbolos com código trocado: a visão lê o recorte do item que a tem.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },
  decodeSpanText: decodeSymbolFontText,
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let marcadores = 0;
    let listas = 0;
    let aberturas = 0;
    for (const page of sample) {
      if (isOpenerPage(page)) aberturas++;
      for (const line of page.lines) {
        const text = textOf(line);
        if (MARKER.test(text) && /UnitedSerif/i.test(line.spans[0]?.fontName ?? "")) marcadores++;
        else if (isSans(line) && groupCodeOf(text) !== null) listas++;
      }
    }
    return { score: Math.min(1, (marcadores + listas * 4 + aberturas * 6) / (paginas * 2.5)), evidence: `${marcadores} marcadores R./P./T., ${listas} listas de exercícios e ${aberturas} aberturas de capítulo em ${paginas} páginas` };
  },
  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const text = textOf(line);
    return isOpenerNumber(line) || (MARKER.test(text) && line.size >= 7.5 && line.size <= 9.6) || (isSans(line) && heavy(line) && (SECTION_LABEL.test(text) || groupCodeOf(text) !== null));
  },
  zones: zonesOf,
  prepare,
  refineDrafts: (drafts, context) => refineRamalho(drafts, context.pages, RAMALHO_PROMPTS),
  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é o Os Fundamentos da Física de Ramalho, Nicolau e Toledo: capítulo (CHAPTER), seção "N.M" (SECTION), exemplo resolvido "R. N" (EXAMPLE), lista de exercícios (EXERCISE_GROUP) e exercício "P. N" ou teste "T. N" (QUESTION).'),
};

export { chapterOfPage };
