import type { CaptureProfile, DocumentZone } from "../capture-profile";
import { makeLine, type Graphic, type PageModel, type TextLine, type TextSpan } from "../page";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { makeAnpecProfiles, type AnpecLayout } from "./book-anpec-estatistica-v1";

/**
 * Os livros da **série Questões ANPEC, 5ª edição (2015)** — organização de Cristiane Alkmin J. Schmidt, Elsevier: Estatística,
 * Matemática, Microeconomia, Macroeconomia e Economia Brasileira, todos na mesma diagramação (PDF de Word, A4, 318 páginas
 * no de Estatística).
 *
 * A estrutura é a de sempre da coleção — capítulo, "REVISÃO DE CONCEITOS", "PROVA DE <ano>", "Questão N", itens ⓪ a ④ (que a
 * camada traz como "Ⓞ ① ② ③ ④") e "Resolução:" com "(0) Falsa." por item — e a tipografia é outra: o capítulo abre numa linha
 * "1 Probabilidade" em Tahoma bold de 30 pt (o número em outra fonte), "PROVA DE", "Questão N" e "REVISÃO DE CONCEITOS" são
 * Tahoma bold de 17 pt e "Resolução:" de 15 pt; não há cabeçalho corrido; o texto termina no "Gabarito".
 *
 * **A conta é imagem.** A fórmula em destaque e a fração inline são JPEGs de 96 ppi (1.847 imagens em 276 páginas); só a conta
 * simples ("E(Y | X) = b0 + b1X") vem como texto. `equationImagesAsSymbols` troca cada imagem pequena (até 110 pt de altura) por
 * um trecho ilegível na linha em que ela está: o item ganha `needsMath` e a visão lê o recorte do item (que traz a imagem),
 * como em qualquer livro cuja camada não explica a conta. A imagem maior (gráfico, esquema) continua figura.
 */

const EQUATION_MAX_HEIGHT = 200;
const MIN_SIDE = 3;

const overlap = (a: { readonly y0: number; readonly y1: number }, b: { readonly y0: number; readonly y1: number }): number => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** As imagens da mesma conta (os dois lados do sinal, as linhas empilhadas de uma conta) viram um retângulo só. */
function mergeRects(images: readonly Graphic[]): Rect[] {
  const rects: Rect[] = [];
  for (const image of [...images].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const near = rects.find((rect) => {
      const sameRow = overlap(rect, image) >= 0.5 * Math.min(rect.y1 - rect.y0, image.y1 - image.y0) && image.x0 - rect.x1 <= 12 && rect.x0 - image.x1 <= 12;
      const stacked = image.y0 - rect.y1 <= 4 && image.y0 >= rect.y0 && Math.min(rect.x1, image.x1) - Math.max(rect.x0, image.x0) > 0;
      return sameRow || stacked;
    });
    if (near) {
      near.x0 = Math.min(near.x0, image.x0);
      near.y0 = Math.min(near.y0, image.y0);
      near.x1 = Math.max(near.x1, image.x1);
      near.y1 = Math.max(near.y1, image.y1);
    } else rects.push({ x0: image.x0, y0: image.y0, x1: image.x1, y1: image.y1 });
  }
  return rects;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 15;
};

/**
 * Troca as imagens de conta (pequenas) por um trecho ilegível na linha de texto em que estão — ou numa linha própria, quando
 * estão sozinhas (a fórmula em destaque) —, e tira-as dos gráficos da página, para a figura não as tomar por desenho.
 */
export function equationImagesAsSymbols(pages: readonly PageModel[]): readonly PageModel[] {
  return pages.map((page): PageModel => {
    const images = page.graphics.filter((g) => g.kind === "image" && g.y1 - g.y0 <= EQUATION_MAX_HEIGHT && g.y1 - g.y0 >= MIN_SIDE && g.x1 - g.x0 >= MIN_SIDE);
    if (images.length === 0) return page;
    const rects = mergeRects(images);
    const body = median(page.lines.filter((line) => line.text.trim().length > 12).map((line) => line.size));

    const lines: TextLine[] = [...page.lines];
    const standalone: { readonly rect: Rect; readonly line: TextLine }[] = [];
    const symbolOf = (rect: Rect, mate: TextLine | undefined): TextSpan => {
      const size = mate?.size ?? body;
      return {
        text: UNREADABLE_SYMBOL,
        x0: rect.x0,
        x1: rect.x1,
        y0: rect.y0,
        y1: rect.y1,
        baseline: mate ? (mate.spans[0]?.baseline ?? rect.y1 - 0.25 * size) : rect.y1 - 0.25 * size,
        size,
        fontName: mate?.spans[0]?.fontName ?? "Tahoma",
        bold: false,
        italic: false,
        math: true,
      };
    };

    for (const rect of rects) {
      let best = -1;
      let bestOverlap = 0;
      lines.forEach((line, index) => {
        if (line.text.trim() === "" || line.text.trim() === UNREADABLE_SYMBOL) return;
        const common = overlap(line, rect);
        if (common >= 0.4 * Math.min(line.y1 - line.y0, rect.y1 - rect.y0) && common > bestOverlap) {
          best = index;
          bestOverlap = common;
        }
      });
      const mate = best >= 0 ? lines[best] : undefined;
      const symbol = symbolOf(rect, mate);
      if (mate !== undefined) {
        const spans = [...mate.spans, symbol];
        lines[best] = makeLine(page.pageNumber, best, spans, {
          x0: Math.min(mate.x0, rect.x0),
          y0: Math.min(mate.y0, rect.y0),
          x1: Math.max(mate.x1, rect.x1),
          y1: Math.max(mate.y1, rect.y1),
        });
      } else {
        standalone.push({ rect, line: makeLine(page.pageNumber, 0, [symbol], rect) });
      }
    }

    // As linhas próprias entram na ordem da página: antes da primeira linha que começa mais abaixo.
    for (const { rect, line } of standalone.sort((a, b) => a.rect.y0 - b.rect.y0)) {
      const at = lines.findIndex((other) => other.y0 > rect.y0 + 1);
      lines.splice(at < 0 ? lines.length : at, 0, line);
    }

    const used = new Set(images);
    return {
      ...page,
      lines: lines.map((line, index) => ({ ...line, id: `p${page.pageNumber}-l${index}` })),
      graphics: page.graphics.filter((g) => !used.has(g)),
    };
  });
}

