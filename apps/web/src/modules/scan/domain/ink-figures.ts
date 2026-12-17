import { components, type Component } from "./color-boxes";
import type { Graphic, PagePixels } from "./page";

/**
 * A figura de um livro **escaneado**, achada pela tinta da página renderizada.
 *
 * No *Probabilidade* de Ross (e em qualquer PDF escaneado com camada de OCR) a página é uma imagem só: não existem
 * traços soltos para o `figures.ts` juntar (ADR 0005), e o OCR devolve, no lugar do desenho, uns rótulos soltos
 * ("A", "B", "O A O A"). O desenho está nos pixels. Letra de texto é um componente conexo pequeno; o traço de um diagrama
 * de Venn, de um gráfico, de uma árvore ou de uma tabela de pontos é um componente grande. O que esta análise faz:
 *
 * 1. liga os pixels escuros e acha os componentes conexos (8 vizinhos);
 * 2. fica com os **grandes**: ao menos `BIG_MIN` pontos nas duas direções e `BIG_MAX` na maior, ou comprido e com
 *    altura de desenho (uma reta numérica com marcas) — a barra de fração e o teto da raiz são finos e ficam de fora;
 * 3. descarta o que encosta na borda da página (sombra da lombada, fio de cabeçalho);
 * 4. junta os grandes que estão perto (`GAP` pontos) e leva para dentro da caixa os componentes pequenos que caem nela
 *    (rótulos, pontos, setas);
 * 5. devolve cada caixa como `drawing`, em pontos do PDF: o `figures.ts` do motor faz o resto (absorve o rótulo que o
 *    OCR leu, separa a legenda "Figura 1.2", recorta).
 *
 * Medido no Ross, sem figura inventada: ver `docs/adr/0022`.
 */

const BIG_MIN = 24;
const BIG_MAX = 36;
const LONG_MIN = 110;
const LONG_HEIGHT = 4;
const GAP = 14;
/** A reta numérica de duas linhas (a) e (b) tem as retas a 30 pontos uma da outra: as finas se juntam de mais longe. */
const THIN_GAP = 36;
const THIN = 12;
const ABSORB = 6;
const MIN_BOX = 32;
const MIN_HEIGHT = 10;
const EDGE = 0.025;
/** O cabeçalho corrido (texto e fio) forma um componente comprido no alto da página: nenhuma figura começa ali. */
const HEADER = 0.09;
/** Moldura de texto ("Notação e terminologia", um teorema em caixa) tem centenas de letras dentro; rótulo de diagrama tem poucas. */
const MAX_GLYPHS = 110;
const INK = 225;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box, gap: number): boolean => a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 - gap <= b.y1 && b.y0 - gap <= a.y1;

export interface InkOptions {
  /** A fração da altura, no alto da página, em que nenhuma figura começa (o cabeçalho corrido). Padrão: `HEADER`. */
  readonly header?: number;
  /** O limiar de tinta (0–255, o cinza abaixo do qual o pixel é tinta). Padrão: `INK`. */
  readonly ink?: number;
}

