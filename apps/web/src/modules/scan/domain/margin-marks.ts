import { components, type Component } from "./color-boxes";
import type { Graphic, PagePixels, RawPage } from "./page";

/**
 * O número do exercício na margem, achado pela **tinta** da página renderizada.
 *
 * No *Principles of Econometrics* (Hill, Griffiths e Lim, 3ª ed.) o exercício começa com o número impresso na margem
 * esquerda ("5.8", "4.11*"), pequeno e em cinza claro, e o OCR o perde na maioria das páginas: a camada fica com o
 * enunciado e sem o número, e um exercício que abre em "(a)" nem se distingue da parte (b) do anterior. A tinta não perde.
 * Um componente pequeno, sozinho na faixa da margem, sem texto reconhecido por cima e com uma linha de texto logo à
 * direita, na mesma altura, é o número de um exercício — mesmo gesto da aba vermelha do Baldor (`color-boxes.ts`).
 *
 * O que a análise faz, a `dpi` do perfil:
 *
 * 1. liga os pixels escuros da faixa da margem (`MARGIN_FROM` a `MARGIN_TO` pontos) e acha os componentes conexos;
 * 2. junta os que estão na mesma altura a até `JOIN` pontos (o "5", o ponto, o "8" e o asterisco do mesmo número);
 * 3. fica com o conjunto de 2 componentes ou mais, `MIN_W`–`MAX_W` pontos de largura e `MIN_H`–`MAX_H` de altura;
 * 4. descarta o que o texto da camada já cobre (a primeira coluna de uma tabela, a legenda), exceto o texto que é só um
 *    número ("5.8", que o OCR leu no lugar certo): esse é a marca, e ela sai com a caixa do texto;
 * 5. exige uma linha de texto cujo começo esteja a até `REACH` pontos à direita da marca, na mesma altura (±`ROW`);
 * 6. devolve cada marca como `color-tab`, em pontos do PDF (o vocabulário de `page.ts`: o número que abre o item).
 */

/** A afinação da análise: os números de cada livro têm corpo e distância do texto diferentes. O padrão é o do Hill. */
export interface MarginMarkTuning {
  /** A faixa da margem, em pontos do PDF, onde o número pode estar. */
  readonly from: number;
  readonly to: number;
  /** Distância máxima, na horizontal, entre os pedaços do mesmo número. */
  readonly join: number;
  readonly minW: number;
  readonly maxW: number;
  readonly minH: number;
  readonly maxH: number;
  /** A distância máxima da marca ao começo da linha de texto à direita. */
  readonly reach: number;
}

export const HILL_MARKS: MarginMarkTuning = { from: 26, to: 112, join: 8, minW: 6, maxW: 34, minH: 3, maxH: 13, reach: 78 };
/** Maddala: o número ("3.", "12.") é do corpo do texto (7 pt), a 4 a 16 pontos do começo do enunciado. */
export const MADDALA_MARKS: MarginMarkTuning = { from: 30, to: 125, join: 3, minW: 3, maxW: 16, minH: 4, maxH: 10, reach: 22 };

const ROW = 8;
/** A junção curta, para refazer o grupo que ficou largo demais para ser um número. */
const TIGHT_JOIN = 3.5;
/** O número impresso em cinza claro sai da tinta em pedaços de alturas diferentes (o ponto e o 1 de "7.1"): a tolerância vertical para juntá-los. */
const JOIN_Y = 4;
const INK = 234;
/** O alto e o pé da página (cabeça corrente, número da página) não têm exercício. */
const HEAD = 0.045;
const FOOT = 0.965;
/** O OCR leu o número sozinho ("5.8", "4.14"): a marca é a caixa desse trecho. */
const NUMBER_ONLY = /^[\W_]{0,2}(?:(?:\d{1,2}|[A-C])\s?[.:]\s?\d{1,2}|\d{1,2}\s?\.)\s?[*•°]?[\W_]{0,2}$/u;

