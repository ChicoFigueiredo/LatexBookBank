import type { CaptureProfile, DocumentZone } from "../capture-profile";
import type { PageModel, TextSpan } from "../page";
import type { ScanKind } from "../proposal";
import { buildAlglinItems, rectOf, type AlglinContext, type AlglinDialect, type AlglinEvent, type AlglinOpening } from "./alglin-teo-kit";
import type { FigureCaption } from "./digital-figures";
import { semanticPrompt } from "./semantic-prompt";
import { renderFeynmanBand } from "./feynman-layout";

/**
 * `book-feynman-licoes-v1` — *Lições de Física de Feynman*, vols. I a III, edição em português (Bookman, 2008), PDF composto
 * em fotolito: a camada de texto traz a prosa e as variáveis do texto corrido (itálico, índices, letras gregas da fonte
 * `Symbol`), mas a **equação em destaque é uma imagem** (bitmap de 300 dpi), com o número "(19.3)" como texto à direita.
 *
 * O livro, como o PDF o entrega (595 × 794 pt):
 *
 *     N / Título               abertura do capítulo: o número (14 pt itálico, no alto à esquerda) e o título (14 pt itálico, a 92 pt)
 *     N–M  Título              seção: negrito de 10 pt, número e título na mesma linha
 *     parágrafos               Times de 9,5 pt, uma coluna de 323 pt: nas páginas pares de 48 a 371, nas ímpares de 231 a 554
 *     [imagem]  (N.M)          equação em destaque: a imagem sozinha na linha e o número à direita
 *     Figura N–M  legenda      desenho na coluna de margem (a outra metade da página), com a legenda em Futura de 8 pt
 *     Tabela N–M               legenda em negrito, filetes e quadro
 *
 * Não há exercícios, definições ou exemplos rotulados: o livro é teoria corrida. Cada parágrafo é um `CONTENT`; a equação em destaque é
 * um `CONTENT` à parte (lido pela visão), a figura é `FIGURE` com a legenda, e a tabela é uma figura inteira. A nota de rodapé, o cabeçalho
 * corrente e o índice remissivo não entram. O símbolo-imagem no meio de uma frase (⟨N⟩, uma barra) manda a faixa à visão.
 *
 * **A chave estável**: `CHAPTER:N`, `SECTION:N-M`, `EQUATION:N.M` (a equação numerada), `CONTENT:<página>:<ordem>`, `FIGURE:p<página>:<y>`.
 */

const SECTION = /^(\d{1,2})\s*[–-]\s*(\d{1,2})\s+(\S.*)$/;
const EQUATION_NUMBER = /^\(\d{1,2}[.–-]\d{1,3}\)$/;
const INDEX_REF = /\d{1,2}[-–]\d{1,3}(?:[,;]|\s+ff|\s*$)/;

const textOf = (s: TextSpan): string => s.text.replace(/\s+/g, " ").trim();
const live = (page: PageModel): TextSpan[] => page.lines.flatMap((line) => line.spans).filter((s) => s.text.trim() !== "");
const isBold = (s: TextSpan): boolean => s.bold || /Bold/.test(s.fontName);
const isFutura = (s: TextSpan): boolean => /Futura/i.test(s.fontName);

/** As margens da coluna de texto: as páginas pares têm o corpo à esquerda (48–371), as ímpares à direita (231–554). */
export function columnOf(page: PageModel): { left: number; right: number } {
  const long = live(page).filter((s) => s.size >= 9 && s.size <= 10 && s.baseline > 70 && s.x1 - s.x0 >= 150 && !isFutura(s));
  const left = long.length === 0 ? 48 : Math.min(...long.map((s) => s.x0));
  return left > 150 ? { left: 231, right: 554 } : { left: 48, right: 371 };
}

