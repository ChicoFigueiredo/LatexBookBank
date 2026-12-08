import { type AnchorMatch, type CaptureProfile, type DocumentZone, type DraftItem, type WalkContext } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { decodeSymbolFontText } from "../symbol-fonts";
import { letterIndex } from "../text";
import { restampKeys } from "./estatistica-keys";
import { pageTools, pullLinesToMarginNumbers, reboxByLines, relatex, splitRuns, tableFromLayer } from "./estatistica-kit";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-salsa-estatistica-v1` — *Probabilidade e Estatística*, de Ivone da Silva Salsa e Jeanete Alves Moreira
 * (EDUFRN, 2ª ed., 2014), lido do **PDF digital** (292 páginas, 656 x 855 pt; a página impressa é a do PDF menos 2).
 *
 * O livro tem 12 **aulas** (cada uma é um `CHAPTER`): a abertura traz o número em 61 pt e o título em 30 pt; os
 * títulos de seção ("Objetivos", "Resumo", "Regras e teoremas básicos…") são Helvetica Condensed Black de 30 pt; os
 * "Exemplo N" e "Exercício resolvido N" (com a **Solução** dentro) são itens de teoria (`EXAMPLE`) — a solução fica no
 * mesmo item, porque o livro não tem um caderno de resoluções à parte; a "Atividade N" (30 pt) e as questões da
 * "Autoavaliação" (o número em 20 pt na margem) são `QUESTION`, com as partes "a)", "b)" (Helvetica Condensed Bold 15
 * pt) como `ITEM`. O livro **não traz respostas** das atividades nem da autoavaliação.
 *
 * Chave estável: `CHAPTER:<aula>`, `SECTION:<aula>.<título>`, `EXAMPLE:<aula>.<n>` (e `EXAMPLE:<aula>.ER<n>` para o
 * exercício resolvido), `QUESTION:<aula>.AT:<n>` (Atividade), `QUESTION:<aula>.AV:<n>` (Autoavaliação), e a letra no
 * fim (`QUESTION:1.AT:2.a`). "Referências" e "Anotações" ficam de fora.
 */

const FRONT_LABEL = "Capa e apresentação";

const SKIPPED_SECTIONS = /^(?:Refer[êe]ncias|Anota[çc][õo]es|Apresenta[çc][ãa]o(?: Institucional)?)$/i;
const AVALIACAO = /^Autoavalia[çc][ãa]o$/i;
const ACTIVITY = /^Atividade\s+(\d{1,2})$/i;
const EXAMPLE = /^Exemplo\s*(\d{1,2})$/i;
const SOLVED = /^Exerc[íi]cio resolvido\s+(\d{1,2})$/i;
const LETTER_ITEM = /^([a-z])\)\s*(.*)$/;

/** O cabeçalho/rodapé corrido: "Aula 1 Probabilidade e Estatística 19" na base da página e o carimbo da gráfica. */
const furnitureSpan = (span: TextSpan): boolean => span.baseline > 770 || (span.size <= 7 && span.baseline > 830);

const match = (kind: ScanKind, label: string | null, number: string | null, title: string | null, extent: AnchorMatch["extent"], evidence: string, lines = 1): AnchorMatch => ({
  kind,
  label,
  number,
  title,
  extent,
  lines,
  confidence: { pattern: 0.93, typography: 0.9 },
  evidence: [evidence],
});

const isBlack = (line: { readonly spans: readonly { readonly fontName: string }[] }): boolean => line.spans.some((span) => /Black|Bold/i.test(span.fontName));

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) => page.lines.some((line) => line.spans.some((span) => span.size >= 55 && /^\d{1,2}$/.test(span.text.trim())) && line.spans.some((span) => span.size >= 17 && /^Aula$/.test(span.text.trim()))));
  if (!opening) return [];
  const zones: DocumentZone[] = [];
  if (opening.pageNumber > first) zones.push({ label: FRONT_LABEL, from: first, skip: true });
  zones.push({ label: "Texto", from: opening.pageNumber });
  return zones;
}

const aulaOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "";

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = line.text.replace(/\s+/g, " ").trim();
  const open = new Set(context.open.map((element) => element.kind));

  // A abertura da aula: o número em 61 pt, "Aula" em 19 pt e o título em 30 pt (Univers) nas linhas seguintes.
  const big = line.spans.find((span) => span.size >= 55 && /^\d{1,2}$/.test(span.text.trim()));
  if (big) {
    const title: string[] = [];
    let n = 0;
    for (let k = 1; k <= 6; k++) {
      const next = context.peek(k);
      if (!next || next.size < 28 || !/Univers/i.test(next.fontName)) break;
      title.push(next.text.replace(/\s+/g, " ").trim());
      n++;
    }
    return match("CHAPTER", `Aula ${big.text.trim()}`, big.text.trim(), title.join(" ") || null, "heading", "abertura de aula: número em 61 pt e título em 30 pt", 1 + n);
  }
  if (line.size >= 17 && /^Aula$/.test(text)) return null;

  // Títulos de 30 pt (Helvetica Condensed): Atividade, Autoavaliação e as seções. O título pode quebrar em várias linhas.
  if (line.size >= 28 && /Helvetica/i.test(line.fontName) && text.length <= 70) {
    const activity = ACTIVITY.exec(text);
    if (activity) return { ...match("QUESTION", `Atividade ${activity[1]}`, activity[1]!, null, "until-boundary", "título \"Atividade N\" em 30 pt"), confidence: { pattern: 0.95, typography: 0.9 } };
    if (AVALIACAO.test(text)) return match("EXERCISE_GROUP", `Autoavaliação ${aulaOf(context)}`.trim(), aulaOf(context), "Autoavaliação", "heading", "título \"Autoavaliação\" em 30 pt");
    let n = 0;
    const parts = [text];
    for (let k = 1; k <= 3; k++) {
      const next = context.peek(k);
      if (!next || next.size < 28 || !/Helvetica/i.test(next.fontName) || ACTIVITY.test(next.text.trim()) || AVALIACAO.test(next.text.trim())) break;
      parts.push(next.text.replace(/\s+/g, " ").trim());
      n++;
    }
    return match("SECTION", null, null, parts.join(" "), "heading", "título de seção em Helvetica Condensed de 30 pt", 1 + n);
  }

  const example = EXAMPLE.exec(text);
  if (example && line.size >= 14) return { ...match("EXAMPLE", `Exemplo ${example[1]}`, example[1]!, null, "until-boundary", "título \"Exemplo N\" em 20 pt"), confidence: { pattern: 0.95, typography: 0.9 } };
  const solved = SOLVED.exec(text);
  if (solved && line.size >= 14) return { ...match("EXAMPLE", `Exercício resolvido ${solved[1]}`, `ER${solved[1]}`, null, "until-boundary", "título \"Exercício resolvido N\" em 20 pt"), confidence: { pattern: 0.95, typography: 0.9 } };

  // A questão da autoavaliação: o número (20 pt) abre a linha; dentro do grupo "Autoavaliação".
  const first = line.spans[0];
  if (first && open.has("EXERCISE_GROUP") && first.size >= 17 && /^\d{1,2}$/.test(first.text.trim()) && line.spans.length >= 1) {
    const n = Number.parseInt(first.text.trim(), 10);
    const last = context.lastSibling("QUESTION");
    const previous = last === null ? 0 : Number.parseInt(last.number ?? "0", 10);
    if (n === previous + 1 || (last === null && n <= 2)) {
      return { kind: "QUESTION", label: `${n}`, number: String(n), title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, continuity: n === previous + 1 ? 0.97 : 0.7, layout: 0.9 }, evidence: ["número da questão em 20 pt na margem, dentro da Autoavaliação"] };
    }
  }

  // "Solução" fica dentro do exemplo.
  if (/^Solu[çc][ãa]o$/i.test(text)) return null;

  // Subtítulos em Helvetica Black de 15 e de 20 pt.
  if (line.size >= 14 && line.size <= 21 && /Black/i.test(line.fontName) && text.length <= 80 && !LETTER_ITEM.test(text) && !/[.:;,]$/.test(text)) {
    let n = 0;
    const parts = [text];
    for (let k = 1; k <= 2; k++) {
      const next = context.peek(k);
      if (!next || Math.abs(next.size - line.size) > 0.6 || !/Black/i.test(next.fontName) || next.text.length > 80) break;
      parts.push(next.text.replace(/\s+/g, " ").trim());
      n++;
    }
    return match("SUBSECTION", null, null, parts.join(" "), "heading", "subtítulo em Helvetica Black", 1 + n);
  }

  const item = LETTER_ITEM.exec(text);
  if (item && open.has("QUESTION") && first && first.size >= 14 && isBlack(line)) {
    const previous = context.lastSibling("ITEM");
    const expected = previous === null ? 0 : letterIndex(previous.number ?? "a") + 1;
    if (letterIndex(item[1]!) === expected) {
      return { kind: "ITEM", label: `${item[1]})`, number: item[1]!, title: null, extent: "until-boundary", lines: 1, confidence: { pattern: 0.9, continuity: 0.95 }, evidence: ["parte \"a)\" em Helvetica Bold de 15 pt, em sequência"] };
    }
  }
  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "QUESTION", "FIGURE", "EXERCISE_GROUP"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "QUESTION", "FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE", "CONTENT"],
  QUESTION: ["ITEM", "FIGURE"],
  EXAMPLE: ["CONTENT", "FIGURE"],
  ITEM: ["FIGURE"],
};

const slug = (title: string): string =>
  title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

/**
 * A "Atividade N" é o quadro vermelho com o enunciado; o texto da aula que vem **depois do quadro** não é dela, e o
 * percurso, que só sabe de títulos, o leva para dentro da atividade (200 palavras de teoria no enunciado). O fim da
 * atividade é a borda de baixo do quadro (o desenho que começa na altura do título) ou, sem o desenho, o primeiro
 * vão de 36 pt ou mais entre linhas. O que passa disso vira `CONTENT` da aula, e as figuras de depois do quadro
 * saem da atividade.
 */
function splitActivities(drafts: readonly DraftItem[], pages: readonly PageModel[], tools: ReturnType<typeof pageTools>): DraftItem[] {
  const out: DraftItem[] = [];
  for (let at = 0; at < drafts.length; at++) {
    const draft = drafts[at]!;
    out.push(draft);
    if (draft.kind !== "QUESTION" || !/^Atividade\s/.test(draft.originalLabel ?? "") || draft.lines.length < 2) continue;
    const title = draft.lines[0]!;
    const page = pages.find((entry) => entry.pageNumber === title.pageNumber);
    // O quadro que abraça o enunciado (80 pt ou mais de altura); o que só enfeita o título não conta.
    const box = page?.graphics
      .filter((g) => g.kind === "drawing" && g.x1 - g.x0 >= 200 && g.y1 - g.y0 >= 80 && g.y0 >= title.y0 - 14 && g.y0 <= title.y0 + 8)
      .sort((a, b) => Math.abs(a.y0 - title.y0) - Math.abs(b.y0 - title.y0))[0];
    let cut = -1;
    for (let k = 1; k < draft.lines.length; k++) {
      const line = draft.lines[k]!;
      const before = draft.lines[k - 1]!;
      const gapped = line.pageNumber === before.pageNumber && line.y0 - before.y1 >= 36;
      if (box !== undefined ? line.pageNumber !== title.pageNumber || line.y0 > box.y1 + 1 : gapped) {
        cut = k;
        break;
      }
    }
    if (cut < 1) continue;
    const inside = draft.lines.slice(0, cut);
    // As marcas "1." "2." do espaço em branco para a resposta do aluno não são texto.
    const outside = draft.lines.slice(cut).filter((line) => !/^\d{1,2}\.$/.test(line.text.trim()));
    const lastInside = inside.at(-1)!;
    out[out.length - 1] = reboxByLines({ ...draft, lines: inside }, tools);
    // As partes e as figuras do quadro ficam com ele; as de depois do quadro passam para a aula.
    let end = at + 1;
    const later: DraftItem[] = [];
    while (end < drafts.length && (drafts[end]!.kind === "ITEM" || drafts[end]!.kind === "FIGURE") && (drafts[end]!.parentKey === draft.key || drafts[end]!.parentKey?.startsWith(`${draft.key}.`) === true)) {
      const part = drafts[end]!;
      const first = part.lines[0];
      const region = part.regions[0];
      const pageOfPart = region?.pageNumber ?? part.pageNumber;
      const top = region === undefined ? (first?.y0 ?? 0) : region.box.y * (pages.find((entry) => entry.pageNumber === pageOfPart)?.height ?? 1);
      const after = pageOfPart > lastInside.pageNumber || (pageOfPart === lastInside.pageNumber && top > (box?.y1 ?? lastInside.y1 + 20));
      if (after) later.push({ ...part, parentKey: draft.parentKey });
      else out.push(part);
      end++;
    }
    if (outside.length > 0) out.push(
      reboxByLines(
        { ...draft, kind: "CONTENT", originalLabel: null, number: null, title: null, key: `${draft.key}:depois`, parentKey: draft.parentKey, lines: outside, metadata: { ...draft.metadata, depoisDaAtividade: 1 } },
        tools,
      ),
    );
    out.push(...later);
    at = end - 1;
  }
  return out;
}

function refine(raw: readonly DraftItem[], context: { readonly pages: readonly PageModel[] }): readonly DraftItem[] {
  const tools = pageTools(context.pages);
  const drafts = splitActivities(raw, context.pages, tools);

  // "Referências", "Anotações" e a apresentação ficam de fora, com tudo o que vem embaixo deles.
  let skipping = false;
  const kept = drafts.filter((draft) => {
    if (draft.kind === "CHAPTER" || draft.kind === "EXERCISE_GROUP") skipping = false;
    if (draft.kind === "SECTION") skipping = SKIPPED_SECTIONS.test((draft.title ?? "").trim());
    return !skipping;
  });

  // O número da questão da Autoavaliação fica na margem, abaixo da primeira linha do enunciado.
  const isNumber = (draft: DraftItem): boolean => draft.kind === "QUESTION" && /^\d{1,2}$/.test(draft.originalLabel ?? "") && (draft.lines[0]?.spans[0]?.size ?? 0) >= 17;
  const aligned = pullLinesToMarginNumbers(kept, isNumber, tools);

  const read = aligned.flatMap((draft): DraftItem[] => {
    if (draft.kind === "FIGURE") return [tableFromLayer(draft)];
    if (draft.kind === "CONTENT" || draft.kind === "EXAMPLE") {
      const whole = relatex(draft, tools, furnitureSpan);
      return whole.needsMath ? (splitRuns(draft, tools, furnitureSpan) ?? [whole]) : [whole];
    }
    if (draft.kind === "QUESTION" && draft.metadata["marginNumber"] === 1) {
      // O número da margem saiu das linhas: ele volta como rótulo, na frente do enunciado.
      const read = relatex(draft, tools, furnitureSpan);
      const label = `${draft.originalLabel}.`;
      return [{ ...read, text: `${label} ${read.text}`.trim(), latex: read.latex === null ? null : `${label} ${read.latex}`.trim() }];
    }
    if (draft.kind === "QUESTION" || draft.kind === "ITEM") return [relatex(draft, tools, furnitureSpan)];
    return [draft];
  });

  let aula = "";
  let inAvaliacao = false;
  return restampKeys(read, (draft, at) => {
    if (draft.kind === "CHAPTER") {
      aula = draft.number ?? String(at.ordinal);
      inAvaliacao = false;
      return `CHAPTER:${aula}`;
    }
    if (draft.kind === "SECTION") {
      inAvaliacao = false;
      return `SECTION:${aula}.${slug(draft.title ?? "") || at.ordinal}`;
    }
    if (draft.kind === "EXERCISE_GROUP") {
      inAvaliacao = true;
      return `GROUP:${aula}.AV`;
    }
    if (draft.kind === "SUBSECTION") return `SUBSECTION:${aula}.${slug(draft.title ?? "") || at.ordinal}`;
    if (draft.kind === "EXAMPLE") return `EXAMPLE:${aula}.${draft.number ?? at.ordinal}`;
    if (draft.kind === "QUESTION") return `QUESTION:${aula}.${inAvaliacao ? "AV" : "AT"}:${draft.number ?? at.ordinal}`;
    if (draft.kind === "ITEM") return `${at.parentKey}.${draft.number ?? at.ordinal}`;
    return `${draft.kind}:${at.parentKey ?? "ROOT"}:${at.ordinal}`;
  });
}

export const bookSalsaEstatisticaV1: CaptureProfile = {
  id: "book-salsa-estatistica-v1",
  version: 1,
  label: "Salsa e Moreira — Probabilidade e Estatística",
  documentKind: "BOOK",
  description:
    'A Probabilidade e Estatística de Salsa e Moreira (EDUFRN, 2ª ed.) em PDF digital: aulas, seções, exemplos e exercícios resolvidos (a solução fica no item de teoria), atividades e autoavaliação com as partes a), b). A conta é refeita pela geometria dos glifos; só o que ela não explica vai à visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "QUESTION", "ITEM", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  /* A nota: a abertura de aula (número em 61 pt), os títulos de 30 pt e as "Atividade N". */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aulas = 0;
    let titulos = 0;
    let atividades = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.replace(/\s+/g, " ").trim();
        if (line.spans.some((s) => s.size >= 55 && /^\d{1,2}$/.test(s.text.trim()))) aulas++;
        else if (line.size >= 28 && /Helvetica/i.test(line.fontName)) {
          titulos++;
          if (ACTIVITY.test(text)) atividades++;
        }
      }
    }
    return {
      score: Math.min(1, (aulas * 6 + titulos + atividades * 3) / (paginas * 2)),
      evidence: `${aulas} aberturas de aula (61 pt), ${titulos} títulos de 30 pt e ${atividades} "Atividade N" em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected: (line) => line.spans.some((s) => s.size >= 55 && /^\d{1,2}$/.test(s.text.trim())) || (line.size >= 28 && /Helvetica/i.test(line.fontName)),
  singleColumn: true,
  decodeSpanText: decodeSymbolFontText,
  zones: (pages) => zonesOf(pages),
  refineDrafts: refine,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Probabilidade e Estatística de Salsa e Moreira em PDF digital, em português: aula (CHAPTER), seção (SECTION), exemplo e exercício resolvido (EXAMPLE), atividade e questão de autoavaliação (QUESTION) e suas partes a), b) (ITEM).',
    ),
};