const isTahomaBold = (line: { readonly spans: readonly { readonly fontName: string }[] }): boolean => line.spans.some((span) => /Tahoma-Bold/i.test(span.fontName));

/** "1 Probabilidade": o número e o título numa linha só, em corpo de 30 pt. */
const OPENING = /^(\d)\s+(\S.*)$/;
const openingText = (line: { readonly text: string; readonly size: number }): RegExpExecArray | null => (line.size >= 28 ? OPENING.exec(line.text.replace(/\s+/g, " ").trim()) : null);

function zones5ed(pages: readonly PageModel[]): DocumentZone[] {
  const zones: DocumentZone[] = [];
  const first = pages[0]?.pageNumber ?? 1;
  const opening = pages.find((page) => page.lines.some((line) => openingText(line) !== null));
  if (opening && opening.pageNumber > first) zones.push({ label: "Capa e apresentação", from: first, skip: true });
  if (opening) zones.push({ label: "Texto principal", from: opening.pageNumber });
  const back = pages.find((page) => opening !== undefined && page.pageNumber > opening.pageNumber && page.lines.slice(0, 4).some((line) => line.size >= 28 && /^Gabarito$/.test(line.text.trim())));
  if (back) zones.push({ label: "Gabarito, referências e anexo", from: back.pageNumber, skip: true });
  return zones;
}

/** O layout de um livro da série: o assunto e as ids do perfil mudam; a tipografia é a mesma nos cinco. */
export function anpecLayout5ed(subject: string, slug: string): AnpecLayout {
  return {
    questionsId: `book-anpec-${slug}-5ed-v1`,
    answersId: `book-anpec-${slug}-5ed-respostas-v1`,
    label: `Questões ANPEC: ${subject} (5ª ed.)`,
    subject,
    description: `As provas da ANPEC de ${subject} com a teoria e a resolução de cada questão (série Questões ANPEC, 5ª edição, Elsevier), em PDF digital: o capítulo, a "Revisão de Conceitos", a prova do ano, a questão numerada e cada item (⓪ a ④), que vira subquestão. A conta em imagem é lida pela visão; a resolução é lida pela varredura de respostas.`,
    answersDescription: `A "Resolução:" de cada questão das provas da ANPEC de ${subject} (5ª edição): lida pelo grupo "<ano>.<capítulo>" e pelo número da questão, e gravada, na aprovação, como a Resposta da questão já aprovada (o item "(0) Falsa." vira o "a)" da questão). Rode sobre as mesmas páginas do livro.`,
    isBold: isTahomaBold,
    chapterOpening: (line, peek) => {
      const found = openingText(line);
      if (!found || !isTahomaBold(line)) return null;
      const title = [found[2]!];
      for (let offset = 1; offset <= 2; offset++) {
        const next = peek(offset);
        if (!next || next.size < 28 || next.size > 32 || !isTahomaBold(next)) break;
        title.push(next.text.replace(/\s+/g, " ").trim());
      }
      return { number: found[1]!, title: title.join(" "), extraLines: title.length - 1 };
    },
    isOpeningLine: (line) => line.size >= 28 && (OPENING.test(line.text.replace(/\s+/g, " ").trim()) || (isTahomaBold(line) && /^[a-zà-ú]/i.test(line.text.trim()))),
    zones: zones5ed,
    // Sem cabeçalho corrido nem nota de rodapé em outra fonte: nada sai do texto do item.
    furniture: () => false,
    prepare: equationImagesAsSymbols,
    protectAll: true,
    reboxAfterHeading: true,
    answersAsSolution: true,
  };
}

const estatistica = makeAnpecProfiles(anpecLayout5ed("Estatística", "estatistica"));
export const bookAnpecEstatistica5edV1: CaptureProfile = estatistica.book;
export const bookAnpecEstatistica5edRespostasV1: CaptureProfile = estatistica.answers;
