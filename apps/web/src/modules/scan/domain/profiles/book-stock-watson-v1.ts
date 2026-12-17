import { escapeLatexText } from "@modules/latex/domain/latex-escape";

import type {
  AnchorMatch,
  CaptureProfile,
  DocumentZone,
  DraftItem,
  WalkContext,
} from "../capture-profile";
import type { DocLine } from "../document";
import type { Graphic, PageModel, TextLine } from "../page";
import type { ScanKind } from "../proposal";
import { decodeStockWatsonText } from "./estat-symbols-stock-watson";
import { tableRows } from "../tables";
import { paragraphStart } from "./estat-layout";
import { refineEstat, skipZone, stripPrefix, withoutLines } from "./estat-kit-larson-devore";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-stock-watson-v1` — *Introduction to Econometrics*, de James H. Stock e Mark W. Watson (4ª ed., Pearson, 2018), em inglês,
 * lido do **PDF digital** (InDesign; MundoSans nos títulos, TimesTen no texto; 805 páginas; a página do livro é a do PDF − 45).
 *
 * O livro: capítulo (o título em MundoSans de 24 pt no alto, "C H A P T E R" e o número em 55 pt), seção "N.M" (o número em 21 pt e o
 * título em 16 pt), subseção (13 pt), a caixa "KEY CONCEPT N.M" (fundo colorido, título em 13 pt Medium), a caixa de interesse geral
 * (título em 12,5 pt bold, em duas colunas), figuras e tabelas ("FIGURE N.M", "TABLE N.M"), e no fim do capítulo "Summary", "Key Terms",
 * "Review the Concepts", "Exercises" e "Empirical Exercise(s)" (14 pt), seguidos dos apêndices do capítulo ("APPENDIX N.M").
 *
 * **A numeração dos exercícios** é do capítulo e **repete** entre as listas: "Review the Concepts" (2.1 a 2.7) e "Exercises" (2.1 a 2.28)
 * começam ambos em 2.1, e os "Empirical Exercises" são "E2.1". Por isso a lista é o código da chave (`2.R`, `2.X`, `2.E`: ver
 * `estat-kit-larson-devore.ts`) e o número do item é o do capítulo, sem o prefixo ("1", "28"); o rótulo é o impresso ("2.1", "E2.1").
 * As partes "a.", "b." do item são a subquestão que nasce na aprovação (o texto da camada as leva como "(a)").
 *
 * **O livro não traz respostas** (as dos ímpares ficam no site): nenhuma Resposta é gravada. As tabelas estatísticas do fim ("Appendix"),
 * as referências, o glossário e o índice são zona ignorada.
 *
 * A camada traz a prosa e a letra de variável em itálico; a conta vem estragada pelas fontes `PearsonMATHPRO` (o parêntese é "1" e "2",
 * o "≤" é "…"). `estat-symbols-stock-watson.ts` decodifica o que ficou sem dúvida; o resto vira ilegível e o item vai à visão.
 */

const first = (line: TextLine) => line.spans.find((span) => span.text.trim() !== "");
const fam = (line: TextLine) => stripPrefix(first(line)?.fontName ?? "");
const sizeOf = (line: TextLine) => first(line)?.size ?? line.size;
const isMsp = (line: TextLine) => /^MundoSansPro/.test(fam(line));
const isMspPlain = (line: TextLine) => /^MundoSansPro$/.test(fam(line));
const isMspMedium = (line: TextLine) => /^MundoSansPro-Medium$/.test(fam(line));
const isMspBold = (line: TextLine) => /^MundoSansPro-Bold$/.test(fam(line));
const isTimesBold = (line: TextLine) => /^TimesTenLTStd-Bold$/.test(fam(line));
/** A legenda "FIGURE 2.1 …" / "TABLE 1.1 …" (a fonte do rótulo muda de página para página: MundoSans ou Myriad, sempre em negrito). */
const isCaption = (line: TextLine): boolean =>
  sizeOf(line) <= 9.6 &&
  /Bold/.test(fam(line)) &&
  /^(?:FIGURE|TABLE)\s+\d/.test(line.text.normalize("NFC").trim());
const text = (line: TextLine) => line.text.normalize("NFC").trim();

const SECTION_NUMBER = /^(\d{1,2})\.(\d{1,2})$/;
const QUESTION_NUMBER = /^(E?)(\d{1,2})\.(\d{1,2})\.?$/;
const SEEN = new WeakMap<object, Set<number>>();

const CHAPTER_GROUPS: readonly {
  readonly pattern: RegExp;
  readonly code: string;
  readonly label: string;
  readonly kind: "list" | "section";
}[] = [
  { pattern: /^Review the Concepts$/i, code: "R", label: "Review the Concepts", kind: "list" },
  { pattern: /^Exercises$/i, code: "X", label: "Exercises", kind: "list" },
  { pattern: /^Empirical Exercises?$/i, code: "E", label: "Empirical Exercises", kind: "list" },
  { pattern: /^Summary$/i, code: "S", label: "Summary", kind: "section" },
  { pattern: /^Key Terms$/i, code: "KT", label: "Key Terms", kind: "section" },
];

const chapterNumber = (context: WalkContext): string =>
  [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

/** Caixas: o fundo colorido do "KEY CONCEPT" e o quadro de interesse geral são desenhos grandes por trás do texto. */
function boxesOf(context: WalkContext): readonly Graphic[] {
  return context.doc.graphics.filter(
    (graphic) =>
      graphic.pageNumber === context.line.pageNumber &&
      graphic.kind === "drawing" &&
      graphic.y1 - graphic.y0 >= 60 &&
      graphic.x1 - graphic.x0 >= 200,
  );
}
const insideBox = (context: WalkContext): boolean => {
  const mid = (context.line.y0 + context.line.y1) / 2;
  return boxesOf(context).some((box) => mid > box.y0 + 2 && mid < box.y1 - 2);
};

/**
 * A figura e a tabela do livro vêm num painel colorido: o desenho é o painel inteiro, com a legenda ("FIGURE 2.1 …") na faixa do alto, o
 * texto explicativo ao lado do gráfico e a "Note:" ou a "Source:" embaixo. O motor trata painel com duas linhas de texto dentro como
 * **fundo** e o descarta (`isPanel`), e o gráfico some; a tabela que não é uma grade pura também. Aqui o painel é trocado pelo retângulo
 * do que é figura: abaixo da legenda, à direita do texto explicativo e acima da nota. A legenda, o texto e a nota seguem como texto.
 */
/** Os desenhos que `reshapePanels` já recortou: o gráfico anotado fora de painel é outro caso. */
const reshapedPanels = new WeakSet<object>();

function reshapePanels(page: PageModel): PageModel {
  const captions = page.lines.filter(isCaption);
  if (captions.length === 0) return page;
  const replaced = new Map<Graphic, Graphic>();
  const dropped = new Set<TextLine>();
  for (const panel of page.graphics) {
    if (panel.kind !== "drawing" || panel.y1 - panel.y0 < 60 || panel.x1 - panel.x0 < 200) continue;
    const caption = captions.find(
      (line) =>
        line.y0 >= panel.y0 - 1 &&
        line.y0 <= panel.y0 + 20 &&
        line.x0 >= panel.x0 - 1 &&
        line.x0 <= panel.x0 + 60,
    );
    if (!caption) continue;
    const inside = page.lines.filter(
      (line) =>
        line.y0 >= panel.y0 - 1 &&
        line.y1 <= panel.y1 + 1 &&
        line.x0 >= panel.x0 - 1 &&
        line.x1 <= panel.x1 + 1,
    );
    // A faixa do alto: o título da legenda (MundoSans Medium), que pode ter duas linhas.
    const header = inside.filter(
      (line) => line.y0 < caption.y0 + 30 && /MundoSansPro-Medium/.test(fam(line)),
    );
    const top = Math.max(caption.y1, ...header.map((line) => line.y1)) + 7;
    // O parágrafo que explica o gráfico, embaixo dele ("The distributions are …"), ou a "Note:"/"Source:" da tabela.
    const notes = inside.filter(
      (line) =>
        line.y0 > top + 60 &&
        (/^(?:Notes?|Source|Sources)\b[:.]?/.test(text(line)) || line.text.trim().length > 60),
    );
    const bottom = notes.length > 0 ? Math.min(...notes.map((line) => line.y0)) - 6 : panel.y1;
    // O texto explicativo à esquerda do gráfico: a prosa em MundoSans de corpo 8,5, em coluna estreita.
    const side = inside.filter(
      (line) =>
        line.y0 > top &&
        line.y1 < bottom + 1 &&
        fam(line) === "MundoSansPro" &&
        sizeOf(line) >= 8.2 &&
        line.x0 < panel.x0 + 40,
    );
    const left = side.length >= 2 ? Math.max(...side.map((line) => line.x1)) + 10 : panel.x0;
    if (bottom - top < 30) continue;
    // O que está no gráfico (eixos, rótulos, anotações) e na tabela: parte da imagem, alarga o recorte e sai da leitura do texto.
    const inChart = inside.filter(
      (line) =>
        line.y0 >= top - 1 && line.y1 <= bottom + 1 && line.x0 >= left - 1 && !side.includes(line),
    );
    const isTable = /^TABLE/.test(text(caption));
    // A tabela que o motor lê como grade segue como tabela (LaTeX); a que não é grade (cabeçalho que atravessa colunas) vira recorte.
    const asImage = !isTable || (inChart.length > 0 && tableRows(inChart) === null);
    const box = asImage ? inChart : [];
    const shaped: Graphic = {
      ...panel,
      x0: Math.min(left, ...box.map((line) => line.x0)),
      y0: Math.min(top, ...box.map((line) => line.y0)),
      x1: Math.max(panel.x1 - 1, ...box.map((line) => line.x1)),
      y1: Math.max(bottom, ...box.map((line) => line.y1)),
    };
    reshapedPanels.add(shaped);
    replaced.set(panel, shaped);
    if (asImage) for (const line of inChart) dropped.add(line);
  }
  if (replaced.size === 0) return page;
  return {
    ...page,
    lines: page.lines.filter((line) => !dropped.has(line)),
    graphics: page.graphics.map((graphic) => replaced.get(graphic) ?? graphic),
  };
}

/**
 * O gráfico anotado fora de painel ("Pr(Commuting time ≤ 20) = 0.78" dentro dele) tem duas linhas de texto dentro do desenho, e o motor
 * o toma por fundo e o descarta. O texto de dentro do gráfico — os rótulos dos eixos, as anotações e o subtítulo "(a) …" logo abaixo — é
 * parte da imagem: sai da leitura do texto, e o recorte da figura (alargado até eles) o leva. A prosa de verdade (frase longa) e a legenda ficam.
 */
function withoutChartText(page: PageModel): PageModel {
  const figureCaptions = page.lines.filter((line) => isCaption(line) && /^FIGURE/.test(text(line)));
  if (figureCaptions.length === 0) return page;
  const charts = page.graphics.filter(
    (graphic) =>
      graphic.kind === "drawing" &&
      graphic.y1 - graphic.y0 >= 60 &&
      graphic.x1 - graphic.x0 >= 100 &&
      graphic.x1 - graphic.x0 < 560 &&
      !reshapedPanels.has(graphic) &&
      figureCaptions.some(
        (caption) => caption.y0 < graphic.y0 + 4 && graphic.y0 - caption.y1 < 260,
      ),
  );
  if (charts.length === 0) return page;
  const chartOf = (line: TextLine): Graphic | undefined => {
    const midX = (line.x0 + line.x1) / 2;
    const midY = (line.y0 + line.y1) / 2;
    return charts.find(
      (chart) =>
        midX > chart.x0 - 40 && midX < chart.x1 + 6 && midY > chart.y0 - 22 && midY < chart.y1 + 30,
    );
  };
  const keep = (line: TextLine): boolean =>
    line.text.trim().length > 70 ||
    isCaption(line) ||
    /MundoSansPro-Medium/.test(fam(line)) ||
    isTimesBodyProse(line);
  const grown = new Map<Graphic, Graphic>();
  const lines: TextLine[] = [];
  for (const line of page.lines) {
    const chart = chartOf(line);
    if (!chart || keep(line)) {
      lines.push(line);
      continue;
    }
    const now = grown.get(chart) ?? chart;
    grown.set(chart, {
      ...now,
      x0: Math.min(now.x0, line.x0),
      y0: Math.min(now.y0, line.y0),
      x1: Math.max(now.x1, line.x1),
      y1: Math.max(now.y1, line.y1),
    });
  }
  return {
    ...page,
    lines,
    graphics: page.graphics.map((graphic) => grown.get(graphic) ?? graphic),
  };
}

/** Prosa em TimesTen (o corpo do livro) não é rótulo de gráfico: o gráfico usa Bembo e MundoSans. */
const isTimesBodyProse = (line: TextLine): boolean =>
  /^TimesTenLTStd/.test(fam(line)) && line.text.trim().length > 40;

function prepare(pages: readonly PageModel[]): PageModel[] {
  const clean = withoutLines(pages, (line, page) => {
    // O cabeçalho corrido (nº da página, "CHAPTER N título") e o número da página no pé.
    if (line.y0 < 48 && line.size <= 9.6) return true;
    if (line.y0 > 672 && line.size <= 9.6 && /^\d{1,3}$/.test(line.text.trim())) return true;
    if (/\.indd\b/.test(line.text)) return true;
    // A caixa "MyLab Economics" do fim do capítulo é propaganda do produto: sai, da linha do título até o título de 14 pt seguinte.
    const mylab = page.lines.find((other) => /^MyLab Economics Can Help/.test(other.text.trim()));
    if (mylab) {
      const after = page.lines.filter(
        (other) =>
          other.y0 > mylab.y0 + 5 &&
          other.size >= 13 &&
          /^(?:Review the Concepts|Exercises|Empirical Exercises?)$/.test(other.text.trim()),
      );
      const end = after.length > 0 ? Math.min(...after.map((other) => other.y0)) : mylab.y0 + 130;
      if (line.y0 >= mylab.y0 - 6 && line.y0 < end - 2) return true;
    }
    return false;
  });
  return clean.map((page) => withoutChartText(reshapePanels(page)));
}

/** O "KEY CONCEPT N.M": as linhas do título, da etiqueta e do número ficam no nó; o texto começa na linha seguinte. */
function withoutBoxHeader(draft: DraftItem): DraftItem {
  const lines = draft.lines as readonly DocLine[];
  const isHeader = (line: DocLine, index: number) =>
    index < 5 &&
    (/^KEY CONCEPT$/.test(text(line)) ||
      (isMspPlain(line) && sizeOf(line) >= 20 && SECTION_NUMBER.test(text(line))) ||
      (isMspMedium(line) && Math.abs(sizeOf(line) - 13) < 0.8));
  return { ...draft, lines: lines.filter((line, index) => !isHeader(line, index)) };
}

/**
 * O que a camada lê mal mesmo com o símbolo decodificado, e por isso vai à visão: a conta empilhada (o índice e o expoente um
 * sobre o outro: a fração "1/2", o limite do somatório), o grau ("70°F", um "o" miúdo no alto) e o travessão duplo.
 */
function riskOf(lines: readonly TextLine[], body: number): string[] {
  const reasons: string[] = [];
  for (const line of lines) {
    const small = line.spans.filter((span) => span.text.trim() !== "" && span.size < 0.82 * body);
    for (let i = 0; i < small.length; i++) {
      for (let j = i + 1; j < small.length; j++) {
        const a = small[i]!;
        const b = small[j]!;
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        if (
          overlap > 0.4 * Math.min(a.x1 - a.x0, b.x1 - b.x0) &&
          Math.abs(a.baseline - b.baseline) >= 0.3 * body &&
          !reasons.includes("stacked fraction or limits")
        ) {
          // O expoente e o índice da mesma letra ("σ²_X") também ficam um sobre o outro, mas colados à letra; a fração vem depois de "=", "(", "+", "−".
          const left = line.spans
            .filter(
              (span) =>
                span.text.trim() !== "" &&
                span.size >= 0.82 * body &&
                span.x1 <= Math.min(a.x0, b.x0) + 1.5 &&
                Math.min(a.x0, b.x0) - span.x1 < 0.8 * body,
            )
            .sort((p, q) => q.x1 - p.x1)[0];
          if (!left || !/[\p{L}\d)]$/u.test(left.text.trim()))
            reasons.push("stacked fraction or limits");
        }
      }
      if (/^[o°]$/.test(small[i]!.text.trim()) && !reasons.includes("degree sign"))
        reasons.push("degree sign");
    }
  }
  return reasons;
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const firstPage = pages[0]?.pageNumber ?? 1;
  const opener = pages.find(
    (page) =>
      page.lines.some((line) => line.size >= 50 && isMsp(line) && /^\d{1,2}$/.test(text(line))) &&
      page.lines.some((line) =>
        /^C ?H ?A ?P ?T ?E ?R$/.test(text(line).replace(/\s+/g, " ").replace(/ /g, "")),
      ),
  );
  if (opener && opener.pageNumber > firstPage)
    zones.push({ label: "Front matter", from: firstPage, skip: true });
  if (opener) zones.push({ label: "Text", from: opener.pageNumber });
  const after = opener?.pageNumber ?? 0;
  // As tabelas estatísticas do fim: a página com "Appendix" em 24 pt.
  const tables = pages.find(
    (page) =>
      page.pageNumber > after &&
      page.lines.some(
        (line) => line.size >= 20 && isMspMedium(line) && /^Appendix$/.test(text(line)),
      ),
  );
  zones.push(...skipZone("Statistical tables, references, glossary and index", tables));
  return zones;
}

/** As linhas seguintes que fazem parte do mesmo título (mesma fonte e corpo, logo abaixo). */
function continuation(context: WalkContext, line: TextLine, max: number): TextLine[] {
  const out: TextLine[] = [];
  for (let offset = 1; offset <= max; offset++) {
    const next = context.peek(offset);
    if (
      !next ||
      next.pageNumber !== line.pageNumber ||
      fam(next) !== fam(line) ||
      Math.abs(sizeOf(next) - sizeOf(line)) > 0.6 ||
      next.y0 - (out.at(-1) ?? line).y0 > 24 ||
      next.y0 <= (out.at(-1) ?? line).y0
    )
      break;
    out.push(next);
  }
  return out;
}

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const lead = first(line);
  if (!lead) return null;
  const body = text(line);
  const size = lead.size;
  const inGroup = context.open.some((element) => element.kind === "EXERCISE_GROUP");

  // O capítulo: o título em 24 pt Medium (uma ou duas linhas), "C H A P T E R" e o número em 55 pt. As três linhas vêm em ordem
  // diferente de um capítulo para outro (pela altura), e a âncora é a primeira delas.
  const openerPart = (candidate: TextLine | undefined): "label" | "number" | "title" | null => {
    if (!candidate || candidate.pageNumber !== line.pageNumber || candidate.y0 > 130) return null;
    const t = text(candidate).replace(/\s+/g, "");
    if (isMspBold(candidate) && /^CHAPTER$/.test(t)) return "label";
    if (isMsp(candidate) && sizeOf(candidate) >= 50 && /^\d{1,2}$/.test(t)) return "number";
    if (isMspMedium(candidate) && Math.abs(sizeOf(candidate) - 24) < 1) return "title";
    return null;
  };
  if (openerPart(line) !== null) {
    const parts = [line];
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (openerPart(next) === null) break;
      parts.push(next!);
    }
    const numberLine = parts.find((part) => openerPart(part) === "number");
    const titleLines = parts.filter((part) => openerPart(part) === "title");
    if (numberLine && titleLines.length > 0 && parts.some((part) => openerPart(part) === "label")) {
      const number = String(Number.parseInt(text(numberLine), 10));
      return {
        kind: "CHAPTER",
        label: `Chapter ${number}`,
        number,
        title: titleLines.map(text).join(" "),
        extent: "heading",
        lines: parts.length,
        confidence: { pattern: 0.95, typography: 0.98 },
        evidence: [
          'chapter opener: title in 24 pt MundoSans, "C H A P T E R" and the number in 55 pt',
        ],
      };
    }
  }

  // O apêndice do capítulo: "A P P E N D I X", o número em 21 pt e o título em 16 pt.
  if (
    isMspBold(line) &&
    size >= 9 &&
    size <= 10 &&
    /^A ?P ?P ?E ?N ?D ?I ?X$/.test(body.replace(/\s+/g, " ").replace(/ /g, ""))
  ) {
    const numberLine = context.peek(1);
    if (
      numberLine &&
      numberLine.pageNumber === line.pageNumber &&
      /^\d{1,2}\.\d{1,2}\b/.test(text(numberLine)) &&
      sizeOf(numberLine) >= 20
    ) {
      const m = /^(\d{1,2}\.\d{1,2})\s*(.*)$/.exec(text(numberLine))!;
      const titleLines: string[] = m[2] ? [m[2]] : [];
      let lines = 2;
      for (let offset = 2; offset <= 4; offset++) {
        const next = context.peek(offset);
        if (
          !next ||
          next.pageNumber !== line.pageNumber ||
          !isMspPlain(next) ||
          Math.abs(sizeOf(next) - 16) > 1 ||
          next.y0 - numberLine.y0 > 70
        )
          break;
        titleLines.push(text(next));
        lines = offset + 1;
      }
      const number = `A${m[1]}`;
      return {
        kind: "SECTION",
        label: `Appendix ${m[1]}`,
        number,
        title: titleLines.join(" "),
        extent: "heading",
        lines,
        confidence: { pattern: 0.92, typography: 0.92 },
        evidence: ['chapter appendix: "APPENDIX", number in 21 pt and title in 16 pt'],
        closes: ["EXERCISE_GROUP", "SUBSECTION", "NOTE", "SECTION"],
      };
    }
  }

  // A seção "N.M": o número em 21 pt e o título em 16 pt, na mesma linha ("1.1 Economic Questions We Examine") ou em duas.
  if (isMspPlain(line) && Math.abs(size - 21) < 1.2) {
    // A seção opcional vem marcada com asterisco ("*5.5").
    const plain = body.replace(/^\*\s*/, "");
    const joined = /^(\d{1,2}\.\d{1,2})\s+(\S.*)$/.exec(plain);
    if (joined || SECTION_NUMBER.test(plain)) {
      const number = joined ? joined[1]! : plain;
      const titleLines: string[] = joined ? [joined[2]!] : [];
      let lines = 1;
      for (let offset = 1; offset <= 3; offset++) {
        const next = context.peek(offset);
        if (
          !next ||
          next.pageNumber !== line.pageNumber ||
          !isMspPlain(next) ||
          Math.abs(sizeOf(next) - 16) > 1 ||
          Math.abs(next.y0 - line.y0) > 60
        )
          break;
        titleLines.push(text(next));
        lines = offset + 1;
      }
      if (titleLines.length === 0) return null;
      return {
        kind: "SECTION",
        label: number,
        number,
        title: titleLines.join(" "),
        extent: "heading",
        lines,
        confidence: { pattern: 0.95, typography: 0.95, layout: 0.92 },
        evidence: ['section "N.M": number in 21 pt and title in 16 pt'],
        closes: ["EXERCISE_GROUP", "SUBSECTION", "NOTE", "SECTION"],
      };
    }
  }

  // O "KEY CONCEPT N.M": o título em 13 pt Medium, a etiqueta "KEY CONCEPT" e o número em 21 pt (a ordem é a do alto da caixa).
  if (isMspMedium(line) && Math.abs(size - 13) < 0.8 && !inGroup) {
    const titleLines = [text(line)];
    let lines = 1;
    let number: string | null = null;
    let tag = false;
    for (let offset = 1; offset <= 4; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber) break;
      const nextText = text(next);
      if (isMspBold(next) && /^KEY CONCEPT$/.test(nextText)) {
        tag = true;
        lines = offset + 1;
      } else if (isMspPlain(next) && sizeOf(next) >= 20 && SECTION_NUMBER.test(nextText)) {
        number = nextText;
        lines = offset + 1;
      } else if (
        isMspMedium(next) &&
        Math.abs(sizeOf(next) - 13) < 0.8 &&
        !tag &&
        number === null
      ) {
        titleLines.push(nextText);
        lines = offset + 1;
      } else break;
    }
    if (tag && number !== null) {
      return {
        kind: "NOTE",
        label: `Key Concept ${number}`,
        number: `KC${number}`,
        title: titleLines.join(" "),
        extent: "until-boundary",
        lines,
        confidence: { pattern: 0.95, typography: 0.95 },
        evidence: ['"KEY CONCEPT N.M" box'],
        metadata: { keyConcept: number },
        closes: ["SUBSECTION", "NOTE"],
      };
    }
  }

  // Summary, Key Terms e as listas de exercícios do fim do capítulo (14 pt).
  if (isMspPlain(line) && Math.abs(size - 14) < 0.8 && line.y0 > 40) {
    const group = CHAPTER_GROUPS.find((candidate) => candidate.pattern.test(body));
    if (group) {
      const chapter = chapterNumber(context);
      const code = `${chapter}.${group.code}`;
      if (group.kind === "section") {
        return {
          kind: "SECTION",
          label: group.label,
          number: code,
          title: group.label,
          extent: "heading",
          lines: 1,
          confidence: { pattern: 0.9, typography: 0.9 },
          evidence: [`end-of-chapter "${group.label}"`],
          closes: ["EXERCISE_GROUP", "SUBSECTION", "NOTE", "SECTION"],
        };
      }
      return {
        kind: "EXERCISE_GROUP",
        label: group.label,
        number: code,
        title: group.label,
        extent: "heading",
        lines: 1,
        confidence: { pattern: 0.9, typography: 0.92 },
        evidence: [`end-of-chapter list "${group.label}"`],
        metadata: { exercise: code },
        closes: ["EXERCISE_GROUP", "SUBSECTION", "NOTE", "SECTION"],
      };
    }
  }

  // O exercício: o número em TimesTen Bold (2.1, E2.1) no começo da linha, dentro de uma lista, na sequência.
  if (inGroup && isTimesBold(line) && size >= 9 && size <= 10.6) {
    const m = QUESTION_NUMBER.exec(lead.text.trim());
    const group = [...context.open].reverse().find((element) => element.kind === "EXERCISE_GROUP");
    if (m && group) {
      const chapter = chapterNumber(context);
      const isEmpirical = /\.E$/.test(group.number ?? "");
      if (m[2] === chapter && (m[1] === "E") === isEmpirical) {
        const number = Number.parseInt(m[3]!, 10);
        const seen = SEEN.get(group) ?? SEEN.set(group, new Set<number>()).get(group)!;
        const top = Math.max(0, ...seen);
        if (!seen.has(number) && (number === 1 || number <= top + 6)) {
          seen.add(number);
          return {
            kind: "QUESTION",
            label: lead.text.trim().replace(/\.$/, ""),
            number: String(number),
            title: null,
            extent: "until-boundary",
            lines: 1,
            confidence: {
              pattern: 0.92,
              layout: 0.92,
              continuity: number === top + 1 ? 0.95 : 0.8,
            },
            evidence: ["exercise number in TimesTen bold at the start of the line"],
            closes: ["QUESTION"],
          };
        }
      }
    }
  }

  if (inGroup) return null;

  // O título da caixa de interesse geral (12,5 pt bold, em cima de um quadro).
  if (
    isMspBold(line) &&
    Math.abs(size - 12.5) < 0.8 &&
    body.length >= 8 &&
    body.length <= 120 &&
    insideBox(context)
  ) {
    const more = continuation(context, line, 2);
    return {
      kind: "NOTE",
      label: null,
      number: null,
      title: [body, ...more.map(text)].join(" "),
      extent: "until-boundary",
      lines: 1 + more.length,
      confidence: { pattern: 0.8, typography: 0.85 },
      evidence: ["general-interest box title (12.5 pt bold on a panel)"],
      metadata: { box: "interest" },
      closes: ["SUBSECTION", "NOTE"],
    };
  }

  // A subseção (13 pt), em uma ou mais linhas ("Question #1: Does Reducing Class Size Improve / Elementary School Education?").
  if (isMspPlain(line) && Math.abs(size - 13) < 0.8 && body.length >= 3 && body.length <= 120) {
    const more = continuation(context, line, 2);
    return {
      kind: "SUBSECTION",
      label: null,
      number: null,
      title: [body, ...more.map(text)].join(" "),
      extent: "heading",
      lines: 1 + more.length,
      confidence: { pattern: 0.7, typography: 0.9 },
      evidence: ["subheading in 13 pt MundoSans"],
      closes: ["SUBSECTION", "NOTE"],
    };
  }

  // A legenda de figura e de tabela abre o próprio trecho, para o texto do gráfico não grudar no parágrafo vizinho.
  if (isCaption(line) && !insideBox(context)) {
    return {
      kind: "CONTENT",
      label: null,
      number: null,
      title: null,
      extent: "until-boundary",
      lines: 1,
      confidence: { pattern: 0.7, layout: 0.8 },
      evidence: ["figure or table caption"],
      metadata: { legend: /^TABLE/.test(body) ? "tabela" : "figura" },
    };
  }

  // O parágrafo: dentro de uma caixa, o recuo não abre texto novo (a caixa é um item só).
  if (insideBox(context)) return null;
  return paragraphStart(context, ["SECTION", "SUBSECTION", "CHAPTER"]);
}

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "SUBSECTION", "CONTENT", "NOTE", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["SUBSECTION", "CONTENT", "NOTE", "EXERCISE_GROUP", "FIGURE"],
  SUBSECTION: ["CONTENT", "NOTE", "EXERCISE_GROUP", "FIGURE"],
  NOTE: ["FIGURE"],
  EXERCISE_GROUP: ["QUESTION", "FIGURE"],
  QUESTION: ["FIGURE"],
};

export const bookStockWatsonV1: CaptureProfile = {
  id: "book-stock-watson-v1",
  version: 1,
  label: "Stock and Watson — Introduction to Econometrics",
  documentKind: "BOOK",
  description:
    "Introduction to Econometrics (Stock e Watson, 4ª ed., Pearson), PDF digital em inglês: capítulos, seções N.M, subseções, caixas Key Concept, Summary, Key Terms, Review the Concepts, Exercises e Empirical Exercises (a numeração repete entre as listas: a lista é o código da chave), apêndices do capítulo, figuras e tabelas. A prosa vem da camada; a conta que as fontes PearsonMATHPRO estragam vai à visão.",
  kinds: [
    "CHAPTER",
    "SECTION",
    "SUBSECTION",
    "CONTENT",
    "NOTE",
    "EXERCISE_GROUP",
    "QUESTION",
    "FIGURE",
  ],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const pages = Math.max(1, sample.length);
    let sections = 0;
    let concepts = 0;
    let math = 0;
    for (const page of sample) {
      sections += page.lines.filter(
        (line) =>
          isMspPlain(line) && Math.abs(sizeOf(line) - 21) < 1.2 && SECTION_NUMBER.test(text(line)),
      ).length;
      concepts += page.lines.filter(
        (line) => isMspBold(line) && text(line) === "KEY CONCEPT",
      ).length;
      if (
        page.lines.some((line) =>
          line.spans.some((span) => /^PearsonMATHPRO/.test(stripPrefix(span.fontName))),
        )
      )
        math++;
    }
    return {
      score: Math.min(1, (sections * 4 + concepts * 4 + math) / (pages * 2.5)),
      evidence: `${sections} section headings (21 pt), ${concepts} KEY CONCEPT boxes and ${math} pages with PearsonMATHPRO fonts in ${pages} pages`,
    };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  isProtected(line) {
    const body = text(line);
    return (
      (isMspPlain(line) && Math.abs(sizeOf(line) - 21) < 1.2 && SECTION_NUMBER.test(body)) ||
      (isMspBold(line) && body === "KEY CONCEPT")
    );
  },
  decodeSpanText: decodeStockWatsonText,
  zones: zonesOf,
  prepare,

  refineDrafts(drafts, context) {
    const byPage = new Map<number, Graphic[]>();
    for (const g of context.full?.graphics ?? context.doc.graphics)
      (byPage.get(g.pageNumber) ?? byPage.set(g.pageNumber, []).get(g.pageNumber)!).push(g);
    const body = context.doc.style.bodySize;
    const trimmed = drafts.map((draft) =>
      draft.kind === "NOTE" && draft.metadata["keyConcept"] !== undefined
        ? withoutBoxHeader(draft)
        : draft,
    );
    const refined = refineEstat(trimmed, context, {
      profileId: "book-stock-watson-v1",
      visionItem: "estat-sw-item",
      visionText: "estat-sw-text",
      graphicsOf: (page) => byPage.get(page) ?? [],
    });
    return refined.map((draft) => {
      const risky = draft.needsMath ? [] : riskOf(draft.lines as readonly TextLine[], body);
      if (risky.length > 0) {
        return {
          ...draft,
          needsMath: true,
          latex: null,
          evidence: [...draft.evidence, `visão: ${risky.join("; ")}`],
          metadata: { ...draft.metadata, captureNeedsVision: 1 },
        };
      }
      if (draft.needsMath || draft.latex === null) return draft;
      let latex = draft.latex;
      // O número do exercício, sem o ponto final ("2.13 X"), não é conta: o rótulo fica fora da fórmula.
      // O ")" que a fonte de matemática deixa fora do cifrão: "$E(Y$)" vira "$E(Y)$" (só quando o "(" está dentro e não fechou).
      latex = latex.replace(/\$([^$]*?\([^$()]*)\$\)/g, "$$$1)$");
      if (draft.kind === "QUESTION") latex = latex.replace(/^\$(E?\d{1,2}\.\d{1,2}\.?)\s+/, "$1 $");
      if (draft.kind === "NOTE" && draft.metadata["keyConcept"] !== undefined)
        latex = `\\textbf{Key Concept ${String(draft.metadata["keyConcept"])}: ${escapeLatexText(draft.title ?? "")}}\n${latex}`;
      return latex === draft.latex ? draft : { ...draft, latex };
    });
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'The document is Stock and Watson\'s Introduction to Econometrics (digital PDF, English): chapter (CHAPTER), section "N.M" (SECTION), subsection (SUBSECTION), Key Concept box (NOTE), exercise list (EXERCISE_GROUP) and numbered exercise (QUESTION).',
    ),
};