function openingOf(_page: PageModel, spans: readonly TextSpan[]): AlglinOpening | null {
  const number = spans.find((s) => s.size >= 13.5 && s.size <= 14.5 && /^l?\d{1,2}$/.test(textOf(s)) && s.baseline < 65 && s.x0 < 70);
  if (!number) return null;
  const title = spans.filter((s) => s.size >= 13.5 && s.size <= 14.5 && s.baseline > 75 && s.baseline < 135 && textOf(s) !== "").sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  if (title.length === 0) return null;
  const text = title.map(textOf).join(" ").replace(/\s+/g, " ").trim();
  // O "1" que a camada traz como "l" ("l6" no lugar de "16").
  return { number: textOf(number).replace(/^l/, "1"), title: text, spans: [number, ...title], rect: rectOf([number, ...title]) };
}

/** A página do índice remissivo: quase toda linha termina em referência "27-7, 27-8" ou "8-8 ff". */
function isIndexPage(page: PageModel): boolean {
  const lines = page.lines.filter((line) => line.text.trim() !== "" && line.y0 > 60);
  if (lines.length < 20) return false;
  return lines.filter((line) => INDEX_REF.test(line.text.normalize("NFC").trim())).length >= lines.length * 0.4;
}

export function zonesOf(pages: readonly PageModel[]): DocumentZone[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const opener = sorted.find((page) => openingOf(page, page.lines.flatMap((line) => line.spans)) !== null);
  if (!opener) return [];
  const zones: DocumentZone[] = [];
  const first = sorted[0]!.pageNumber;
  if (opener.pageNumber > first) zones.push({ label: "Capa, prefácio e sumário", from: first, skip: true });
  zones.push({ label: "Texto", from: opener.pageNumber });
  const index = sorted.find((page) => page.pageNumber > opener.pageNumber + 20 && isIndexPage(page));
  if (index) zones.push({ label: "Índice remissivo", from: index.pageNumber, skip: true });
  return zones;
}

function classify(context: AlglinContext): AlglinEvent | null {
  const { band, plain, first, next } = context;
  if (!isBold(first) || first.size < 9.8 || first.size > 10.3) return null;
  const m = SECTION.exec(plain.normalize("NFC"));
  if (!m) return null;
  // O título que passa para a segunda linha: negrito de 10 pt recuado, sem número.
  const more = next[0];
  const continues = more !== undefined && more.size >= 9.8 && more.size <= 10.3 && more.spans.every((s) => isBold(s) || textOf(s) === "") && !SECTION.test(plainText(more.spans)) && more.y0 - band.y1 < 8;
  return { t: "section", level: "SECTION", number: `${m[1]}-${m[2]}`, title: m[3]!.replace(/\s+/g, " "), ...(continues ? { extraBands: 1 } : {}) };
}

const plainText = (spans: readonly TextSpan[]): string => spans.map(textOf).join(" ").trim();

/** O "Figura 19–2" em Futura médio e o texto da legenda em Futura leve, nas linhas de baixo. */
function captionsOf(_page: PageModel, spans: readonly TextSpan[]): FigureCaption[] {
  const futura = spans.filter((s) => isFutura(s) && textOf(s) !== "");
  const out: FigureCaption[] = [];
  for (const label of futura.filter((s) => /^(?:Figura|FIGURA)\s+\d{1,2}\s*[–-]\s*\d{1,3}/.test(textOf(s)) && s.size >= 7)) {
    const text: TextSpan[] = [];
    let baseline = label.baseline;
    for (let guard = 0; guard < 8; guard++) {
      const row = futura.filter((s) => s !== label && !text.includes(s) && Math.abs(s.baseline - baseline) <= 1.5 && s.x0 >= label.x0 - 2 && s.x0 <= label.x0 + 320).sort((a, b) => a.x0 - b.x0);
      if (row.length === 0) {
        const below = futura.find((s) => s.baseline > baseline + 6 && s.baseline <= baseline + 13 && Math.abs(s.x0 - label.x0) <= 3 && !text.includes(s));
        if (!below) break;
        baseline = below.baseline;
        continue;
      }
      text.push(...row);
      baseline = Math.max(...row.map((s) => s.baseline)) + (row.some((s) => s.baseline > baseline) ? 0 : 0);
      const next = futura.find((s) => s.baseline > baseline + 6 && s.baseline <= baseline + 13 && s.x0 >= label.x0 - 2 && s.x0 <= label.x0 + 30 && !text.includes(s));
      if (!next) break;
      baseline = next.baseline;
    }
    const all = [label, ...text];
    out.push({
      label: textOf(label).replace(/\s*[–-]\s*/, "–"),
      text: text.length === 0 ? null : text.map(textOf).join(" ").replace(/\s+/g, " ").trim(),
      rect: rectOf(all),
    });
  }
  return out;
}