/** Um trecho curto com sinal que não é letra ("~", "8", "5A", "-.11*") é o OCR lendo mal o próprio número, não texto que o cubra. */
const JUNK = (span: RawPage["spans"][number]): boolean => {
  const text = span.text.trim();
  if (text === "") return true; // um trecho vazio (a camada de OCR tem vários) não é texto: não cobre a marca nem diz onde o texto começa
  if (/^\(\s?\w{1,2}\s?\)$/u.test(text)) return false; // o rótulo "(a)" da parte é texto de verdade
  return span.size < 5 || (text.length <= 5 && /\P{L}/u.test(text));
};

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const spanBox = (span: RawPage["spans"][number]): Box => ({ x0: span.x0, x1: span.x1, y0: span.baseline - span.size * 0.8, y1: span.baseline + span.size * 0.22 });
const overlapArea = (a: Box, b: Box): number => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const areaOf = (box: Box): number => Math.max(0.01, (box.x1 - box.x0) * (box.y1 - box.y0));

export function marginMarkGraphics(pixels: PagePixels, page: Pick<RawPage, "width" | "height" | "spans">, tuning: MarginMarkTuning = HILL_MARKS): Graphic[] {
  const { from: MARGIN_FROM, to: MARGIN_TO, join: JOIN, minW: MIN_W, maxW: MAX_W, minH: MIN_H, maxH: MAX_H, reach: REACH } = tuning;
  const { width: pw, height: ph, data } = pixels;
  const pt = pw / page.width;
  const fromX = Math.max(0, Math.floor(MARGIN_FROM * pt));
  const toX = Math.min(pw, Math.ceil(MARGIN_TO * pt));
  const stripW = toX - fromX;
  if (stripW <= 2) return [];
  const mask = new Uint8Array(stripW * ph);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < stripW; x++) {
      const i = (y * pw + fromX + x) * 4;
      if (data[i]! * 0.3 + data[i + 1]! * 0.59 + data[i + 2]! * 0.11 < INK) mask[y * stripW + x] = 1;
    }
  }
  const toBox = (c: Component): Box => ({ x0: (c.x0 + fromX) / pt, x1: (c.x1 + 1 + fromX) / pt, y0: c.y0 / pt, y1: (c.y1 + 1) / pt });
  const parts = components(mask, stripW, ph)
    .map(toBox)
    .filter((box) => box.x1 - box.x0 <= 14 && box.y1 - box.y0 <= MAX_H && box.y1 - box.y0 >= 1.2 && box.y0 >= page.height * HEAD && box.y1 <= page.height * FOOT);

  // Junta os componentes da mesma altura que estão perto uns dos outros. O grupo que sai largo demais (a primeira letra do
  // enunciado, que cai dentro da faixa quando a página tem o texto mais à esquerda, colou no número) é refeito com a junção
  // curta: entre os pedaços do mesmo número há 1 a 3 pontos; entre o número e a letra, mais.
  const joinParts = (list: readonly Box[], gap: number): Box[] => {
    const out: Box[] = [];
    for (const part of [...list].sort((a, b) => a.x0 - b.x0)) {
      const mid = (part.y0 + part.y1) / 2;
      const into = out.find((group) => mid >= group.y0 - JOIN_Y && mid <= group.y1 + JOIN_Y && part.x0 - group.x1 <= gap);
      if (into) {
        into.x0 = Math.min(into.x0, part.x0);
        into.x1 = Math.max(into.x1, part.x1);
        into.y0 = Math.min(into.y0, part.y0);
        into.y1 = Math.max(into.y1, part.y1);
      } else out.push({ ...part });
    }
    return out;
  };
  // Um trecho de até 3 letras solto, com uma linha de texto à direita na mesma altura ("ay" no lugar de "7.7"), é o OCR lendo mal o próprio número.
  const junk = (span: RawPage["spans"][number]): boolean => {
    if (JUNK(span)) return true;
    const text = span.text.trim();
    if (text.length > 3 || /^\(\s?\w{1,2}\s?\)$/u.test(text)) return false;
    return page.spans.some((other) => other !== span && other.text.trim().length > 3 && Math.abs(other.baseline - span.baseline) <= 3 && other.x0 >= span.x1 + 4 && other.x0 - span.x1 <= 60);
  };
  const spans = page.spans.map((span) => ({ span, box: spanBox(span) }));
  // Onde o texto da linha começa: o que da tinta cai daí em diante é letra do enunciado, não do número.
  const textStart = (group: Box): number => {
    const mid = (group.y0 + group.y1) / 2;
    const starts = spans.filter(({ span, box }) => !junk(span) && box.x0 > group.x0 + 10 && Math.abs((box.y0 + box.y1) / 2 - mid) <= ROW).map(({ box }) => box.x0);
    return starts.length > 0 ? Math.min(...starts) : Number.POSITIVE_INFINITY;
  };
  const groups: Box[] = [];
  for (const joined of joinParts(parts, JOIN)) {
    let group = joined;
    const start = textStart(group);
    if (group.x1 > start - 0.5) {
      const rest = parts.filter((part) => part.x0 >= group.x0 - 0.01 && part.x1 <= group.x1 + 0.01 && (part.y0 + part.y1) / 2 >= group.y0 - 1.5 && (part.y0 + part.y1) / 2 <= group.y1 + 1.5 && part.x0 < start - 0.5);
      const again = joinParts(rest, JOIN);
      if (again.length === 0) continue;
      group = again.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a));
    }
    if (group.x1 - group.x0 <= MAX_W || JOIN <= TIGHT_JOIN) groups.push(group);
    else {
      // Largo demais: a primeira letra do enunciado entrou no grupo. Tira os pedaços da direita, um a um, até caber.
      const inside = parts
        .filter((part) => part.x0 >= group.x0 - 0.01 && part.x1 <= group.x1 + 0.01 && (part.y0 + part.y1) / 2 >= group.y0 - 1.5 && (part.y0 + part.y1) / 2 <= group.y1 + 1.5)
        .sort((a, b) => a.x0 - b.x0);
      while (inside.length > 1 && Math.max(...inside.map((part) => part.x1)) - inside[0]!.x0 > MAX_W) inside.pop();
      groups.push(...joinParts(inside, JOIN));
    }
  }

  const marks: Box[] = [];
  for (const group of groups) {
    const w = group.x1 - group.x0;
    const h = group.y1 - group.y0;
    if (w < MIN_W || w > MAX_W || h < MIN_H || h > MAX_H) continue;
    // O texto que a camada tem por cima: a tabela, a legenda. Só o "5.8" sozinho é a própria marca.
    const mid = (group.y0 + group.y1) / 2;
    // O que o OCR leu do próprio número ("~", "8", "-.11*") não o cobre: é a marca mal lida.
    const covering = spans.filter(
      (s) =>
        !junk(s.span) &&
        (overlapArea(group, s.box) / areaOf(group) >= 0.4 || (Math.abs((s.box.y0 + s.box.y1) / 2 - mid) <= 5 && Math.min(group.x1, s.box.x1) - Math.max(group.x0, s.box.x0) >= (group.x1 - group.x0) * 0.4)),
    );
    if (covering.length > 0 && !covering.every((s) => NUMBER_ONLY.test(s.span.text.trim()))) continue;
    marks.push(group);
  }
  // O número que o OCR leu sozinho e a tinta não achou (a página renderizada pode ser mais clara que o limiar).
  for (const { span, box } of spans) {
    if (box.x1 > MARGIN_TO + 20 || box.x0 < MARGIN_FROM - 12 || box.y0 < page.height * HEAD || box.y1 > page.height * FOOT) continue;
    if (!NUMBER_ONLY.test(span.text.trim())) continue;
    if (marks.some((mark) => overlapArea(mark, box) > 0)) continue;
    marks.push(box);
  }

  const out: Graphic[] = [];
  for (const mark of marks) {
    const mid = (mark.y0 + mark.y1) / 2;
    const row = spans.some(({ span, box }) => box.x0 >= mark.x1 + 1 && box.x0 - mark.x1 <= REACH && Math.abs((box.y0 + box.y1) / 2 - mid) <= ROW && !(NUMBER_ONLY.test(span.text.trim()) && overlapArea(mark, box) > 0));
    if (!row) continue;
    out.push({ kind: "color-tab", x0: mark.x0, y0: mark.y0, x1: mark.x1, y1: mark.y1 });
  }
  return out.sort((a, b) => a.y0 - b.y0);
}
