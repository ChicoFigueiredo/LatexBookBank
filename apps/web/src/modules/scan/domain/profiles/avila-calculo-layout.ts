import { toNormalizedBox } from "@/shared/geometry/normalized-box";

import type { DraftItem } from "../capture-profile";
import type { PageModel, TextLine } from "../page";
import type { ProposedRegion } from "../proposal";
import layoutJson from "./avila-calculo-layout.json";

/**
 * A planta de página de *Cálculo das funções de uma variável*, vol. 1 (Geraldo Ávila), PDF só imagem reconhecido pelo OCR.
 *
 * As listas "Exercícios" do livro misturam enunciados em linha cheia, grades de 3 a 5 exercícios por linha, fórmulas centradas e instruções em corpo menor
 * entre as linhas, e a camada de OCR perde o número de 1/4 a 1/2 dos exercícios de conta (e o confunde nos demais). Nenhuma regra de texto separa isso com
 * segurança; a separação sai da tinta da página renderizada (`scripts/avila-layout/`, que gera o `avila-calculo-layout.json` com `gen_layout.py`: as
 * manchas de tinta, o alinhamento em colunas, os números que o OCR leu como conferência e as correções feitas à mão olhando a página). Os dois perfis do
 * livro (`book-avila-calculo-v1` e `book-avila-calculo-respostas-v1`) só leem a planta: cada região é conferida contra as páginas varridas, e o que não
 * está nas páginas da execução não vira item.
 */

export interface LayoutRegion {
  readonly page: number;
  /** x0, y0, x1, y1 em pontos do PDF, origem no canto superior esquerdo. */
  readonly box: readonly [number, number, number, number];
}

export interface LayoutExercise {
  readonly n: number;
  readonly regions: readonly LayoutRegion[];
  /** O índice da instrução (em `instructions`) que vale para o exercício, ou nulo. */
  readonly instr: number | null;
  /** O número que o OCR leu no começo do exercício, quando leu: só conferência. */
  readonly mark: number | null;
}

export interface LayoutInstruction extends LayoutRegion {
  readonly range: readonly [number, number] | null;
  readonly layer: string;
}

export interface LayoutFigure extends LayoutRegion {
  readonly exercise: number;
}

export interface LayoutList {
  readonly section: string;
  readonly chapter: number;
  readonly heading: { readonly page: number; readonly y: number };
  readonly instructions: readonly LayoutInstruction[];
  readonly exercises: readonly LayoutExercise[];
  readonly figures: readonly LayoutFigure[];
}

export interface LayoutAnswers {
  readonly section: string;
  readonly heading: { readonly page: number; readonly y: number };
  readonly regions: readonly LayoutRegion[];
}

export interface AvilaLayout {
  readonly chapters: readonly { readonly n: number; readonly page: number; readonly box: readonly [number, number, number, number]; readonly title: string }[];
  readonly lists: readonly LayoutList[];
  readonly answers: readonly LayoutAnswers[];
}

export const AVILA_LAYOUT = layoutJson as unknown as AvilaLayout;

/** O texto que a camada de OCR tem dentro da caixa (para o "camada" do recorte e a conferência do número). */
export function textInBox(page: PageModel, box: LayoutRegion["box"]): string {
  const [x0, y0, x1, y1] = box;
  const inside = page.lines.filter((line: TextLine) => {
    const cy = (line.y0 + line.y1) / 2;
    const cx = (line.x0 + line.x1) / 2;
    return cy >= y0 && cy <= y1 && cx >= x0 && cx <= x1;
  });
  return inside
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
    .map((line) => line.text.trim())
    .join("\n");
}

export const regionOf = (page: PageModel, region: LayoutRegion, role: ProposedRegion["role"]): ProposedRegion => ({
  pageNumber: region.page,
  box: toNormalizedBox({ x0: region.box[0], y0: region.box[1], x1: Math.min(region.box[2], page.width), y1: Math.min(region.box[3], page.height) }, page),
  role,
});

/** As regiões que as páginas varridas cobrem: a execução em lotes de páginas só olha o que tem. */
export function coveredRegions<T extends LayoutRegion>(regions: readonly T[], pages: ReadonlyMap<number, PageModel>): T[] | null {
  return regions.every((region) => pages.has(region.page)) ? [...regions] : null;
}

export const pageMap = (pages: readonly PageModel[]): Map<number, PageModel> => new Map(pages.map((page) => [page.pageNumber, page]));

export type { DraftItem };