/** A tabela: "Tabela 2–1" em negrito, o título e o quadro entre filetes; a figura vai da legenda ao último filete. */
function tablesOf(page: PageModel, spans: readonly TextSpan[], column: { readonly left: number; readonly right: number }): { rect: { x0: number; y0: number; x1: number; y1: number }; caption: FigureCaption }[] {
  const captions = spans.filter((s) => isBold(s) && s.size >= 10 && s.size <= 11 && /^Tabela\s+\d{1,2}\s*[–-]\s*\d{1,3}/.test(textOf(s)));
  const rules = page.graphics.filter((g) => g.kind === "drawing" && g.y1 - g.y0 <= 2 && g.x1 - g.x0 >= 0.6 * (column.right - column.left) && g.x0 >= 40 && g.x1 <= 562).sort((a, b) => a.y0 - b.y0);
  return captions.flatMap((caption) => {
    const below = rules.filter((r) => r.y0 > caption.y1);
    const chain: typeof rules = [];
    let at = caption.y1;
    for (const rule of below) {
      if (rule.y0 - at > (chain.length === 0 ? 45 : 260)) break;
      chain.push(rule);
      at = rule.y1;
    }
    // Sem os filetes (a tabela que continua na outra página, ou o quadro desenhado numa caixa): vai até o último desenho ou a última
    // linha que não é prosa corrida (de largura quase total) logo depois da legenda.
    let bottom = chain.length >= 2 ? chain.at(-1)!.y1 : null;
    let sideX: { x0: number; x1: number } | null = chain.length >= 2 ? { x0: Math.min(...chain.map((r) => r.x0)), x1: Math.max(...chain.map((r) => r.x1)) } : null;
    if (bottom === null) {
      const box = page.graphics.filter((g) => (g.kind === "drawing" || g.kind === "image") && g.y0 >= caption.y1 - 4 && g.y0 - caption.y1 <= 40 && g.y1 - g.y0 > 10 && g.x0 >= 40 && g.x1 <= 562).sort((a, b) => b.y1 - a.y1)[0];
      if (box) {
        bottom = box.y1;
        sideX = { x0: Math.min(box.x0, caption.x0) - 4, x1: Math.max(box.x1, caption.x1) + 4 };
      }
    }
    if (bottom === null) return [];
    const title = spans.filter((s) => isBold(s) && s.size >= 9 && s.size < 10 && s.baseline > caption.baseline && s.baseline <= caption.baseline + 24 && textOf(s) !== "");
    return [
      {
        rect: { x0: Math.min(sideX!.x0, caption.x0), y0: caption.y0 - 2, x1: Math.max(sideX!.x1, caption.x1), y1: bottom + 2 },
        caption: {
          label: textOf(caption).replace(/\s*[–-]\s*/, "–"),
          text: title.length === 0 ? null : title.sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0).map(textOf).join(" ").replace(/\s+/g, " ").trim(),
          rect: rectOf([caption, ...title]),
        },
      },
    ];
  });
}

