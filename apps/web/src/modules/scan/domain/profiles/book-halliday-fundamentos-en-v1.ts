import { escapeLatexText } from "@modules/latex/domain/latex-escape";
import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import { zoneOfPage, type CaptureProfile, type DocumentZone, type DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import type { Rect } from "./algebra-layout";
import { figureDraft, placeFigures, type FigureSpot } from "./digital-figures";
import { dehyphenate, flowText } from "./estat-kit-morgado-ross";
import { titleCase } from "./book-alglin-friedberg-v1";
import {
  colOf,
  leadFont,
  mathSignals,
  modeHeading,
  openingOf,
  readFisPage,
  rectOfLines,
  type Caption,
  type FisPage,
  type Mode,
} from "./halliday-en-layout";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-halliday-fundamentos-en-v1` — *Fundamentals of Physics*, de Halliday, Resnick e Walker (11ª ed. estendida, Wiley 2018, em inglês),
 * 44 capítulos, 1.452 páginas, PDF digital (Calibre 1791). A geometria do livro está em `halliday-en-layout.ts`.
 *
 * O que o perfil devolve, por capítulo:
 *
 *     CHAPTER N                    "C H A P T E R" + número e título de 40 pt; rótulo = o número ("2"), como o do livro de resoluções
 *     SECTION  N-M                 o módulo ("2-1 POSITION, DISPLACEMENT, AND AVERAGE VELOCITY")
 *     SUBSECTION                   o título em BdCn 16 pt ("What Is Physics?")
 *     CONTENT                      um parágrafo de teoria, com as fórmulas em destaque que o seguem até o parágrafo de recuo seguinte
 *     EXAMPLE  N.MM                o "Sample Problem N.MM" inteiro (as duas colunas da caixa, até "Additional examples…")
 *     FIGURE                       o desenho, com a legenda
 *     EXERCISE_GROUP "Checkpoints N" / "Questions N" / "Problems N"
 *       QUESTION   N.CP:k          o "Checkpoint k" (com resposta no fim do livro)
 *       QUESTION   N.Q:k           a questão conceitual k (ímpares com resposta)
 *       EXERCISE   N.P:k           o problema k (dificuldade em `metadata.difficulty`, módulo em `metadata.module`; ímpares com resposta)
 *
 * **A chave** de casamento com a resposta e com a resolução é o capítulo + o número: o grupo é `N.CP`, `N.Q` ou `N.P`, e o número
 * é o impresso (os problemas são numerados por capítulo, sem lacuna). Fora do que o livro imprime como corpo ficam o "Learning
 * Objectives", o "Key Ideas" e o "Review & Summary" de cada módulo: repetem a teoria, e não são capturados.
 */

const PAD_X = 3;
const PAD_Y = 2;
const BODY_MIN = 9.8;
const ICONS = /^(?:\s*(?:SSM|ILW|WWW|GO)\b)+\s*/;

interface Entry {
  readonly pageNumber: number;
  readonly line: TextLine;
  readonly col: 0 | 1;
}

const textOfEntries = (entries: readonly Entry[]): string => dehyphenate(entries.map((e) => e.line.text.normalize("NFC").trim()).join("\n"));

function regionsOf(entries: readonly Entry[], pages: ReadonlyMap<number, PageModel>, byColumn: boolean): ProposedRegion[] {
  const groups = new Map<string, { pageNumber: number; col: number; rect: Rect }>();
  for (const entry of entries) {
    const col = byColumn ? entry.col : 0;
    const key = `${entry.pageNumber}|${col}`;
    const current = groups.get(key);
    const l = entry.line;
    groups.set(key, {
      pageNumber: entry.pageNumber,
      col,
      rect: current ? { x0: Math.min(current.rect.x0, l.x0), y0: Math.min(current.rect.y0, l.y0), x1: Math.max(current.rect.x1, l.x1), y1: Math.max(current.rect.y1, l.y1) } : { x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1 },
    });
  }
  return [...groups.values()]
    .sort((a, b) => a.pageNumber - b.pageNumber || a.col - b.col)
    .flatMap((group, index) => {
      const page = pages.get(group.pageNumber);
      if (!page) return [];
      const rect = { x0: group.rect.x0 - PAD_X, x1: group.rect.x1 + PAD_X, y0: group.rect.y0 - PAD_Y, y1: group.rect.y1 + PAD_Y };
      return [{ pageNumber: group.pageNumber, box: toNormalizedBox(rect, page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }];
    });
}

// ---------------------------------------------------------------------------------------------
// Zonas
// ---------------------------------------------------------------------------------------------

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => openingOf(page.lines) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  if (opener.pageNumber > sorted[0]!.pageNumber) zones.push({ label: "Capa, prefácio e sumário", from: sorted[0]!.pageNumber, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const appendix = sorted.find((page) => page.pageNumber > opener.pageNumber && page.lines.some((line) => /^A\s?P\s?P\s?E\s?N\s?D\s?I\s?X\s?[A-Z]$/.test(line.text.replace(/\s+/g, " ").trim().replace(/ /g, "")) && line.size >= 9 && line.y0 < 120));
  if (appendix) zones.push({ label: "Apêndices, respostas e índice", from: appendix.pageNumber, skip: true, answersTo: "QUESTION" });
  return zones;
}

// ---------------------------------------------------------------------------------------------
// A ordem de leitura de uma página
// ---------------------------------------------------------------------------------------------

interface Segment {
  readonly mode: Mode;
  readonly lines: readonly TextLine[];
}

/** O Learning Objectives + Key Ideas do módulo: da linha do título até a régua que o fecha. */
function objectivesBand(read: FisPage): { y0: number; y1: number } | null {
  const heading = read.page.lines.find((line) => /^Learning Objectives$/.test(line.text.trim()) && /HelveticaNeueLTStd-Md$/.test(leadFont(line)));
  if (!heading) return null;
  const ideas = read.page.lines.find((line) => /^Key Ideas$/.test(line.text.trim()) && line.y0 > heading.y0);
  const close = read.rules.filter((rule) => rule.y0 > (ideas?.y0 ?? heading.y0) + 10 && rule.x0 <= heading.x0 + 3).sort((a, b) => a.y0 - b.y0)[0];
  if (close) return { y0: heading.y0 - 2, y1: close.y0 + 1 };
  // Sem régua: o corpo de TimesTen de 10 pt (ou o título da subseção) é o primeiro que passa do bloco.
  const after = [...read.page.lines]
    .filter((line) => line.y0 > (ideas?.y0 ?? heading.y0) + 20 && ((/^TimesTenLTStd-/.test(leadFont(line)) && line.size >= BODY_MIN && line.x1 - line.x0 > 250) || /BdCn/.test(leadFont(line))))
    .sort((a, b) => a.y0 - b.y0)[0];
  return { y0: heading.y0 - 2, y1: (after?.y0 ?? read.page.height) - 1 };
}

function segmentsOf(read: FisPage, carried: Mode): Segment[] {
  const breaks = read.page.lines
    .flatMap((line) => {
      const mode = modeHeading(line);
      return mode === null ? [] : [{ y: line.y0, mode, line }];
    })
    .sort((a, b) => a.y - b.y);
  const headings = new Set(breaks.map((b) => b.line));
  const band = objectivesBand(read);
  const lines = read.lines.filter((line) => !headings.has(line) && !(band !== null && line.y0 >= band.y0 && line.y1 <= band.y1 + 1));
  const segments: Segment[] = [];
  let mode: Mode = read.opening ? "theory" : carried;
  let from = -Infinity;
  for (const stop of [...breaks, { y: Infinity, mode: "skip" as Mode }]) {
    const here = lines.filter((line) => line.y0 >= from && line.y0 < stop.y - 1);
    segments.push({ mode, lines: here });
    mode = stop.mode;
    from = stop.y - 1;
  }
  return segments;
}

// ---------------------------------------------------------------------------------------------
// O construtor
// ---------------------------------------------------------------------------------------------

interface Open {
  readonly key: string;
  readonly number: string;
  readonly label: string;
  readonly group: "CP" | "Q" | "P";
  readonly entries: Entry[];
  readonly figures: DraftItem[];
  readonly meta: Record<string, string | number>;
  /** "••9 through 16": o enunciado único de uma faixa de problemas, cada um com os dados na tabela. */
  readonly rangeEnd?: number;
}

const NUMBER_SPAN = /^(•{0,3})(\d{1,3})$/;
const RANGE_SPAN = /^(•{0,3})(\d{1,3}) through (\d{1,3})\b/;
/** O que sobra depois da faixa: os números dos problemas com solução ("11, 13", "22 SSM 23, 29") antes do título em itálico. */
const RANGE_LEAD = /^\s*•{0,3}\s?\d{1,3} through \d{1,3}\s*(?:(?:\d{1,3}(?:,\s*\d{1,3})*)\s*(?:(?:SSM|ILW|WWW|GO)\s*)?)*(?=[A-Z])/;

export function buildHalliday(source: readonly PageModel[]): DraftItem[] {
  const zones = zonesOf(source);
  const pages = source.filter((page) => !zoneOfPage(zones, page.pageNumber)?.skip).sort((a, b) => a.pageNumber - b.pageNumber);
  const byNumber = new Map<number, PageModel>(source.map((page) => [page.pageNumber, page]));
  const drafts: DraftItem[] = [];
  const figureDrafts: { draft: DraftItem; rect: Rect; page: { width: number; height: number } }[] = [];
  const used = new Set<string>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
    used.add(key);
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

  let chapter: { key: string; number: string } | null = null;
  let section: { key: string; number: string } | null = null;
  let subsection: { key: string } | null = null;
  let mode: Mode = "skip";
  let subCount = 0;
  let contentCount = 0;
  const parentKey = (): string | null => subsection?.key ?? section?.key ?? chapter?.key ?? null;

  // Teoria em curso.
  let paragraph: Entry[] = [];
  let example: { key: string; number: string; title: string; entries: Entry[]; page: number } | null = null;
  let checkpoint: { number: string; entries: Entry[] } | null = null;
  let boxState = false;

  // As listas do capítulo.
  const lists: Record<"CP" | "Q" | "P", Open[]> = { CP: [], Q: [], P: [] };
  let openItem: Open | null = null;
  let module: string | null = null;
  let lastNumber: Record<"Q" | "P", number> = { Q: 0, P: 0 };
  let tableHolder: Open | null = null;

  // ---- Itens de texto (parágrafo, exemplo, questão) ----

  function textItem(kind: "CONTENT" | "EXAMPLE" | "QUESTION" | "EXERCISE", entries: readonly Entry[], visionPrompt: string, extra: Partial<DraftItem>, byColumn: boolean, lead: string | null = null): DraftItem {
    const lines = entries.map((e) => e.line);
    const reasons = mathSignals(lines);
    const needsMath = reasons.length > 0;
    const plain = textOfEntries(entries);
    const prose = lead === null ? flowText(plain) : `${lead} ${flowText(plain)}`.trim();
    return base({
      kind,
      pageNumber: entries[0]?.pageNumber ?? 0,
      regions: regionsOf(entries, byNumber, byColumn),
      text: lead === null ? plain : `${lead} ${plain}`.trim(),
      latex: needsMath ? null : escapeLatexText(prose).replace(/[●•]/g, "\\textbullet{}"),
      needsMath,
      confidenceParts: { pattern: 0.92, layout: needsMath ? 0.62 : 0.92, continuity: 0.9 },
      ...extra,
      key: extra.key ?? "",
      evidence: [...(extra.evidence ?? []), needsMath ? `visão: a camada achata a física do trecho (${reasons.join(", ")})` : "prosa pura: texto da camada"],
      metadata: { ...(extra.metadata ?? {}), digitalGuard: 1, ...(needsMath ? { visionPrompt, visionDpi: 220, visionReasons: reasons } : {}) },
    });
  }

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    const entries = paragraph;
    paragraph = [];
    if (flowText(textOfEntries(entries)).replace(/\s+/g, "").length < 12 && entries.length < 2) return;
    drafts.push(
      textItem("CONTENT", entries, "halliday-en-teoria", {
        key: uniqueKey(`CONTENT:${entries[0]!.pageNumber}:${++contentCount}`),
        parentKey: parentKey(),
        evidence: ["parágrafo de teoria (recuo de parágrafo novo até o próximo recuo)"],
      }, false),
    );
  }

  function flushExample(): void {
    if (example === null) return;
    const open = example;
    example = null;
    if (open.entries.length === 0) return;
    drafts.push(
      textItem(
        "EXAMPLE",
        open.entries,
        "halliday-en-exemplo",
        {
          key: uniqueKey(`EXAMPLE:${open.number}`),
          parentKey: parentKey(),
          originalLabel: `Sample Problem ${open.number}`,
          number: open.number,
          title: open.title,
          evidence: [`"Sample Problem ${open.number}" até "Additional examples, video, and practice available at WileyPLUS"`],
          metadata: { theoryKind: "example" },
        },
        true,
      ),
    );
  }

  function flushCheckpoint(): void {
    if (checkpoint === null) return;
    const open = checkpoint;
    checkpoint = null;
    if (open.entries.length === 0 || chapter === null) return;
    lists.CP.push({ key: uniqueKey(`QUESTION:${chapter.number}.CP:${open.number}`), number: open.number, label: `${open.number}.`, group: "CP", entries: open.entries, figures: [], meta: {} });
  }

  function flushOpenItem(): void {
    if (openItem === null) return;
    lists[openItem.group].push(openItem);
    openItem = null;
  }

  function figureOwner(spot: FigureSpot, caption: Caption | null): Open | null {
    if (caption?.owner) {
      const wanted = caption.kind === "Question" ? lists.Q : lists.P;
      const hit = [...wanted, ...(openItem !== null && openItem.group === (caption.kind === "Question" ? "Q" : "P") ? [openItem] : [])].filter((o) => o.number === caption.owner).at(-1);
      if (hit) return hit;
    }
    return openItem ?? lists[mode === "questions" ? "Q" : "P"].at(-1) ?? null;
  }

  function closeChapter(): void {
    flushParagraph();
    flushExample();
    flushCheckpoint();
    flushOpenItem();
    if (chapter === null) return;
    const groups: { group: "CP" | "Q" | "P"; label: string }[] = [
      { group: "CP", label: "Checkpoints" },
      { group: "Q", label: "Questions" },
      { group: "P", label: "Problems" },
    ];
    for (const { group, label } of groups) {
      const items = lists[group];
      if (items.length === 0) continue;
      const code = `${chapter.number}.${group}`;
      const groupKey = uniqueKey(`GROUP:${code}`);
      const first = items[0]!;
      const numbers = items.map((item) => Number.parseInt(item.number, 10));
      const gaps = numbers.some((n, i) => i > 0 && n !== (items[i - 1]!.rangeEnd ?? numbers[i - 1]!) + 1);
      drafts.push(
        base({
          key: groupKey,
          parentKey: chapter.key,
          kind: "EXERCISE_GROUP",
          originalLabel: `${label} ${chapter.number}`,
          number: code,
          title: `${label} ${chapter.number}`,
          pageNumber: first.entries[0]?.pageNumber ?? 0,
          regions: [],
          text: `${label} ${chapter.number}`,
          confidenceParts: { pattern: 0.95, continuity: gaps ? 0.6 : 0.95 },
          evidence: [gaps ? `itens ${numbers[0]}…${numbers.at(-1)} com lacuna: confira` : `${items.length} itens, de ${numbers[0]} a ${items.at(-1)!.rangeEnd ?? numbers.at(-1)}`],
          metadata: { exercise: code },
        }),
      );
      for (const item of items) {
        const rest = item.entries.map((entry, index) => (index === 0 ? { ...entry, line: { ...entry.line, text: entry.line.text.replace(RANGE_LEAD, "").replace(/^\s*•{0,3}\s?\d{1,3}\s*/, "").replace(ICONS, "") } } : entry));
        const kind: ScanKind = group === "P" ? "EXERCISE" : "QUESTION";
        const draft = textItem(
          kind,
          rest,
          "halliday-en-item",
          {
            key: item.key,
            parentKey: groupKey,
            originalLabel: item.label,
            number: item.number,
            evidence: [`${label.toLowerCase().replace(/s$/, "")} ${item.number} do capítulo ${chapter.number}`],
            metadata: { exercise: code, ...item.meta },
          },
          true,
          item.label,
        );
        drafts.push(draft, ...item.figures);
        // Os problemas de uma faixa dividem o enunciado do primeiro: cada um tem a sua linha da tabela, e a resposta do livro liga a ele.
        for (let k = Number.parseInt(item.number, 10) + 1; item.rangeEnd !== undefined && k <= item.rangeEnd; k++) {
          const text = `${k}. (Problem ${k} of Problems ${item.number} through ${item.rangeEnd}: see the setup and the table of Problem ${item.number}.)`;
          drafts.push(
            base({
              key: uniqueKey(`EXERCISE:${chapter.number}.P:${k}`),
              parentKey: groupKey,
              kind: "EXERCISE",
              originalLabel: `${k}.`,
              number: String(k),
              pageNumber: draft.pageNumber,
              regions: draft.regions,
              text,
              latex: escapeLatexText(text),
              confidenceParts: { pattern: 0.8, layout: 0.7, continuity: 0.9 },
              evidence: [`problema ${k} da faixa ${item.number} a ${item.rangeEnd} do capítulo ${chapter.number}`],
              metadata: { exercise: code, rangeOf: item.number, digitalGuard: 0, ...item.meta },
            }),
          );
        }
      }
    }
    lists.CP = [];
    lists.Q = [];
    lists.P = [];
    lastNumber = { Q: 0, P: 0 };
    module = null;
  }

  // ---- Os títulos ----

  function openChapter(page: PageModel, read: FisPage): void {
    closeChapter();
    const opening = read.opening!;
    const key = uniqueKey(`CHAPTER:${opening.number}`);
    chapter = { key, number: opening.number };
    section = null;
    subsection = null;
    subCount = 0;
    drafts.push(
      base({
        key,
        kind: "CHAPTER",
        originalLabel: opening.number,
        number: opening.number,
        title: opening.title,
        pageNumber: page.pageNumber,
        regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox({ x0: opening.rect.x0 - 3, y0: opening.rect.y0 - 2, x1: opening.rect.x1 + 3, y1: opening.rect.y1 + 2 }, page), role: "PRIMARY" }],
        text: `Chapter ${opening.number} ${opening.title}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, continuity: 0.95 },
        evidence: ["abertura de capítulo (C H A P T E R + título de 40 pt)"],
      }),
    );
  }

  function openSection(page: PageModel, lines: readonly TextLine[]): void {
    flushParagraph();
    flushExample();
    flushCheckpoint();
    const text = lines.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " ");
    const m = /^(\d{1,2}-\d{1,2})\s+(.+)$/.exec(text);
    if (!m || chapter === null) return;
    const key = uniqueKey(`SECTION:${m[1]}`);
    section = { key, number: m[1]! };
    subsection = null;
    subCount = 0;
    const rect = rectOfLines(lines);
    drafts.push(
      base({
        key,
        parentKey: chapter.key,
        kind: "SECTION",
        originalLabel: m[1]!,
        number: m[1]!,
        title: titleCase(m[2]!),
        pageNumber: page.pageNumber,
        regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox({ x0: rect.x0 - 3, y0: rect.y0 - 2, x1: rect.x1 + 3, y1: rect.y1 + 2 }, page), role: "PRIMARY" }],
        text: `${m[1]} ${titleCase(m[2]!)}`,
        confidenceParts: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: ["título de módulo (BdCn de 18 pt)"],
      }),
    );
  }

  function openSubsection(page: PageModel, line: TextLine): void {
    flushParagraph();
    flushExample();
    flushCheckpoint();
    if (chapter === null) return;
    const key = uniqueKey(`SUBSECTION:${section?.number ?? chapter.number}:${++subCount}`);
    subsection = { key };
    drafts.push(
      base({
        key,
        parentKey: section?.key ?? chapter.key,
        kind: "SUBSECTION",
        title: line.text.trim(),
        pageNumber: page.pageNumber,
        regions: [{ pageNumber: page.pageNumber, box: toNormalizedBox({ x0: line.x0 - 3, y0: line.y0 - 2, x1: line.x1 + 3, y1: line.y1 + 2 }, page), role: "PRIMARY" }],
        text: line.text.trim(),
        confidenceParts: { pattern: 0.9, typography: 0.95, layout: 0.9 },
        evidence: ["título de subseção (BdCn de 16 pt)"],
      }),
    );
  }

  // ---- A teoria: uma linha ----

  let colLeft = 72;
  function theoryLine(page: PageModel, line: TextLine, inBox: boolean): void {
    const font = leadFont(line);
    const text = line.text.trim();
    if (text === "") return;
    if (/BdCn/.test(font) && line.size >= 17 && line.size <= 19 && /^\d{1,2}-\d{1,2}\s/.test(text)) {
      openSection(page, [line]);
      return;
    }
    if (/BdCn/.test(font) && line.size >= 17 && line.size <= 19 && section !== null && !/^\d/.test(text) && drafts.at(-1)?.kind === "SECTION" && drafts.at(-1)!.pageNumber === page.pageNumber && text === text.toUpperCase()) {
      // O título do módulo que quebrou em duas linhas.
      const last = drafts.pop()!;
      const merged = `${last.number} ${last.title} ${text}`;
      used.delete(last.key);
      openSection(page, [{ ...line, text: merged.replace(/^\S+ /, `${last.number} `), y0: line.y0 - 20 } as TextLine]);
      return;
    }
    if (/BdCn/.test(font) && line.size >= 15.5 && line.size <= 16.5) {
      openSubsection(page, line);
      return;
    }
    const sample = /^Sample Problem (\d{1,2}\.\d{1,2})\s+(.*)$/.exec(text);
    if (sample && /HelveticaNeueLTStd-Md(Ex)?$/.test(font)) {
      flushParagraph();
      flushCheckpoint();
      flushExample();
      example = { key: sample[1]!, number: sample[1]!, title: sample[2]!.trim(), entries: [], page: page.pageNumber };
      return;
    }
    if (/^Additional examples, video, and practice available at WileyPLUS/.test(text)) {
      flushExample();
      return;
    }
    const check = /^Checkpoint (\d{1,3})$/.exec(text);
    if (check && /BdCn/.test(font)) {
      flushParagraph();
      flushExample();
      flushCheckpoint();
      checkpoint = { number: check[1]!, entries: [] };
      return;
    }
    const entry: Entry = { pageNumber: page.pageNumber, line, col: colOf(line) };
    if (example !== null) {
      example.entries.push(entry);
      return;
    }
    if (inBox) return;
    if (checkpoint !== null) {
      if (line.size <= 9.4) {
        checkpoint.entries.push(entry);
        return;
      }
      flushCheckpoint();
    }
    // O corpo de teoria: TimesTen de 10 pt (ou a fórmula em STIX/Itálico, que é do parágrafo). Outra fonte e outro corpo não são teoria.
    if (line.size < BODY_MIN - 0.4 || /Helvetica/.test(font)) return;
    const indented = line.x0 >= colLeft + 10 && line.x0 <= colLeft + 30 && line.x1 - line.x0 > 150;
    if (paragraph.length === 0 || (indented && /^TimesTenLTStd-/.test(font))) flushParagraph();
    paragraph.push(entry);
  }

  // ---- As listas: uma linha ----

  function listLine(page: PageModel, line: TextLine, which: "Q" | "P"): void {
    const spans = line.spans.filter((span) => span.text.trim() !== "");
    // Os pontos de dificuldade às vezes são um trecho à parte (Helvetica Roman), e o número em negrito vem depois deles.
    const dots = spans[0] !== undefined && /^•{1,3}$/.test(spans[0].text.trim()) ? spans[0].text.trim() : "";
    const first = dots === "" ? spans[0] : spans[1];
    const text = line.text.trim();
    const bold = first !== undefined && /^HelveticaNeueLTStd-Bd$/.test(stripped(first.fontName));
    const range = bold ? RANGE_SPAN.exec(text.replace(/^•{1,3}\s*/, dots)) : null;
    const m = bold ? (range ?? NUMBER_SPAN.exec(`${dots}${first.text.trim()}`)) : null;
    const tableOf = /^Table \d{1,2}-\d{1,2} Problems? (\d{1,3})\b/.exec(text);
    if (tableOf && /^HelveticaNeueLTStd-Md$/.test(leadFont(line))) {
      const current = openItem as Open | null;
      const owner = [...lists.P, ...(current !== null && current.group === "P" ? [current] : [])].filter((o) => o.number === tableOf[1]).at(-1);
      tableHolder = owner ?? null;
    }
    const module_ = /^Module (\d{1,2}-\d{1,2})\b/.exec(text);
    if (module_ && /HelveticaNeueLTStd-Bd$/.test(leadFont(line))) {
      flushOpenItem();
      module = module_[1]!;
      return;
    }
    if (/^Additional Problems$/.test(text) && /HelveticaNeueLTStd-Bd$/.test(leadFont(line))) {
      flushOpenItem();
      module = "additional";
      return;
    }
    if (m) {
      const n = Number.parseInt(m[2]!, 10);
      const last = lastNumber[which];
      if (n > last && n <= last + 4) {
        flushOpenItem();
        lastNumber = { ...lastNumber, [which]: range ? Number.parseInt(range[3]!, 10) : n };
        openItem = {
          key: uniqueKey(`${which === "P" ? "EXERCISE" : "QUESTION"}:${chapter!.number}.${which}:${n}`),
          number: String(n),
          label: `${n}.`,
          group: which,
          entries: [{ pageNumber: page.pageNumber, line, col: colOf(line) }],
          figures: [],
          meta: { ...(which === "P" ? { difficulty: m[1]!.length } : {}), ...(module !== null && which === "P" ? { module } : {}) },
          ...(range ? { rangeEnd: Number.parseInt(range[3]!, 10) } : {}),
        };
        tableHolder = null;
        return;
      }
    }
    if (/HelveticaNeueLTStd-MdEx/.test(leadFont(line))) return;
    // As linhas da tabela de uma faixa ("Table 34-3 Problems 9 through 16") são do enunciado da faixa, onde quer que estejam.
    if (tableHolder !== null) {
      tableHolder.entries.push({ pageNumber: page.pageNumber, line, col: colOf(line) });
      return;
    }
    const current = openItem as Open | null;
    if (current !== null) current.entries.push({ pageNumber: page.pageNumber, line, col: colOf(line) });
  }
  const stripped = (font: string): string => font.replace(/^[A-Z]{6}\+/, "");

  // ---- A página ----

  for (const page of pages) {
    const read = readFisPage(page);
    if (read.opening) {
      openChapter(page, read);
      mode = "theory";
      boxState = false;
    }
    if (chapter === null) continue;

    const spots = [...read.figures];
    const captions = [...read.captions];
    const segments = segmentsOf(read, mode);
    const bodyLines = read.lines.filter((line) => /^TimesTenLTStd-Roman$/.test(leadFont(line)) && line.size >= BODY_MIN && line.x1 - line.x0 > 250 && !(line.x0 > 330 && line.x1 - line.x0 < 280));
    if (bodyLines.length > 0) {
      const counts = new Map<number, number>();
      for (const line of bodyLines) counts.set(Math.round(line.x0), (counts.get(Math.round(line.x0)) ?? 0) + 1);
      colLeft = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
    }

    for (const segment of segments) {
      mode = segment.mode === "skip" ? mode : segment.mode;
      if (segment.mode === "theory") {
        const lines = [...segment.lines];
        // A caixa do "Sample Problem": do título à linha "Additional examples…" (ou ao fim da página); duas colunas.
        const head = lines.find((line) => /^Sample Problem \d{1,2}\.\d{1,2}\b/.test(line.text.trim()) && /HelveticaNeueLTStd-Md(Ex)?$/.test(leadFont(line)));
        const tail = lines.find((line) => /^Additional examples, video, and practice available at WileyPLUS/.test(line.text.trim()));
        const boxFrom: number | null = head ? head.y0 - 1 : boxState ? -Infinity : null;
        const boxTo = tail ? tail.y1 + 1 : Infinity;
        boxState = boxFrom !== null && tail === undefined;
        const inBox = (line: TextLine) => boxFrom !== null && line.y0 >= boxFrom && line.y0 <= boxTo;
        const before = lines.filter((line) => (boxFrom === null ? !inBox(line) : line.y0 < boxFrom)).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        const box = lines.filter((line) => inBox(line) && line !== tail);
        const left = box.filter((line) => (line.x0 + line.x1) / 2 < 335).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        const right = box.filter((line) => (line.x0 + line.x1) / 2 >= 335).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        const after = boxFrom === null ? [] : lines.filter((line) => line.y0 > boxTo).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        for (const line of before) theoryLine(page, line, false);
        for (const line of [...left, ...right]) theoryLine(page, line, false);
        if (tail !== undefined) theoryLine(page, tail, false);
        for (const line of after) theoryLine(page, line, false);
      } else if (segment.mode === "questions" || segment.mode === "problems") {
        flushParagraph();
        flushExample();
        flushCheckpoint();
        const which = segment.mode === "questions" ? "Q" : "P";
        const current = openItem as Open | null;
        if (current !== null && current.group !== which) flushOpenItem();
        const ordered = [...segment.lines].sort((a, b) => colOf(a) - colOf(b) || a.y0 - b.y0 || a.x0 - b.x0);
        for (const line of ordered) listLine(page, line, which);
      } else if (segment.mode === "summary") {
        flushParagraph();
        flushExample();
        flushCheckpoint();
      }
    }

    // As figuras da página: na lista, vão à questão ou ao problema que a legenda cita; na teoria, ao ponto do texto em que caem.
    const used_ = new Set<Caption>();
    for (const spot of spots) {
      const near = captions
        .filter((c) => !used_.has(c))
        .map((c) => ({ c, d: Math.hypot(Math.max(0, Math.max(spot.rect.x0, c.rect.x0) - Math.min(spot.rect.x1, c.rect.x1)), Math.max(0, Math.max(spot.rect.y0, c.rect.y0) - Math.min(spot.rect.y1, c.rect.y1))) }))
        .filter((e) => e.d <= 70)
        .sort((a, b) => a.d - b.d)[0];
      if (near) used_.add(near.c);
      const caption = near?.c ?? null;
      const inList = (mode === "questions" || mode === "problems") && !(segments.find((s) => s.mode === "theory")?.lines.some((line) => line.y0 < spot.rect.y0 && line.y1 > spot.rect.y0 - 5) ?? false);
      const owner = inList ? figureOwner(spot, caption) : null;
      const draft = figureDraft({
        key: uniqueKey(`FIGURE:p${page.pageNumber}:${Math.round(spot.rect.y0)}:${Math.round(spot.rect.x0)}`),
        parentKey: owner !== null ? owner.key : parentKey(),
        pageNumber: page.pageNumber,
        page,
        spot,
        bodyWidth: 520,
        caption: caption === null ? null : { label: caption.label, text: caption.text.replace(/^Figure\s+\d{1,2}-\d{1,2}\s*/, "") || null, rect: caption.rect },
        evidence: "desenho do PDF fora das linhas de texto: figura (gráfico ou diagrama)",
      });
      if (owner !== null) owner.figures.push(draft);
      else figureDrafts.push({ draft, rect: spot.rect, page });
    }
  }
  closeChapter();
  // O que ficou aberto na teoria da última página.
  flushParagraph();
  flushExample();
  return placeFigures(drafts, figureDrafts);
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "EXERCISE_GROUP", "CONTENT", "EXAMPLE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "EXERCISE"],
  QUESTION: ["FIGURE"],
  EXERCISE: ["FIGURE"],
};

