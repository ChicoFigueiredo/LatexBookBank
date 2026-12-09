import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { DocLine, ScanDocument } from "../document";
import type { PageModel, TextLine, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { splitItemMarkers } from "./alglin-layout";
import { extendRegions, markVision, realFigures } from "./alglin-sl-kit";
import { withoutWatermark } from "./book-larson-alglin-v1";
import { marginOf } from "./estat-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-bronson-edo-v1` — *Schaum's Outline of Differential Equations*, 5ª ed., de Bronson e Costa (McGraw Hill, em inglês),
 * 431 páginas, PDF digital (Times, Symbol, `EuclidExtra`; marca d'água de links em Helvetica de 20 pt cruzando a página).
 *
 * O livro, como o PDF o entrega (587 × 783 pt; o cabeçalho corrente fica acima da linha 62):
 *
 *     CHAPTER N / Título         abertura: "CHAPTER N" em Officina Sans negrito de 24 pt e o título em 46 pt (em várias linhas)
 *     TÍTULO EM CAIXA-ALTA       seção sem número, Times negrito de 10 pt
 *     Example N.M.               rótulo em Times de 9 pt; o corpo (e a conta) segue em 9 pt
 *     Solved Problems            "N.M. enunciado" em 10 pt e, logo abaixo, a solução em 9 pt, recuada
 *     Supplementary Problems     "N.M. enunciado" em 9 pt, sem solução; a numeração continua a dos resolvidos
 *     Answers to Supplementary Problems   (as pp. 382–427) duas colunas, "N.M. resposta" em 9 pt, uma por problema
 *
 * **A matemática é, em parte, desenho** (fração, raiz, matriz) e a camada perde `ℝ`, `∞`, `π` e o grego: a camada dá a
 * estrutura (o número do item, a ordem, a prosa) e a **visão lê o recorte do item inteiro**, estendido até os desenhos.
 *
 * **O que cada coisa vira.** Capítulo `CHAPTER`; título em caixa-alta `SECTION` (numerada `N.k` pela ordem no capítulo, que o
 * livro não imprime); o item de teoria rotulado (a primeira frase vira o título, D76) `SUBSECTION` + `CONTENT`; parágrafo
 * `CONTENT`; "Example N.M" `EXAMPLE`; "Solved Problems", "Supplementary Problems" (e "Problems" do cap. 39) cada um um
 * `EXERCISE_GROUP` com um `QUESTION` por problema; cada resposta do fim do livro um `ANSWER` na raiz, que a aprovação leva à
 * questão do mesmo número (`answersTo: "QUESTION"`).
 *
 * **A chave estável** do problema é o grupo e o número impresso: `QUESTION:3.S:3.14` é o problema **resolvido** 3.14,
 * `QUESTION:3.P:3.38` o **suplementar** 3.38 (a parte (b) dele, "3.38-b" no acervo, ADR 0012). O número impresso é único
 * no livro, e por isso a resposta casa pelo número.
 *
 * **A resposta** vai na mesma varredura (como no Schaum de Álgebra Linear): as respostas ficam num bloco de páginas com a
 * própria zona, e a aprovação casa cada "N.M." com a questão de mesmo número. **A solução** do problema resolvido vai para a
 * Resolução: o prompt `edo-resolvido` pede a palavra SOLUTION sozinha entre o enunciado e a solução (ADR 0017: a aprovação
 * corta ali).
 *
 * Fora do escopo, declarado: a capa, o prefácio e o sumário; o apêndice (tabela de transformadas) e o índice; o que está
 * dentro de um gráfico; o capítulo 38 e o 39 trazem a resposta no próprio capítulo ("Answers" do cap. 39).
 */

const FRONT_LABEL = "Capa, prefácio e sumário";
const BODY_LABEL = "Capítulos";
const APPENDIX_LABEL = "Apêndice";
const ANSWERS_LABEL = "Respostas dos problemas suplementares";
const BACK_LABEL = "Índice";

const textOf = (line: TextLine): string => line.text.normalize("NFC").replace(/\s+/g, " ").trim();

const CHAPTER = /^CHAPTER\s+(\d{1,2})$/i;
const NUMBERED = /^(\d{1,2})\.(\d{1,3})(?:\.|(?=\s))(?:\s*(\S.*))?$/;
const EXAMPLE = /^Example\s+(\d{1,2}\.\d{1,3})\b/;
const LEAD = /^(Theorem|Definition|Corollary|Lemma|Proposition|Note|Remark|Hint|Property|Rule|Algorithm|Principle)(?:\s+\d{1,2}\.\d{1,3})?(?=[\s:.(]|$)/;
const SOLVED = /^Solved Problems$/i;
const SUPP = /^Supplementary Problems$/i;
const PLAIN_PROBLEMS = /^Problems$/i;
const CHAPTER_ANSWERS = /^Answers$/i;
/** A instrução de uma faixa de problemas. */
const INSTRUCTION = /^(?:In|For) (?:Problems?|Exercises?)\b/;
/** O marcador de problema que abre uma célula de grade ("1.32."). */
const MARK = /^\d{1,2}\.\d{1,3}\.(?:\s|$)/;
const ANSWERS_TITLE = /^Answers to$/i;
const APPENDIX = /^APPENDIX$/i;
const INDEX = /^INDEX$/i;
/** As palavras de ligação do título em caixa-alta: ficam em minúscula. */
const SMALL = new Set(["of", "and", "the", "in", "to", "for", "by", "with", "a", "an", "on", "via", "or", "at", "from", "as"]);

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const opener = sorted.find((page) => page.lines.some((line) => line.size >= 23 && CHAPTER.test(textOf(line)) && !page.lines.some((other) => other.size >= 23 && APPENDIX.test(textOf(other)))));
  const zones: DocumentZone[] = [];
  if (opener && opener.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opener) zones.push({ label: BODY_LABEL, from: opener.pageNumber });
  const after = (test: (page: PageModel) => boolean) => sorted.find((page) => opener !== undefined && page.pageNumber > opener.pageNumber && test(page));
  const appendix = after((page) => page.lines.some((line) => line.size >= 23 && APPENDIX.test(textOf(line))));
  if (appendix) zones.push({ label: APPENDIX_LABEL, from: appendix.pageNumber, skip: true });
  const answers = after((page) => page.lines.some((line) => line.size >= 40 && ANSWERS_TITLE.test(textOf(line))));
  if (answers) zones.push({ label: ANSWERS_LABEL, from: answers.pageNumber });
  const back = after((page) => page.lines.some((line) => line.size >= 23 && INDEX.test(textOf(line))));
  if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  return zones;
}

type Mode = "theory" | "solved" | "supp" | "chapterAnswers" | "answers";

const modes = new WeakMap<ScanDocument, Mode[]>();

/** Em que parte do capítulo cada linha está: lida uma vez pelos títulos de bloco (14,5 pt negrito). */
function modeOf(doc: ScanDocument, line: DocLine): Mode {
  let table = modes.get(doc);
  if (!table) {
    table = [];
    let mode: Mode = "theory";
    for (const other of doc.lines) {
      const text = textOf(other);
      if (mode === "answers") {
        table[other.order] = mode;
        continue;
      }
      if (other.size >= 40 && ANSWERS_TITLE.test(text)) mode = "answers";
      else if (other.size >= 23 && CHAPTER.test(text)) mode = "theory";
      else if (other.size >= 13.5 && other.size <= 15.5 && other.bold) {
        if (SOLVED.test(text)) mode = "solved";
        else if (SUPP.test(text) || PLAIN_PROBLEMS.test(text)) mode = "supp";
        else if (CHAPTER_ANSWERS.test(text)) mode = "chapterAnswers";
      }
      table[other.order] = mode;
    }
    modes.set(doc, table);
  }
  return table[line.order] ?? "theory";
}

const slotLefts = new WeakMap<ScanDocument, Map<number, number>>();

/** A margem esquerda da coluna das respostas (a metade da página): o menor começo das linhas de texto de corpo, sem os desenhos. */
function slotLeft(doc: ScanDocument, line: DocLine): number {
  let cache = slotLefts.get(doc);
  if (!cache) slotLefts.set(doc, (cache = new Map()));
  const known = cache.get(line.slot);
  if (known !== undefined) return known;
  const xs = doc.lines.filter((other) => other.slot === line.slot && other.size >= 8.5 && other.size <= 10.5 && /^\d{1,2}\.\d{1,3}\./.test(other.text.trim())).map((other) => other.x0);
  const left = xs.length > 0 ? Math.min(...xs) : line.x0;
  cache.set(line.slot, left);
  return left;
}

const pageLefts = new WeakMap<ScanDocument, Map<number, number>>();

/** A margem esquerda do corpo da página: o menor começo das linhas de corpo (9 a 10 pt). */
function leftOf(doc: ScanDocument, pageNumber: number): number {
  let cache = pageLefts.get(doc);
  if (!cache) pageLefts.set(doc, (cache = new Map()));
  const known = cache.get(pageNumber);
  if (known !== undefined) return known;
  const xs = doc.lines.filter((line) => line.pageNumber === pageNumber && line.size >= 8.8 && line.size <= 10.6 && line.text.length >= 25).map((line) => line.x0);
  const all = doc.lines.filter((line) => line.pageNumber === pageNumber && line.size >= 8.5).map((line) => line.x0);
  const left = xs.length > 0 ? Math.min(...xs) : all.length > 0 ? Math.min(...all) : 0;
  cache.set(pageNumber, left);
  return left;
}

const chapterOf = (context: WalkContext): number | null => {
  const chapter = [...context.open].reverse().find((element) => element.kind === "CHAPTER");
  const n = chapter?.number === null || chapter?.number === undefined ? NaN : Number.parseInt(chapter.number, 10);
  return Number.isFinite(n) ? n : null;
};

const note = (text: string): AnchorMatch => ({
  kind: "NOTE",
  label: text,
  number: null,
  title: null,
  extent: "heading",
  lines: 1,
  confidence: { pattern: 0.9, typography: 0.9 },
  evidence: ["linha de fronteira (some na refinação)"],
  metadata: { boundary: 1 },
});

/** "STANDARD FORM AND DIFFERENTIAL FORM" → "Standard Form and Differential Form" (o nome próprio e o hífen ficam com maiúscula). */
export function titleCase(text: string): string {
  let first = true;
  return text
    .split(/(\s+)/)
    .map((word) => {
      if (/^\s*$/.test(word)) return word;
      const core = word.replace(/[^\p{L}]/gu, "").toLowerCase();
      const keepLower = !first && SMALL.has(core);
      first = false;
      if (core === "nth") return word.replace(/NTH/i, "nth");
      return word
        .toLowerCase()
        .split(/([–—-])/)
        .map((part, index) => (index % 2 === 1 || keepLower ? part : part.replace(/^(\P{L}*)(\p{L})/u, (_all, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`)))
        .join("")
        .replace(/(['’])S\b/g, "$1s");
    })
    .join("");
}

/** Um título de seção: caixa-alta (o "nth" e o "n" de "REDUCTION OF AN nth–ORDER EQUATION" são minúsculos), sem pontuação final. */
function isSectionTitle(text: string): boolean {
  const letters = text.replace(/\bnth\b|\bn\b/g, "").replace(/[^\p{L}]/gu, "");
  return letters.length >= 4 && letters === letters.toUpperCase() && !/[.,;:]$/.test(text) && text.length <= 90 && !/^\d/.test(text);
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line, doc } = context;
  const text = textOf(line);
  if (text === "") return null;
  // A zona das respostas manda: o título "Answers to" cai na metade da direita da página e vem depois da coluna da esquerda.
  const mode = context.zone?.label === ANSWERS_LABEL ? "answers" : modeOf(doc, line);

  // -- Capítulo
  const chapter = line.size >= 23 && mode !== "answers" ? CHAPTER.exec(text) : null;
  if (chapter) {
    const number = chapter[1]!;
    const parts: string[] = [];
    let lines = 1;
    for (let offset = 1; offset <= 5; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 40 || next.y0 - line.y0 > 260) break;
      parts.push(textOf(next));
      lines++;
    }
    return {
      kind: "CHAPTER",
      label: `Chapter ${number}`,
      number,
      title: parts.join(" ").replace(/\s+/g, " ").trim() || null,
      extent: "heading",
      lines,
      confidence: { pattern: 0.97, typography: 0.95 },
      evidence: ['abertura de capítulo: "CHAPTER N" em 24 pt e o título em 46 pt'],
    };
  }

  const heading = line.size >= 13.5 && line.size <= 15.5 && line.bold;
  if (heading && SOLVED.test(text)) {
    const n = chapterOf(context) ?? 0;
    return { kind: "EXERCISE_GROUP", label: "Solved Problems", number: `${n}.S`, title: "Solved Problems", extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.9 }, evidence: ['bloco "Solved Problems"'], metadata: { exercise: `${n}.S` } };
  }
  if (heading && (SUPP.test(text) || PLAIN_PROBLEMS.test(text))) {
    const n = chapterOf(context) ?? 0;
    const title = SUPP.test(text) ? "Supplementary Problems" : "Problems";
    return { kind: "EXERCISE_GROUP", label: title, number: `${n}.P`, title, extent: "heading", lines: 1, confidence: { pattern: 0.97, typography: 0.9 }, evidence: [`bloco "${title}"`], metadata: { exercise: `${n}.P` } };
  }
  if (heading && CHAPTER_ANSWERS.test(text)) return note(text);

  // -- Respostas do fim do livro: "1.14." na margem da coluna (a zona de respostas tem as colunas dela)
  if (mode === "answers") {
    if (line.size >= 9.5 && line.bold && /^CHAPTER\s+\d{1,2}$/i.test(text)) return note(text);
    const m = NUMBERED.exec(text);
    if (m && line.x0 <= slotLeft(doc, line) + 8 && line.size >= 8.5 && line.size <= 10.5) {
      const number = `${m[1]}.${m[2]}`;
      return {
        kind: "ANSWER",
        label: number,
        number,
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.9, continuity: 0.9 },
        evidence: [`resposta do problema suplementar ${number}`],
        metadata: { answersTo: "QUESTION", exercise: `${m[1]}.R` },
      };
    }
    return null;
  }

  const left = leftOf(doc, line.pageNumber);

  // -- A resposta dentro do capítulo (cap. 39)
  if (mode === "chapterAnswers") {
    const m = NUMBERED.exec(text);
    if (m && line.x0 <= left + 12 && line.size >= 9 && line.size <= 10.5 && m[3] !== undefined) {
      const number = `${m[1]}.${m[2]}`;
      return {
        kind: "ANSWER",
        label: number,
        number,
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.9, continuity: 0.8 },
        evidence: [`resposta do problema ${number}, no fim do capítulo`],
        metadata: { answersTo: "QUESTION", exercise: `${m[1]}.R` },
      };
    }
    return null;
  }

  // -- Problemas
  if (mode === "solved" || mode === "supp") {
    const m = NUMBERED.exec(text);
    const n = chapterOf(context);
    if (m && n !== null && Number.parseInt(m[1]!, 10) === n && line.size >= 8.8 && (line.x0 <= left + 14 || mode === "supp")) {
      const number = `${m[1]}.${m[2]}`;
      const code = `${n}.${mode === "solved" ? "S" : "P"}`;
      const previous = context.lastSibling("QUESTION");
      const prev = previous?.number === null || previous?.number === undefined ? null : Number.parseInt(previous.number.split(".")[1] ?? "", 10);
      const own = Number.parseInt(m[2]!, 10);
      const dotted = /^\d{1,2}\.\d{1,3}\./.test(text);
      // O primeiro do grupo abre com texto (o suplementar continua a numeração do resolvido); os outros avançam poucos números
      // (uma fileira de grade pode vir fora de ordem por uns décimos de ponto). O número sem o ponto final ("6.16 Solve …") só
      // vale como o que segue o anterior.
      const ok = prev === null ? m[3] !== undefined && dotted : dotted ? own !== prev && own > prev - 4 && own <= prev + 12 : own === prev + 1 && /^[\p{Lu}(]/u.test(m[3] ?? "");
      if (ok) {
        return {
          kind: "QUESTION",
          label: number,
          number,
          title: null,
          extent: "until-boundary",
          lines: 1,
          confidence: { pattern: 0.95, typography: 0.9, continuity: prev !== null && own === prev + 1 ? 0.95 : 0.7 },
          evidence: [`problema ${mode === "solved" ? "resolvido" : "suplementar"} "${number}" na margem`],
          metadata: { exercise: code, ...(mode === "solved" ? { solved: 1 } : {}) },
        };
      }
    }
    // A instrução que vale para uma faixa de problemas ("In Problems 1.14 through 1.23, determine …"): um item de texto do grupo.
    if (INSTRUCTION.test(text) && line.size >= 9.5 && line.x0 <= left + 14 && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
      return { kind: "CONTENT", label: null, number: null, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, layout: 0.9 }, evidence: ["instrução que vale para uma faixa de problemas"], metadata: { instruction: 1 }, closes: ["QUESTION"] };
    }
    return null;
  }

  // -- Teoria
  if (line.size >= 9.5 && line.size <= 10.5 && line.bold && /Times/.test(line.fontName) && isSectionTitle(text) && line.x0 <= left + 6 && context.open.some((element) => element.kind === "CHAPTER" || element.kind === "SECTION")) {
    const chapterNumber = chapterOf(context);
    const previous = context.lastSibling("SECTION");
    const index = Number.parseInt(previous?.number?.split(".")[1] ?? "0", 10) + 1;
    return {
      kind: "SECTION",
      label: null,
      number: chapterNumber === null ? null : `${chapterNumber}.${index}`,
      title: titleCase(text),
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.92 },
      evidence: ["título de seção em Times negrito de 10 pt, em caixa-alta (o livro não o numera)"],
    };
  }

  const example = EXAMPLE.exec(text);
  if (example && line.size <= 9.8) {
    return {
      kind: "EXAMPLE",
      label: `Example ${example[1]}`,
      number: example[1]!,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.9 },
      evidence: ['rótulo "Example N.M" em 9 pt; vai até a próxima âncora de teoria'],
      closes: ["EXAMPLE"],
    };
  }

  const body = 10;
  const indent = line.x0 - marginOf(context);
  const lead = LEAD.exec(text);
  if (lead && line.size >= 9.5 && line.size <= 10.5 && indent >= 0.7 * body && context.open.some((element) => element.kind === "SECTION" || element.kind === "SUBSECTION" || element.kind === "CHAPTER")) {
    const label = lead[0].trim();
    return {
      kind: "SUBSECTION",
      label,
      number: null,
      title: null,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.85 },
      evidence: [`item de teoria "${label}": o parágrafo inteiro, a primeira frase vira o título`],
      closes: ["EXAMPLE"],
      metadata: { leadLabel: label },
    };
  }

  // -- Parágrafo de teoria: a primeira linha recuada, em 10 pt.
  const top = [...context.open].reverse().find((element) => element.kind !== "CONTENT");
  if (!top || !["CHAPTER", "SECTION", "SUBSECTION", "EXAMPLE"].includes(top.kind)) return null;
  if (line.size < 0.92 * body || line.size > 1.08 * body) return null;
  if (indent < 0.9 * body || indent > 2.6 * body) return null;
  if (text.length < 20 || !/^[\p{Lu}\d(“"]/u.test(text)) return null;
  const previous = context.doc.lines[line.order - 1];
  if (previous && previous.pageNumber === line.pageNumber && Math.abs(previous.y0 - line.y0) < 3) return null;
  return {
    kind: "CONTENT",
    label: null,
    number: null,
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.85, layout: 0.9 },
    evidence: ["primeira linha recuada: começa um parágrafo de teoria"],
    ...(top.kind === "EXAMPLE" ? { closes: ["EXAMPLE" as ScanKind] } : {}),
  };
}

/**
 * Parte as fileiras de problemas curtos ("1.32. x(0) = 0   1.33. x(0) = 1   1.34. …": até quatro por linha) em uma linha por
 * problema, e põe todas à mesma altura: a ordem de leitura vai de cima para baixo e, na mesma fileira, da esquerda para a
 * direita. Sem o alinhamento um "1.19." mais alto que o "1.18." passaria na frente dele.
 */
/**
 * A marca d'água de 20 pt cola o número do problema ao link ("https://www.jamarana.com6.25. y′ - x2y = 0"), e a linha guarda o
 * corpo e a fonte da marca: depois de tirar o link, o corpo, a fonte e o negrito voltam a ser os do primeiro trecho que sobrou (o número do problema, ou o corpo do texto).
 */
export function settled(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page) => ({
    ...page,
    lines: page.lines.map((line) => {
      const first = line.spans.find((span) => span.text.trim() !== "");
      if (first === undefined || first.size < 8 || Math.abs(first.size - line.size) < 1) return line;
      return { ...line, size: first.size, fontName: first.fontName, bold: first.bold, italic: first.italic };
    }),
  }));
}

/**
 * As páginas das respostas têm duas colunas, e as respostas compridas de um capítulo atravessam a calha: a detecção genérica de
 * colunas perde a página, e o "3.16." da direita entra na frente do "3.17." da esquerda. Cada página dessas vira DUAS
 * (mesmo número, mesma medida): a metade da esquerda e a da direita, que a leitura percorre nessa ordem. A linha vai para a
 * metade em que **começa**: a resposta que passa da calha continua da esquerda.
 */
export function splitAnswerColumns(pages: readonly PageModel[]): PageModel[] {
  const zone = zonesOf(pages).find((candidate) => candidate.label === ANSWERS_LABEL);
  if (!zone) return [...pages];
  const back = zonesOf(pages).find((candidate) => candidate.label === BACK_LABEL);
  const gutter = 284;
  return pages.flatMap((page) => {
    if (page.pageNumber < zone.from || (back !== undefined && page.pageNumber >= back.from)) return [page];
    const half = (left: boolean): PageModel => ({
      ...page,
      lines: page.lines.filter((line) => (line.x0 < gutter) === left),
      graphics: page.graphics.filter((graphic) => ((graphic.x0 + graphic.x1) / 2 < gutter) === left),
      ...(page.pieces ? { pieces: page.pieces.filter((piece) => ((piece.x0 + piece.x1) / 2 < gutter) === left) } : {}),
    });
    const left = half(true);
    const right = half(false);
    return right.lines.length === 0 ? [page] : [left, right];
  });
}

/** A linha de base do primeiro trecho com texto: a mesma para os números de uma fileira, ainda que o corpo das fontes difira. */
const baselineOf = (line: TextLine): number => (line.spans.find((span) => span.text.trim() !== "") ?? line.spans[0])?.baseline ?? line.y1;

export function splitGrid(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page) => {
    const firstLive = (line: TextLine) => line.spans.find((span) => span.text.trim() !== "");
    const split = splitItemMarkers(page, {
      isMarker: (span, line) => MARK.test(span.text.trim()) && span.x0 - line.x0 > 40 && MARK.test(firstLive(line)?.text.trim() ?? ""),
      minGap: -100,
    });
    const heads = split.lines.filter((line) => MARK.test(textOf(line)) && line.size >= 8.5 && line.size <= 10.6);
    const top = new Map<string, { y0: number; y1: number }>();
    for (const head of heads) {
      const row = heads.filter((other) => Math.abs(baselineOf(other) - baselineOf(head)) < 3);
      if (row.length < 2) continue;
      top.set(head.id, { y0: Math.min(...row.map((other) => other.y0)), y1: Math.max(...row.map((other) => other.y1)) });
    }
    if (top.size === 0) return split;
    return { ...split, lines: split.lines.map((line) => (top.has(line.id) ? { ...line, ...top.get(line.id)! } : line)) };
  });
}

/**
 * O recorte de cada problema de uma fileira de grade: da margem do número até o número seguinte da fileira, e da altura do
 * número (menos a fração que pende acima) até o próximo problema, instrução ou título abaixo. Só mexe nos problemas que dividem a
 * fileira com outro: o resto (uma linha por problema) fica como o motor o montou.
 */
export function gridCells(drafts: readonly DraftItem[], pages: readonly PageModel[]): DraftItem[] {
  const byPage = new Map(pages.map((page) => [page.pageNumber, page]));
  const questions = drafts.filter((draft) => draft.kind === "QUESTION" && draft.lines.length > 0 && draft.regions.length > 0);
  const anchorOf = (draft: DraftItem): TextLine => draft.lines[0]!;
  const cells = new Map<string, { lines: TextLine[]; text: string; rect: { x0: number; y0: number; x1: number; y1: number }; pageNumber: number }>();
  for (const draft of questions) {
    const anchor = anchorOf(draft);
    const page = byPage.get(anchor.pageNumber);
    if (!page) continue;
    const row = questions.filter((other) => anchorOf(other).pageNumber === anchor.pageNumber && Math.abs(baselineOf(anchorOf(other)) - baselineOf(anchor)) < 3);
    if (row.length < 2) continue;
    const xs = row.map((other) => anchorOf(other).x0).sort((a, b) => a - b);
    const at = xs.indexOf(anchor.x0);
    const x0 = anchor.x0 - 4;
    const x1 = xs[at + 1] === undefined ? page.width : xs[at + 1]! - 4;
    const stops = [
      ...questions.map((other) => anchorOf(other)).filter((other) => other.pageNumber === anchor.pageNumber && other.y0 > anchor.y0 + 6).map((other) => other.y0 - 12),
      ...page.lines.filter((other) => other.y0 > anchor.y0 + 6 && ((INSTRUCTION.test(textOf(other)) && other.size >= 9.5) || (other.size >= 13.5 && other.bold))).map((other) => other.y0 - 2),
      page.height - 40,
    ];
    const bottom = Math.min(...stops);
    // Os trechos da célula, e não as linhas: os numeradores de duas células vizinhas dividem a linha de base e a camada os cola.
    const picked: { line: TextLine; spans: TextSpan[] }[] = [];
    for (const other of page.lines) {
      if (other.y0 >= bottom || other.y0 < anchor.y0 - 16) continue;
      const spans = other.spans.filter((span) => span.text.trim() !== "" && (span.x0 + span.x1) / 2 >= x0 && (span.x0 + span.x1) / 2 < x1);
      if (spans.length === 0) continue;
      const mine = other.y0 >= anchor.y0 - 4 || spans.map((span) => span.text).join("").trim().length <= 8 || other.mathRatio > 0.5;
      if (mine) picked.push({ line: other, spans });
    }
    if (picked.length === 0) continue;
    picked.sort((a, b) => a.line.y0 - b.line.y0 || a.spans[0]!.x0 - b.spans[0]!.x0);
    const all = picked.flatMap((entry) => entry.spans);
    // Os desenhos da célula (barra de fração, raiz, chave) também entram no recorte.
    const drawn = page.graphics.filter((g) => (g.kind === "drawing" || g.kind === "image") && !(g.y1 - g.y0 < 1.6 && g.x1 - g.x0 > 60) && (g.x0 + g.x1) / 2 >= x0 && (g.x0 + g.x1) / 2 < x1 && g.y0 >= anchor.y0 - 16 && g.y1 <= bottom + 2 && g.y0 > 56);
    cells.set(draft.key, {
      lines: picked.map((entry) => entry.line),
      text: picked.map((entry) => entry.spans.map((span, index) => (index > 0 && span.x0 - entry.spans[index - 1]!.x1 > 1 ? ` ${span.text.trim()}` : span.text.trim())).join("").replace(/\s+/g, " ").trim()).join("\n"),
      rect: {
        x0: Math.min(...all.map((span) => span.x0), ...drawn.map((g) => g.x0)),
        y0: Math.min(...all.map((span) => span.y0), ...drawn.map((g) => g.y0)),
        x1: Math.max(...all.map((span) => span.x1), ...drawn.map((g) => g.x1)),
        y1: Math.max(...all.map((span) => span.y1), ...drawn.map((g) => g.y1)),
      },
      pageNumber: anchor.pageNumber,
    });
  }
  return drafts.map((draft) => {
    const cell = cells.get(draft.key);
    if (!cell) return draft;
    const page = byPage.get(cell.pageNumber)!;
    const template = draft.regions.find((region) => region.pageNumber === cell.pageNumber) ?? draft.regions[0]!;
    const region = { ...template, pageNumber: cell.pageNumber, box: toNormalizedBox({ x0: cell.rect.x0 - 3, y0: cell.rect.y0 - 2, x1: cell.rect.x1 + 3, y1: cell.rect.y1 + 2 }, page) };
    return { ...draft, regions: [region], text: cell.text, lines: cell.lines as unknown as DocLine[] };
  });
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "ANSWER", "NOTE"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "NOTE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "CONTENT", "NOTE", "FIGURE"],
  QUESTION: ["FIGURE"],
  ANSWER: ["FIGURE"],
};

/** A linha que traz símbolo que a camada perde: itálico (variável), Symbol, EuclidExtra, MT-Extra. */
const SYMBOL_FONT = /Symbol|Euclid|MT-?Extra|Greek|Math/i;
const hasMathSpan = (draft: { readonly lines: readonly TextLine[] }): boolean =>
  draft.lines.some((line) => line.spans.some((span) => (span.italic || SYMBOL_FONT.test(span.fontName)) && span.text.trim() !== ""));

export const bookBronsonEdoV1: CaptureProfile = {
  id: "book-bronson-edo-v1",
  version: 1,
  label: "Schaum — Equações Diferenciais (Bronson e Costa)",
  documentKind: "BOOK",
  description:
    'Schaum\'s Outline of Differential Equations, 5ª ed., de Bronson e Costa (McGraw Hill, em inglês), PDF digital: capítulo, seção em caixa-alta, teoria, exemplos "Example N.M", problemas resolvidos (enunciado e solução), problemas suplementares com a resposta do fim do livro, e figuras. A camada dá a estrutura e a prosa; a conta (fração desenhada, ℝ, π e o grego que a camada perde) é lida pela visão no recorte do item.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ANSWER", "NOTE", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let blocos = 0;
    let exemplos = 0;
    let problemas = 0;
    let marcas = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = textOf(line);
        if (SOLVED.test(text) || SUPP.test(text) || ANSWERS_TITLE.test(text)) blocos++;
        else if (EXAMPLE.test(text)) exemplos++;
        else if (line.size >= 8.8 && line.size <= 10.5 && /^\d{1,2}\.\d{1,3}\.\s+\S/.test(text)) problemas++;
        if (/^\[?CHAP\.\s*\d/.test(text) || /^CHAP\.\s*\d+\]/.test(text)) marcas++;
      }
    }
    return {
      score: Math.min(1, (blocos * 3 + Math.min(exemplos, paginas) + Math.min(problemas, paginas * 3) / 2 + Math.min(marcas, paginas)) / (paginas * 2)),
      evidence: `${blocos} cabeçalhos "Solved/Supplementary Problems" e "Answers to", ${exemplos} "Example N.M", ${problemas} problemas "N.M." e ${marcas} cabeçalhos "CHAP. N]" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const text = textOf(line);
    return (
      (line.size >= 23 && CHAPTER.test(text)) ||
      (line.size >= 13.5 && line.size <= 15.5 && line.bold && (SOLVED.test(text) || SUPP.test(text) || PLAIN_PROBLEMS.test(text) || CHAPTER_ANSWERS.test(text))) ||
      (line.size >= 8.5 && line.size <= 10.5 && /^\d{1,2}\.\d{1,3}\.(?:\s|$)/.test(text) && line.x0 < 320)
    );
  },
  singleColumn: true,
  prepare: (pages) => splitAnswerColumns(splitGrid(settled(withoutWatermark(pages)))),
  zones: zonesOf,

  refineDrafts(drafts, context) {
    const pages = context.pages;
    // As linhas de fronteira (o título "Answers" do capítulo, o "CHAPTER N" das respostas) só serviram para fechar o item aberto.
    const kept = realFigures(drafts.filter((draft) => draft.metadata["boundary"] !== 1), pages);
    const extended = gridCells(extendRegions(kept, pages, { bottomBound: (page) => page.height - 40 }), pages);
    return markVision(
      extended,
      pages,
      {
        of: (draft) => (draft.kind === "QUESTION" ? (draft.metadata["solved"] === 1 ? "edo-resolvido" : "edo-item") : draft.kind === "ANSWER" ? "edo-resposta" : "edo-texto"),
        always: (draft) => draft.kind === "ANSWER" || draft.kind === "QUESTION" || draft.kind === "EXAMPLE",
      },
      (draft) => (draft.kind === "CONTENT" && hasMathSpan(draft) ? ["símbolo ou variável em fonte matemática na prosa"] : []),
    );
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é o Schaum de Equações Diferenciais (Bronson e Costa), em inglês: capítulo (CHAPTER), seção em caixa-alta (SECTION), exemplo (EXAMPLE), bloco de problemas (EXERCISE_GROUP), problema (QUESTION) e resposta (ANSWER).",
    ),
};
