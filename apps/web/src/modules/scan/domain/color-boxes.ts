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
 *
 * A teoria (`book-baldor-aritmetica-v1`, versão 3) pede mais duas coisas, da mesma análise:
 * - **medalhão** (`color-medal`): o selo azul-ardósia que numera o parágrafo de teoria na margem
 *   (RGB ≈ 136, 130, 165 na p. 63). B acima de R e G por 14, ao menos, e R ≤ 170 — o cinza do texto
 *   e a sombra das ilustrações não passam. Componente de 3% a 7,5% da largura por 1,6% a 4% da altura,
 *   colado a uma das bordas (x1 > 86% ou x0 < 14% da largura);
 * - **caixa de exemplos** (`color-example`): o amarelo saturado (≈ 240, 216, 96 na p. 156) que o filtro do exercício
 *   deixa de fora, com a mesma régua de tamanho da caixa. O perfil a usa para ler a caixa de exemplos inteira
 *   quando as contas estão em duas colunas e o OCR perde um dos lados;
 * - **título** (`color-title`): o vermelho versal (≈ 170, 0, 0) que o nomeia, na altura do medalhão. É
 *   o mesmo vermelho da aba, com limiar próprio (R ≥ 110, G e B ≤ 80), fino (até 4,5% da altura) e comprido (ao menos 5% da
 *   largura, com as letras ligadas por até dois quadros de folga). Só sai quando há medalhão na mesma
 *   altura (±2%): o vermelho sozinho é a resposta "R." ou a aba, e não nomeia nada.
 */

const YELLOW_MIN = 232;
const RED_MIN = 150;
const RED_MAX = 95;
const TITLE_RED_MIN = 110;
const TITLE_RED_MAX = 80;

export interface Component {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Componentes conexos (8 vizinhos) de uma grade de células ligadas. */
export function components(mask: Uint8Array, cols: number, rows: number): Component[] {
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
  const slate = new Uint16Array(cols * rows);
  const crimson = new Uint16Array(cols * rows);
  const example = new Uint16Array(cols * rows);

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
      // O amarelo saturado da caixa de exemplos (240,216,96 na p. 156): o G e o B abaixo do que o filtro do exercício deixa passar.
      if (r >= 225 && g >= 195 && g <= 228 && r - g >= 8 && r - g <= 40 && b <= 0.5 * max && b >= 0.15 * max) example[cellAt]!++;
      // O medalhão é ardósia (120,120,165); o título é um vermelho mais escuro que a aba (145,25,0).
      if (b >= 125 && b - Math.max(r, g) >= 14 && r <= 170) slate[cellAt]!++;
      else if (r >= TITLE_RED_MIN && g <= TITLE_RED_MAX && b <= TITLE_RED_MAX && r - g >= 70) crimson[cellAt]!++;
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
  const examples = components(Uint8Array.from(example, (n) => (n >= area * 0.3 ? 1 : 0)), cols, rows)
    .map(frac)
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

  for (const box of examples) result.push(toPoints(box, "color-example"));

  // O medalhão do parágrafo numerado e o título vermelho ao lado dele (ver o comentário do arquivo).
  const medals = components(Uint8Array.from(slate, (n) => (n >= area * 0.22 ? 1 : 0)), cols, rows)
    .map(frac)
    .filter((c) => {
      const width = c.x1 - c.x0;
      const height = c.y1 - c.y0;
      const nearEdge = c.x1 > 0.86 || c.x0 < 0.14;
      return nearEdge && width >= 0.03 && width <= 0.075 && height >= 0.016 && height <= 0.04 && width / height <= 2.6 && width / height >= 0.8;
    });
  // A faixa vermelha escura: as letras do título, ligadas pelo espaço entre elas (dois quadros de folga).
  const crimsonMask = Uint8Array.from(crimson, (n) => (n >= area * 0.2 ? 1 : 0));
  const joined = new Uint8Array(crimsonMask.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!crimsonMask[y * cols + x]) continue;
      for (let dx = -2; dx <= 2; dx++) if (x + dx >= 0 && x + dx < cols) joined[y * cols + x + dx] = 1;
    }
  }
  const lines = components(joined, cols, rows)
    .map(frac)
    .filter((c) => c.x1 - c.x0 >= 0.05 && c.y1 - c.y0 <= 0.045);
  for (const medal of medals) {
    result.push(toPoints(medal, "color-medal"));
    const middle = (medal.y0 + medal.y1) / 2;
    const title = lines
      .filter((line) => (line.y0 + line.y1) / 2 >= middle - 0.02 && (line.y0 + line.y1) / 2 <= middle + 0.02)
      .sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))[0];
    if (title) result.push(toPoints(title, "color-title"));
  }
  return result;
}