/** O trecho que nunca é corpo: a legenda e os rótulos da figura (Futura), a nota de rodapé e a lista de seções da abertura. */
const isSide = (s: TextSpan, page: PageModel): boolean => {
  if (isFutura(s)) return true;
  // A nota de rodapé: Times de 8 pt no pé da página.
  if (s.size <= 8.3 && /Times/.test(s.fontName) && s.baseline >= 690) return true;
  // O sumário do capítulo, na margem da página de abertura: negrito e romano de 9 pt fora da coluna de texto.
  const column = columnOf(page);
  if (s.size >= 8.8 && s.size <= 9.2 && (s.x0 > column.right + 4 || s.x1 < column.left - 4) && s.baseline < 330) return true;
  return false;
};

export const FEYNMAN: AlglinDialect = {
  code: "feynman",
  lang: { words: [], linking: "" },
  headerBaseline: 60,
  left: 48,
  right: 371,
  indent: 12,
  geometry: true,
  proseFont: /Times-Roman$/,
  zones: zonesOf,
  opening: openingOf,
  isSide,
  classify,
  layout: columnOf,
  equationImages: { maxHeight: 29.9, label: EQUATION_NUMBER },
  equationBands: true,
  renderBand: renderFeynmanBand,
  captionsOf,
  tablesOf,
  spansParagraphs: () => false,
  prompts: { item: "feynman-teoria", teoria: "feynman-teoria", exemplo: "feynman-teoria", equacao: "feynman-equacao" },
  digitalGuard: false,
  figure: { minWidth: 36, minHeight: 30, maxWidth: 330 },
  answerless: true,
};

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER"],
  CHAPTER: ["SECTION", "CONTENT", "FIGURE"],
  SECTION: ["CONTENT", "FIGURE"],
};

export const bookFeynmanLicoesV1: CaptureProfile = {
  id: "book-feynman-licoes-v1",
  version: 1,
  label: "Feynman — Lições de Física (vols. I a III)",
  documentKind: "BOOK",
  description:
    'Lições de Física de Feynman, Leighton e Sands, em português (Bookman): capítulos "N / Título", seções "N–M Título" em negrito, parágrafos de teoria, equações em destaque que o PDF traz como imagem (lidas pela visão) com o número "(N.M)", figuras com legenda na coluna de margem e tabelas. Sem exercícios. A prosa e as variáveis do texto vêm da camada de texto; o símbolo-imagem no meio da frase manda a faixa à visão.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "FIGURE"],
  settings: { defaultQuestionType: "DISCURSIVE", emitContent: true, autoAcceptThreshold: 0.85 },

  score(sample) {
    const paginas = Math.max(1, sample.length);
    let aberturas = 0;
    let secoes = 0;
    let equacoes = 0;
    for (const page of sample) {
      for (const line of page.lines) {
        const text = line.text.normalize("NFC").trim();
        const first = line.spans.find((s) => s.text.trim() !== "");
        if (line.size >= 13.5 && line.size <= 14.5 && /^\d{1,2}$/.test(text) && line.y1 < 70) aberturas++;
        else if (first && isBold(first) && first.size >= 9.8 && first.size <= 10.3 && SECTION.test(text)) secoes++;
        else if (EQUATION_NUMBER.test(text)) equacoes++;
      }
    }
    return {
      score: Math.min(1, (aberturas * 4 + secoes * 2 + equacoes) / (paginas * 1.2)),
      evidence: `${aberturas} aberturas de capítulo, ${secoes} seções "N–M" e ${equacoes} equações numeradas em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,
  canContain: (parent, child) => (CONTAINS[parent ?? "ROOT"] ?? []).includes(child),
  singleColumn: true,
  zones: zonesOf,
  buildItems: (pages) => buildAlglinItems(pages, FEYNMAN),

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é o Lições de Física de Feynman, em português: capítulo (CHAPTER), seção "N–M" (SECTION) e parágrafos de teoria (CONTENT). Não tem exercícios.',
    ),
};
