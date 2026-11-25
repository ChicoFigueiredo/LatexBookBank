import type { Graphic, PagePixels } from "./page";

/**
 * A caixa amarela do exercício e a aba vermelha que a abre, lidas pela **cor** da página renderizada.
 *
 * Existe por causa de um livro: a *Aritmética* de Baldor é digitalizada, cada página é uma imagem
 * só, e o OCR perde o que mais importa — a aba "Ejercicio" (lida em ~1 página de cada 2), o número
 * do círculo (quase nunca) e o número do item pequeno e cinza. A cor não perde: o exercício mora numa
 * caixa amarelo-claro e o bloco começa onde há uma aba vermelha no canto da caixa. Medido nas
 * páginas 40 a 99, ela acerta os 33 blocos que a contagem à mão deu, sem falso positivo.
 *
 * O que separa a caixa do exercício do resto, e o limiar de cada coisa (pixel RGBA, 0–255):
 * - **amarelo do exercício**: R e G altos (≥ 232) e parecidos (±22), B entre 50% e 88% do maior. É o
 *   amarelo-claro e quase branco; a caixa de **exemplo** é mais saturada e escura (R≈228, B≈82),
 *   a de figura é bege, e a faixa lateral é ocre — nenhuma passa deste filtro;
 * - **vermelho da aba**: R ≥ 150, G e B ≤ 95;
 * - a análise é por **célula** (a página dividida em ~150 colunas): a célula é amarela com 30% de
 *   pixels amarelos — o texto preto dentro da caixa não a rompe —, e vermelha com 35%;
 * - **caixa**: componente conexo de células amarelas com 45% a 90% da largura, longe das duas bordas
 *   (a ilustração de borda a borda fica de fora), e mais de 3,5% da altura;
 * - **aba**: componente vermelho de 5,5% a 10% da largura por 9% a 13,5% da altura, colado ao canto
 *   superior da caixa (≤ 3% da altura abaixo do topo, ≤ 5% da largura da borda esquerda ou direita).
 *   O texto vermelho das respostas e as abas "Ejemplos" (mais largas, por causa da borda) ficam de fora.
 */

const YELLOW_MIN = 232;
const RED_MIN = 150;
const RED_MAX = 95;

interface Component {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Componentes conexos (8 vizinhos) de uma grade de células ligadas. */
function components(mask: Uint8Array, cols: number, rows: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const found: Component[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let x0 = cols;
    let y0 = rows;
    let x1 = 0;
    let y1 = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop()!;
      const x = at % cols;
      const y = (at - x) / cols;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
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

/**
 * Os gráficos de cor de uma página, em pontos do PDF: sempre um `color-page` (a análise rodou), mais
 * um `color-box` por caixa de exercício e um `color-tab` por aba que a abre.
 */
export function colorGraphics(pixels: PagePixels, page: { readonly width: number; readonly height: number }): Graphic[] {
  const { width: pw, height: ph, data } = pixels;
  const cell = Math.max(2, Math.round(pw / 150));
  const cols = Math.floor(pw / cell);
  const rows = Math.floor(ph / cell);
  const yellow = new Uint16Array(cols * rows);
  const red = new Uint16Array(cols * rows);

  for (let y = 0; y < rows * cell; y++) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < cols * cell; x++) {
      const i = (y * pw + x) * 4;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const cellAt = row + Math.floor(x / cell);
      const max = Math.max(r, g, b);
      if (r >= YELLOW_MIN && g >= YELLOW_MIN && Math.abs(r - g) <= 22 && b <= 0.88 * max && b >= 0.5 * max) yellow[cellAt]!++;
      else if (r >= RED_MIN && g <= RED_MAX && b <= RED_MAX) red[cellAt]!++;
    }
  }
  const area = cell * cell;
  const yellowMask = Uint8Array.from(yellow, (n) => (n >= area * 0.3 ? 1 : 0));
  const redMask = Uint8Array.from(red, (n) => (n >= area * 0.35 ? 1 : 0));

  // Em fração da página (a célula é o passo), depois em pontos.
  const frac = (c: Component) => ({
    x0: (c.x0 * cell) / pw,
    y0: (c.y0 * cell) / ph,
    x1: ((c.x1 + 1) * cell) / pw,
    y1: ((c.y1 + 1) * cell) / ph,
  });
  const boxes = components(yellowMask, cols, rows)
    .map(frac)
    // A caixa do exercício deixa margem dos dois lados (de 8% a 92% da largura): o que vai de borda a
    // borda é ilustração de abertura ou foto amarelada, não exercício.
    .filter((c) => c.x1 - c.x0 > 0.45 && c.x1 - c.x0 < 0.9 && c.x0 > 0.04 && c.x1 < 0.96 && c.y1 - c.y0 > 0.035);
  const tabs = components(redMask, cols, rows)
    .map(frac)
    .filter((c) => c.x1 - c.x0 >= 0.055 && c.x1 - c.x0 <= 0.1 && c.y1 - c.y0 >= 0.09 && c.y1 - c.y0 <= 0.135);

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
    const tab = tabs.find((t) => Math.abs(t.y0 - box.y0) < 0.03 && (Math.abs(t.x1 - box.x1) < 0.05 || Math.abs(t.x0 - box.x0) < 0.05));
    if (tab) result.push(toPoints(tab, "color-tab"));
  }
  return result;
}
