import { components, type Component } from "./color-boxes";
import type { Graphic, PagePixels } from "./page";

/**
 * A caixa de exercício da *Álgebra* de Baldor (Nueva Imagen), lida pela **cor** da página renderizada.
 *
 * O PDF é digital e o texto é exato, mas a caixa do exercício não é um objeto: é um fundo creme
 * (≈ 248, 248, 216) que o PDF funde num desenho só com a faixa da margem (`drawing`, a página inteira). A cor
 * diz onde a caixa está — e é por ela que se sabe que um item "1." é de exercício, e não de um exemplo
 * resolvido ("1) Sumar…"):
 *
 * - **caixa** (`color-box`): R e G altos e iguais (≥ 236, ±10), B entre 80% e 92% do maior. Componente de
 *   células (a página dividida em ~150 colunas, 30% de pixels creme) com mais de 30% da largura e 3% da
 *   altura. Diferente da *Aritmética*, a caixa **sangra** até a borda da página: não há folga dos dois lados;
 * - **aba** (`color-tab`): o retângulo vermelho-escuro (≈ 152, 32, 64) no canto da caixa onde ela abre, com o
 *   número do exercício. A caixa que continua no alto da página seguinte não tem aba. A aba é só uma
 *   evidência: o número vem do texto (`Ejercicio 30`), que o PDF traz exato.
 *
 * Medido a 36 dpi, como a *Aritmética*: a caixa é grande e a análise é por célula.
 */

const isCream = (r: number, g: number, b: number): boolean => {
  const max = Math.max(r, g);
  return r >= 236 && g >= 236 && Math.abs(r - g) <= 10 && b >= 0.8 * max && b <= 0.92 * max;
};
const isCrimson = (r: number, g: number, b: number): boolean => r >= 120 && g <= 80 && b <= 110 && r - g >= 70;

export function algebraColorGraphics(pixels: PagePixels, page: { readonly width: number; readonly height: number }): Graphic[] {
  const { width: pw, height: ph, data } = pixels;
  const cell = Math.max(2, Math.round(pw / 150));
  const cols = Math.floor(pw / cell);
  const rows = Math.floor(ph / cell);
  const cream = new Uint16Array(cols * rows);
  const crimson = new Uint16Array(cols * rows);
  for (let y = 0; y < rows * cell; y++) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < cols * cell; x++) {
      const i = (y * pw + x) * 4;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const at = row + Math.floor(x / cell);
      if (isCream(r, g, b)) cream[at]!++;
      else if (isCrimson(r, g, b)) crimson[at]!++;
    }
  }
  const area = cell * cell;
  const mask = (counts: Uint16Array, share: number): Uint8Array => Uint8Array.from(counts, (n) => (n >= area * share ? 1 : 0));
  const frac = (c: Component) => ({
    x0: (c.x0 * cell) / pw,
    y0: (c.y0 * cell) / ph,
    x1: ((c.x1 + 1) * cell) / pw,
    y1: ((c.y1 + 1) * cell) / ph,
  });
  const boxes = components(mask(cream, 0.5), cols, rows)
    .map(frac)
    .filter((c) => c.x1 - c.x0 > 0.3 && c.y1 - c.y0 > 0.03);
  const tabs = components(mask(crimson, 0.4), cols, rows)
    .map(frac)
    .filter((c) => c.x1 - c.x0 >= 0.04 && c.x1 - c.x0 <= 0.1 && c.y1 - c.y0 >= 0.025 && c.y1 - c.y0 <= 0.16);

  const toPoints = (c: { x0: number; y0: number; x1: number; y1: number }, kind: Graphic["kind"]): Graphic => ({
    kind,
    x0: c.x0 * page.width,
    y0: c.y0 * page.height,
    x1: c.x1 * page.width,
    y1: c.y1 * page.height,
  });
  const result: Graphic[] = [{ kind: "color-page", x0: 0, y0: 0, x1: page.width, y1: page.height }];
  for (const box of boxes) {
    result.push(toPoints(box, "color-box"));
    const tab = tabs.find((t) => Math.abs(t.y0 - box.y0) < 0.04 && (t.x0 >= box.x1 - 0.12 || t.x1 <= box.x0 + 0.12));
    if (tab) result.push(toPoints(tab, "color-tab"));
  }
  return result;
}
