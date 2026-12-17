import type { AnchorMatch, CaptureProfile, DocumentZone, DraftItem, WalkContext } from "../capture-profile";
import { marginMarkGraphics } from "../margin-marks";
import type { PageModel } from "../page";
import type { ScanKind } from "../proposal";
import { rekey } from "./estat-kit-morgado-ross";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-hill-econometrics-v1` — *Principles of Econometrics*, 3ª ed., de R. Carter Hill, William E. Griffiths e Guay C. Lim
 * (Wiley), 609 páginas **só imagem** (150 ppi): o app reconhece o texto (ADR 0014) e a camada serve só à estrutura.
 *
 * O livro, como o OCR o entrega:
 *
 *     Chapter                abertura de capítulo (17 pt) e o título em 2 linhas (21 pt); o número é um desenho, que a camada perde:
 *                            vem da sequência (os títulos, do sumário). "Appendix" (39 pt) abre os apêndices A, B e C.
 *     N.k Exercises          o bloco de exercícios do capítulo (13 pt), com "N.k.1 PROBLEMS" e "N.k.2 COMPUTER EXERCISES"
 *                            (o número segue de um para o outro). Nos apêndices: "A.5", "B.6", "C.10".
 *     Appendix NA …          apêndice do capítulo, depois dos exercícios (fecha o bloco).
 *
 * **O número do exercício** está na margem esquerda ("5.8", "4.11*"), pequeno e em cinza claro, e o OCR o perde quase sempre;
 * além disso o exercício pode abrir em "(a)". A tinta não perde: `marginMarkGraphics` acha cada número pela página renderizada
 * (o `color-tab` do perfil), e o exercício começa na linha que tem uma marca à esquerda. O número impresso é a sequência
 * dentro do capítulo, **conferida pela visão**: o recorte do exercício leva a margem, a visão escreve o número na primeira
 * linha, e o script de aplicação compara com a sequência (diferente: revisão da captura, e a Resposta nunca é ligada).
 *
 * **A chave estável**: `CHAPTER:<n>` (apêndice: `A`, `B`, `C`), `GROUP:<N.k>` ("5.7"), `QUESTION:<N.k>:<n>` em que `n` é o número do
 * exercício dentro do capítulo ("5.7" e 8 é o exercício 5.8). O rótulo da questão é "8." e o número impresso ("5.8") fica em
 * `metadata.printed` (como no Ross). As partes `(a)`, `(b)` não são itens da captura: a divisão em subquestões é a de sempre (ADR 0012).
 *
 * As respostas do Apêndice D (os exercícios marcados com `*`) estão em `book-hill-respostas-v1`.
 */

const CHAPTER_TITLES: Readonly<Record<string, string>> = {
  "1": "An Introduction to Econometrics",
  "2": "The Simple Linear Regression Model",
  "3": "Interval Estimation and Hypothesis Testing",
  "4": "Prediction, Goodness-of-Fit, and Modeling Issues",
  "5": "The Multiple Regression Model",
  "6": "Further Inference in the Multiple Regression Model",
  "7": "Nonlinear Relationships",
  "8": "Heteroskedasticity",
  "9": "Dynamic Models, Autocorrelation and Forecasting",
  "10": "Random Regressors and Moment Based Estimation",
  "11": "Simultaneous Equations Models",
  "12": "Nonstationary Time-Series Data and Cointegration",
  "13": "Vector Error Correction and Vector Autoregressive Models",
  "14": "Time-Varying Volatility and ARCH Models",
  "15": "Panel Data Models",
  "16": "Qualitative and Limited Dependent Variable Models",
  "17": "Writing an Empirical Research Report, and Sources of Economic Data",
  A: "Review of Math Essentials",
  B: "Review of Probability Concepts",
  C: "Review of Statistical Inference",
};

/** A seção "N.k Exercises" de cada capítulo (do sumário): é o grupo, e é por ela que as respostas do Apêndice D o acham. */
export const EXERCISE_SECTION: Readonly<Record<string, string>> = {
  "2": "2.8", "3": "3.6", "4": "4.5", "5": "5.7", "6": "6.9", "7": "7.6", "8": "8.5", "9": "9.8", "10": "10.5", "11": "11.8",
  "12": "12.6", "13": "13.5", "14": "14.5", "15": "15.6", "16": "16.8", "17": "17.4", A: "A.5", B: "B.6", C: "C.10",
};

const squash = (text: string) => text.replace(/\s+/g, " ").trim();
/** "5.7 Exercises", e o que o OCR faz dele: "11.8" vira "‘1.8", "Exercises’®". */
/** "5.7 Exercises"; no capítulo 8 o OCR perdeu o número e a camada só tem "Exercises" (11 pt ou mais). */
const GROUP_TITLE = /^\W{0,2}(?:([A-C]|\d{0,2})\s?[.:]\s?(\d{1,2})\s+)?Exercises\W{0,4}$/i;
const SUBHEAD = /^(?:\W?\d{1,2}[.:]\d{1,2}[.:]\d\W?\s*)?(?:PROBLEMS|Problems|COMPUTER\s+EXERCISES|Computer\s+Exercises)\W*$|^\W?\d{1,2}[.:]\d{1,2}[.:]\d\W?\s+\S+\s+EXERCISES\W*$/i;
/** "Chapter", "Chapter 2", "Chapter 1 0" (o OCR parte o número) e "apter 14" (o C se perde): a abertura em corpo de título. */
const CHAPTER_OPENER = /^C?hapter\b|^apter\b/i;
const CHAPTER_APPENDIX = /^Appendix\s+(\d{1,2}[A-F])\s+(\S.*)$/;

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "FIGURE"],
  CHAPTER: ["SECTION", "EXERCISE_GROUP", "FIGURE"],
  SECTION: ["FIGURE"],
  EXERCISE_GROUP: ["EXERCISE", "FIGURE"],
  EXERCISE: ["FIGURE"],
};

const chapterOf = (context: WalkContext): string => [...context.open].reverse().find((element) => element.kind === "CHAPTER")?.number ?? "0";

/** A nota de rodapé: corpo abaixo de 95% do mediano da página, no pé dela (y > 790 pt de 842; o 8.8 abre em y = 784): um exercício que abre ali (o 8.4) tem corpo normal. */
const FOOTNOTE_RATIO = 0.95;
const FOOTNOTE_Y = 790;

/** Onde o corpo do texto começa nesta página (o quartil de baixo dos começos de linha): o número do exercício fica à esquerda dele ou no começo dele. */
function pageLeftOf(context: WalkContext, quantile = 0.25): number {
  const { line } = context;
  const lefts = context.doc.lines.filter((other) => other.pageNumber === line.pageNumber && other.text.trim().length >= 20).map((other) => other.x0).sort((a, b) => a - b);
  return lefts.length > 0 ? lefts[Math.floor(lefts.length * quantile)]! : line.x0;
}

/** A marca de número na margem desta linha: a que está à esquerda dela, na mesma altura. */
function markOf(context: WalkContext) {
  const { line } = context;
  const mid = (line.y0 + line.y1) / 2;
  // O número pode ser o começo da própria linha ("12.1 (a) Consider…": na página ímpar ele fica na altura do corpo do texto, e o OCR
  // o junta ao enunciado): a marca então começa onde a linha começa, e só vale se a linha abre por um número.
  const pageLeft = pageLeftOf(context);
  const own = /^\W{0,2}(?:\d{1,2}|[A-C])\s?[.:]\s?\d{1,2}/.test(line.text.trim()) || leadsWithJunkNumber(line.text.trim(), line.x0, line.y0, pageLeftOf(context, 0.5));
  // O número do exercício fica na margem ou no começo do corpo do texto, nunca no meio dele: o sinal de soma de uma equação que o
  // OCR leu como "A" tem a tinta de um número, mas está dentro do corpo (à direita da linha mais à esquerda da página).
  return context.doc.graphics.find((graphic) => graphic.kind === "color-tab" && graphic.pageNumber === line.pageNumber && graphic.x0 <= pageLeft + 10 && graphic.x0 <= line.x0 + (own ? 4 : -4) && graphic.x1 <= line.x0 + (own ? 34 : 24) && Math.abs((graphic.y0 + graphic.y1) / 2 - mid) <= 8) ?? null;
}

/**
 * O número impresso do exercício, quando o OCR o leu como lixo no começo da linha ("*.9*", "~!0", "2.8@", "2.11"): a linha
 * começa na margem (x até 62; o corpo do exercício fica em 78 ou mais) e o primeiro trecho tem sinal que não é de letra.
 * A tinta não marca esse caso, porque o texto da camada "cobre" o número.
 */
export function leadsWithJunkNumber(text: string, x0: number, y0 = 100, bodyLeft = 78): boolean {
  // O corpo do exercício começa em `bodyLeft` (a mediana dos começos de linha: 78 nas páginas comuns, 100 ou mais nas de margem larga,
  // onde o número impresso fica uns 30 pontos antes dele): na página larga a linha que começa no número ("~ 18* Reconsider") vale até 76.
  if (x0 > Math.max(62, Math.min(bodyLeft - 20, 76))) return false;
  // A cabeça corrente ("42 THE SIMPLE LINEAR REGRESSION MODEL"): o número de página não é número de exercício.
  if (y0 < RUNNING_HEAD_Y) return false;
  // A nota de rodapé ("* One reference you might consider…") começa com o sinal da nota, no pé da página.
  if (y0 > FOOTNOTE_Y) return false;
  const [token = "", ...rest] = text.split(/\s+/);
  if (token.length === 0 || token.length > 6) return false;
  if (/[A-Za-z]{3}/.test(token) || !/[^A-Za-z]/.test(token)) return false;
  if (/^\(?[a-z]\)/.test(token)) return false;
  // Só dígitos ("0 otherwise." do enunciado do 7.2) é número lido certo, não lixo: o que o OCR lê certo vale pelo READ_NUMBER ("N.k").
  if (/^\d+$/.test(token)) return false;
  // O lixo é o número da margem mal lido: sem letra ("x," do fim de uma fórmula não é) e sem ano ("2005." que abre uma linha de continuação).
  if (/\p{L}/u.test(token) || /\d{3}/.test(token)) return false;
  return rest.join(" ").length >= 8 || /^\d{1,2}\.\d{1,2}\*?$/.test(token);
}

/** Acima disto (em pontos) a linha é cabeça corrente ou número de página, nunca exercício. */
const RUNNING_HEAD_Y = 42;

/** "2.1 Consider", "4.11* The": o número impresso que o OCR leu certo no começo da linha. */
const READ_NUMBER = /^\W{0,2}(\d{1,2}|[A-C])\s?[.:]\s?(\d{1,2})\s?\*?\W{0,2}\s+\S/;

function classify(context: WalkContext): AnchorMatch | null {
  const { line } = context;
  const text = squash(line.text.normalize("NFC"));

  // "Chapter" (17 pt) e o título logo abaixo (21 pt, até 3 linhas).
  if (CHAPTER_OPENER.test(text) && text.length <= 14 && line.size >= 15 && line.y0 < 90) {
    const title: string[] = [];
    for (let offset = 1; offset <= 3; offset++) {
      const next = context.peek(offset);
      if (!next || next.pageNumber !== line.pageNumber || next.size < 17 || next.y0 - line.y0 > 170) break;
      title.push(squash(next.text));
    }
    const previous = context.lastSibling("CHAPTER");
    const sequence = previous?.number && /^\d+$/.test(previous.number) ? Number.parseInt(previous.number, 10) + 1 : 1;
    const code = String(sequence);
    return {
      kind: "CHAPTER",
      label: `Chapter ${code}`,
      number: code,
      title: CHAPTER_TITLES[code] ?? (title.join(" ") || `Chapter ${code}`),
      extent: "heading",
      lines: 1 + title.length,
      confidence: { pattern: 0.95, typography: 0.9, continuity: 0.9 },
      evidence: ['"Chapter" em corpo de título', "o número é a sequência dos capítulos", ...(/\d/.test(text) ? [`a camada leu "${text}"`] : [])],
    };
  }
  const appendix = /^Appendix\s*([A-C])?$/.exec(text);
  if (appendix && line.size >= 28) {
    const seen = context.doc.lines.filter((other) => other.order <= line.order && /^Appendix\s*[A-C]?$/.test(squash(other.text)) && other.size >= 28).length;
    const code = appendix[1] ?? String.fromCharCode(64 + seen);
    return {
      kind: "CHAPTER",
      label: `Appendix ${code}`,
      number: code,
      title: CHAPTER_TITLES[code] ?? `Appendix ${code}`,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.95, typography: 0.95 },
      evidence: ['"Appendix" em corpo de título'],
    };
  }

  const group = GROUP_TITLE.exec(text);
  if (group && line.size >= 11 && !(group[2] === undefined && context.open.some((element) => element.kind === "EXERCISE_GROUP"))) {
    const chapter = chapterOf(context);
    const code = EXERCISE_SECTION[chapter];
    if (code !== undefined) {
      return {
        kind: "EXERCISE_GROUP",
        label: code,
        number: code,
        title: "Exercises",
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.95, typography: 0.85, continuity: group[2] === undefined ? 0.6 : group[2] === code.split(".")[1] ? 0.95 : 0.7 },
        evidence: [`bloco de exercícios do capítulo ${chapter} (${code})`],
        metadata: { chapter },
      };
    }
  }

  const sectionEnd = CHAPTER_APPENDIX.exec(text);
  if (sectionEnd && line.size >= 11 && !line.italic && context.open.some((element) => element.kind === "EXERCISE_GROUP")) {
    return {
      kind: "SECTION",
      label: `Appendix ${sectionEnd[1]}`,
      number: sectionEnd[1]!,
      title: sectionEnd[2]!,
      extent: "heading",
      lines: 1,
      confidence: { pattern: 0.9, typography: 0.8 },
      evidence: ["apêndice do capítulo: fecha o bloco de exercícios"],
    };
  }

  const open = context.open.find((element) => element.kind === "EXERCISE_GROUP");
  if (open && !SUBHEAD.test(text) && !GROUP_TITLE.test(text)) {
    // O enunciado e as partes são prosa; as linhas de tabela e de fórmula que o OCR leu mal (colunas de números) não abrem exercício.
    const prose = (text.match(/\b[A-Za-z]{3,}\b/g) ?? []).length >= 2 && (text.match(/[A-Za-z]/g) ?? []).length >= text.replace(/\s/g, "").length * 0.5;
    // A nota de rodapé (corpo menor que o da página, no pé) começa com o sinal da nota ("° Mroz, T.A."), que tem a cara de um número mal lido.
    const sizes = context.doc.lines.filter((other) => other.pageNumber === line.pageNumber && other.text.trim().length >= 20).map((other) => other.size).sort((a, b) => a - b);
    const footnote = sizes.length > 0 && line.size < sizes[Math.floor(sizes.length / 2)]! * FOOTNOTE_RATIO && line.y0 > FOOTNOTE_Y;
    const mark = prose && !footnote ? markOf(context) : null;
    const junk = prose && !footnote && leadsWithJunkNumber(text, line.x0, line.y0, pageLeftOf(context, 0.5));
    // O OCR leu o número impresso ("2.1 Consider …"): vale quando é deste capítulo e segue o anterior (pular até 2 é o exercício que a tinta perdeu).
    const read = prose ? READ_NUMBER.exec(text) : null;
    const lastNumber = context.lastSibling("EXERCISE")?.number;
    const before = lastNumber ? Number.parseInt(lastNumber, 10) : 0;
    const readK = read !== null && read[1] === chapterOf(context) ? Number.parseInt(read[2]!, 10) : null;
    const readFits = readK !== null && readK > before && readK <= before + 3 && line.x0 <= Math.max(70, pageLeftOf(context) + 40);
    if (mark !== null || junk || readFits) {
      const previous = context.lastSibling("EXERCISE");
      // Duas linhas na mesma altura (o OCR parte a linha em dois trechos) não abrem dois exercícios.
      if (previous && previous.anchor.pageNumber === line.pageNumber && Math.abs((previous.anchor.y0 + previous.anchor.y1) / 2 - (line.y0 + line.y1) / 2) <= 6) return null;
      const number = readFits ? readK! : before + 1;
      const chapter = chapterOf(context);
      return {
        kind: "EXERCISE",
        label: `${number}.`,
        number: String(number),
        title: null,
        extent: "until-boundary",
        lines: 1,
        confidence: { pattern: 0.85, layout: 0.9, continuity: 0.85 },
        evidence: [mark !== null ? "número do exercício na margem (tinta da página)" : readFits ? "número do exercício lido pelo OCR" : "número do exercício lido como lixo no começo da linha", previous ? `segue o ${previous.number}` : "primeiro do bloco"],
        metadata: { printed: `${chapter}.${number}` },
      };
    }
  }
  return null;
}

/** O que sobra da camada antes de começar: a abertura do livro (capa, sumário, prefácio), o Apêndice D em diante (respostas, tabelas, índice). */
export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const first = pages.find((page) => page.lines.some((line) => CHAPTER_OPENER.test(squash(line.text)) && squash(line.text).length <= 14 && line.size >= 15 && line.y0 < 90));
  const back = pages.find((page) => page.pageNumber > (first?.pageNumber ?? 0) + 100 && page.lines.some((line) => /^Appendix\s*D$/.test(squash(line.text)) && line.size >= 28));
  const zones: DocumentZone[] = [];
  const start = pages[0]?.pageNumber ?? 1;
  if (first && first.pageNumber > start) zones.push({ label: "Abertura (capa, créditos, sumário, prefácio)", from: start, skip: true });
  zones.push({ label: "Texto", from: first?.pageNumber ?? start });
  if (back) zones.push({ label: "Apêndice D em diante (respostas, tabelas, índice)", from: back.pageNumber, skip: true });
  return zones;
}

/** Os exercícios levam a margem no recorte (o número está lá): a caixa vai até `LEFT` pontos da borda. */
const LEFT = 36;

export const bookHillEconometricsV1: CaptureProfile = {
  id: "book-hill-econometrics-v1",
  version: 5,
  label: "Hill, Griffiths e Lim — Principles of Econometrics",
  documentKind: "BOOK",
  description:
    'Principles of Econometrics, 3ª ed. (Hill, Griffiths e Lim), só imagem: capítulo, bloco "N.k Exercises" e exercício numerado na margem (o número vem da tinta da página, conferido pela visão), com a chave "capítulo + bloco + número". O texto teórico não é capturado. As respostas do Apêndice D estão em book-hill-respostas-v1.',
  kinds: ["CHAPTER", "SECTION", "EXERCISE_GROUP", "EXERCISE", "FIGURE"],
  singleColumn: true,
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: false, autoAcceptThreshold: 0.85 },
  pixelGraphics: { dpi: 100, analyze: (pixels, page) => marginMarkGraphics(pixels, page as Parameters<typeof marginMarkGraphics>[1]) },

  zones: zonesOf,

  score(sample) {
    const pages = Math.max(1, sample.length);
    let groups = 0;
    for (const page of sample) for (const line of page.lines) if (GROUP_TITLE.test(squash(line.text)) && line.size >= 11) groups++;
    return { score: Math.min(1, (groups * 8) / pages), evidence: `${groups} blocos "N.k Exercises" em ${pages} páginas` };
  },

  classifyLine: classify,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),

  refineDrafts(drafts, context) {
    const widths = new Map(context.pages.map((page) => [page.pageNumber, page.width]));
    const keyed = rekey(drafts, (draft, parent) => {
      if (draft.kind === "CHAPTER") return draft.number === null ? null : `CHAPTER:${draft.number}`;
      if (draft.kind === "SECTION") return draft.number === null ? null : `SECTION:${draft.number}`;
      if (draft.kind === "EXERCISE_GROUP") return draft.number === null ? null : `GROUP:${draft.number}`;
      if (draft.kind === "EXERCISE") return parent?.number != null && draft.number !== null ? `QUESTION:${parent.number}:${draft.number}` : null;
      return null;
    });
    return keyed.map((draft): DraftItem => {
      if (draft.kind !== "EXERCISE") return draft;
      const printed = String(draft.metadata["printed"] ?? "");
      return {
        ...draft,
        needsMath: true,
        latex: null,
        regions: draft.regions.map((region) => {
          const width = widths.get(region.pageNumber);
          if (!width) return region;
          const x = Math.min(region.box.x, LEFT / width);
          return { ...region, box: { ...region.box, x, width: region.box.width + (region.box.x - x) } };
        }),
        evidence: [...draft.evidence, "vision: the exercise number and the math are read from the image"],
        metadata: { ...draft.metadata, visionPrompt: `hill-item:${printed}`, visionReasons: ["number", "math"] },
      };
    });
  },

  isProtected(line) {
    const text = squash(line.text.normalize("NFC"));
    return (CHAPTER_OPENER.test(text) && text.length <= 14 && line.size >= 15 && line.y0 < 90) || (/^Appendix\s*[A-D]?$/.test(text) && line.size >= 28) || (GROUP_TITLE.test(text) && line.size >= 11);
  },

  buildSemanticPrompt: (input) =>
    semanticPrompt(input, 'O documento é o livro Principles of Econometrics (Hill, Griffiths e Lim): capítulo, bloco "N.k Exercises" (EXERCISE_GROUP) e exercício numerado na margem.'),
};
