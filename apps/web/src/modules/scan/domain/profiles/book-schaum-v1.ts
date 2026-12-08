import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { CaptureProfile, DocumentZone, DraftItem } from "../capture-profile";
import { findFigures, type Figure, type FigureLine } from "../figures";
import type { PageModel } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { VISION_CLOSE, VISION_OPEN } from "../resolution-layout";
import { decodeSchaumText } from "../schaum-symbols";
import { semanticPrompt } from "./semantic-prompt";
import { escapeTex, isBold, joinText, plainOf } from "./algebra-layout";
import { readSchaumPage, renderSchaum, schaumBands, type Band, type Rect, type Rendered, type SchaumPage } from "./schaum-layout";

/**
 * `book-schaum-v1` — os dois *Schaum's Outline* da biblioteca Estatística, em inglês, lidos do PDF digital:
 *
 * - Lipschutz e Lipson, *Probability* (3ª ed.): 7 capítulos, seções numeradas "1.9 MATHEMATICAL INDUCTION";
 * - Spiegel, Schiller e Srinivasan, *Probability and Statistics* (3ª ed.): 11 capítulos, seções sem número.
 *
 * O formato é o mesmo, e por isso o perfil é um só. Cada capítulo traz, nesta ordem:
 *
 *     CHAPTER n / Título        abertura (número e título em corpo grande)
 *     teoria                    corpo de 10 pt; "EXAMPLE n.m" e o resto em corpo menor
 *     Solved Problems           "n.m. enunciado" em 10 pt e, logo abaixo, a solução em 9 pt
 *     Supplementary Problems    "n.m. enunciado" sem solução
 *     Answers to Supplementary  "n.m. resposta curta", uma por problema (nem todos têm)
 *
 * **O que cada coisa vira.** Capítulo `CHAPTER`; seção `SECTION`; título sem número ("Indexed Classes of Sets")
 * `SUBSECTION`; parágrafo de teoria `CONTENT`; o que o livro rotula ("Theorem 1.9", "Definition", "Remark 1") é um item de
 * teoria (`SUBSECTION` com o rótulo e o parágrafo inteiro, a primeira frase vira o título); "EXAMPLE n.m" `EXAMPLE`;
 * "Solved Problems" e "Supplementary Problems" cada um um `EXERCISE_GROUP` com um `QUESTION` por problema; cada
 * resposta uma `ANSWER` que a aprovação leva à questão do mesmo número (`answersTo: "QUESTION"`); as figuras `FIGURE`
 * (ADR 0005).
 *
 * **A chave estável** do problema é capítulo + número impresso + a letra da subquestão (que nasce depois da aprovação,
 * ADR 0012). Os problemas resolvidos e os suplementares têm série própria de numeração só dentro do capítulo, e o perfil
 * distingue as duas famílias no código do grupo: `QUESTION:3.S:3.14` é o problema **resolvido** 3.14, `QUESTION:3.P:3.38`
 * é o **suplementar** 3.38, e a parte (b) do 3.38 é "3.38-b" no acervo. O número que a Resposta casa (`answersTo`) é o
 * impresso, "3.38".
 *
 * **A solução** do problema resolvido vai para a Resolução (`Question.solutionLatex`): o LaTeX do item é o enunciado, uma
 * linha "Solution" e a solução, e a aprovação corta nessa linha. A **resposta** do suplementar vai para `answerLatex`.
 *
 * **O que vai à visão** (critério medido, ver o relatório do ensaio): só a **faixa** que a geometria não explica — o
 * binômio com parêntese alto, a integral com limites, o somatório, a matriz, a linha em que a camada não dá o símbolo —,
 * num recorte apertado (`latexTemplate`, como no Guidorizzi). O texto, os números e a conta que a geometria explica
 * saem da camada, exatos. O número é inglês (ponto decimal, vírgula de milhar): fica como impresso.
 *
 * Fora do escopo, declarado: a capa, o prefácio e o sumário; os apêndices e o índice; o que está dentro de um gráfico.
 */

const FRONT_LABEL = "Capa, prefácio e sumário";
const BODY_LABEL = "Capítulos";
const BACK_LABEL = "Apêndices e índice";

const PAD_X = 3;
const PAD_Y = 2;
/** O corpo da teoria e do enunciado resolvido (10 pt); abaixo disto é exemplo, solução, suplementar ou resposta. */
const BIG = 9.6;

const textOf = (page: PageModel): string => page.lines.map((line) => line.text.normalize("NFC")).join("\n");

/** A página que abre o capítulo: "CHAPTER n" em corpo grande e o título maior ainda. */
const isOpening = (page: PageModel): boolean => readSchaumPage(page).opening !== null;

