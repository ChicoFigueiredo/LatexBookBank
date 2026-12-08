import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { applyVisionCriterion, paragraphStart } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-pinheiro-estatistica-v1` — *Probabilidade e Estatística: Quantificando a incerteza*, de Pinheiro, Cunha,
 * Carvajal e Gomes (Elsevier, 2012), 554 páginas, PDF digital (PDFsharp; Chaparral, Myriad e MathType).
 *
 * O livro, como o PDF o entrega:
 *
 *     C A P Í T U L O  N   abertura em corpo de 24 pt (o título vem em 1 a 3 linhas, antes ou depois do número); a página
 *                          traz ainda a lista de conceitos e uma epígrafe, que não são conteúdo
 *     N.M – Título         seção, Myriad bold de 13 pt; N.M.K – Título, a subseção
 *     RESUMO DO CAPÍTULO N o resumo teórico de fim de capítulo (vira seção)
 *     EXERCÍCIOS RESOLVIDOS   "R1.1) Título" e, depois do enunciado, a linha "SOLUÇÃO:" e a resolução
 *     EXERCÍCIOS PROPOSTOS    "P1.1) Título", com as letras a), b) no corpo; sem gabarito (só dois "Resposta:")
 *     Tabelas I a V        apêndice de tabelas de probabilidades: zona ignorada (planilha, não questão)
 *
 * **A chave estável** da questão é capítulo + número, com o prefixo do livro: `QUESTION:R1.1` (exercício resolvido 1.1) e
 * `QUESTION:P1.1` (proposto); a subquestão acrescenta a letra depois da aprovação ("R1.1-a", ADR 0012). O prefixo
 * R/P é necessário porque "1.1" existe nas duas listas. O rótulo na publicação é o impresso ("R1.1)").
 *
 * **Resolução:** o "SOLUÇÃO:" vem sozinho numa linha, e a aprovação (`splitSolution`) corta ali: o enunciado vai para a
 * questão e o que vem depois vai para a **Resolução** (ADR 0017). O livro não tem página de respostas.
 *
 * **Visão:** ver `estat-layout.ts`. A camada troca o símbolo da conta (∩ sai "I", ∪ sai "U") e cola o índice ao texto
 * ("D1"), então toda linha com fonte de símbolos, letra grega, expoente ou índice vai à visão; a prosa pura fica na camada.
 *
 * Fora do escopo, declarado: a abertura do livro, a bibliografia, as tabelas do apêndice e o índice remissivo.
 */

const CHAPTER_LINE = /^C\s?A\s?P\s?[ÍI]\s?T\s?U\s?L\s?O\s*((?:\d\s?){1,2})(.*)$/;
const SECTION = /^(\d{1,2}\.\d{1,2})\s*[–-]\s*(\S.*)$/;
const SUBSECTION = /^(\d{1,2}\.\d{1,2}\.\d{1,2})\s*[–-]\s*(\S.*)$/;
const SUMMARY = /^RESUMO\s+DO\s+CAP[ÍI]TULO\s*(\d{1,2})\s*:?$/i;
const GROUP = /^EXERC[ÍI]CIOS\s+(RESOLVIDOS|PROPOSTOS)$/;
const EXAMPLE = /^Exemplo\s+(\d{1,2}\.\d{1,3})\s*[:.]\s*(.*)$/;
/** O sinal que fecha o exemplo: um símbolo da fonte Wingdings, na área privada. */
const EXAMPLE_END = /[\uE000-\uF8FF]\s*$/;
const QUESTION = /^([RP])\s?(\d{1,2})\.(\d{1,3})\)\s*(.*)$/;

const FRONT_LABEL = "Abertura do livro";
const TABLES_LABEL = "Tabelas de probabilidades";
const BACK_LABEL = "Bibliografia e índice remissivo";

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/^[\s\uE000-\uF8FF]+/, "").trim();
const BIG = 16;
const isHeavy = (line: TextLine): boolean => line.bold || /Semibold|Bold/i.test(line.fontName);

const chapterNumber = (raw: string): string => raw.replace(/\s+/g, "");

/** A linha do cabeçalho corrente: "C A P Í T U L O 1 CÁLCULO DE PROBABILIDADES", em corpo de 9 pt. */
const RUNNING_HEAD = /^C\s?A\s?P\s?[ÍI]\s?T\s?U\s?L\s?O\s*((?:\d\s?){1,2})\s+(\S.*)$/;

function openerOf(page: PageModel): TextLine | undefined {
  return page.lines.find((line) => line.size >= BIG && CHAPTER_LINE.test(textOf(line)));
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find((page) => openerOf(page) !== undefined);
  const tables = sorted.find((page) => /Tabela I:\s*Distribui[çc][ãa]o Normal Padr[ãa]o/.test(page.lines.map(textOf).join("\n")));
  const zones: DocumentZone[] = [];
  if (opener && opener.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opener) zones.push({ label: "Texto", from: opener.pageNumber });
  if (tables) {
    zones.push({ label: TABLES_LABEL, from: tables.pageNumber, skip: true });
    const back = sorted.find((page) => page.pageNumber > tables.pageNumber && page.lines.some((line) => line.size >= 12 && /^Refer[êe]ncias$|^Bibliogr/i.test(textOf(line))) || (page.pageNumber > tables.pageNumber && page.lines.some((l) => /^Livros:$/.test(textOf(l)))));
    if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  }
  return zones;
}

/** O título do capítulo: o do cabeçalho corrente (limpo e inteiro) e, sem ele, as linhas grandes da abertura. */
function chapterTitle(context: WalkContext, number: string, inline: string): { title: string | null; lines: number } {
  const parts: string[] = inline.trim() === "" ? [] : [inline.trim()];
  let lines = 1;
  for (let offset = 1; offset <= 3; offset++) {
    const next = context.peek(offset);
    if (!next || next.slot !== context.line.slot || next.size < 20 || next.size > 26 || next.y0 - context.line.y0 > 90) break;
    if (CHAPTER_LINE.test(textOf(next))) break;
    parts.push(textOf(next));
    lines++;
  }
  for (let offset = 1; offset <= 160; offset++) {
    const next = context.peek(offset);
    if (!next) break;
    const head = next.size <= 10 ? RUNNING_HEAD.exec(textOf(next)) : null;
    if (head && chapterNumber(head[1]!) === number) return { title: head[2]!.trim(), lines };
  }
  return { title: parts.length > 0 ? parts.join(" ").replace(/\s+/g, " ") : null, lines };
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = textOf(line);

  const chapter = line.size >= BIG ? CHAPTER_LINE.exec(text) : null;
  if (chapter) {
    const number = chapterNumber(chapter[1]!);
    const { title, lines } = chapterTitle(context, number, chapter[2] ?? "");
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title,
      extent: "heading",
      lines,
      confidence: { pattern: 0.97, typography: 0.95 },
      evidence: ["abertura de capítulo: \"C A P Í T U L O N\" em corpo de 24 pt"],
    };
  }

  if (line.size >= 12 && isHeavy(line)) {
    const sub = SUBSECTION.exec(text);
    if (sub) {
      return { kind: "SUBSECTION", label: sub[1]!, number: sub[1]!, title: sub[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.9, typography: 0.9 }, evidence: ["subseção \"N.M.K –\" em Myriad bold"] };
    }
    const section = SECTION.exec(text);
    if (section) {
      return { kind: "SECTION", label: section[1]!, number: section[1]!, title: section[2]!, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.92 }, evidence: ["seção \"N.M –\" em Myriad bold de 13 pt"] };
    }
    const summary = SUMMARY.exec(text);
    if (summary) {
      return { kind: "SECTION", label: `Resumo ${summary[1]}`, number: null, title: `Resumo do capítulo ${summary[1]}`, extent: "heading", lines: 1, confidence: { pattern: 0.92, typography: 0.9 }, evidence: ["resumo teórico de fim de capítulo"] };
    }
    const group = GROUP.exec(text);
    if (group) {
      return { kind: "EXERCISE_GROUP", label: text, number: null, title: text, extent: "heading", lines: 1, confidence: { pattern: 0.95, typography: 0.92 }, evidence: [`bloco "${text}"`] };
    }
  }

  const question = QUESTION.exec(text);
  if (question && isHeavy(line) && line.size >= 10.5 && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    const [, prefix, chapterNo, n, title] = question;
    const number = `${prefix}${chapterNo}.${n}`;
    const previous = context.lastSibling("QUESTION");
    const sameChapter = previous === null || previous.number?.startsWith(`${prefix}${chapterNo}.`) === true;
    return {
      kind: "QUESTION",
      label: `${number})`,
      number,
      title: title === "" ? null : title!,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9, continuity: sameChapter ? 0.95 : 0.6 },
      evidence: [`exercício ${prefix === "R" ? "resolvido" : "proposto"} "${prefix}N.M)" em Chaparral semibold`],
      metadata: { exercise: `${prefix}${chapterNo}`, ...(prefix === "R" ? { resolved: 1 } : {}) },
    };
  }

  const example = EXAMPLE.exec(text);
  if (example && line.size >= 10.5 && context.open.some((element) => element.kind === "SECTION" || element.kind === "SUBSECTION") && !context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    return {
      kind: "EXAMPLE",
      label: `Exemplo ${example[1]}`,
      number: example[1]!,
      title: example[2]!.trim() === "" ? null : example[2]!.trim(),
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: ['rótulo "Exemplo N.M:" com o título; o exemplo vai até o sinal que o fecha'],
    };
  }

  // Depois do sinal que fecha o exemplo, a teoria volta.
  const previous = context.doc.lines[line.order - 1];
  if (previous && context.open.at(-1)?.kind === "EXAMPLE" && EXAMPLE_END.test(previous.text.normalize("NFC"))) {
    return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.8, layout: 0.85 }, evidence: ["a teoria volta depois do sinal de fim de exemplo"], closes: ["EXAMPLE"] };
  }

  return paragraphStart(context, ["SECTION", "SUBSECTION"]);
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

export const bookPinheiroEstatisticaV1: CaptureProfile = {
  id: "book-pinheiro-estatistica-v1",
  version: 1,
  label: "Pinheiro — Probabilidade e Estatística",
  documentKind: "BOOK",
  description:
    'Probabilidade e Estatística (Pinheiro e outros, Elsevier), PDF digital: capítulos "C A P Í T U L O N", seções "N.M –", exercícios resolvidos "R1.1)" com a resolução depois de "SOLUÇÃO:" e propostos "P1.1)". A prosa vem da camada; a conta (símbolo trocado, expoente e índice colados) vai à visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let questoes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (line.size >= BIG && CHAPTER_LINE.test(text)) aberturas++;
        else if (line.size >= 12 && SECTION.test(text)) secoes++;
        else if (QUESTION.test(text) && /Semibold/i.test(line.fontName)) questoes++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 3 + secoes + questoes) / (paginas * 1.5)),
      evidence: `${aberturas} aberturas de capítulo, ${secoes} seções "N.M –" e ${questoes} exercícios "R1.1)" / "P1.1)" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const text = textOf(line);
    // O título da abertura (24 pt, em Constantia) fica na mancha de uma imagem de fundo: a figura não o engole.
    return (line.size >= BIG && CHAPTER_LINE.test(text)) || (line.size >= 20 && line.size <= 26 && /Constantia/.test(line.fontName)) || (isHeavy(line) && (GROUP.test(text) || (QUESTION.test(text) && line.size >= 10.5) || (line.size >= 12 && SECTION.test(text))));
  },
  singleColumn: true,
  zones: zonesOf,

  refineDrafts(drafts) {
    // A página de abertura traz a lista de conceitos e a epígrafe: não são teoria.
    const openers = new Map<string, number>();
    for (const draft of drafts) if (draft.kind === "CHAPTER") openers.set(draft.key, draft.pageNumber);
    const cleaned = drafts.filter((draft) => {
      if (draft.kind !== "CONTENT" && draft.kind !== "FIGURE") return true;
      const page = draft.parentKey === null ? undefined : openers.get(draft.parentKey);
      return page === undefined || draft.pageNumber !== page;
    });
    // O marcador do exemplo (um quadradinho da fonte Wingdings, área privada) não é parte do título.
    const tidy = cleaned.map((draft) => (draft.title !== null && /[\uE000-\uF8FF]/.test(draft.title) ? { ...draft, title: draft.title.replace(/[\uE000-\uF8FF]/g, "").replace(/\s+/g, " ").trim() } : draft));
    return applyVisionCriterion(tidy, { item: "estat-pg-item", teoria: "estat-pg-texto", exemplo: "estat-pg-exemplo" });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o livro Probabilidade e Estatística (Pinheiro e outros): capítulo (CHAPTER), seção "N.M –" (SECTION), bloco de exercícios (EXERCISE_GROUP) e exercício "R1.1)" ou "P1.1)" (QUESTION).',
    ),
};
