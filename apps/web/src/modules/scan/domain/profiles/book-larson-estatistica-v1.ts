import type { AnchorMatch, CaptureProfile, DocumentZone, WalkContext } from "../capture-profile";
import { decodeLarsonEstatText } from "../estat-symbols";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { splitBands } from "./estat-bands";
import { firstBigText, refineEstat, skipZone, stripPrefix, withoutLines } from "./estat-kit-larson-devore";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-larson-estatistica-v1` — *Estatística Aplicada*, de Ron Larson e Betsy Farber (6ª ed., Pearson, 2016), lido do
 * **PDF digital** (InDesign; ~5.000 caracteres por página; fonte de texto TimesTen e Univers).
 *
 * O livro: capítulo (título de 38 pt em Univers condensado), seção "N.M" (24 pt), subtítulo (16 pt), exemplos
 * ("Exemplo" e o número, numa faixa), a teoria em parágrafos e quadros ("Definição"), a lista "N.M Exercícios" (20 pt) com
 * os itens em duas colunas — o número em TimesTen Bold de 9 pt —, e, no fim do capítulo, as listas "Usos e abusos",
 * "Exercícios de revisão", "Problemas", "Teste do capítulo", "Estatísticas reais – Decisões reais" e "Revisão acumulada".
 * A numeração recomeça em 1 em cada lista; a **chave** é `QUESTION:<lista>:<número>` (ver `estat-kit-larson-devore.ts`), e a parte
 * "a." do item é a subquestão que nasce na aprovação (o texto da camada a leva como "(a)").
 *
 * As respostas do fim (os ímpares, pp. 605–658) são outra varredura (`book-larson-estatistica-respostas-v1`, ADR 0017).
 * As respostas dos "Tente você mesmo" (pp. 586–604) e as notas de margem ("Dica de estudo", "Entenda", "Retratando o
 * mundo") ficam fora do escopo, declarado: a nota de margem sai antes da varredura (`prepare`) para a coluna não a misturar ao
 * texto.
 *
 * A camada traz a prosa, os números e a letra de variável em itálico; erra a conta empilhada, o expoente miúdo e o x̄
 * (a barra é um traço): o critério de visão está em `estat-render.ts`.
 */

const UNIVERS = /^UniversLTStd/;
const first = (line: TextLine) => line.spans[0];
const isUniversBold = (line: TextLine) => {
  const s = first(line);
  return s !== undefined && /^UniversLTStd-Bold(?!Obl)/.test(stripPrefix(s.fontName));
};
const isBoldCn = (line: TextLine) => /^UniversLTStd-BoldCn/.test(stripPrefix(first(line)?.fontName ?? ""));
const isTimesBold9 = (line: TextLine) => {
  const s = first(line);
  return s !== undefined && /^TimesTenLTStd-Bold$/.test(stripPrefix(s.fontName)) && s.size >= 8.4 && s.size <= 9.6;
};

const SECTION = /^(\d{1,2})\.(\d{1,2})\s+(\S.*)$/;
const SECTION_EXERCISES = /^(\d{1,2}\.\d{1,2})\s+Exerc[ií]cios$/;
const QUESTION_NUMBER = /^(\d{1,3})\.$/;
/** Os números que cada lista aberta já viu (o motor é determinístico, mas a classificação roda uma vez por linha). */
const SEEN = new WeakMap<object, Set<number>>();

/** A lista de fim de capítulo que o título de 18 pt anuncia, e o código dela. */
const CHAPTER_GROUPS: readonly { readonly pattern: RegExp; readonly code: string; readonly label: string }[] = [
  { pattern: /^Exerc[ií]cios de revis[ãa]o$/i, code: "R", label: "Exercícios de revisão" },
  { pattern: /^Problemas$/i, code: "PR", label: "Problemas" },
  { pattern: /^Teste do cap[ií]tulo$/i, code: "T", label: "Teste do capítulo" },
  // O título do fim do capítulo traz o subtítulo ("Estatísticas reais – Decisões reais: juntando tudo"); sem aceitá-lo a lista ER nunca abria.
  { pattern: /^Estat[ií]sticas reais\s*[–-]\s*Decis[õo]es reais(?:\s*:.*)?$/i, code: "ER", label: "Estatísticas reais – Decisões reais" },
  { pattern: /^Revis[ãa]o acumulada/i, code: "RA", label: "Revisão acumulada" },
  // A revisão acumulada abre com "Capítulos 1 e 2 – Revisão acumulada"; o código é o do último capítulo do trecho (o mesmo das respostas).
  { pattern: /^Cap[ií]tulos?\s+\d{1,2}\s*(?:e|a|[–-])\s*\d{1,2}\s*[–-]\s*Revis[ãa]o acumulada$/i, code: "RA", label: "Revisão acumulada" },
];

const chapterNumber = (context: WalkContext): string => context.open.find((element) => element.kind === "CHAPTER")?.number ?? "0";

/** A margem do livro: a nota lateral (Univers leve, condensado) que fica fora da coluna do texto de 10 pt. */
function marginNotes(page: PageModel): ReadonlySet<TextLine> {
  const body = page.lines.filter((line) => /^TimesTenLTStd-Roman/.test(stripPrefix(first(line)?.fontName ?? "")) && Math.abs(line.size - 10) < 0.3 && line.x1 - line.x0 > 60);
  if (body.length < 6) return new Set();
  const left = Math.min(...body.map((line) => line.x0)) - 3;
  const right = Math.max(...body.map((line) => line.x1)) + 3;
  return new Set(
    page.lines.filter((line) => {
      const s = first(line);
      if (!s || !UNIVERS.test(stripPrefix(s.fontName))) return false;
      return (line.x0 >= right && line.size <= 12.5) || (line.x1 <= left && line.size <= 12.5);
    }),
  );
}

/** O número do exercício que a linha abre ("22."), ou `null`. */
const numberOf = (line: TextLine): number | null => {
  const lead = first(line);
  if (!lead || !/^TimesTenLTStd-Bold(?:Italic)?$/.test(stripPrefix(lead.fontName)) || lead.size > 10.6) return null;
  const m = QUESTION_NUMBER.exec(lead.text.trim());
  return m ? Number.parseInt(m[1]!, 10) : null;
};

/**
 * A lista que passa de uma coluna para a outra com o título da lista seguinte no pé da coluna da esquerda ("Problemas", em 18 pt):
 * a coluna da direita continua a lista de cima ("23." depois do "22." da esquerda), e a leitura em colunas a poria depois do título.
 * Quando o primeiro número da direita segue o último da esquerda antes do título, o que fica da esquerda dali para baixo é posto,
 * só para a leitura, uma página à direita (x + largura): cai numa terceira coluna, lida depois da direita. `unshiftRegions` desfaz
 * o deslocamento nos recortes dos itens, e nada do que sai do perfil leva a coordenada falsa.
 */
function reorderContinuedColumn(page: PageModel): PageModel {
  const mid = page.width / 2;
  const left = page.lines.filter((line) => line.x0 < mid);
  const right = page.lines.filter((line) => line.x0 >= mid);
  const head = left.find((line) => line.size >= 16 && isUniversBold(line) && !/^Cap[ií]tulo/.test(line.text.trim()) && line.y0 > 120);
  if (!head) return page;
  const firstRight = right.map(numberOf).find((n) => n !== null);
  const before = left.filter((line) => line.y0 < head.y0).map(numberOf).filter((n): n is number => n !== null);
  const lastBefore = before.at(-1);
  if (firstRight === undefined || firstRight === null) return page;
  if (lastBefore === undefined) {
    // Nenhum número em cima à esquerda (só as partes "(a)" do último item): a lista nova abaixo do título começa em 1, e a direita segue a lista de cima (28, 29…).
    const firstBelow = left.filter((line) => line.y0 >= head.y0).map(numberOf).find((n) => n !== null);
    if (firstBelow !== 1 || firstRight < 2) return page;
  } else if (firstRight < lastBefore + 1 || firstRight > lastBefore + 2) return page;
  // A faixa do título: a esquerda de baixo vai para a terceira coluna, e a direita de baixo para a quarta.
  const shifts = new Map<TextLine, number>();
  for (const line of left) if (line.y0 >= head.y0) shifts.set(line, page.width);
  for (const line of right) if (line.y0 >= head.y0) shifts.set(line, page.width * 2);
  return {
    ...page,
    lines: page.lines.map((line) => {
      const dx = shifts.get(line);
      return dx === undefined ? line : { ...line, x0: line.x0 + dx, x1: line.x1 + dx, spans: line.spans.map((span) => ({ ...span, x0: span.x0 + dx, x1: span.x1 + dx })) };
    }),
  };
}

/** Desfaz o deslocamento de `reorderContinuedColumn` nos recortes: um recorte que começa além da página volta as páginas inteiras que o deslocamento somou. */
function unshiftRegions<T extends { readonly regions: readonly ProposedRegion[] }>(draft: T): T {
  if (!draft.regions.some((region) => region.box.x >= 1)) return draft;
  return { ...draft, regions: draft.regions.map((region) => (region.box.x >= 1 ? { ...region, box: { ...region.box, x: region.box.x - Math.floor(region.box.x) } } : region)) };
}

/**
 * A linha que traz vários exercícios curtos lado a lado ("17. c = 0,88. 18. c = 0,90. 19. c = 0,95. 20. c = 0,98."): o motor só
 * vê o número que abre a linha, e os outros ficavam dentro do texto do primeiro. Corta a linha em uma por número, quando os números
 * em negrito são consecutivos.
 */
export function splitNumberedRow(line: TextLine): TextLine[] {
  const starts: number[] = [];
  line.spans.forEach((span, index) => {
    if (!/^TimesTenLTStd-Bold$/.test(stripPrefix(span.fontName)) || span.size > 10.6) return;
    const m = QUESTION_NUMBER.exec(span.text.trim());
    if (m) starts.push(index);
  });
  if (starts.length < 2 || starts[0] !== 0) return [line];
  const numbers = starts.map((index) => Number.parseInt(QUESTION_NUMBER.exec(line.spans[index]!.text.trim())![1]!, 10));
  if (!numbers.every((n, k) => k === 0 || n === numbers[k - 1]! + 1)) return [line];
  return starts.map((from, k) => {
    const spans = line.spans.slice(from, starts[k + 1] ?? line.spans.length);
    const text = spans.map((span) => span.text).join(" ").replace(/\s+/g, " ").trim();
    return { ...line, spans, text, x0: Math.min(...spans.map((span) => span.x0)), x1: Math.max(...spans.map((span) => span.x1)) };
  });
}

/**
 * O número do exercício em duas peças ("11" em negrito e "." em Roman, quando vem uma lista de dados) ou na mesma peça do título
 * ("26. Dias de férias"): o motor só reconhece o número quando a primeira peça é só o "26.". Aqui as duas formas voltam à regra.
 */
export function normalizeLead(line: TextLine): TextLine {
  const lead = line.spans[0];
  if (!lead || !/^TimesTenLTStd-Bold$/.test(stripPrefix(lead.fontName)) || lead.size > 10.6) return line;
  const text = lead.text.trim();
  const glued = /^(\d{1,3})\.\s+(\S.*)$/.exec(text);
  if (glued) {
    const cut = lead.x0 + ((lead.x1 - lead.x0) * (glued[1]!.length + 1)) / Math.max(1, lead.text.length);
    return { ...line, spans: [{ ...lead, text: `${glued[1]}.`, x1: cut }, { ...lead, text: glued[2]!, x0: cut }, ...line.spans.slice(1)] };
  }
  const next = line.spans[1];
  if (/^\d{1,3}$/.test(text) && next !== undefined && next.text.trim() === "." && !next.bold) {
    return { ...line, spans: [{ ...lead, text: `${text}.`, x1: next.x1 }, ...line.spans.slice(2)] };
  }
  return line;
}

function prepare(pages: readonly PageModel[]): PageModel[] {
  const margins = new Map(pages.map((page) => [page.pageNumber, marginNotes(page)]));
  const clean = withoutLines(pages, (line, page) => {
    if (line.y0 < 44 || line.y0 > 752) return true;
    if (/blogspot\.com/.test(line.text)) return true;
    return margins.get(page.pageNumber)?.has(line) === true;
  });
  const ordered = clean.map((page) => {
    const moved = reorderContinuedColumn(page);
    if (moved !== page) return moved;
    return splitBands(page);
  });
  // O título de capítulo em duas linhas de 38 pt ("Correlação" / "e regressão"): a segunda, que começa em minúscula, vira parte da primeira.
  return ordered.map((page) => {
    const lines: TextLine[] = [];
    for (const line of page.lines) {
      const before = lines.at(-1);
      if (before && line.size >= 36 && isBoldCn(line) && before.size >= 36 && isBoldCn(before) && /^[a-zà-ú]/.test(line.text.trim())) {
        lines[lines.length - 1] = { ...before, text: `${before.text.trim()} ${line.text.trim()}`, spans: [...before.spans, ...line.spans], y1: line.y1 };
      } else lines.push(line);
    }
    return { ...page, lines: lines.map(normalizeLead).flatMap(splitNumberedRow) };
  });
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  // O capítulo 1 abre com o título de 38 pt e o sumário "1.1 …" da abertura; o Prefácio e o "Como estudar" também têm 38 pt, mas não têm sumário.
  const opener = pages.find((page) => page.lines.some((line) => line.size >= 36 && isBoldCn(line) && !/^Sum[áa]rio$/i.test(line.text.trim())) && page.lines.some((line) => isUniversBold(line) && /^1\.1\s/.test(line.text.trim())));
  const firstPage = pages[0]?.pageNumber ?? 1;
  if (opener && opener.pageNumber > firstPage) zones.push({ label: "Capa e introdução", from: firstPage, skip: true });
  if (opener) zones.push({ label: "Texto", from: opener.pageNumber });
  const after = opener?.pageNumber ?? 0;
  { const ap = firstBigText(pages, /^Ap[êe]ndice A$/i, 20, after); if (ap) zones.push({ label: "Apêndices", from: ap.pageNumber }); }
  zones.push(...skipZone("Respostas dos exercícios Tente você mesmo", firstBigText(pages, /^Respostas dos exerc[ií]cios$/i, 20, after)));
  const selected = pages.find((page) => page.pageNumber > after && page.lines.some((line) => line.size >= 20 && /^exerc[ií]cios selecionados$/i.test(line.text.trim())));
  zones.push(...skipZone("Respostas dos exercícios selecionados", selected));
  zones.push(...skipZone("Índice", firstBigText(pages, /^[ÍI]ndice de aplica[çc][õo]es$/i, 20, after)));
  return zones;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const lead = first(line);
  if (!lead) return null;
  const text = line.text.trim();
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  // O capítulo: o título de 38 pt, em uma ou duas linhas; o número é o do "N.1" do sumário da abertura.
  if (line.size >= 36 && isBoldCn(line)) {
    const parts = [text];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 36 || !isBoldCn(next)) break;
      parts.push(next.text.trim());
    }
    let number: string | null = null;
    for (let offset = parts.length; offset <= 90 && number === null; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber) break;
      const m = /^(\d{1,2})\.1\s/.exec(next.text.trim());
      if (m && isUniversBold(next)) number = m[1]!;
    }
    number ??= String(Number(context.lastSibling("CHAPTER")?.number ?? 0) + 1);
    const title = parts.join(" ");
    return {
      kind: "CHAPTER",
      label: `Capítulo ${number}`,
      number,
      title,
      extent: "heading",
      lines: parts.length,
      confidence: { pattern: 0.95, typography: 0.98 },
      evidence: ["abertura de capítulo: título de 38 pt em Univers condensado"],
    };
  }

  // A seção "N.M Título" (24 pt), com a segunda linha de 20 pt; a lista "N.M Exercícios" (20 pt) é outra coisa.
  if (isUniversBold(line) && lead.size >= 19) {
    const exercises = SECTION_EXERCISES.exec(text);
    if (exercises) {
      return {
        kind: "EXERCISE_GROUP",
        label: text,
        number: exercises[1]!,
        title: text,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.95 },
        evidence: ['lista "N.M Exercícios" em Univers bold de 20 pt'],
        metadata: { exercise: exercises[1]! },
        closes: ["SUBSECTION", "EXAMPLE"],
      };
    }
    const section = SECTION.exec(text);
    if (section) {
      const parts = [section[3]!];
      for (let offset = 1; offset <= 2; offset++) {
        const next = context.peek(offset);
        if (!next || next.pageNumber !== line.pageNumber || next.size < 19 || !isUniversBold(next) || /^\d/.test(next.text.trim())) break;
        parts.push(next.text.trim());
      }
      return {
        kind: "SECTION",
        label: `${section[1]}.${section[2]}`,
        number: `${section[1]}.${section[2]}`,
        title: parts.join(" "),
        extent: "heading",
        lines: parts.length,
        confidence: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: ['seção "N.M" em Univers bold de 24 pt'],
        closes: ["EXERCISE_GROUP", "SUBSECTION", "EXAMPLE"],
      };
    }
  }

  // As listas do fim do capítulo (título de 18 pt) e a "Exercícios" de 12 pt dos Usos e abusos.
  if ((isBoldCn(line) || isUniversBold(line)) && lead.size >= 11.5 && lead.size <= 19) {
    const group = CHAPTER_GROUPS.find((candidate) => candidate.pattern.test(text));
    const chapter = chapterNumber(context);
    if (group && lead.size >= 17) {
      return {
        kind: "EXERCISE_GROUP",
        label: `${chapter}.${group.code}`,
        number: `${chapter}.${group.code}`,
        title: group.label,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.92 },
        evidence: [`lista do fim do capítulo: "${group.label}"`],
        metadata: { exercise: `${chapter}.${group.code}` },
        closes: ["EXERCISE_GROUP", "SUBSECTION", "EXAMPLE"],
      };
    }
    if (/^Exerc[ií]cios$/i.test(text) && lead.size >= 11.5 && lead.size <= 12.5 && context.open.some((e) => e.kind === "SUBSECTION" && /Usos e abusos/.test(e.anchor.text))) {
      return {
        kind: "EXERCISE_GROUP",
        label: `${chapter}.UA`,
        number: `${chapter}.UA`,
        title: "Usos e abusos – Exercícios",
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.85, typography: 0.9 },
        evidence: ['"Exercícios" dos Usos e abusos'],
        metadata: { exercise: `${chapter}.UA` },
        closes: ["EXERCISE_GROUP"],
      };
    }
    // Dentro de uma lista, o subtítulo ("Usando e interpretando conceitos") é uma nota, e não texto do último item.
    if (inGroup && isBoldCn(line) && Math.abs(lead.size - 12) < 0.6 && text.length <= 80 && !QUESTION_NUMBER.test(text)) {
      return {
        kind: "NOTE",
        label: null,
        number: null,
        title: text,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.85, typography: 0.9 },
        evidence: ["subtítulo da lista de exercícios"],
      };
    }
  }

  // O exemplo: "Exemplo" (Univers leve, 10 pt) e o número (12 pt) na mesma altura, mais o título logo abaixo.
  const isLabel = /^Exemplo$/.test(text) && lead.size < 11 && UNIVERS.test(stripPrefix(lead.fontName));
  const isNumber = /^\d{1,2}$/.test(text) && Math.abs(lead.size - 12) < 0.6 && /^UniversLTStd$/.test(stripPrefix(lead.fontName));
  if (isLabel || isNumber) {
    const other = context.peek(1);
    const pair = isLabel ? (other && /^\d{1,2}$/.test(other.text.trim()) ? other : null) : other && /^Exemplo$/.test(other.text.trim()) ? other : null;
    if (pair && Math.abs(pair.y0 - line.y0) < 8 && pair.pageNumber === line.pageNumber) {
      const number = (isLabel ? pair : line).text.trim();
      const below = context.peek(2);
      const hasTitle = below && below.pageNumber === line.pageNumber && isBoldCn(below) && below.y0 - Math.max(line.y1, pair.y1) < 30;
      return {
        kind: "EXAMPLE",
        label: `Exemplo ${number}`,
        number,
        title: hasTitle ? below.text.trim() : null,
        extent: "until-boundary",
        lines: hasTitle ? 3 : 2,
        confidence: { pattern: 0.92, typography: 0.9 },
        evidence: ['rótulo "Exemplo" e o número na faixa'],
        closes: ["EXAMPLE", "SUBSECTION"],
      };
    }
  }

  // O título do apêndice ("Apêndice A", 20 pt ou mais) fecha a última lista do livro; sem isso o último item (10.RA:7) engolia o apêndice inteiro.
  if ((isBoldCn(line) || isUniversBold(line)) && lead.size >= 19 && /^Ap[êe]ndice\s+[A-Z]\b/.test(text)) {
    return {
      kind: "SUBSECTION",
      label: null,
      number: null,
      title: text,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.9 },
      evidence: ["título de apêndice"],
      closes: ["QUESTION", "EXERCISE_GROUP", "SUBSECTION", "EXAMPLE"],
    };
  }

  // O subtítulo da teoria (16 pt) e os quadros de 18 pt ("Usos e abusos", "Resumo do capítulo", "Estudo de caso").
  if ((isBoldCn(line) || isUniversBold(line)) && lead.size >= 15.5 && lead.size <= 19 && text.length <= 90 && !/^\d/.test(text)) {
    return {
      kind: "SUBSECTION",
      label: null,
      number: null,
      title: text,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.85, typography: 0.9 },
      evidence: [`subtítulo em Univers bold de ${lead.size.toFixed(0)} pt`],
      closes: ["SUBSECTION", "EXAMPLE", "EXERCISE_GROUP"],
    };
  }

  // O exercício: o número em TimesTen Bold de 9 pt, dentro de uma lista, na sequência.
  // Os primeiros itens de algumas listas (4.2, por exemplo) saem em 10 pt, e não nos 9 pt do resto: o número vale até 10,6 pt em qualquer lista.
  const wide = context.open.some((element) => element.kind === "EXERCISE_GROUP" && /\.(?:ER|UA)$/.test(element.number ?? ""));
  if (inGroup && (isTimesBold9(line) || (first(line)?.size !== undefined && /^TimesTenLTStd-Bold(?:Italic)?$/.test(stripPrefix(first(line)!.fontName)) && first(line)!.size <= 10.6))) {
    const m = QUESTION_NUMBER.exec(lead.text.trim());
    if (m) {
      const number = Number.parseInt(m[1]!, 10);
      // O número vale se a lista ainda não o viu: a ordem de leitura das colunas e das figuras não é a dos números.
      const group = context.open.find((element) => element.kind === "EXERCISE_GROUP")!;
      const seen = SEEN.get(group) ?? SEEN.set(group, new Set<number>()).get(group)!;
      const top = Math.max(0, ...seen);
      if (!seen.has(number) && (number === 1 || number <= top + 12)) {
        seen.add(number);
        // O item de uma grade de respostas curtas ("1. μ ≤ 375", "3. p < 0,205"): a linha seguinte, sem o recuo do texto do item, já é outra coisa.
        const next = context.peek(1);
        const single = !wide && next !== undefined && next.pageNumber === line.pageNumber && next.x0 < lead.x0 + 8 && line.x1 - line.x0 < 150;
        return {
          kind: "QUESTION",
          label: `${number}.`,
          number: String(number),
          title: null,
          extent: single ? "heading" : "until-boundary",
          lines: 1,
          confidence: { pattern: 0.92, layout: 0.9, continuity: number === top + 1 ? 0.95 : 0.8 },
          evidence: ["número em TimesTen bold de 9 pt, em duas colunas"],
          closes: ["QUESTION"],
        };
      }
    }
  }

  // A instrução do grupo de itens ("Escolhendo entre um censo e uma amostragem Nos exercícios 31 e 32, …").
  if (inGroup && isUniversBold(line) && Math.abs(lead.size - 10) < 0.6 && !QUESTION_NUMBER.test(text)) {
    return {
      kind: "NOTE",
      label: null,
      number: null,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.8, typography: 0.85 },
      evidence: ["instrução de um grupo de exercícios"],
      closes: ["QUESTION"],
    };
  }

  return null;
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  SUBSECTION: ["CONTENT", "EXAMPLE", "EXERCISE_GROUP", "NOTE", "FIGURE"],
  EXAMPLE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "NOTE", "CONTENT", "FIGURE"],
  QUESTION: ["FIGURE"],
};

export const bookLarsonEstatisticaV1: CaptureProfile = {
  id: "book-larson-estatistica-v1",
  version: 1,
  label: "Larson e Farber — Estatística Aplicada",
  documentKind: "BOOK",
  description:
    'A Estatística Aplicada de Ron Larson e Betsy Farber (6ª ed., Pearson), lida do PDF digital: capítulos, seções "N.M" com a teoria e os exemplos como corpo, listas "N.M Exercícios" e as do fim do capítulo, cada número uma questão (as partes "a." viram "(a)" no enunciado), figuras e tabelas. A letra de variável, o índice e o expoente vêm da camada; a conta empilhada e o x̄ vão à visão.',
  kinds: ["CHAPTER", "SECTION", "SUBSECTION", "CONTENT", "EXAMPLE", "NOTE", "EXERCISE_GROUP", "QUESTION", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let titulos = 0;
    let itens = 0;
    let simbolos = 0;
    for (const page of sample) {
      if (page.lines.some((line) => line.size >= 19 && isUniversBold(line) && /^\d{1,2}\.\d{1,2}\s/.test(line.text))) titulos++;
      itens += page.lines.filter((line) => isTimesBold9(line) && QUESTION_NUMBER.test(first(line)!.text.trim())).length;
      if (page.lines.some((line) => line.spans.some((s) => /^PearsonMATHPRO/.test(stripPrefix(s.fontName))))) simbolos++;
    }
    return {
      score: Math.min(1, (titulos * 3 + Math.min(itens, paginas * 6) / 3 + simbolos) / (paginas * 2.5)),
      evidence: `${titulos} títulos de seção em Univers bold de 24 pt, ${itens} itens numerados em TimesTen bold de 9 pt e ${simbolos} páginas com a fonte PearsonMATHPRO em ${paginas} páginas`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  decodeSpanText: decodeLarsonEstatText,
  zones: zonesOf,
  prepare,

  refineDrafts(drafts, context) {
    const byPage = new Map<number, Graphic[]>();
    for (const g of context.full?.graphics ?? context.doc.graphics) (byPage.get(g.pageNumber) ?? byPage.set(g.pageNumber, []).get(g.pageNumber)!).push(g);
    return refineEstat(drafts.map(unshiftRegions), context, {
      profileId: "book-larson-estatistica-v1",
      visionItem: "estat-item",
      visionText: "estat-teoria",
      graphicsOf: (page) => byPage.get(page) ?? [],
    });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Estatística Aplicada de Larson e Farber em PDF digital, em português: capítulo (CHAPTER), seção "N.M" (SECTION), subtítulo (SUBSECTION), exemplo (EXAMPLE), lista de exercícios (EXERCISE_GROUP) e item numerado (QUESTION).',
    ),
};