/** A página em que o corpo termina: o primeiro "APPENDIX" ou "INDEX" em corpo de título depois do último capítulo. */
const BACK_HEADING = /^(?:APPENDIX\s+[A-Z]|INDEX(?:\s+FOR\s+SOLVED\s+PROBLEMS)?)$/i;

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const first = sorted[0]?.pageNumber ?? 1;
  const zones: DocumentZone[] = [];
  const opening = sorted.find(isOpening);
  if (opening && opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  if (opening) zones.push({ label: BODY_LABEL, from: opening.pageNumber });
  const back = sorted.find((page) => {
    if (!opening || page.pageNumber <= opening.pageNumber) return false;
    return page.lines.some((line) => line.size >= 13 && BACK_HEADING.test(line.text.normalize("NFC").trim()));
  });
  if (back) zones.push({ label: BACK_LABEL, from: back.pageNumber, skip: true });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// Auxiliares de geometria
// ---------------------------------------------------------------------------------------------

const union = (rects: readonly Rect[]): Rect => ({
  x0: Math.min(...rects.map((r) => r.x0)),
  y0: Math.min(...rects.map((r) => r.y0)),
  x1: Math.max(...rects.map((r) => r.x1)),
  y1: Math.max(...rects.map((r) => r.y1)),
});

/** O trecho que a camada deixou ilegível: o decodificador o marca na área privada (U+F8FF), ou o U+FFFD. */
const hasUnreadable = (text: string): boolean => /[\uE000-\uF8FF\uFFFD]/u.test(text);
const UNREAD = "\\fbox{?}";

const PROBLEM_LABEL = /^(\d{1,2}\.\d{1,3})\.$/;
const SECTION_NUMBER = /^\d{1,2}\.\d{1,2}$/;
const LEAD_LABEL = /^(Theorem|Definition|Corollary|Lemma|Proposition|Remark|Principle|Axiom|Property|Rule|Law)\b[^:.]*[:.]?/;
const SUBITEM = /^\(?[a-z]\)\s/;

interface Entry {
  readonly band: Band;
  readonly page: number;
  /** Os trechos do rótulo do começo da faixa (número do problema, "EXAMPLE n.m"): saem da conta. */
  readonly lead: readonly Band["spans"][number][];
  /** A faixa é da solução (corpo pequeno depois do enunciado do problema resolvido). */
  readonly solution: boolean;
}

interface Acc {
  readonly kind: "QUESTION" | "ANSWER" | "EXAMPLE" | "CONTENT" | "LEAD";
  readonly key: string;
  readonly parentKey: string | null;
  readonly label: string | null;
  readonly number: string | null;
  readonly code: string | null;
  readonly page: number;
  readonly entries: Entry[];
  readonly figures: DraftItem[];
  /** O limite direito da página do item (a linha curta fecha o parágrafo). */
  right: number;
}

/** O LaTeX de uma lista de entradas: cada faixa vira uma linha ou continua a anterior, e a que falha vira faixa da visão. */
interface Composed {
  readonly plain: string;
  readonly latex: string;
  readonly template: string;
  readonly segments: readonly { readonly page: number; readonly rect: Rect; readonly fallback: string; readonly expected: string }[];
  readonly reasons: readonly string[];
}

const GLUE_HYPHEN = /(\p{L}) \$-\$ (\p{L})/gu;

function composeEntries(entries: readonly Entry[], bars: (page: number) => SchaumPage["bars"], displayMath: boolean, labels = false): Composed {
  interface Row {
    readonly entry: Entry;
    readonly view: Rendered;
    readonly failed: boolean;
    readonly band: Band;
  }
  const rows: Row[] = entries.map((entry) => {
    const band: Band = entry.lead.length === 0 ? entry.band : { ...entry.band, spans: entry.band.spans.filter((s) => !entry.lead.includes(s)) };
    if (band.spans.length === 0) return { entry, view: { plain: "", latex: "", onlyMath: false, failed: false, result: false }, failed: false, band };
    const view = renderSchaum(band, bars(entry.page));
    return { entry, view, failed: view.failed || view.latex === null || hasUnreadable(view.plain), band };
  });

  const plains: string[] = [];
  const latexes: string[] = [];
  const templates: string[] = [];
  const segments: Composed["segments"][number][] = [];
  const reasons: string[] = [];
  let i = 0;
  let previous: Row | null = null;
  let right = Math.max(...entries.map((e) => e.band.x1));
  let left = Math.min(...entries.map((e) => e.band.x0));
  const push = (plain: string, latex: string, template: string, own: boolean) => {
    if (own || plains.length === 0) {
      plains.push(plain);
      latexes.push(latex);
      templates.push(template);
    } else {
      plains[plains.length - 1] = joinText([plains.at(-1)!, plain]);
      latexes[latexes.length - 1] = joinText([latexes.at(-1)!, latex]);
      templates[templates.length - 1] = joinText([templates.at(-1)!, template]);
    }
  };
  while (i < rows.length) {
    const row = rows[i]!;
    const startsLine =
      previous === null ||
      previous.entry.solution !== row.entry.solution ||
      SUBITEM.test(row.view.plain.trim()) ||
      previous.entry.band.x1 < right - 24 ||
      (displayMath && row.view.onlyMath) ||
      (previous.view.onlyMath && previous.entry.band.x0 >= left + 28);
    if (row.failed) {
      // Uma faixa que a geometria não explica, e as vizinhas na mesma situação, vão juntas à visão, num recorte só.
      let j = i;
      while (j + 1 < rows.length && rows[j + 1]!.failed && rows[j + 1]!.entry.page === row.entry.page && rows[j + 1]!.entry.solution === row.entry.solution) j++;
      const run = rows.slice(i, j + 1);
      const rect = union(run.map((r) => r.band));
      const plain = run.map((r) => r.view.plain).join(" ").replace(/\s+/g, " ").trim();
      const fallback = escapeTex(plain.replace(/[\uE000-\uF8FF\uFFFD]/gu, "?")).replace(/\?/g, UNREAD).replace(/\\fbox\{\\fbox/g, "\\fbox");
      segments.push({ page: row.entry.page, rect: { ...rect, x0: row.entry.lead.length > 0 ? Math.max(rect.x0, Math.max(...row.entry.lead.map((s) => s.x1)) + 1) : rect.x0 }, fallback, expected: plain });
      const marker = `${VISION_OPEN}${segments.length - 1}${VISION_CLOSE}`;
      for (const r of run) if (r.view.reason !== undefined && !reasons.includes(r.view.reason)) reasons.push(r.view.reason);
      push(plain, fallback, marker, startsLine);
      previous = run.at(-1)!;
      i = j + 1;
      continue;
    }
    const display = row.view.onlyMath && row.view.bare !== undefined && row.entry.band.x0 >= left + 28 && row.entry.band.x1 <= right - 30;
    const latex = display ? `\\[ ${row.view.bare} \\]` : (row.view.latex ?? row.view.plain);
    push(row.view.plain, latex, latex, startsLine || display);
    previous = row;
    i++;
  }
  const clean = (text: string) => text.replace(GLUE_HYPHEN, "$1-$2");
  return {
    plain: plains.join("\n"),
    latex: labels ? labelsOut(plainTidy(clean(latexes.join("\n")))) : plainTidy(clean(latexes.join("\n"))),
    template: labels ? labelsOut(plainTidy(clean(templates.join("\n")))) : plainTidy(clean(templates.join("\n"))),
    segments,
    reasons,
  };
}

/** O rótulo de subitem "(a)" no meio da matemática: o que vem antes dele é uma conta, o que vem depois é outra. */
const LABEL_IN_MATH = /(?<=^|[\s,;:])\(([a-h])\)(?:\\ |\s+|$)/g;

/**
 * Os rótulos "(a)", "(b)" saem da matemática e, quando formam a lista a, b, c… em ordem, cada um abre a sua linha.
 *
 * O livro imprime os subitens no meio do parágrafo ("… the events (a) A ∪ B, (b) A ∩ B, (c) …"), e o motor leu o rótulo
 * como parte da conta. O divisor de subquestões (ADR 0012) só reconhece o rótulo **solto no começo da linha**, em texto: é
 * assim que as subquestões "3.S-3.14-a" nascem. A lista que não começa em (a) ou pula letra fica como está.
 */
export function labelsOut(latex: string): string {
  // A linha de conta em destaque que abre com o rótulo ("\[ (a) A = … \]") vira rótulo e conta em linha.
  const inline = latex.replace(/\\\[\s*\(([a-h])\)\s*([\s\S]*?)\s*\\\]/g, (_, letter: string, rest: string) => (rest.trim() === "" ? `(${letter}) ` : `(${letter}) $${rest}$`));
  const outside = inline.replace(/\$([^$]*)\$/g, (whole, inner: string) => {
    LABEL_IN_MATH.lastIndex = 0;
    const found = LABEL_IN_MATH.test(inner);
    LABEL_IN_MATH.lastIndex = 0;
    if (!found) return whole;
    const pieces: string[] = [];
    let last = 0;
    for (const match of inner.matchAll(LABEL_IN_MATH)) {
      pieces.push(math(inner.slice(last, match.index)), `(${match[1]}) `);
      last = match.index + match[0].length;
    }
    pieces.push(math(inner.slice(last)));
    return pieces.join("");
  });
  const marks = [...outside.matchAll(/(?<=^|[\s])\(([a-h])\)(?=\s)/g)];
  // O jogo de letras tem de ser a, b, c… sem faltar nem repetir; a leitura em colunas pode trazê-las fora de ordem (a, c, b, d).
  const letters = marks.map((mark) => mark[1]!).sort();
  const complete = letters.length >= 2 && letters.every((letter, index) => letter === String.fromCharCode(97 + index));
  if (!complete) return outside;
  // "…taken into account (a) is not, (b) is" completa a frase: não é uma lista, e partir daria as subquestões "is not,".
  // A lista abre depois de ":" ou de fim de frase, no começo da linha, ou com um item que começa em maiúscula, conta ou número.
  const first = marks.reduce((a, b) => (a.index <= b.index ? a : b));
  const before = outside.slice(0, first.index).trimEnd();
  const after = outside.slice(first.index + first[0].length).trimStart();
  const opensList = before === "" || /[:.?!\n]\$?$/.test(before) || /^[A-Z$\\(\[]/.test(after);
  if (!opensList) return outside;
  const cuts = marks.map((mark) => mark.index);
  let out = "";
  let from = 0;
  for (const cut of cuts) {
    out += outside.slice(from, cut).replace(/[ \t]+$/, "");
    out += out === "" || out.endsWith("\n") ? "" : "\n";
    from = cut;
  }
  return out + outside.slice(from);
}

/** Um pedaço de conta solto entre dois rótulos: vazio some, pontuação sozinha sai da matemática. */
function math(piece: string): string {
  const text = piece.trim();
  if (text === "") return "";
  if (/^[,;:.\s]*$/.test(text)) return text;
  return `$${text}$ `;
}

/** Dois trechos de matemática colados ("$a$$b$") o pdflatex lê como `$$`; o vazio ("$ $") não diz nada. */
function plainTidy(latex: string): string {
  return latex
    // As aspas retas do livro ("heads") são atalho do babel em português e quebram a compilação.
    .replace(/"([^"\n]{1,80})"/g, "``$1''")
    .replace(/\$\s*\$/g, " ")
    .replace(/\$\$/g, "$ $")
    // Dentro da matemática o espaço some: "(a) A" ficaria "(a)A". O rótulo de item "(a)" ganha o espaço explícito.
    .replace(/\$([^$]*)\$/g, (_, inner: string) => `$${inner.replace(/(^|[\s,;:])\(([a-z]|[ivx]{1,4})\) (?=\S)/g, "$1($2)\\ ")}$`);
}

// ---------------------------------------------------------------------------------------------
// O percurso
// ---------------------------------------------------------------------------------------------

type Mode = "theory" | "solved" | "supp" | "answers";

interface Context {
  readonly pages: ReadonlyMap<number, PageModel>;
  readonly reads: ReadonlyMap<number, SchaumPage>;
}

function titleCase(text: string): string {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters === "" || letters !== letters.toUpperCase()) return text;
  return text
    .toLowerCase()
    .replace(/(^|[\s(-])(\p{L})/gu, (_, lead: string, c: string) => lead + c.toUpperCase())
    .replace(/\b(And|Of|The|In|For|To|On|A|An|With|By)\b(?!$)/g, (w, _a, offset: number) => (offset === 0 ? w : w.toLowerCase()));
}

export function buildItems(source: readonly PageModel[]): DraftItem[] {
  const zones = zonesOf(source);
  const pages = source.filter((page) => {
    const zone = zones.filter((z) => z.from <= page.pageNumber).sort((a, b) => b.from - a.from)[0];
    return zone !== undefined && zone.skip !== true;
  });
  const geometry = new Map<number, { width: number; height: number }>(source.map((p) => [p.pageNumber, { width: p.width, height: p.height }]));
  const reads = new Map<number, SchaumPage>(pages.map((p) => [p.pageNumber, readSchaumPage(p)]));
  const barsOf = (page: number): SchaumPage["bars"] => reads.get(page)?.bars ?? [];

  const drafts: DraftItem[] = [];
  const usedKeys = new Set<string>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; usedKeys.has(key); n++) key = `${base}#${n}`;
    usedKeys.add(key);
    return key;
  };
  const base = (extra: Partial<DraftItem> & Pick<DraftItem, "key" | "kind" | "pageNumber" | "regions" | "text">): DraftItem => ({
    parentKey: null,
    originalLabel: null,
    number: null,
    title: null,
    printedPage: null,
    latex: null,
    needsMath: false,
    confidence: 0,
    confidenceParts: {},
    evidence: [],
    metadata: {},
    lines: [],
    ...extra,
  });

  const regionsOf = (rects: readonly { readonly page: number; readonly rect: Rect }[]): ProposedRegion[] => {
    const byPage = new Map<number, Rect[]>();
    for (const r of rects) byPage.set(r.page, [...(byPage.get(r.page) ?? []), r.rect]);
    return [...byPage.entries()]
      .sort((a, b) => a[0] - b[0])
      .flatMap(([pageNumber, parts], index) => {
        const size = geometry.get(pageNumber);
        if (!size) return [];
        const box = union(parts);
        return [{ pageNumber, box: toNormalizedBox({ x0: box.x0 - PAD_X, x1: box.x1 + PAD_X, y0: box.y0 - PAD_Y, y1: box.y1 + PAD_Y }, size), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
      });
  };

  /** Os metadados que levam as faixas à visão (`recognizeSegments`) e à aprovação (`guardDigital`). */
  const segmentMetadata = (composed: Composed): Record<string, string | number | readonly string[]> => {
    if (composed.segments.length === 0) return {};
    return {
      latexTemplate: composed.template,
      visionBoxes: composed.segments.map((segment) => {
        const size = geometry.get(segment.page)!;
        const box = toNormalizedBox({ x0: segment.rect.x0 - 2, x1: segment.rect.x1 + 2, y0: segment.rect.y0 - 2, y1: segment.rect.y1 + 2 }, size);
        return `${segment.page}|${box.x}|${box.y}|${box.width}|${box.height}`;
      }),
      visionFallbacks: composed.segments.map((segment) => segment.fallback),
      visionSizes: composed.segments.map((segment) => `${Math.round(segment.rect.x1 - segment.rect.x0)}|${Math.round(segment.rect.y1 - segment.rect.y0)}`),
      visionTexts: composed.segments.map((segment) => segment.expected),
      visionKinds: composed.segments.map(() => "text"),
      segmentPrompt: "schaum-formula",
      captureNeedsVision: 1,
    };
  };

  // ---- Estado ----
  let chapter = null as { key: string; number: number } | null;
  let section = null as { key: string; count: number } | null;
  let subsection = null as { key: string } | null;
  let group = null as { key: string; code: string } | null;
  let mode = "theory" as Mode;
  let current = null as Acc | null;
  let contentCount = 0;
  let sectionCount = 0;
  let figureOwner = null as Acc | null;

  const parentKey = (): string | null => subsection?.key ?? section?.key ?? chapter?.key ?? null;

  const closeCurrent = () => {
    const acc = current;
    current = null;
    if (!acc || acc.entries.length === 0) {
      if (acc) drafts.push(...acc.figures);
      return;
    }
    const solutionAt = acc.entries.findIndex((e) => e.solution);
    const asItem = acc.kind === "QUESTION" || acc.kind === "ANSWER";
    const composedStatement = composeEntries(solutionAt < 0 ? acc.entries : acc.entries.slice(0, solutionAt), barsOf, acc.kind !== "CONTENT", asItem);
    const composedSolution = solutionAt < 0 ? null : composeEntries(acc.entries.slice(solutionAt), barsOf, true, asItem);
    // O enunciado e a solução são um LaTeX só, com a linha "Solution" no meio: a aprovação corta nela.
    const join = (a: string, b: string | undefined, glue: string): string => (b === undefined ? a : `${a}${glue}${b}`);
    const label = acc.label;
    // O número do problema ("1.64.") fica em `number` e no rótulo: no texto ele atrapalha, porque a aprovação tira o
    // número do começo com um regex que, em "1.64.", leva só o "1." e deixa "64.".
    const prefix = "";
    const plain = prefix + join(composedStatement.plain, composedSolution?.plain, "\nSolution\n");
    const body = join(composedStatement.latex, composedSolution?.latex, "\nSolution\n");
    const template = join(composedStatement.template, composedSolution?.template, `\nSolution\n`);
    const segments = [...composedStatement.segments, ...(composedSolution?.segments ?? [])];
    const composed: Composed = { plain, latex: prefix + body, template: prefix + template, segments, reasons: [...composedStatement.reasons, ...(composedSolution?.reasons ?? [])] };
    const rects = acc.entries.map((e) => ({ page: e.page, rect: e.band as Rect }));
    const needsMath = composed.segments.length > 0;
    const metadata: Record<string, string | number | readonly string[]> = {
      digitalGuard: 1,
      visionPrompt: "schaum-item",
      ...segmentMetadata(composed),
    };
    const evidenceVision = needsMath ? `visão só nas faixas: ${composed.reasons.join("; ") || "símbolo ilegível"} (${composed.segments.length})` : "texto da camada e conta refeita pela geometria dos glifos";

    if (acc.kind === "QUESTION" || acc.kind === "ANSWER") {
      const isAnswer = acc.kind === "ANSWER";
      drafts.push(
        base({
          key: acc.key,
          parentKey: isAnswer ? null : acc.parentKey,
          kind: acc.kind,
          originalLabel: label,
          number: acc.number,
          pageNumber: acc.page,
          regions: regionsOf(rects),
          text: composed.plain,
          latex: composed.latex,
          needsMath,
          confidenceParts: { pattern: 0.92, layout: needsMath ? 0.7 : 0.92, continuity: 0.95 },
          evidence: [
            isAnswer ? "resposta do problema suplementar, no fim do capítulo" : solutionAt >= 0 ? "problema resolvido: enunciado em corpo grande e solução em corpo pequeno" : "problema suplementar",
            evidenceVision,
          ],
          metadata: {
            ...metadata,
            exercise: acc.code ?? "",
            ...(isAnswer ? { answersTo: "QUESTION", profileAnswer: 1 } : {}),
            ...(solutionAt >= 0 ? { solved: 1 } : {}),
            numberConvention: "en-US",
          },
        }),
      );
    } else if (acc.kind === "EXAMPLE") {
      drafts.push(
        base({
          key: acc.key,
          parentKey: acc.parentKey,
          kind: "EXAMPLE",
          originalLabel: label,
          number: acc.number,
          pageNumber: acc.page,
          regions: regionsOf(rects),
          text: composed.plain,
          latex: composed.latex,
          needsMath,
          confidenceParts: { pattern: 0.92, layout: needsMath ? 0.7 : 0.92, continuity: 0.92 },
          evidence: ['exemplo resolvido, do rótulo "EXAMPLE n.m" até o corpo grande da teoria', evidenceVision],
          metadata,
        }),
      );
    } else {
      drafts.push(
        base({
          key: acc.key,
          parentKey: acc.parentKey,
          kind: "CONTENT",
          pageNumber: acc.page,
          regions: regionsOf(rects),
          text: composed.plain,
          latex: composed.latex,
          needsMath,
          confidenceParts: { pattern: 0.9, layout: needsMath ? 0.6 : 0.92, continuity: 0.9 },
          evidence: [acc.kind === "LEAD" ? `item de teoria "${label ?? ""}": o parágrafo inteiro` : "parágrafo de teoria", evidenceVision],
          metadata: { ...metadata, ...(acc.kind === "LEAD" && label !== null ? { leadLabel: label } : {}) },
        }),
      );
    }
    drafts.push(...acc.figures);
  };

  const open = (
    kind: Acc["kind"],
    keyBase: string,
    parent: string | null,
    page: number,
    extra: { label?: string | null; number?: string | null; code?: string | null } = {},
  ): Acc => {
    closeCurrent();
    const acc: Acc = { kind, key: uniqueKey(keyBase), parentKey: parent, label: extra.label ?? null, number: extra.number ?? null, code: extra.code ?? null, page, entries: [], figures: [], right: 0 };
    current = acc;
    figureOwner = acc;
    return acc;
  };

  const heading = (kind: ScanKind, keyBase: string, parent: string | null, page: number, rect: Rect, extra: Partial<DraftItem>): string => {
    closeCurrent();
    const key = uniqueKey(keyBase);
    drafts.push(
      base({
        key,
        parentKey: parent,
        kind,
        pageNumber: page,
        regions: regionsOf([{ page, rect }]),
        text: extra.title ?? extra.originalLabel ?? "",
        confidenceParts: { pattern: 0.95, typography: 0.9, layout: 0.92 },
        ...extra,
      }),
    );
    figureOwner = null;
    return key;
  };

  const openChapter = (page: number, number: number, title: string, rect: Rect) => {
    chapter = { key: "", number };
    const key = heading("CHAPTER", `CHAPTER:${number}`, null, page, rect, {
      originalLabel: `Chapter ${number}`,
      number: String(number),
      title,
      text: `Chapter ${number} ${title}`,
      evidence: ['abertura de capítulo: "CHAPTER n" e o título em corpo grande'],
    });
    chapter = { key, number };
    section = null;
    subsection = null;
    group = null;
    mode = "theory";
  };

  const openSection = (page: number, number: string | null, title: string, rect: Rect, evidence: string) => {
    sectionCount++;
    const key = heading("SECTION", `SECTION:${chapter?.number ?? 0}:${number ?? sectionCount}`, chapter?.key ?? null, page, rect, {
      originalLabel: number,
      number,
      title,
      text: [number, title].filter((p) => p !== null).join(" "),
      evidence: [evidence],
    });
    section = { key, count: 0 };
    subsection = null;
    group = null;
    mode = "theory";
  };

  const openSubsection = (page: number, title: string, rect: Rect) => {
    sectionCount++;
    const key = heading("SUBSECTION", `SUBSECTION:${chapter?.number ?? 0}:${sectionCount}`, section?.key ?? chapter?.key ?? null, page, rect, {
      title,
      text: title,
      evidence: ["título em negrito, sem número"],
    });
    subsection = { key };
    group = null;
  };

  const openGroup = (page: number, family: "S" | "P", rect: Rect) => {
    const code = `${chapter?.number ?? 0}.${family}`;
    const title = family === "S" ? "Solved Problems" : "Supplementary Problems";
    closeCurrent();
    const key = heading("EXERCISE_GROUP", `GROUP:${code}`, chapter?.key ?? null, page, rect, {
      originalLabel: title,
      number: code,
      title,
      text: title,
      evidence: [`bloco "${title}" do capítulo ${chapter?.number ?? "?"}`],
      metadata: { exercise: code },
    });
    group = { key, code };
    section = null;
    subsection = null;
    mode = family === "S" ? "solved" : "supp";
  };

  // ---- Figuras ----
  const figuresOf = (page: PageModel, read: SchaumPage): { figures: readonly Figure[]; hidden: ReadonlySet<TextSpanLike> } => {
    const lines: FigureLine[] = page.lines.map((line, index) => ({
      id: `${page.pageNumber}:${index}`,
      pageNumber: page.pageNumber,
      slot: 0,
      text: line.text,
      mathRatio: line.spans.length === 0 ? 0 : line.spans.filter((s) => s.math).length / line.spans.length,
      x0: line.x0,
      y0: line.y0,
      x1: line.x1,
      y1: line.y1,
    }));
    const found = findFigures({
      graphics: page.graphics
        .filter((g) => g.kind === "drawing" || g.kind === "image")
        .map((g) => ({ pageNumber: page.pageNumber, slot: 0, kind: g.kind as "drawing" | "image", x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 })),
      lines,
      bodySize: 10,
      lineSpacing: 12,
    }).filter((figure) => figure.box.y0 > 56 && figure.box.y1 - figure.box.y0 >= 24 && figure.box.x1 - figure.box.x0 >= 24);
    const ids = new Set(found.flatMap((f) => [...f.absorbedLineIds, ...f.captionLineIds]));
    const hidden = new Set<TextSpanLike>();
    page.lines.forEach((line, index) => {
      if (ids.has(`${page.pageNumber}:${index}`)) for (const s of line.spans) hidden.add(s);
    });
    void read;
    return { figures: found, hidden };
  };

  type TextSpanLike = Band["spans"][number];

  const figureDraft = (figure: Figure, page: number, owner: Acc | null): DraftItem => {
    const size = geometry.get(page)!;
    const fraction = Math.min(1, Math.max(0.15, (figure.box.x1 - figure.box.x0) / size.width));
    return base({
      key: uniqueKey(`FIGURE:p${page}:${Math.round(figure.box.y0)}`),
      parentKey: owner?.key ?? section?.key ?? chapter?.key ?? null,
      kind: "FIGURE",
      originalLabel: figure.label,
      title: figure.caption,
      pageNumber: page,
      regions: [{ pageNumber: page, box: toNormalizedBox(figure.crop, size), role: "ILLUSTRATION" }],
      text: figure.caption ?? "",
      confidenceParts: { layout: 0.9, pattern: figure.caption === null ? 0.72 : 0.95 },
      evidence: [figure.kind === "raster" ? "imagem embutida na página" : "traços agrupados numa figura", ...(figure.caption === null ? [] : ["legenda logo abaixo"])],
      metadata: { figureKind: figure.kind, widthFraction: Math.round(fraction * 100) / 100, absorbedLines: figure.absorbedLineIds.length },
    });
  };

  // ---- As páginas ----
  const LEAD_FIRST = (band: Band): TextSpanLike | undefined => [...band.spans].sort((a, b) => a.x0 - b.x0)[0];

  for (const page of pages) {
    const read = reads.get(page.pageNumber)!;
    if (read.opening) {
      // O livro às vezes imprime o número errado ("CHAPTER 12" na abertura do 10): vale o que continua a sequência.
      const next = chapter === null ? null : chapter.number + 1;
      const number = next !== null && read.opening.number !== next && read.opening.alternatives.includes(next) ? next : read.opening.number;
      openChapter(page.pageNumber, number, read.opening.title, read.opening.rect);
    }
    if (chapter === null) continue;

    const { figures, hidden } = figuresOf(page, read);
    const spans = read.spans.filter((s) => !hidden.has(s));
    const bands = schaumBands(spans, read.bars).sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
    const longBands = bands.filter((b) => b.size >= BIG - 0.2 && b.x1 - b.x0 > 150);
    const left = longBands.length > 0 ? Math.min(...longBands.map((b) => b.x0)) : Math.min(...bands.map((b) => b.x0), 72);
    const right = longBands.length > 0 ? Math.max(...longBands.map((b) => b.x1)) : Math.max(...bands.map((b) => b.x1), 500);
    const pending = [...figures].sort((a, b) => a.box.y0 - b.box.y0);

    const flushFiguresBefore = (y: number) => {
      while (pending.length > 0 && pending[0]!.box.y0 <= y) {
        const figure = pending.shift()!;
        const owner = figureOwner;
        const draft = figureDraft(figure, page.pageNumber, owner);
        if (owner && owner === current) owner.figures.push(draft);
        else drafts.push(draft);
      }
    };

    let paragraphOpen = false;
    for (const band of bands) {
      flushFiguresBefore(band.y0);
      const plain = plainOf(band.spans).replace(/\s+/g, " ").trim();
      const first = LEAD_FIRST(band);
      if (!first || plain === "") continue;
      const firstText = first.text.trim();
      const rect: Rect = band;

      // -- Os títulos de bloco
      if (/^solved problems$/i.test(plain)) {
        openGroup(page.pageNumber, "S", rect);
        continue;
      }
      if (/^supplementary problems$/i.test(plain)) {
        openGroup(page.pageNumber, "P", rect);
        continue;
      }
      if (/^answers to supplementary problems$/i.test(plain)) {
        closeCurrent();
        mode = "answers";
        group = null;
        figureOwner = null;
        continue;
      }

      const labelMatch = isBold(first) ? PROBLEM_LABEL.exec(firstText) : null;
      const inProblems = mode !== "theory";

      if (inProblems) {
        if (labelMatch && first.x0 <= left + 14) {
          const number = labelMatch[1]!;
          const label = `${number}.`;
          if (mode === "answers") {
            open("ANSWER", `ANSWER:${number}`, null, page.pageNumber, { label, number });
          } else {
            const family = mode === "solved" ? "S" : "P";
            const code = group?.code ?? `${chapter.number}.${family}`;
            open("QUESTION", `QUESTION:${code}:${number}`, group?.key ?? chapter.key, page.pageNumber, { label, number, code });
          }
          current!.entries.push({ band, page: page.pageNumber, lead: [first], solution: false });
          current!.right = right;
          continue;
        }
        // Subtítulo do grupo de problemas ("SETS, ELEMENTS, SUBSETS"): negrito inteiro, sem número.
        const allBold = band.spans.every((s) => isBold(s) || /FranklinGothic/.test(s.fontName) || s.text.trim() === "");
        if (allBold && band.x0 <= left + 6 && plain.length <= 90 && !/\.$/.test(plain) && (band.size >= BIG || !/\p{Ll}/u.test(plain))) {
          closeCurrent();
          figureOwner = null;
          continue;
        }
        if (/^(CHAP\.|CHAPTER)\s*\d/i.test(plain)) continue;
        if (current) {
          // O enunciado do problema resolvido é o corpo grande; o corpo pequeno depois dele é a solução.
          const solved = current.kind === "QUESTION" && mode === "solved";
          const wasSolution = current.entries.some((e) => e.solution);
          // No Spiegel a primeira linha da solução pode vir em corpo grande: o enunciado acabou quando a linha anterior
          // fecha a frase e termina curta, e a seguinte é um novo parágrafo recuado.
          const last = current.entries.at(-1)?.band;
          const statementEnded =
            /^(?:[A-Z]{6}\+)?Times-/.test(first.fontName) && // só o Spiegel (Times-Roman); o Lipschutz (TimesTen) separa pelo tamanho
            !wasSolution &&
            last !== undefined &&
            last.size >= BIG &&
            last.x1 < right - 40 &&
            band.x0 >= (current.entries[0]?.band.x0 ?? left) + 18 &&
            /[.?!]$/.test(plainOf(last.spans).trim()) &&
            !/^\(?[a-z]\)/.test(plain);
          const solution = solved && (wasSolution || band.size < BIG || statementEnded);
          current.entries.push({ band, page: page.pageNumber, lead: [], solution });
        }
        continue;
      }

      // -- Teoria
      const numberedSection = isBold(first) && SECTION_NUMBER.test(firstText) && band.spans.filter((s) => s !== first).every((s) => isBold(s));
      if (numberedSection && band.spans.length > 1) {
        const title = titleCase(plainOf(band.spans.filter((s) => s !== first)).trim());
        openSection(page.pageNumber, firstText, title, rect, 'número "N.M" e título em negrito');
        paragraphOpen = false;
        continue;
      }
      const demi = band.spans.every((s) => /FranklinGothic-Demi/.test(s.fontName)) && band.size >= 11.5;
      if (demi) {
        openSection(page.pageNumber, null, plain, rect, "título de seção em Franklin Gothic de 12 pt");
        paragraphOpen = false;
        continue;
      }
      const example = /^EXAMPLE\s+(\d{1,2}\.\d{1,3})\b/.exec(plain);
      if (example && /Helvetica|Franklin|Bold|Demi/i.test(first.fontName + (isBold(first) ? "Bold" : ""))) {
        const number = example[1]!;
        const labelSpans = band.spans.filter((s) => /^EXAMPLE$/i.test(s.text.trim()) || s.text.trim() === number || /^EXAMPLE\s+\d/.test(s.text.trim()));
        open("EXAMPLE", `EXAMPLE:${number}`, parentKey(), page.pageNumber, { label: `Example ${number}`, number });
        if (labelSpans.length < band.spans.length) current!.entries.push({ band, page: page.pageNumber, lead: labelSpans, solution: false });
        else current!.right = right;
        paragraphOpen = true;
        continue;
      }
      const smallBody = band.size < BIG && band.x1 - band.x0 > 20;
      if (current?.kind === "EXAMPLE") {
        if (smallBody || (band.size >= BIG && band.x0 >= left + 28 && band.x1 <= right - 30 && false)) {
          current.entries.push({ band, page: page.pageNumber, lead: [], solution: false });
          continue;
        }
        closeCurrent();
        figureOwner = null;
        paragraphOpen = false;
      }
      if (smallBody) continue; // legenda, nota e rótulo de tabela soltos: fora do corpo

      // Subtítulo em negrito sem número ("Indexed Classes of Sets").
      if (band.spans.every((s) => isBold(s) || s.text.trim() === "") && plain.length <= 80 && band.size >= BIG && band.x0 <= left + 6 && !/[.,;]$/.test(plain)) {
        openSubsection(page.pageNumber, plain, rect);
        paragraphOpen = false;
        continue;
      }

      // Parágrafo de teoria: o recuo depois de linha curta abre um novo.
      const display = band.x0 >= left + 28 && band.x1 <= right - 30;
      const previous = current?.entries.at(-1)?.band ?? null;
      const prevShort = previous !== null && previous.x1 < right - 22;
      const prevDisplay = previous !== null && previous.x0 >= left + 28 && previous.x1 <= right - 30;
      const indented = band.x0 >= left + 8;
      const fresh = current === null || !paragraphOpen || (!display && (prevDisplay ? indented : prevShort && (indented || band.x0 <= left + 3)));
      if (fresh) {
        const lead = isBold(first) || first.italic ? LEAD_LABEL.exec(plain) : null;
        if (lead) {
          const label = lead[0].replace(/[:.]\s*$/, "").trim();
          const labelSpans = band.spans.filter((s) => (isBold(s) || s.italic) && lead[0].includes(s.text.trim()) && s.text.trim() !== "");
          const key = heading("SUBSECTION", `SUBSECTION:${chapter.number}:${++sectionCount}`, section?.key ?? chapter.key, page.pageNumber, rect, {
            originalLabel: label,
            number: null,
            title: null,
            text: label,
            evidence: [`item de teoria "${label}": o parágrafo inteiro, a primeira frase vira o título`],
          });
          subsection = { key };
          open("LEAD", `CONTENT:${page.pageNumber}:${++contentCount}`, key, page.pageNumber, { label });
          current!.entries.push({ band, page: page.pageNumber, lead: labelSpans.length < band.spans.length ? labelSpans : [], solution: false });
        } else {
          open("CONTENT", `CONTENT:${page.pageNumber}:${++contentCount}`, parentKey(), page.pageNumber);
          current!.entries.push({ band, page: page.pageNumber, lead: [], solution: false });
        }
        figureOwner = current;
        paragraphOpen = true;
        continue;
      }
      current!.entries.push({ band, page: page.pageNumber, lead: [], solution: false });
    }
    flushFiguresBefore(10_000);
    void left;
  }
  closeCurrent();
  return drafts;
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "ANSWER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION"],
  QUESTION: ["FIGURE"],
  ANSWER: ["FIGURE"],
};

export const bookSchaumV1: CaptureProfile = {
  id: "book-schaum-v1",
  version: 1,
  label: "Schaum's Outline — Probabilidade e Estatística",
  documentKind: "BOOK",
  description:
    "Os Schaum's Outline de probabilidade e estatística (Lipschutz; Spiegel, Schiller e Srinivasan), em inglês, lidos do PDF digital: capítulo, seção, teoria, exemplos, problemas resolvidos (enunciado e solução), problemas suplementares com a resposta do fim do capítulo, e figuras. Símbolos da fonte de matemática traduzidos (`schaum-symbols.ts`); a conta refeita pela geometria dos glifos, e a visão só lê a faixa que a geometria não explica.",
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ANSWER", "FIGURE"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: o que as páginas têm de Schaum — "Solved Problems" e "Supplementary Problems" em cada capítulo, os problemas
    "n.m." em negrito na margem e o "EXAMPLE n.m" da teoria.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let blocos = 0;
    let problemas = 0;
    let exemplos = 0;
    for (const page of sample) {
      const text = textOf(page);
      if (/^\s*(?:SOLVED|Solved) (?:PROBLEMS|Problems)\s*$|^\s*(?:SUPPLEMENTARY|Supplementary) (?:PROBLEMS|Problems)\s*$/m.test(text)) blocos++;
      problemas += page.lines.filter((line) => line.spans[0] !== undefined && isBold(line.spans[0]) && PROBLEM_LABEL.test(line.spans[0].text.trim())).length;
      exemplos += (text.match(/^EXAMPLE \d{1,2}\.\d{1,3}\b/gm) ?? []).length;
    }
    return {
      score: Math.min(1, (blocos * 3 + Math.min(problemas, paginas * 4) / 2 + Math.min(exemplos, paginas)) / (paginas * 3)),
      evidence: `${blocos} cabeçalhos de blocos de problemas, ${problemas} problemas "n.m." em negrito e ${exemplos} exemplos "EXAMPLE n.m" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  singleColumn: true,

  decodeSpanText: decodeSchaumText,

  zones: zonesOf,

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      "O documento é um Schaum's Outline de probabilidade e estatística em PDF digital, em inglês: capítulo (CHAPTER), seção (SECTION), item de teoria (SUBSECTION), exemplo (EXAMPLE), bloco de problemas (EXERCISE_GROUP), problema (QUESTION) e resposta (ANSWER).",
    ),
};

export { plainOf };
