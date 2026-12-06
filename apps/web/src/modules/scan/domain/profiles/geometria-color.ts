import type { Graphic, PagePixels } from "../page";

/**
 * A cor da página da *Geometría y Trigonometría* de Baldor: o medalhão que numera cada parágrafo de
 * teoria, a caixa amarela do exercício e a caixa de exemplo, e a aba vermelha que abre a caixa.
 *
 * A análise da Aritmética (`color-boxes.ts`) não serve a este livro: ela foi calibrada num livro de página
 * grande, e aqui a página digitalizada mede 108 × 160 pt (só ~900 × 1335 pixels). Medida nas 630 páginas, a
 * mesma análise achava 78 medalhões a 36 dpi, 360 a 100 dpi e 256 a 200 dpi — a mesma página, três respostas.
 * A razão é o limiar por célula: a 36 dpi a célula tem 2 pixels e o medalhão (um selo de 4 pt) some no
 * alisamento. Esta usa os valores de cor medidos nas páginas 16, 58 e 100:
 *
 * - **medalhão**: azul-ardósia claro (≈ 173, 190, 210), na margem de fora da página (x1 > 86% ou x0 < 14%);
 * - **caixa do exercício**: amarelo-limão (≈ 252, 251, 194), com R ≈ G;
 * - **caixa de exemplo**: creme alaranjado (≈ 240, 228, 168), com R acima de G em 8 a 30. A cor a distingue
 *   do exercício: o OCR quase nunca lê a aba ("Ejemplo" × "Ejercicios"), a cor sempre;
 * - **aba**: o vermelho da aba (≈ 240, 96, 48), um bloco de 5% a 10% da largura e 8% a 14% da altura, no
 *   canto da caixa.
 *
 * Os gráficos saem em pontos da página (`color-medal`, `color-box` para o exercício, `color-example` para o
 * exemplo, `color-tab`), o mesmo vocabulário de `page.ts`.
 */

interface Component {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function components(mask: Uint8Array, cols: number, rows: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const found: Component[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let [x0, y0, x1, y1] = [cols, rows, 0, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop()!;
      const x = at % cols;
      const y = (at - x) / cols;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const next = ny * cols + nx;
          if (mask[next] && !seen[next]) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
    found.push({ x0, y0, x1, y1 });
  }
  return found;
}

/** A que resolução a página é lida: o medalhão tem uns 20 pixels a 100 dpi, e a célula de 2 pixels o guarda. */
export const GEOMETRIA_COLOR_DPI = 100;

export function geometriaColorGraphics(pixels: PagePixels, page: { readonly width: number; readonly height: number }): Graphic[] {
  const { width: pw, height: ph, data } = pixels;
  const cell = 2;
  const cols = Math.floor(pw / cell);
  const rows = Math.floor(ph / cell);
  const slate = new Uint16Array(cols * rows);
  const lime = new Uint16Array(cols * rows);
  const cream = new Uint16Array(cols * rows);
  const red = new Uint16Array(cols * rows);

  for (let y = 0; y < rows * cell; y++) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < cols * cell; x++) {
      const i = (y * pw + x) * 4;
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
      const at = row + Math.floor(x / cell);
      if (b >= 195 && b - r >= 24 && r >= 120 && r <= 200 && g >= 150 && b - g >= 8) slate[at]!++;
      else if (r >= 244 && g >= 244 && Math.abs(r - g) <= 7 && b >= 165 && b <= 218) lime[at]!++;
      else if (r >= 232 && r - g >= 8 && r - g <= 32 && g >= 212 && b >= 135 && b <= 195) cream[at]!++;
      else if (r >= 205 && g >= 60 && g <= 135 && b <= 90) red[at]!++;
    }
  }
  const area = cell * cell;
  const mask = (counts: Uint16Array, share: number): Uint8Array => Uint8Array.from(counts, (n) => (n >= area * share ? 1 : 0));
  const frac = (c: Component) => ({ x0: (c.x0 * cell) / pw, y0: (c.y0 * cell) / ph, x1: ((c.x1 + 1) * cell) / pw, y1: ((c.y1 + 1) * cell) / ph });
  const toPoints = (c: { x0: number; y0: number; x1: number; y1: number }, kind: Graphic["kind"]): Graphic => ({
    kind,
    x0: c.x0 * page.width,
    y0: c.y0 * page.height,
    x1: c.x1 * page.width,
    y1: c.y1 * page.height,
  });

  const wide = (c: { x0: number; x1: number; y0: number; y1: number }) => c.x1 - c.x0 > 0.4 && c.x1 - c.x0 < 0.93 && c.y1 - c.y0 > 0.03;
  const exercises = components(mask(lime, 0.5), cols, rows).map(frac).filter(wide);
  const examples = components(mask(cream, 0.5), cols, rows).map(frac).filter(wide);
  const tabs = components(mask(red, 0.4), cols, rows)
    .map(frac)
    .filter((c) => c.x1 - c.x0 >= 0.04 && c.x1 - c.x0 <= 0.11 && c.y1 - c.y0 >= 0.08 && c.y1 - c.y0 <= 0.15);
  const medals = components(mask(slate, 0.45), cols, rows)
    .map(frac)
    .filter((c) => {
      const [width, height] = [c.x1 - c.x0, c.y1 - c.y0];
      return (c.x1 > 0.86 || c.x0 < 0.14) && width >= 0.03 && width <= 0.09 && height >= 0.016 && height <= 0.04 && width / height >= 0.9 && width / height <= 2.8;
    });

  const result: Graphic[] = [{ kind: "color-page", x0: 0, y0: 0, x1: page.width, y1: page.height }];
  for (const box of exercises) result.push(toPoints(box, "color-box"));
  for (const box of examples) result.push(toPoints(box, "color-example"));
  for (const tab of tabs) result.push(toPoints(tab, "color-tab"));
  for (const medal of medals) result.push(toPoints(medal, "color-medal"));
  return result;
}
