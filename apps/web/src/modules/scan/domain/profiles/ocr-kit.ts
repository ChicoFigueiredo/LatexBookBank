import type { ProposedRegion } from "../proposal";
import { toNormalizedBox, type Rect } from "@/shared/geometry/normalized-box";
import { fold } from "./aritmetica-teoria";

/**
 * O que os perfis dos livros digitalizados (a *Aritmética* e a *Álgebra* de Baldor) têm em comum: o
 * trecho e a linha do OCR, a caixa que a análise de cor achou, a régua de semelhança entre palavras, e o
 * recorte (a região) que a visão e a revisão leem.
 *
 * Os dois perfis leem uma camada de texto do tesseract, ruidosa do mesmo jeito: uma linha de base por
 * trecho, o lixo das margens na mesma linha do texto, e nenhuma confiança. O que muda de um livro para o
 * outro (as cores, o rótulo do exercício, onde mora o número) fica em cada perfil.
 */

/** Um trecho do OCR: uma ou poucas palavras, na linha de base que o tesseract deu. */
export interface Piece {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly size: number;
}

/** Uma linha de texto: os trechos da mesma linha de base, da esquerda para a direita. */
export interface OcrLine {
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly pieces: readonly Piece[];
  readonly text: string;
}

/** Uma caixa de exercício lida pela cor, em pontos; `tab` diz que a aba que a abre foi achada ao lado dela. */
export interface ColorBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly tab: boolean;
}

/** Os limites de uma peça em construção (um item, um parágrafo) numa página, em pontos. */
export interface Extent {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface PageGeometry {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** As caixas de exercício da página (`null` sem análise de cor) e a entrelinha: o recorte nunca sai delas. */
  readonly boxes?: readonly ColorBox[] | null;
  readonly step?: number;
}

export function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] ?? 0;
      row[j] = Math.min(above + 1, (row[j - 1] ?? 0) + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length] ?? 0;
}

export const similarity = (a: string, b: string): number => {
  const [x, y] = [fold(a).toLowerCase(), fold(b).toLowerCase()];
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length, 1);
};

export const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

export const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
};

/** O texto de uma linha com os trechos juntos por espaço, como o tesseract os entrega. */
export const joinPieces = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text.trim()).join(" ").replace(/\s+/g, " ").trim();

/** O retângulo com uma folga, preso à página: a visão precisa da borda do que lê. */
export function padded(extent: Extent, page: PageGeometry): Rect {
  const padX = page.width * 0.012;
  const padY = page.height * 0.004;
  return { x0: extent.x0 - padX, x1: extent.x1 + padX, y0: extent.y0 - padY, y1: extent.y1 + padY };
}

/** Faz o `Extent` de uma página crescer até conter o retângulo. */
export function grow(target: Map<number, Extent>, pageNumber: number, rect: Extent): void {
  const current = target.get(pageNumber);
  target.set(
    pageNumber,
    current
      ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) }
      : { ...rect },
  );
}

/**
 * A região de um trecho de teoria: o retângulo das linhas dele em cada página, com a folga de sempre e **sem**
 * a prisão à caixa de exercício — a teoria mora fora delas.
 */
export const plainRegions = (slices: ReadonlyMap<number, Extent>, geometry: ReadonlyMap<number, PageGeometry>): ProposedRegion[] =>
  [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      const extent = slices.get(pageNumber);
      return page && extent ? [{ pageNumber, box: toNormalizedBox(padded(extent, page), page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }] : [];
    });

/** O texto é título em versal: 6 letras ou mais, quase só maiúsculas, sem dígito. */
export const isCaps = (text: string): boolean => {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 6) return false;
  // Tabela de números romanos ("MMCCCXLIX 2349") e lixo de OCR são versal sem ser título.
  if (/\d/.test(text) || text.length > 100) return false;
  const inWords = text
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}]/gu, ""))
    .filter((word) => word.length >= 3)
    .reduce((sum, word) => sum + word.length, 0);
  if (inWords < letters.length * 0.7) return false;
  const upper = letters.replace(/[^\p{Lu}]/gu, "").length;
  return upper / letters.length >= 0.85;
};