export const bookHallidayFundamentosEnV1: CaptureProfile = {
  id: "book-halliday-fundamentos-en-v1",
  version: 1,
  label: "Halliday, Resnick e Walker — Fundamentals of Physics",
  documentKind: "BOOK",
  description:
    "Fundamentals of Physics, 11ª ed. estendida (Halliday, Resnick e Walker), em inglês, PDF digital: capítulos, módulos \"N-M TÍTULO\", teoria por parágrafo, \"Sample Problem N.MM\" em duas colunas, Checkpoints, Questions e Problems por capítulo. A camada de texto achata expoente, índice e fração: o que tem sinal de física vai à visão.",
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "EXERCISE", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let exemplos = 0;
    let modulos = 0;
    for (const page of sample) {
      if (openingOf(page.lines)) aberturas++;
      for (const line of page.lines) {
        const text = line.text.trim();
        if (/^Sample Problem \d{1,2}\.\d{1,2}\b/.test(text) && /HelveticaNeueLTStd-Md(Ex)?$/.test(leadFont(line))) exemplos++;
        else if (/^Module \d{1,2}-\d{1,2}\b/.test(text) && /HelveticaNeueLTStd-Bd$/.test(leadFont(line))) modulos++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 6 + exemplos * 2 + modulos) / (paginas * 1.2)),
      evidence: `${aberturas} aberturas "C H A P T E R", ${exemplos} "Sample Problem N.MM" e ${modulos} "Module N-M" em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: buildHalliday,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Fundamentals of Physics de Halliday, Resnick e Walker, em inglês: capítulo (CHAPTER), módulo "N-M" (SECTION), teoria (CONTENT), "Sample Problem" (EXAMPLE) e as listas Checkpoints, Questions e Problems (EXERCISE_GROUP) com a questão (QUESTION) e o problema (EXERCISE).',
    ),
};