export function inkFigureGraphics(pixels: PagePixels, page: { readonly width: number; readonly height: number }, options: InkOptions = {}): Graphic[] {
  const header = options.header ?? HEADER;
  const inkLimit = options.ink ?? INK;
  const { width: pw, height: ph, data } = pixels;
  const mask = new Uint8Array(pw * ph);
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    mask[p] = data[i]! * 0.3 + data[i + 1]! * 0.59 + data[i + 2]! * 0.11 < inkLimit ? 1 : 0;
  }
  const all = components(mask, pw, ph);
  const pt = pw / page.width; // pixels por ponto
  const big = (c: Component): boolean => {
    const w = (c.x1 - c.x0 + 1) / pt;
    const h = (c.y1 - c.y0 + 1) / pt;
    const short = Math.min(w, h);
    const long = Math.max(w, h);
    return (short >= BIG_MIN && long >= BIG_MAX) || (long >= LONG_MIN && short >= LONG_HEIGHT);
  };
  const edge = (c: Component): boolean =>
    c.x0 < pw * EDGE || c.x1 > pw * (1 - EDGE) || c.y0 < ph * header || c.y1 > ph * (1 - EDGE * 1.5);

  // Moldura de texto ("Definição" com o fio sob o título, fórmula em caixa, linha de tabela): um retângulo fechado sem
  // reta vertical por dentro. A malha de pontos e a tabela de grade têm as retas dos dois sentidos, e ficam.
  const textFrame = (c: Component): boolean => {
    const w = c.x1 - c.x0 + 1;
    const h = c.y1 - c.y0 + 1;
    if (w / pt < 14 || h / pt < 14) return false;
    const at = (x: number, y: number) => mask[y * pw + x]!;
    // Cada lado do retângulo tem tinta (numa faixa de 3 pixels, o traço fino sai cinza) em quase todo o comprimento.
    const side = (from: number, to: number, hit: (i: number) => boolean): number => {
      let filled = 0;
      for (let i = from; i <= to; i++) if (hit(i)) filled++;
      return filled / (to - from + 1);
    };
    const any3 = (get: (d: number) => number): boolean => get(0) + get(1) + get(2) > 0;
    const sides = [
      side(c.x0, c.x1, (x) => any3((d) => at(x, c.y0 + d))),
      side(c.x0, c.x1, (x) => any3((d) => at(x, c.y1 - d))),
      side(c.y0, c.y1, (y) => any3((d) => at(c.x0 + d, y))),
      side(c.y0, c.y1, (y) => any3((d) => at(c.x1 - d, y))),
    ];
    if (Math.min(...sides) < 0.85) return false;
    for (let x = c.x0 + 4; x <= c.x1 - 4; x++) {
      let run = 0;
      for (let y = c.y0 + 4; y <= c.y1 - 4; y++) run += at(x, y);
      if (run >= (h - 8) * 0.92) return false;
    }
    return true;
  };

  const seeds: Box[] = all.filter((c) => big(c) && !edge(c) && !textFrame(c)).map((c) => ({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 }));
  if (seeds.length === 0) return [];

  // Junta os grandes que se tocam ou estão a `GAP` pontos.
  const gap = GAP * pt;
  const clusters: Box[] = [];
  for (const seed of seeds) {
    let merged = { ...seed };
    for (let i = clusters.length - 1; i >= 0; i--) {
      const thin = (b: Box) => (b.y1 - b.y0 + 1) / pt < THIN;
      if (overlaps(merged, clusters[i]!, thin(merged) || thin(clusters[i]!) ? THIN_GAP * pt : gap)) {
        const other = clusters.splice(i, 1)[0]!;
        merged = { x0: Math.min(merged.x0, other.x0), y0: Math.min(merged.y0, other.y0), x1: Math.max(merged.x1, other.x1), y1: Math.max(merged.y1, other.y1) };
      }
    }
    clusters.push(merged);
  }
  // Os componentes pequenos cujo centro cai na caixa (rótulos, setas, pontas) entram nela; a legenda, que está mais longe, não.
  const absorb = ABSORB * pt;
  for (const cluster of clusters) {
    for (const small of all) {
      const cx = (small.x0 + small.x1) / 2;
      const cy = (small.y0 + small.y1) / 2;
      if (cx >= cluster.x0 - absorb && cx <= cluster.x1 + absorb && cy >= cluster.y0 - absorb && cy <= cluster.y1 + absorb && !edge(small)) {
        cluster.x0 = Math.min(cluster.x0, small.x0);
        cluster.y0 = Math.min(cluster.y0, small.y0);
        cluster.x1 = Math.max(cluster.x1, small.x1);
        cluster.y1 = Math.max(cluster.y1, small.y1);
      }
    }
  }
  // Quantas letras cabem dentro de cada caixa: moldura de texto não é figura.
  const glyphs = (c: Box): number => all.filter((small) => small.x0 >= c.x0 && small.x1 <= c.x1 && small.y0 >= c.y0 && small.y1 <= c.y1 && !big(small)).length;
  return clusters
    .filter((c) => glyphs(c) <= MAX_GLYPHS)
    .map((c) => ({ x0: c.x0 / pt, y0: c.y0 / pt, x1: (c.x1 + 1) / pt, y1: (c.y1 + 1) / pt }))
    .filter((c) => c.x1 - c.x0 >= MIN_BOX && c.y1 - c.y0 >= MIN_HEIGHT && (c.x1 - c.x0) * (c.y1 - c.y0) < page.width * page.height * 0.6)
    .map((c): Graphic => ({ ...c, kind: "drawing" }));
}
