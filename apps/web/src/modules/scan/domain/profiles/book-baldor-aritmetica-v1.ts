import type { CaptureProfile, DraftItem } from "../capture-profile";
import { colorGraphics } from "../color-boxes";
import type { PageModel } from "../page";
import type { ProposedRegion, ScanKind } from "../proposal";
import { romanToNumber, stripAccents } from "../text";
import { toNormalizedBox, type Rect } from "@/shared/geometry/normalized-box";
import { buildVocabulary, capsRun, cleanTitle, fold, hasImpossibleToken, romanPrefix, theoryLineKind, titleReading, type Vocabulary } from "./aritmetica-teoria";
import { semanticPrompt } from "./semantic-prompt";

/**
 * `book-baldor-aritmetica-v1` — a *Aritmética* de Baldor (Nueva Imagen, Patria, 2012), em espanhol,
 * lida a partir do **PDF pesquisável**: as 640 páginas são imagens digitalizadas, e a camada de
 * texto vem do OCR (ocrmypdf + tesseract). É um perfil de texto sobre uma camada ruidosa, e quase
 * tudo aqui existe por causa dela.
 *
 * O que o livro é, e o que o OCR faz com ele (medido em 16 páginas de amostra e em 60 contíguas):
 *
 *     CAPÍTULO V  Relaciones de igualdad…   cabeçalho corrente das páginas ímpares ("CAPÍTULO Y": o V vira Y)
 *     Capítulo I / NOCIONES SOBRE…          abertura de capítulo, com ilustração de página inteira
 *     [19] Ejercicio                        caixa amarela com aba vermelha na vertical: o OCR lê "Ejercicio"
 *                                           e solta o número do círculo (quando lê, lê errado: "16" por "161")
 *     1. Establecer… R. 3 < 5; 9 > 7        o item, e a resposta no próprio item, depois de "R."
 *
 * Decisões, todas de dono (ver o prompt do perfil e o `CONTEXT.md`):
 *
 * - cada "Ejercicio N" é um **grupo** (`EXERCISE_GROUP`, número N, título "Ejercicio N");
 * - cada item é uma **questão** independente (número k), com a resposta "R. …" no próprio texto — a
 *   aprovação a separa (`splitBookAnswer`) e a leva à Resposta;
 * - a instrução comum que vem antes do item 1 ("Hallar el m.c.d. de:") fica em `metadata.instruction`
 *   e a aprovação a copia para o começo do enunciado de cada questão: a questão vale sozinha.
 *
 * Por que `buildItems`, e não o caminho genérico: a camada de texto traz lixo dentro das linhas — os
 * enfeites viram "pas Van ra La", "CA", "E", "|" na margem direita, na **mesma linha de base** do
 * texto, e o motor os fundiria ao enunciado antes de o perfil poder dizer uma palavra. Aqui as linhas
 * são refeitas a partir dos trechos, depois de o lixo sair. E o OCR não dá negrito, corpo nem
 * confiança: a posição é a única evidência — o número pendurado na margem, a aba, o "R.".
 *
 * A teoria (versão 3). O livro numera cada parágrafo de teoria num medalhão azul-ardósia na margem e
 * dá a ele um título em vermelho versal; a versão 2 a deixava de fora (`emitContent: false`), e a 3 a
 * lê, porque reler o livro inteiro pede o que ele ensina e não só o que ele pergunta:
 *
 * - cada medalhão com o título vermelho é uma **seção** (`SECTION`), e o parágrafo, a definição, o
 *   exemplo e o problema resolvido ("1) Hallar el m. c. d. de 18, 12 y 6") são o **corpo** dela
 *   (`CONTENT`), na ordem do livro; o que vem antes da primeira seção é o corpo do capítulo;
 * - o texto vem da camada do OCR. O que ela estraga (fração, fórmula, conta armada) marca `needsMath`
 *   e vai à visão com o prompt da teoria (`aritmetica-teoria-prompt.ts`), e não com o do item;
 * - o título vem da cor (onde está o vermelho) e do OCR (o que ele diz), e quem julga a leitura é o
 *   vocabulário do próprio livro (`aritmetica-teoria.ts`): "NINANES" por "UNIDADES" fica sem título e
 *   vai à revisão, em vez de virar nome de seção;
 * - o exercício não muda: a teoria só entra onde a v2 não lia nada (fora das caixas de exercício), e
 *   medida contra a v2 nas 640 páginas, as 4.858 questões saem com a mesma chave, o mesmo texto, o
 *   mesmo `needsMath` e a mesma região;
 * - só há teoria no modo colorido (a cor diz onde está a caixa de exercício) e com um capítulo aberto:
 *   as páginas de frontispício e índice não são corpo de nada.
 *
 * Fora do escopo: a figura da teoria (o desenho não é texto: sai do corpo, e o parágrafo que a tinha
 * por perto vai à visão com a instrução de não descrevê-la).
 */

// ---------------------------------------------------------------------------------------------
// A camada de texto do OCR, limpa
// ---------------------------------------------------------------------------------------------

/** Um trecho do OCR: uma ou poucas palavras, na linha de base que o tesseract deu. */
interface Piece {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly size: number;
}

/** Uma linha de texto: os trechos da mesma linha de base, da esquerda para a direita. */
interface OcrLine {
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly pieces: readonly Piece[];
  readonly text: string;
}

/** A aba vermelha "Ejercicio" (ou "Ejemplos") e o número do círculo, quando o OCR o leu. */
interface Tab {
  readonly kind: "exercise" | "example";
  readonly y: number;
  readonly x: number;
  readonly number: number | null;
}

interface PageHeader {
  readonly chapter: number | null;
  readonly title: string | null;
  readonly rect: Rect;
}

interface Opening {
  readonly chapter: number | null;
  readonly title: string;
  readonly rect: Rect;
}

/**
 * O medalhão azul-ardósia que numera um parágrafo de teoria, lido pela cor (`color-boxes.ts`), com o
 * título vermelho que a cor achou na altura dele. Sem título, o medalhão não vale: a cor também lê
 * como medalhão o círculo azul de uma ilustração.
 */
interface Medal {
  readonly rect: Rect;
  readonly title: Rect | null;
}

interface ReadPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly header: PageHeader | null;
  readonly opening: Opening | null;
  readonly lines: readonly OcrLine[];
  readonly tabs: readonly Tab[];
  /** A distância típica entre linhas do corpo, para medir vão e recorte. */
  readonly step: number;
  /** A margem direita do texto: o que passa dela é a faixa lateral colorida. */
  readonly right: number;
  /** A margem esquerda da coluna de texto (o 5º percentil dos inícios das linhas longas). */
  readonly left: number;
  /** O corpo do texto da página (a mediana do tamanho dos trechos das linhas longas): título é o que passa dele. */
  readonly bodySize: number;
  /** Os medalhões da cor (vazio sem a análise de cor), de cima para baixo. */
  readonly medals: readonly Medal[];
  /** As caixas de exemplos no amarelo saturado (`color-example`), de cima para baixo. */
  readonly examples: readonly Rect[];
  /**
   * As caixas amarelas de exercício lidas pela cor (`color-boxes.ts`), em pontos, de cima para baixo;
   * `tab` diz que a aba vermelha a abre. `null` quando a página não passou pela análise de cor
   * (execução antiga, ou teste sintético): aí vale o OCR.
   */
  readonly boxes: readonly ColorBox[] | null;
}

interface ColorBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly tab: boolean;
}

function levenshtein(a: string, b: string): number {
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

const similarity = (a: string, b: string): number => {
  const [x, y] = [fold(a).toLowerCase(), fold(b).toLowerCase()];
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length, 1);
};

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
};

/** As letras de um trecho, em minúscula e sem acento: "| Ejercicio" → "ejercicio". */
const lettersOf = (text: string): string => fold(text).toLowerCase().replace(/[^a-z]/g, "");

/** "Ejercicio", mesmo com o OCR comendo letras ("jercicio") ou pondo uma barra na frente. */
const isExerciseTab = (text: string): boolean => {
  const word = lettersOf(text);
  return word.length >= 6 && word.length <= 12 && (word.includes("ercic") || word.includes("jerci") || levenshtein(word, "ejercicio") <= 3);
};
const isExampleTab = (text: string): boolean => {
  const word = lettersOf(text);
  return word.length >= 6 && word.length <= 10 && (word.includes("jemplo") || levenshtein(word, "ejemplos") <= 2);
};

/**
 * O número romano que o OCR leu, de volta ao que o livro imprime: o V sai "Y" ou "U", o I sai
 * "/", "|", "l" ou "1" ("CAPÍTULO XXV/" é o XXVI). O que não é romano válido, ou passa do último
 * capítulo, volta `null` — e a sequência dos capítulos decide.
 */
export function readRoman(token: string): number | null {
  const cleaned = token
    .toUpperCase()
    .replace(/[YU]/g, "V")
    .replace(/[/|!1L]/g, "I")
    .replace(/[^IVXLCDM]/g, "");
  if (cleaned === "") return null;
  const value = romanToNumber(cleaned);
  return value !== null && value >= 1 && value <= 60 ? value : null;
}

export function toRoman(value: number): string {
  const table: readonly (readonly [number, string])[] = [
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let rest = value;
  let out = "";
  for (const [n, symbol] of table) {
    while (rest >= n) {
      out += symbol;
      rest -= n;
    }
  }
  return out;
}

/** O título em versal da abertura ("NOCIONES SOBRE CONJUNTOS") como se escreve: "Nociones sobre conjuntos". */
const sentenceCase = (text: string): string => {
  const lower = text.toLowerCase().replace(/\s+/g, " ").trim();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

const isCaps = (text: string): boolean => {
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

/** O texto de uma linha com os trechos juntos por espaço, como o tesseract os entrega. */
const joinPieces = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.text.trim()).join(" ").replace(/\s+/g, " ").trim();

/**
 * Lê uma página: tira o que não é texto do livro e devolve linhas.
 *
 * O que sai, e por qual régua (nenhuma delas usa confiança, que a camada do OCR não traz):
 * - **rodapé** — o "www.FreeLibros.org" em corpo 139, abaixo de 95,5% da altura;
 * - **cabeçalho corrente** — a faixa do alto, lida à parte (capítulo e página impressa);
 * - **a aba e o círculo** — lidos como marca de bloco de exercícios, não como texto;
 * - **lixo lateral** — trecho além da margem direita do texto (a faixa colorida vira "CA", "E",
 *   "|") ou à esquerda da coluna de texto, e trecho de símbolos soltos, sem letra nem dígito;
 * - **tamanho** — trecho em corpo menor que 12, que é ruído de textura da faixa.
 */
export function readPage(page: PageModel): ReadPage {
  const { width: W, height: H } = page;
  const pieces: Piece[] = page.lines
    .flatMap((line) => line.spans)
    .filter((span) => span.text.trim() !== "")
    .map((span) => ({ text: span.text.trim(), x0: span.x0, x1: span.x1, y: span.baseline, size: span.size }));

  const band = pieces.filter((piece) => piece.y < H * 0.075);
  const body = pieces.filter((piece) => piece.y >= H * 0.075 && piece.y <= H * 0.955);

  // A margem direita: onde a maioria dos trechos longos acaba. A faixa lateral fica depois dela.
  // O trecho que começa depois de 85% da largura já é a faixa lateral: não conta para a margem.
  const inside = body.filter((piece) => piece.x0 < W * 0.85);
  const long = inside.filter((piece) => piece.text.length >= 14);
  const right = inside.length >= 6 ? percentile(inside.map((piece) => piece.x1), 0.98) : W * 0.89;
  const left = long.length >= 3 ? percentile(long.map((piece) => piece.x0), 0.05) : W * 0.1;

  // A aba e o círculo, antes do corte de margem: ambos moram na faixa lateral.
  const tabs: Tab[] = [];
  const taken = new Set<Piece>();
  for (const piece of body) {
    const farRight = piece.x0 > W * 0.85;
    const farLeft = piece.x0 < W * 0.16;
    if (piece.text.length > 14 || (!farRight && !farLeft)) continue;
    const exercise = isExerciseTab(piece.text);
    if (!exercise && !isExampleTab(piece.text)) continue;
    taken.add(piece);
    // O número do círculo: dígitos sozinhos, acima da aba e na mesma faixa lateral.
    const number = exercise
      ? body
          .filter(
            (other) =>
              /^\W*\d{1,3}\W*$/.test(other.text) &&
              other.size >= 14 &&
              Math.abs(other.x0 - piece.x0) <= 150 &&
              other.y <= piece.y + 40 &&
              other.y >= piece.y - 420,
          )
          .sort((a, b) => b.y - a.y)[0]
      : undefined;
    if (number) taken.add(number);
    tabs.push({
      kind: exercise ? "exercise" : "example",
      y: piece.y,
      x: piece.x0,
      number: number ? Number.parseInt(number.text.replace(/\D/g, ""), 10) : null,
    });
  }

  const kept = body.filter((piece) => {
    if (taken.has(piece) || piece.size < 12) return false;
    if (piece.x0 > right + W * 0.006) return false;
    if (piece.x1 < left - W * 0.01) return false;
    // Símbolos soltos, sem letra nem dígito, junto das bordas: a moldura da caixa é lida como "|".
    if (!/[\p{L}\p{N}]/u.test(piece.text) && (piece.x1 - piece.x0 < W * 0.03) && (piece.x0 < W * 0.2 || piece.x0 > W * 0.8)) return false;
    return true;
  });

  // Linhas: os trechos que dividem a linha de base. O fracionário solto (o "3" e o "8" de 3/8)
  // fica na própria linha, curta, e é o sinal de matemática empilhada.
  const tolerance = H * 0.005;
  const rows: { y: number; pieces: Piece[] }[] = [];
  for (const piece of [...kept].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const row = rows.find((candidate) => Math.abs(candidate.y - piece.y) <= tolerance);
    if (row) {
      row.pieces.push(piece);
      row.y = median(row.pieces.map((p) => p.y));
    } else rows.push({ y: piece.y, pieces: [piece] });
  }
  const lines: OcrLine[] = rows
    .sort((a, b) => a.y - b.y)
    .map((row) => {
      const sorted = [...row.pieces].sort((a, b) => a.x0 - b.x0);
      const first = sorted[0]!;
      // A barra da moldura que o OCR cola no começo do primeiro trecho: "| 1. Establecer…".
      const cleaned = sorted.map((piece, index) =>
        index === 0 ? { ...piece, text: piece.text.replace(/^[|!¡[\]{}\\/_~—–-]+\s*(?=\d)/, "") } : piece,
      );
      return {
        y: row.y,
        x0: first.x0,
        x1: Math.max(...sorted.map((piece) => piece.x1)),
        pieces: cleaned,
        text: joinPieces(cleaned),
      };
    });

  const boxes = colorBoxesOf(page);
  // A caixa com aba em que o OCR não leu uma linha (grade de frações que ele não reconhece): sem uma
  // linha, o laço nunca entraria nela e o Ejercicio sumiria da contagem. A linha vazia o faz entrar.
  for (const box of boxes ?? []) {
    if (box.tab && !lines.some((line) => line.y >= box.y0 && line.y <= box.y1)) {
      lines.push({ y: box.y0 + (box.y1 - box.y0) * 0.1, x0: box.x0, x1: box.x1, pieces: [], text: "" });
    }
  }
  lines.sort((a, b) => a.y - b.y);

  const gaps = lines.slice(1).map((line, index) => line.y - (lines[index]?.y ?? line.y)).filter((gap) => gap >= 22 && gap <= 90);
  const step = median(gaps) || 34;

  const headerText = joinPieces([...band].sort((a, b) => a.x0 - b.x0));
  const headerRect: Rect = {
    x0: Math.min(...band.map((piece) => piece.x0), W),
    y0: Math.max(0, Math.min(...band.map((piece) => piece.y - piece.size), H) - 4),
    x1: Math.max(...band.map((piece) => piece.x1), 0),
    y1: Math.max(...band.map((piece) => piece.y + 8), 0),
  };

  return {
    pageNumber: page.pageNumber,
    width: W,
    height: H,
    header: band.length > 0 ? parseHeader(headerText, headerRect) : null,
    opening: findOpening(lines, W, H),
    lines,
    tabs,
    step,
    right,
    left,
    bodySize: median(long.map((piece) => piece.size)) || 22,
    medals: medalsOf(page),
    examples: page.graphics
      .filter((graphic) => graphic.kind === "color-example")
      .map((box) => ({ x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }))
      .sort((a, b) => a.y0 - b.y0),
    boxes,
  };
}

/** Os medalhões da página, cada um com o título vermelho que a cor achou na altura dele. */
function medalsOf(page: PageModel): Medal[] {
  const titles = page.graphics.filter((graphic) => graphic.kind === "color-title");
  return page.graphics
    .filter((graphic) => graphic.kind === "color-medal")
    .map((medal) => {
      const middle = (medal.y0 + medal.y1) / 2;
      const title = titles
        .filter((candidate) => Math.abs((candidate.y0 + candidate.y1) / 2 - middle) <= page.height * 0.02)
        .sort((a, b) => Math.abs((a.y0 + a.y1) / 2 - middle) - Math.abs((b.y0 + b.y1) / 2 - middle))[0];
      return {
        rect: { x0: medal.x0, y0: medal.y0, x1: medal.x1, y1: medal.y1 },
        title: title ? { x0: title.x0, y0: title.y0, x1: title.x1, y1: title.y1 } : null,
      };
    })
    .sort((a, b) => a.rect.y0 - b.rect.y0);
}

/** As caixas da análise de cor, quando ela rodou nesta página. */
function colorBoxesOf(page: PageModel): ColorBox[] | null {
  if (!page.graphics.some((graphic) => graphic.kind === "color-page")) return null;
  const tabs = page.graphics.filter((graphic) => graphic.kind === "color-tab");
  return page.graphics
    .filter((graphic) => graphic.kind === "color-box")
    .map((box) => ({
      x0: box.x0,
      y0: box.y0,
      x1: box.x1,
      y1: box.y1,
      tab: tabs.some((tab) => Math.abs(tab.y0 - box.y0) < page.height * 0.03 && (Math.abs(tab.x1 - box.x1) < page.width * 0.05 || Math.abs(tab.x0 - box.x0) < page.width * 0.05)),
    }))
    .sort((a, b) => a.y0 - b.y0);
}

/** "CAPÍTULO V Relaciones de igualdad y desigualdad 51" → capítulo 5. As páginas pares trazem "BALDOR ARITMÉTICA". */
function parseHeader(text: string, rect: Rect): PageHeader | null {
  const match = /^(\S+)\s+(\S+)\s*(.*)$/.exec(fold(text));
  if (!match || similarity(match[1] ?? "", "CAPITULO") < 0.7) return null;
  // O título acaba no primeiro trecho que não é palavra: o OCR lê o fio e a sombra do cabeçalho como "_—— . 7.".
  const words: string[] = [];
  for (const word of (match[3] ?? "").split(" ")) {
    if (!/^[\p{L}\p{N}:,;()¿?-]+$/u.test(word) || !/\p{L}|^\d{1,4}$/u.test(word)) break;
    words.push(word);
  }
  const title = words.join(" ").replace(/\s+\d{1,4}$/, "").trim();
  return { chapter: readRoman(match[2] ?? ""), title: title === "" ? null : title, rect };
}

/**
 * A abertura de capítulo: "Capítulo I" em corpo grande e, na linha seguinte, o título em versal.
 * A ilustração de página inteira não deixa cabeçalho corrente, e é a única página do capítulo em
 * que o rótulo aparece sozinho, longe do alto.
 */
function findOpening(lines: readonly OcrLine[], W: number, H: number): Opening | null {
  for (const [index, line] of lines.entries()) {
    if (line.y < H * 0.25) continue;
    const match = /^(\S+)\s*(.*)$/.exec(fold(line.text));
    if (!match || similarity(match[1] ?? "", "CAPITULO") < 0.75 || line.x0 > W * 0.3) continue;
    const next = lines[index + 1];
    if (!next || !isCaps(next.text)) continue;
    return {
      chapter: readRoman(match[2] ?? ""),
      title: sentenceCase(next.text.replace(/^[^\p{L}]+/u, "")),
      rect: { x0: Math.min(line.x0, next.x0), y0: line.y - 50, x1: Math.max(line.x1, next.x1), y1: next.y + 14 },
    };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Itens, âncoras e a resposta
// ---------------------------------------------------------------------------------------------

/**
 * O número do item no começo do trecho, com o lixo que o OCR deixa na frente ("— 11.", "| 1."):
 * "6." (o certo), "1," (vírgula), ".": o número se perdeu mas o ponto ficou — o item é o da posição.
 * O "1.200es2?" da grade vem com o dígito colado no ponto; ele só vale se o número bater com a
 * sequência (`tight`).
 */
const ANCHOR = /^[^\p{L}\p{N}¿¡(]{0,3}\s*(\d{1,3})?\s*([.,])/u;
const EXAMPLE_START = /^\W{0,3}\s*\d{1,3}\s*\)\s*\S/u;

interface Anchor {
  /** O número que o OCR leu; `null` quando o ponto ficou e o número não. */
  readonly read: number | null;
  /** O dígito veio colado no ponto ("1.200"): só vale se bater com a sequência. */
  readonly tight: boolean;
  /** Quantos caracteres do trecho são o número, o ponto e o lixo antes deles. */
  readonly prefix: number;
}

function anchorOf(piece: Piece): Anchor | null {
  const match = ANCHOR.exec(piece.text);
  if (!match) return null;
  const read = match[1] ? Number.parseInt(match[1], 10) : null;
  const after = piece.text.slice(match[0].length);
  const rest = after.trim();
  // Sem número, só vale se o que vem depois é palavra: "..." e ".," não abrem item.
  if (read === null && !/^[\p{L}¿¡(]/u.test(rest)) return null;
  // O ponto final de frase de uma linha que só traz um número ("20.") não é âncora.
  if (read !== null && rest === "" && piece.text.length > 5) return null;
  return { read, tight: read !== null && /^\d/.test(after), prefix: match[0].length };
}

/**
 * O "R." que abre a resposta, e onde ele fica no texto. O OCR o entrega como "R.", como "R" sem
 * ponto colado ao resultado ("R1%", "R3<5") ou mal lido ("BR", "HR"): a forma com ponto é a segura;
 * a sem ponto só vale colada a dígito, "$" ou sinal. A que o OCR estragou fica sem marca, e o item
 * diz isso na evidência — a revisão vê, e a aprovação não inventa uma resposta.
 */
export function findAnswerMark(text: string): { readonly start: number; readonly end: number } | null {
  const strict = /(?:^|[\s—–-])(R\s?\.)(?=\s|[\p{N}$¿(−-]|\p{L}|$)/u.exec(text);
  if (strict) {
    const start = strict.index + strict[0].length - strict[1]!.length;
    return { start, end: start + strict[1]!.length };
  }
  const loose = /(?:^|[\s—–-])(R)\s?(?=[\p{N}$<>=])/u.exec(text);
  if (loose) {
    const start = loose.index + loose[0].length - (loose[0].endsWith(" ") ? 2 : 1);
    return { start: Math.max(loose.index, start), end: loose.index + loose[0].length };
  }
  return null;
}

export const hasAnswerMark = (text: string): boolean => findAnswerMark(text.replace(/\s+/g, " ")) !== null;

// ---------------------------------------------------------------------------------------------
// Matemática que o OCR estraga
// ---------------------------------------------------------------------------------------------

/**
 * Por que o item vai à visão: a lista de sinais que a camada do OCR dá, cada um com a razão por
 * escrito (a revisão a mostra). Vazia, o texto do OCR vale como está.
 *
 * Os sinais, medidos nas páginas de amostra (a medição está no teste):
 * - **fração empilhada**: o numerador e o denominador saem como linhas curtas de dígitos, soltas;
 * - **a barra da fração** lida como símbolo entre palavras: "los : de mi dinero", "los - de";
 * - **expressão numérica**: mais de metade do enunciado é dígito e operador, e o OCR troca ÷ por
 *   "-" e × por "x" sem avisar — a conta sai errada e legível;
 * - **potência e raiz**: o expoente vira "*", "?", aspas ("13* = 2,197"), e √ vira lixo;
 * - **glifo próprio da matemática**: ℓ, ′, ″, ², ³, √, π, ≤, ≥, ≠, ±, ÷, ½.
 *
 * Variável solta ("x", "n", "m") e sinal de relação (<, >, =) **não** ligam: o tesseract os lê bem,
 * e mandar à visão todo exercício de "x < 34" gastaria a hora de GPU de ~3 mil itens. O grau (°) e
 * a moeda ($) também ficam de fora.
 */
export function mathSignals(text: string, orphans: number): readonly string[] {
  const reasons: string[] = [];
  if (orphans > 0) reasons.push(`${orphans} linha(s) curta(s) de dígitos soltas: numerador e denominador de fração empilhada`);

  const flat = text.replace(/\s+/g, " ");
  const mark = findAnswerMark(flat);
  const statement = mark === null ? flat : flat.slice(0, mark.start);
  const prose = statement.replace(/^\s*\d{1,3}\s*[.,]\s*/, "");

  if (
    /\p{L}{2,}\s[:;>~|*"'‘’“”]\s\p{L}{2,}/u.test(flat) ||
    /\p{L}{2,}\s[-—–]\s(?:de|del)\b/u.test(flat) ||
    // A fração entre o artigo e o "de" lida como letra ou pontuação solta: "los í de un rollo",
    // "los u del total", "los : de mi dinero", "equivalen a los - de". Letra solta entre "los/las" e a
    // preposição não existe em espanhol, e é o que sobra de um numerador e um denominador.
    /\b(?:los|las|a los|a las|de los|de las|con los|con las)\s+(?:[^\s\p{L}\d]|[íìúùóòáàéèaeiouIEAUO])\s+(?:de|del|que|y|en)\b/u.test(flat)
  ) {
    reasons.push("símbolo solto entre palavras: a barra de uma fração lida como pontuação");
  }
  if (/[√ℓπ∞≤≥≠±÷½¼¾⅓⅔²³′″]/u.test(flat)) reasons.push("glifo de matemática que o OCR não garante");
  // O expoente que o OCR lê como símbolo: "13* = 2,197", "2?=8", "cm*" (cm³), "varas”" (varas²).
  if (/\d[*”"](?=\s|=|\d|$)|\d\?(?=[=\d])|\b\p{L}{1,4}[*”](?=[\s.,;]|$)/u.test(prose)) reasons.push("expoente lido como símbolo");
  if (/\^|√/.test(flat)) reasons.push("potência ou raiz no texto");
  // "200es2": o OCR não separou as palavras do número, e o que ele leu entre eles é palpite.
  if (/\d[A-Za-z]{1,2}\d/.test(prose)) reasons.push("dígitos e letras colados: o OCR não separou os termos");

  const compact = prose.replace(/\s/g, "");
  const mathChars = (compact.match(/[0-9+\-−×x÷:*/()=<>.,%$]/g) ?? []).length;
  const operators = (compact.match(/[+\-−×÷*/]|(?<=\d)x(?=\d|\()/g) ?? []).length;
  if (compact.length >= 5 && operators >= 2 && mathChars / compact.length >= 0.6) {
    reasons.push("expressão numérica: o OCR confunde ÷, × e − sem avisar");
  }

  // Qualquer sinal de conta no enunciado ou na resposta: o OCR lê prosa bem e conta mal, e a conta que
  // ele lê "certo" costuma estar sem a barra da fração, o expoente ou o sinal.
  const answer = mark === null ? "" : flat.slice(mark.end).trim();
  const body = `${prose} ${answer}`;
  if (/\d\s*[+×÷*^=]\s*[\d(]|[\d)]\s*[-−–—]\s*[\d(]|\d\s*[x×]\s*\d|\)\s*[+×÷*^]|[+×÷]\s*\(/u.test(body)) reasons.push("dígitos com operador: conta que o OCR pode ter lido errado");
  if (/\d\s*\/|\/\s*\d|\p{L}\s\/\s\p{L}/u.test(body)) reasons.push('barra "/": fração lida em linha');
  if (/%|[º°]\s*\/\s*[oO0]/u.test(body)) reasons.push("percentual: o sinal % e o número ao lado se perdem no OCR");
  if (/(?:^|\s)\d{1,3}\s+\d{1,3}\s*\/\s*\d|(?:^|[\s(])\d{1,2}\s\d{1,2}\s\d{1,2}(?:[\s.,;?)]|$)/u.test(body)) reasons.push("número misto ou fração com os termos soltos");
  if (/\d\s?[°º'’′″"”]\s?\d|\d\s?[°º]/u.test(body) || /\b\d+\s?(?:h|min|s)\s?\d/u.test(body)) reasons.push("sexagesimal ou grau com minutos e segundos");
  if (/\b(?:km|hm|dam|dm|cm|mm|m)\s?[?*"”³²]|\d\s?(?:km|hm|dam|dm|cm|mm|m)\s?[?*]/u.test(body)) reasons.push("unidade com expoente lido como símbolo");
  if (/(?:^|[.?]\s+)\d{1,3}\s+(?:de|del)\s+\p{L}/u.test(prose)) reasons.push("número solto antes de \"de\": fração com um dos termos perdidos");
  // O item que é só o número e a resposta ("19. R.257"): a conta era uma fração empilhada que o OCR não leu.
  if (prose.replace(/[\s.,;:|—–-]/g, "").length < 3) reasons.push("enunciado vazio: a conta (fração empilhada) não foi lida pelo OCR");
  if (mark !== null) {
    // O "R." sem nada depois, ou com lixo: a resposta era fração ou número misto e o OCR não a leu.
    const letters = (answer.match(/[\p{L}\p{N}$]/gu) ?? []).length;
    if (answer === "" || letters === 0 || (answer.length <= 2 && !/\d/.test(answer)) || letters / Math.max(1, answer.replace(/\s/g, "").length) < 0.55) {
      reasons.push('"R." sem resposta legível: fração ou número misto que o OCR não leu');
    }
  }
  return reasons;
}

// ---------------------------------------------------------------------------------------------
// A estrutura: capítulos, seções, blocos de exercícios, itens
// ---------------------------------------------------------------------------------------------

interface Cell {
  readonly pieces: Piece[];
  readonly anchor: Anchor | null;
}

interface Extent {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface ItemDraft {
  number: number;
  column: number;
  pageNumber: number;
  texts: string[];
  slices: Map<number, Extent>;
  orphans: number;
  hasAnswer: boolean;
  /** O número foi corrigido pela sequência: o OCR não o leu, ou o leu fora de ordem. */
  repaired: boolean;
  /** A caixa inteira virou este item, porque o OCR não sustentou nenhum número (a grade de frações). */
  notSegmented?: boolean;
  /** Onde o número do item está na página: a âncora da grade (`fillLattice`). */
  anchorX?: number;
  anchorY?: number;
  /** O item não veio do OCR: a grade o deu pela posição (linha e coluna), e o recorte é o que importa. */
  fromLattice?: boolean;
}

interface GroupDraft {
  key: string;
  number: number | null;
  numberFrom: "ocr" | "sequência" | "cor" | "desconhecido";
  pageNumber: number;
  instruction: string;
  /** Por que a instrução não foi copiada ou foi limpa: vira `captureReview` nas questões do bloco. */
  instructionIssue?: string | null;
  fromTab: boolean;
  items: ItemDraft[];
  slices: Map<number, Extent>;
  /** O número que o OCR leu no círculo da aba, só para conferir com a contagem das abas. */
  ocrNumber?: number | null;
  /** O texto de cada linha da caixa, para o caso de o OCR não sustentar nenhum item. */
  rawTexts?: string[];
  rawBox?: { readonly pageNumber: number; readonly extent: Extent; readonly whole?: boolean }[];
}

/** Um parágrafo de teoria em construção: as linhas, onde ficam na página e por que vão à visão. */
interface TheoryParagraph {
  readonly parentKey: string;
  readonly kind: "prose" | "aside";
  readonly lines: { readonly pageNumber: number; readonly text: string; readonly y: number; readonly x1: number }[];
  readonly slices: Map<number, Extent>;
  readonly reasons: string[];
  /** A última linha (ou o lixo logo depois dela) foi de fração, radical ou fórmula: o vão que vem a seguir é da fórmula. */
  disturbed: boolean;
  /** A margem direita do texto, para dizer se a última linha foi até o fim (parágrafo que continua). */
  right: number;
}

type Node =
  | { readonly type: "draft"; readonly draft: DraftItem }
  | { readonly type: "group"; readonly group: GroupDraft; readonly parentKey: string | null };

interface PageGeometry {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  /** As caixas amarelas da página (`null` sem análise de cor) e a entrelinha: o recorte nunca sai delas. */
  readonly boxes?: readonly ColorBox[] | null;
  readonly step?: number;
}

/** O retângulo com uma folga, preso à página: a visão precisa da borda do que lê. */
function padded(extent: Extent, page: PageGeometry): Rect {
  const padX = page.width * 0.012;
  const padY = page.height * 0.004;
  return { x0: extent.x0 - padX, x1: extent.x1 + padX, y0: extent.y0 - padY, y1: extent.y1 + padY };
}

/**
 * O recorte preso à caixa amarela em que ele cai, e nunca mais baixo que uma linha.
 *
 * A caixa é o que o exercício é: o que passa dela é a faixa lateral, o rodapé ou o texto de baixo, e a
 * visão que lê região vazia ou alheia responde vazio ou inventa. A caixa é a que mais se sobrepõe ao
 * recorte (a mais próxima, se nenhuma o toca). Sem caixas (página que não passou pela cor), fica como veio.
 */
export function clampToBox(rect: Rect, page: PageGeometry): Rect {
  const boxes = page.boxes ?? [];
  if (boxes.length === 0) return rect;
  const overlap = (box: ColorBox): number =>
    Math.max(0, Math.min(rect.x1, box.x1) - Math.max(rect.x0, box.x0)) * Math.max(0, Math.min(rect.y1, box.y1) - Math.max(rect.y0, box.y0));
  const middle = (rect.y0 + rect.y1) / 2;
  const distance = (box: ColorBox): number => (middle < box.y0 ? box.y0 - middle : middle > box.y1 ? middle - box.y1 : 0);
  const box = [...boxes].sort((a, b) => overlap(b) - overlap(a) || distance(a) - distance(b))[0]!;
  let [x0, x1] = [Math.max(rect.x0, box.x0), Math.min(rect.x1, box.x1)];
  let [y0, y1] = [Math.max(rect.y0, box.y0), Math.min(rect.y1, box.y1)];
  if (x1 - x0 < page.width * 0.02) [x0, x1] = [box.x0, box.x1];
  const minimum = Math.min((page.step ?? 30) * 0.9, box.y1 - box.y0);
  if (y1 - y0 < minimum) {
    const center = Math.min(Math.max((y0 + y1) / 2 || middle, box.y0 + minimum / 2), box.y1 - minimum / 2);
    [y0, y1] = [center - minimum / 2, center + minimum / 2];
  }
  return { x0, x1, y0, y1 };
}

const regionsOf = (slices: ReadonlyMap<number, Extent>, geometry: ReadonlyMap<number, PageGeometry>): ProposedRegion[] =>
  [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      const extent = slices.get(pageNumber);
      return page && extent
        ? [{ pageNumber, box: toNormalizedBox(clampToBox(padded(extent, page), page), page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }]
        : [];
    });

/**
 * A região do parágrafo de teoria: o retângulo das linhas dele em cada página, com a folga de sempre e **sem**
 * a prisão à caixa amarela — a teoria mora fora delas.
 */
const plainRegions = (slices: ReadonlyMap<number, Extent>, geometry: ReadonlyMap<number, PageGeometry>): ProposedRegion[] =>
  [...slices.keys()]
    .sort((a, b) => a - b)
    .flatMap((pageNumber, index) => {
      const page = geometry.get(pageNumber);
      const extent = slices.get(pageNumber);
      return page && extent ? [{ pageNumber, box: toNormalizedBox(padded(extent, page), page), role: index === 0 ? ("PRIMARY" as const) : ("CONTINUATION" as const) }] : [];
    });

/**
 * Por que o parágrafo de teoria vai à visão: os sinais de conta que a camada do OCR estraga (fração
 * empilhada, expoente, barra de fração lida como pontuação…), os mesmos do exercício. Ficam de fora os que
 * só fazem sentido num item — o enunciado vazio e o "R." sem resposta.
 */
export function theorySignals(text: string): readonly string[] {
  const reasons = mathSignals(text, 0).filter((reason) => !reason.startsWith("enunciado vazio") && !reason.startsWith('"R."'));
  // A fração que o OCR leu como traço solto: "la fracción - Vamos…", "la raíz enésima de -" e a barra
  // que virou "——" no meio da frase.
  if (/[—–]{2,}|-{3,}|\s[—–-]\s*$|\s[—–-]\s+(?=[A-ZÁÉÍÓÚÑ])|\s[—–-]\s*\n/u.test(text)) reasons.push("traço solto onde havia fração ou fórmula: confira no recorte");
  // A linha de tabela ou de símbolos que a camada leu como palavras ("ke he das £ de [94 m£", o cabeçalho de kℓ hℓ daℓ):
  // quatro trechos ou mais e nenhuma palavra de cinco letras ou mais.
  const tokens = text.split(/\s+/).filter((token) => token !== "");
  const longest = Math.max(0, ...tokens.map((token) => token.replace(/[^\p{L}]/gu, "").length));
  if (tokens.length >= 4 && longest <= 4 && !/\n/.test(text)) reasons.push("linha sem palavra de verdade (tabela ou símbolos lidos como letras): confira no recorte");
  return reasons;
}

/**
 * Os recortes de itens vizinhos na mesma coluna não se sobrepõem: o item acaba onde o seguinte começa.
 * O numerador de uma fração do item k fica acima da linha do número, e o laço o põe no item aberto
 * (o k−1): sem o corte, o recorte do k−1 trazia o começo do k, e a visão juntava os dois.
 */
export function separateItems(items: readonly ItemDraft[], pageNumber: number): void {
  const onPage = items.flatMap((item) => {
    const extent = item.slices.get(pageNumber);
    return extent ? [extent] : [];
  });
  for (const above of onPage) {
    for (const below of onPage) {
      if (above === below || below.y0 <= above.y0) continue;
      const shared = Math.min(above.x1, below.x1) - Math.max(above.x0, below.x0);
      if (shared < Math.min(above.x1 - above.x0, below.x1 - below.x0) * 0.5) continue;
      if (above.y1 > below.y0) above.y1 = Math.max(above.y0 + 1, below.y0);
    }
  }
}

function grow(target: Map<number, Extent>, pageNumber: number, rect: Extent): void {
  const current = target.get(pageNumber);
  target.set(
    pageNumber,
    current
      ? { x0: Math.min(current.x0, rect.x0), x1: Math.max(current.x1, rect.x1), y0: Math.min(current.y0, rect.y0), y1: Math.max(current.y1, rect.y1) }
      : { ...rect },
  );
}

/**
 * O que fazer com a linha que vem depois de um item com resposta e não abre com número.
 *
 * O bloco acaba no fim da caixa amarela, e o OCR não dá a caixa. O que se vê:
 * - o exemplo resolvido ("1) Efectuar…", "2) …"), o título em versal e o vão maior que duas
 *   entrelinhas e meia **fecham** o bloco;
 * - uma linha **curta**, ou que começa em minúscula, é a resposta que deu a volta ("J., 27 a");
 * - uma linha longa que começa em maiúscula e está **no recuo do texto do bloco** é o item seguinte
 *   com o número perdido pelo OCR — comum: o dígito pequeno e cinza some, e o texto fica; fora do
 *   recuo é teoria (o enunciado em negrito de um problema resolvido começa 20 pt antes).
 */
function afterAnswer(
  line: OcrLine,
  previous: OcrLine | undefined,
  step: number,
  indent: number | null,
  width: number,
  answered: boolean,
): "end" | "item" | "continue" {
  if (EXAMPLE_START.test(line.text) || isCaps(line.text)) return "end";
  if (previous && line.y - previous.y > step * 2.5) return "end";
  if (!answered || indent === null) return "continue";
  // O número perdeu-se por inteiro, ou virou uma letra ("e De 75°…"): a linha começa um pouco antes
  // do recuo, no lugar do número, e o texto vem depois dele.
  const hanging = line.x0 < indent - width * 0.012 && line.x0 > indent - width * 0.07;
  if (hanging && /^\S{1,2}\s+[¿¡"(]?\p{Lu}/u.test(line.text) && line.text.length >= 20) return "item";
  if (!/^[¿¡"(]?\p{Lu}/u.test(line.text) || line.text.length < 28) return "continue";
  return Math.abs(line.x0 - indent) <= width * 0.014 ? "item" : "end";
}

/** A linha como células: um trecho que abre com número abre uma célula; o resto continua a anterior. */
function cellsOf(line: OcrLine): Cell[] {
  const cells: Cell[] = [];
  for (const [index, piece] of line.pieces.entries()) {
    const anchor = anchorOf(piece);
    const previous = line.pieces[index - 1];
    // Duas âncoras na mesma linha de base só são dois itens se há vão entre elas e o trecho de
    // antes acaba como resposta ou frase: "3.5" e "2,5" dentro do texto são decimais.
    const apart = previous === undefined || piece.x0 - previous.x1 > 12;
    const last = cells.at(-1);
    if (anchor && apart && (index === 0 || /[\p{L}\p{N}.?!:;)%$]$/u.test(previous?.text ?? ""))) cells.push({ pieces: [piece], anchor });
    else if (last) last.pieces.push(piece);
    else cells.push({ pieces: [piece], anchor: null });
  }
  return cells;
}

/**
 * As colunas da página, pelas linhas que trazem dois ou mais números lado a lado (a grade). Sem
 * nenhuma, a página tem uma coluna só — e um item que começa mais à direita, no meio da página,
 * não cria coluna: a lista centrada das somas é uma coluna recuada, não duas.
 */
function columnStarts(rows: readonly (readonly Cell[])[], width: number): number[] {
  const xs = rows.flatMap((row) => {
    const anchors = row.filter((cell) => cell.anchor !== null);
    return anchors.length >= 2 ? anchors.map((cell) => cell.pieces[0]!.x0) : [];
  });
  if (xs.length === 0) return [];
  const sorted = [...xs].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]!]];
  for (const x of sorted.slice(1)) {
    const last = clusters.at(-1)!;
    if (x - last[last.length - 1]! > width * 0.12) clusters.push([x]);
    else last.push(x);
  }
  return clusters.map((cluster) => Math.min(...cluster));
}

const columnOf = (starts: readonly number[], x: number, width: number): number => {
  let found = 0;
  starts.forEach((start, index) => {
    if (x >= start - width * 0.04) found = index;
  });
  return found;
};

interface WalkState {
  chapterNumber: number | null;
  chapterTitle: string | null;
  chapterKey: string | null;
  chapterPage: number;
  sectionKey: string | null;
  lastExercise: number | null;
  group: GroupDraft | null;
  keys: Set<string>;
  runStartsAtBook: boolean;
}

/** O número do bloco: o do círculo quando a sequência o confirma, senão o seguinte ao último. */
function exerciseNumber(state: WalkState, ocr: number | null, byColor = false): { value: number | null; from: GroupDraft["numberFrom"] } {
  const last = state.lastExercise;
  // Pela cor, cada aba é um Ejercicio e a numeração é contínua (1 a 363): conta-se. O círculo lido
  // pelo OCR só confere — e só dá o número da primeira aba de uma varredura que não começa no livro.
  if (byColor) {
    if (last !== null) return { value: last + 1, from: "cor" };
    if (ocr !== null) return { value: ocr, from: "ocr" };
    return state.runStartsAtBook ? { value: 1, from: "cor" } : { value: null, from: "desconhecido" };
  }
  if (ocr !== null && (last === null || (ocr > last && ocr <= last + 3))) return { value: ocr, from: "ocr" };
  if (last !== null) return { value: last + 1, from: "sequência" };
  return state.runStartsAtBook ? { value: 1, from: "sequência" } : { value: null, from: "desconhecido" };
}

/**
 * A instrução comum, das linhas que ficaram logo acima do item 1.
 *
 * Com aba, é tudo o que está colado ao item (o vão para a linha anterior é pequeno), mesmo sem dois
 * pontos: "Decir, por simple inspección, ¿qué % de" + "200 es 2?" é uma frase só. Sem aba, só se a
 * linha acaba em dois pontos, que é como o livro anuncia ("Efectuar:") — sem isso, a última linha
 * da teoria viraria instrução.
 */
function instructionOf(pending: readonly OcrLine[], anchorY: number, step: number, hasTab: boolean): Instruction {
  const picked: OcrLine[] = [];
  let below = anchorY;
  for (const line of [...pending].reverse()) {
    if (below - line.y > step * 1.9 || line.text.length > 160 || findAnswerMark(line.text) !== null) break;
    picked.unshift(line);
    below = line.y;
  }
  const text = picked
    .map((line) => line.text)
    .join(" ")
    .replace(/^[|!¡[\]\s]+/, "")
    .replace(/[|]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  // Um enunciado com a resposta colada ("…uniformidad? Rm-p=n-q") é um item sem número, não instrução.
  if (text === "" || /\?\s*$/.test(text) || /[?.]\s*R\S/.test(text)) return { text: "", issue: null };
  if (!(hasTab || /:\s*$/.test(text))) return { text: "", issue: null };
  return cleanInstruction(text);
}

interface Instruction {
  readonly text: string;
  /** Por que a instrução não foi copiada, ou foi limpa: a revisão vê. */
  readonly issue: string | null;
}

/** Uma palavra de frase: letras (com acento), apóstrofo, ponto de sigla ("m.c.d.") e a pontuação do fim. */
const SENTENCE_WORD = /^[¿¡("“']?\p{L}[\p{L}'’.-]*[)"”.,:;!?%]*$/u;
/** O que um trecho de frase pode ter: letras, dígitos e os sinais de conta e de pontuação. */
const SENTENCE_CHARS = /^[\p{L}\p{N}.,()%°º²³'’:;?!¿¡"“”/+\-−–—×÷=<>√π∞≤≥±∪∩]+$/u;

/**
 * A instrução que parece frase, ou nada. O OCR deixa na frente dela o lixo dos enfeites ("—[——Uola _
 * Averiguar sí son…"): o que vem **depois do último trecho de lixo** — o que tem símbolo fora do
 * repertório da frase, ou só sinais soltos — é a frase. O que não passa de "parece frase" (palavras de
 * verdade, quase tudo em letra, começando em maiúscula) não é copiado, e o item diz por quê.
 */
export function cleanInstruction(raw: string): Instruction {
  let tokens = raw.split(/\s+/).filter((token) => token !== "");
  const isJunk = (token: string): boolean => !SENTENCE_CHARS.test(token) || (!/[\p{L}\p{N}]/u.test(token) && !/^[+=×÷−<>/:%-]$/u.test(token));
  const lastJunk = tokens.reduce((found, token, index) => (isJunk(token) ? index : found), -1);
  const cleaned = lastJunk >= 0;
  if (cleaned) tokens = tokens.slice(lastJunk + 1);
  const words = tokens.filter((token) => SENTENCE_WORD.test(token) && token.replace(/[^\p{L}]/gu, "").length >= 2);
  const joined = tokens.join("");
  const letters = joined.replace(/[^\p{L}]/gu, "").length;
  const enough = words.length >= 2 || (words.length === 1 && /:$/.test(tokens.at(-1) ?? ""));
  const looksLikeSentence = enough && words.length >= tokens.length * 0.5 && joined.length > 0 && letters / joined.length >= 0.6 && /^[¿¡("“']?\p{Lu}/u.test(tokens[0] ?? "");
  if (!looksLikeSentence) return { text: "", issue: `a instrução do bloco veio com lixo do OCR e não foi copiada ("${raw.slice(0, 60)}")` };
  return { text: tokens.join(" "), issue: cleaned ? "a instrução do bloco foi limpa de lixo do OCR: confira" : null };
}

/**
 * A linha é título em versal: o versal de 6 letras ou mais (`isCaps`), ou a palavra curta ("SUMA", "RESTA",
 * "CUBO") em corpo maior que o do texto — o título preto que abre um assunto não tem medalhão e é curto.
 */
function isHeadingLine(line: OcrLine, read: ReadPage, merging = false): boolean {
  // O versal miúdo (corpo 14; o título tem de 24 a 48) é o OCR da textura de uma ilustração, não título. O corpo
  // que o OCR dá varia de página para página (de 19 a 39), e por isso a régua é absoluta.
  if ((line.pieces[0]?.size ?? MIN_TEXT_SIZE) < MIN_TEXT_SIZE) return false;
  if (isCaps(line.text)) return true;
  if (merging) return false;
  // O ordinal romano que o OCR lê em minúscula ("ll. RESTA" é o "II. RESTA"): o que vem depois dele é que é versal.
  const head = line.text.split(/\s+/)[0] ?? "";
  if (startsWithRoman(line.text)) {
    const rest = line.text.slice(line.text.indexOf(head) + head.length).replace(/[^\p{L}]/gu, "");
    return rest.length >= 4 && rest === rest.toUpperCase();
  }
  const letters = line.text.replace(/[^\p{L}]/gu, "");
  const size = line.pieces[0]?.size ?? 0;
  return letters.length >= 4 && letters.length < 6 && !/\d/.test(line.text) && letters === letters.toUpperCase() && size >= read.bodySize * 1.1;
}

/** O menor corpo de texto do livro (o OCR dá de 19 a 39); o que vem abaixo é a textura de uma ilustração lida como letra. */
const MIN_TEXT_SIZE = 16;

/** O rótulo em versal que acompanha um título sem ser parte dele. */
const LABEL_WORD = /^(?:REGLA|NOTAS?|OBSERVACION|EXPLICACION|EJEMPLOS?|DEMOSTRACION|REGLA GENERAL)\W*$/;

/** O ordinal romano na frente da linha ("II. LEY CONMUTATIVA"): o subtítulo que começa ali é um título só dele. */
const startsWithRoman = (text: string): boolean => {
  const head = text.replace(/^[^\p{L}]+/u, "").split(/\s+/)[0] ?? "";
  return /^[IVXLl1|!]{1,4}[.,]$/.test(head) && romanPrefix(head) !== null;
};

/**
 * O título em versal e as linhas em versal logo abaixo dele ("MANERA DE HALLAR EL CUBO…" / "SE CONOCE…").
 * O subtítulo com ordinal romano ("V. LEY DE MONOTONÍA") não se funde ao título de cima: o livro os põe um
 * sob o outro, e a v2 os lia como um título só ("Suma de igualdades y desigualdades v. ley de monotonía").
 */
function sectionAt(read: ReadPage, at: number): { raw: string; title: string; rect: Rect; last: number } | null {
  const rows = read.lines;
  const step = read.step;
  const first = rows[at];
  if (!first || !isHeadingLine(first, read)) return null;
  let last = at;
  while (rows[last + 1] && isHeadingLine(rows[last + 1]!, read, true) && rows[last + 1]!.y - rows[last]!.y <= step * 1.7 && !startsWithRoman(rows[last + 1]!.text)) last++;
  const lines = rows.slice(at, last + 1);
  const raw = lines.map((line) => line.text.replace(/^[^\p{L}]+/u, "")).join(" ");
  return {
    raw,
    title: cleanTitle(raw),
    rect: {
      x0: Math.min(...lines.map((line) => line.x0)),
      x1: Math.max(...lines.map((line) => line.x1)),
      y0: first.y - step * 0.8,
      y1: rows[last]!.y + step * 0.4,
    },
    last,
  };
}

/**
 * O número que o item leva: o que o OCR leu, quando cabe na sequência do bloco; senão, o seguinte
 * ao último da mesma coluna. Na grade, a leitura é por linha e a numeração por coluna ("1 4", "2 5"
 * e "3 6"): um número ainda não usado vale mesmo fora de ordem.
 */
function pickNumber(group: GroupDraft, anchor: Anchor | null, column: number, multi: boolean): { number: number; repaired: boolean } | null {
  const used = new Set(group.items.map((item) => item.number));
  const max = Math.max(0, ...used);
  const read = anchor?.read ?? null;
  const tight = anchor?.tight ?? false;

  if (group.items.length === 0) {
    const first = read !== null && read >= 1 && read <= 3 && !tight ? read : 1;
    return tight && read !== 1 ? null : { number: first, repaired: read !== first };
  }
  if (read !== null && read >= 1 && !used.has(read)) {
    if (tight) return read === max + 1 || (multi && read <= max + 40) ? { number: read, repaired: false } : null;
    // Na grade o número salta de uma coluna para a outra (de 1 a 11), mas não passa de umas quatro colunas.
    if ((multi && read <= max + 40) || read <= max + 8) return { number: read, repaired: false };
  }
  // O decimal colado ("1,200") que não cabe na sequência é texto, não item.
  if (tight) return null;
  // Reparo: o seguinte ao último da coluna, e se já estiver em uso, ao maior do bloco.
  const inColumn = [...group.items].reverse().find((item) => item.column === column);
  let candidate = (inColumn?.number ?? max) + 1;
  while (used.has(candidate)) candidate++;
  return { number: candidate, repaired: true };
}

/**
 * O próximo item emendado no texto do anterior, depois da resposta: "R. 1 dam 603 m 10. 89,306 km".
 * Devolve onde ele começa, o número lido e quanto do texto é o número e o ponto.
 */
function embeddedAnchor(text: string, used: ReadonlySet<number>): { index: number; read: number; prefix: number } | null {
  const mark = findAnswerMark(text);
  if (mark === null) return null;
  const max = Math.max(0, ...used);
  // "10. 89,306": o número, o ponto e um espaço. Ou "— 22 600es" / "— 24.600es", o travessão que o
  // livro põe entre as colunas da grade, com o número sem o ponto ou com o dígito colado.
  const patterns = [/(?<=\s)(\d{1,3})\s*[.,]\s+(?=\S)/g, /[—–-]\s*(\d{1,3})\s*[.,]?\s*(?=\d)/g];
  const found: { index: number; read: number; prefix: number }[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = mark.end;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const read = Number.parseInt(match[1]!, 10);
      if (read >= 2 && !used.has(read) && read <= max + 40) {
        found.push({ index: match.index, read, prefix: match[0].length });
        break;
      }
    }
  }
  return found.sort((x, y) => x.index - y.index)[0] ?? null;
}

/** O bloco de exercícios abre na aba, ou no item 1 com um "R." logo adiante (a teoria não tem "R."). */
function opensGroup(rows: readonly (readonly Cell[])[], at: number, anchor: Anchor, hasTab: boolean): boolean {
  if (hasTab) return anchor.read === null || anchor.read <= 3;
  if ((anchor.read !== 1 && anchor.read !== 2) || anchor.tight) return false;
  const ahead = rows.slice(at, at + 14);
  const text = ahead.map((row) => row.map((cell) => cell.pieces.map((piece) => piece.text).join(" ")).join(" ")).join(" ");
  const next = (number: number) => ahead.slice(1).some((row) => row.some((cell) => cell.anchor?.read === number));
  // Com resposta no próprio item, ou com o item seguinte logo abaixo: nem todo bloco traz o "R."
  // (há blocos só de enunciados), e a lista numerada de teoria quase nunca chega ao 2 em linhas
  // seguidas. O bloco que abre no 2 é o que perdeu o "1." para o OCR (o enunciado em tabela).
  return anchor.read === 1 ? hasAnswerMark(text) || next(2) : next(3);
}

/**
 * A grade de itens que o OCR não sustenta: dois, três ou quatro itens por linha, numerados por
 * coluna ("1 a 7" na primeira, "8 a 14" na segunda), cada um uma fração empilhada. O OCR lê o número
 * de alguns, lê errado o de outros ("14" vira "44") e perde o resto — mas a grade é regular, e a
 * geometria do que ele leu dá a do que perdeu.
 *
 * As células vêm só do que o OCR leu **dentro da caixa amarela**, nunca de uma conta que sai dela:
 * - as colunas são os x de início das âncoras ("k.") lidas, agrupados; as linhas, os y delas, com o
 *   passo da grade (a menor distância entre duas linhas) para as que ninguém leu;
 * - a posição (coluna, linha) é que dá o número: o da coluna é a base que a maioria dos lidos dela
 *   confirma (`k − linha`), e a coluna que o OCR leu errado herda a da vizinha mais a altura da grade;
 *   o "44" lido na 3ª linha da 2ª coluna é o 10;
 * - todas as colunas menos a última têm todas as linhas; a última tem até a linha do último item lido;
 * - a célula (coluna × entrelinha) é presa à caixa pelo recorte (`clampToBox`), e a coluna da direita
 *   acaba na margem do texto.
 *
 * Só dispara com ao menos duas colunas e duas linhas em que dois itens dividem a altura: uma lista de
 * uma coluna não tem grade.
 */
export function fillLattice(
  group: GroupDraft,
  page: { readonly pageNumber: number; readonly width: number; readonly height: number; readonly boxes?: readonly ColorBox[] | null; readonly right?: number; readonly lines?: readonly OcrLine[] },
): void {
  const placed = group.items.filter(
    (item) => item.anchorX !== undefined && item.anchorY !== undefined && item.pageNumber === page.pageNumber && !item.notSegmented && !item.fromLattice,
  );
  if (placed.length < 3) return;
  const W = page.width;
  const H = page.height;

  // As colunas: o x de início das âncoras.
  const byX = [...placed].sort((a, b) => a.anchorX! - b.anchorX!);
  const clusters: ItemDraft[][] = [[byX[0]!]];
  for (const item of byX.slice(1)) {
    const last = clusters.at(-1)!;
    if (item.anchorX! - last[last.length - 1]!.anchorX! > W * 0.06) clusters.push([item]);
    else last.push(item);
  }
  if (clusters.length < 2 || clusters.length > 6) return;
  const colX = clusters.map((column) => median(column.map((item) => item.anchorX!)));
  const colOfItem = (item: ItemDraft): number => clusters.findIndex((column) => column.includes(item));

  // As linhas: o passo é a mediana de (Δy / Δnúmero) dos pares da mesma coluna — a de uma coluna em
  // que o OCR leu os números —, e cada âncora cai na linha mais próxima da reta.
  const steps: number[] = [];
  for (const column of clusters) {
    const sorted = [...column].sort((a, b) => a.anchorY! - b.anchorY!);
    sorted.slice(1).forEach((item, i) => {
      const dn = item.number - sorted[i]!.number;
      if (dn >= 1) steps.push((item.anchorY! - sorted[i]!.anchorY!) / dn);
    });
  }
  const top = Math.min(...placed.map((item) => item.anchorY!));
  const ys = placed.map((item) => item.anchorY!);
  /** O quanto as âncoras fogem das linhas de um passo, em fração do passo: a média e o pior caso. */
  const misfit = (step: number): { mean: number; worst: number } => {
    const errors = ys.map((y) => Math.abs((y - top) / step - Math.round((y - top) / step)));
    return { mean: errors.reduce((sum, e) => sum + e, 0) / errors.length, worst: Math.max(...errors) };
  };
  const fits = (step: number): boolean => step >= H * 0.02 && step <= H * 0.2 && misfit(step).mean <= 0.12 && misfit(step).worst <= 0.3;
  // O passo pela numeração, quando serve; senão o maior passo que as linhas lidas confirmam.
  const byNumbers = steps.length > 0 ? median(steps) : 0;
  const candidates = ys
    .flatMap((a) => ys.map((b) => Math.abs(a - b)))
    .flatMap((distance) => [distance, distance / 2, distance / 3])
    .filter((step) => step >= H * 0.02 && step <= H * 0.2)
    .sort((a, b) => b - a);
  const pitch = fits(byNumbers) ? byNumbers : (candidates.find(fits) ?? 0);
  if (pitch === 0) return;
  const rowOfY = (y: number): number => Math.round((y - top) / pitch);
  const rowCount = Math.max(...placed.map((item) => rowOfY(item.anchorY!))) + 1;
  if (rowCount < 2) return;
  const yOfRow = (row: number): number => {
    // A linha que alguém leu vale pelo y lido; a que ninguém leu, pela reta da grade.
    const seen = placed.filter((item) => rowOfY(item.anchorY!) === row).map((item) => item.anchorY!);
    return seen.length > 0 ? median(seen) : top + row * pitch;
  };
  const rowY = [yOfRow(0)];

  const cellOf = new Map<ItemDraft, { column: number; row: number }>();
  for (const item of placed) cellOf.set(item, { column: colOfItem(item), row: rowOfY(item.anchorY!) });

  // Duas colunas com item na mesma linha: é o que faz da lista uma grade.
  const rowsWithTwo = new Set<number>();
  for (let row = 0; row < rowCount; row++) {
    if (new Set(placed.filter((item) => cellOf.get(item)!.row === row).map((item) => cellOf.get(item)!.column)).size >= 2) rowsWithTwo.add(row);
  }
  if (rowsWithTwo.size < 2) return;

  // A base de cada coluna (o número da primeira linha), pelo voto dos números lidos.
  const bases = clusters.map((column): number | null => {
    const votes = new Map<number, number>();
    for (const item of column) {
      const base = item.number - cellOf.get(item)!.row;
      votes.set(base, (votes.get(base) ?? 0) + 1);
    }
    const [best, count] = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [null, 0];
    return best !== null && best >= 1 && count >= 2 && count * 10 >= column.length * 6 ? best : null;
  });
  // A última coluna pode ter menos linhas que as outras: tem até a última linha em que há texto do OCR
  // (o "R." e a fração da resposta) na faixa dela, e ao menos a do último número lido.
  const lastColumn = clusters.length - 1;
  const lastRows = ((): number => {
    const seen = Math.max(...clusters[lastColumn]!.map((item) => cellOf.get(item)!.row)) + 1;
    const edge = colX[lastColumn]! - W * 0.015;
    const inText = (page.lines ?? []).flatMap((line) => line.pieces).filter((piece) => piece.x0 >= edge && piece.y > top - pitch * 0.5 && piece.text.trim() !== "");
    const rows = inText.map((piece) => rowOfY(piece.y)).filter((row) => row >= 0 && row < rowCount);
    return Math.max(seen, ...rows.map((row) => row + 1));
  })();
  const rowsIn = (c: number): number => (c === lastColumn ? lastRows : rowCount);
  const resolved: (number | null)[] = [...bases];
  // A coluna que o OCR leu errado herda a da vizinha, somando a altura da grade; a do meio, a da esquerda.
  for (let c = 0; c < clusters.length; c++) {
    if (resolved[c] !== null) continue;
    const left = bases.reduce<number>((found, value, i) => (i < c && value !== null ? i : found), -1);
    const right = bases.findIndex((value, i) => i > c && value !== null);
    if (left >= 0) resolved[c] = bases[left]! + (c - left) * rowCount;
    else if (right >= 0) resolved[c] = bases[right]! - (right - c) * rowCount;
  }
  if (resolved.some((value) => value === null || value < 1)) return;
  // A coluna com um só número lido que a vizinha não confirma: o número pode ser o certo, e a grade
  // vista na página, curta. Sem mais de uma leitura que discorde entre si, a herança não vale.
  for (let c = 0; c < clusters.length; c++) {
    const only = clusters[c]!.length === 1 ? clusters[c]![0]! : null;
    if (bases[c] === null && only !== null && only.number - cellOf.get(only)!.row !== resolved[c]) return;
  }
  // A numeração é por coluna e contínua: a coluna seguinte começa onde a anterior acaba. O que não fecha
  // essa conta (a lista de uma coluna com o recuo mudando, duas leituras que discordam) não é a grade.
  for (let c = 0; c + 1 < clusters.length; c++) if (resolved[c + 1] !== resolved[c]! + rowCount) return;
  // Os números lidos têm de concordar com a grade, ao menos metade deles: senão não é a grade que se pensou.
  const agree = placed.filter((item) => item.number === resolved[cellOf.get(item)!.column]! + cellOf.get(item)!.row).length;
  if (agree * 2 < placed.length) return;

  const box = (page.boxes ?? []).find((candidate) => rowY[0]! >= candidate.y0 && rowY[0]! <= candidate.y1 + pitch * 0.5);
  const textRight = Math.min(box?.x1 ?? W, (page.right ?? W) + W * 0.012);
  const cell = (column: number, row: number): Extent => {
    const next = colX[column + 1];
    const y = yOfRow(row);
    return {
      x0: colX[column]! - W * 0.015,
      x1: next !== undefined ? next - W * 0.015 : Math.max(textRight, colX[column]! + W * 0.15),
      y0: y - pitch * 0.5,
      y1: y + pitch * 0.5,
    };
  };

  // Cada item lido vai para a sua célula, com o número que a posição dá; a célula vazia vira item da grade.
  const target = new Map<number, ItemDraft | null>();
  for (let c = 0; c < clusters.length; c++) {
    for (let row = 0; row < rowsIn(c); row++) target.set(resolved[c]! + row, null);
  }
  for (const item of placed) {
    const at = cellOf.get(item)!;
    if (at.row >= rowsIn(at.column)) return;
    const n = resolved[at.column]! + at.row;
    if (target.get(n) !== null && target.get(n) !== undefined) return;
    target.set(n, item);
  }
  // Os itens de outras páginas, ou de fora da grade, mantêm o número: a grade não pode repeti-lo.
  const others = new Set(group.items.filter((item) => !placed.includes(item)).map((item) => item.number));
  if ([...target.keys()].some((n) => others.has(n))) return;

  for (const [n, item] of [...target.entries()].sort((a, b) => a[0] - b[0])) {
    const column = clusters.findIndex((_, c) => n >= resolved[c]! && n < resolved[c]! + rowsIn(c));
    const row = n - resolved[column]!;
    const extent = cell(column, row);
    if (item) {
      if (item.number !== n) {
        item.texts = item.texts.map((text, i) => (i === 0 ? text.replace(/^\s*\d{1,3}\s*[.,]/, `${n}.`) : text));
        item.number = n;
        item.repaired = true;
      }
      item.column = column;
      const next = new Map(item.slices);
      next.set(page.pageNumber, extent);
      item.slices = next;
      continue;
    }
    const slices = new Map<number, Extent>([[page.pageNumber, extent]]);
    group.items.push({ number: n, column, pageNumber: page.pageNumber, texts: [], slices, orphans: 0, hasAnswer: false, repaired: true, fromLattice: true });
    grow(group.slices, page.pageNumber, extent);
  }
}

/** O número do bloco, e quanto se confia nele: a contagem das abas confere com o círculo, ou diverge dele. */
function groupContinuity(group: GroupDraft): number {
  if (group.numberFrom === "cor") return group.ocrNumber == null || !plausibleDivergence(group) ? (group.ocrNumber === group.number ? 0.98 : 0.9) : 0.55;
  return group.numberFrom === "ocr" ? 0.95 : group.numberFrom === "sequência" ? 0.8 : 0.4;
}

/**
 * O círculo lido diverge da contagem de um jeito que merece atenção: perto dela (de 1 a 6 de
 * diferença), que é o que um bloco perdido ou a mais produz. O OCR lê o círculo errado quase sempre
 * ("4", "1", "290" para o 28, o 142…): leitura longe da contagem é ruído, e não diz nada.
 */
const plausibleDivergence = (group: GroupDraft): boolean =>
  group.ocrNumber != null && group.number !== null && group.ocrNumber !== group.number && Math.abs(group.ocrNumber - group.number) <= 6;

function groupNumberEvidence(group: GroupDraft): string {
  switch (group.numberFrom) {
    case "cor":
      if (group.ocrNumber == null) return "número pela contagem das abas (o círculo não foi lido pelo OCR)";
      if (group.ocrNumber === group.number) return "número pela contagem das abas, e o círculo lido pelo OCR confere";
      return plausibleDivergence(group)
        ? `número pela contagem das abas; o círculo lido pelo OCR diz ${group.ocrNumber}, e diverge — confira`
        : "número pela contagem das abas (o círculo lido pelo OCR está ilegível)";
    case "ocr":
      return "número do círculo lido e coerente com a sequência";
    case "sequência":
      return "número pela sequência dos blocos (o círculo não foi lido)";
    default:
      return "número desconhecido: a varredura começou no meio do livro";
  }
}

/**
 * Os itens, os blocos e a árvore de um livro inteiro.
 *
 * Uma máquina de estados sobre as páginas, em ordem: o capítulo vem do cabeçalho e da abertura; a
 * seção, da linha em versal; o bloco abre na aba ou no item 1; o item abre no número; e cada linha
 * entra no item aberto na coluna dela. O número do item é o que o OCR leu quando a sequência o
 * confirma, e o seguinte ao último quando não (o dígito pequeno e cinza se perde com frequência); o
 * número do bloco é o do círculo quando bate com a sequência, e o seguinte ao último quando não. O
 * que a sequência decidiu sozinha fica marcado, e a confiança cai.
 */
function buildItems(pages: readonly PageModel[]): DraftItem[] {
  // O vocabulário do livro, da prosa de todas as páginas: diz se um título versal foi lido ou inventado pelo OCR.
  const vocabulary: Vocabulary = buildVocabulary(pages.flatMap((page) => page.lines.map((line) => line.text)));
  const state: WalkState = {
    chapterNumber: null,
    chapterTitle: null,
    chapterKey: null,
    chapterPage: 0,
    sectionKey: null,
    lastExercise: null,
    group: null,
    keys: new Set(),
    runStartsAtBook: (pages[0]?.pageNumber ?? 1) <= 45,
  };
  const nodes: Node[] = [];
  const geometry = new Map<number, PageGeometry>();
  const uniqueKey = (base: string): string => {
    let key = base;
    for (let n = 2; state.keys.has(key); n++) key = `${base}#${n}`;
    state.keys.add(key);
    return key;
  };

  // ---- A teoria: parágrafos que viram o corpo da seção (ou do capítulo, antes da primeira seção) ----
  let theory: TheoryParagraph | null = null;
  /** Por que o próximo parágrafo vai à visão: o termo vermelho que o OCR perdeu e coisas assim. */
  let carried: string[] = [];
  let contentCount = 0;

  const flushTheory = () => {
    const paragraph = theory;
    theory = null;
    if (!paragraph) return;
    const text = paragraph.lines.map((line) => line.text.trim()).join("\n");
    if ((text.match(/\p{L}/gu) ?? []).length < 3) return;
    const reasons = [
      ...paragraph.reasons,
      ...(paragraph.kind === "aside" ? ["fórmula, conta armada ou rótulo de figura em destaque: a camada de texto não garante o que leu"] : []),
      ...theorySignals(text),
    ];
    const first = paragraph.lines[0]!;
    const needsMath = reasons.length > 0;
    nodes.push({
      type: "draft",
      draft: {
        key: uniqueKey(`CONTENT:${first.pageNumber}:${++contentCount}`),
        parentKey: paragraph.parentKey,
        kind: "CONTENT",
        originalLabel: null,
        number: null,
        title: null,
        pageNumber: first.pageNumber,
        printedPage: null,
        regions: plainRegions(paragraph.slices, geometry),
        text,
        latex: null,
        needsMath,
        confidence: 0,
        confidenceParts: { pattern: 0.9, layout: needsMath ? 0.6 : 0.9, continuity: 0.9 },
        evidence: [
          paragraph.kind === "aside" ? "trecho em destaque, fora da coluna do texto" : "parágrafo de teoria, fora das caixas de exercício",
          ...reasons.map((reason) => `visão: ${reason}`),
        ],
        // A visão lê o trecho inteiro com o prompt de teoria (vision-prompts.ts): sem número de item e sem "R.".
        metadata: { visionPrompt: "aritmetica-teoria" },
        lines: [],
      },
    });
  };

  const STACKED_REASON = "fração ou radical embutido na linha: o OCR a leu com o corpo inflado pelo numerador (confira no recorte)";
  const IMPOSSIBLE_REASON = "fração ou radical embutido na linha: o OCR leu palavra que o espanhol não tem (confira no recorte)";
  const LOST_REASON = "trecho que a camada de texto não leu (fórmula em destaque, conta ou linha em duas colunas): confira no recorte";

  /**
   * Uma linha que a camada leu como lixo (ou não leu) dentro da teoria: sai do texto, mas o parágrafo de
   * cima, se ela está perto dele, a leva ao recorte da visão — e a visão a lê onde o OCR não sabe.
   */
  const lose = (read: ReadPage, line: OcrLine) => {
    const open = theory;
    const last = open?.lines.at(-1);
    if (!open || !last || last.pageNumber !== read.pageNumber || line.y - last.y > read.step * 4.2) return;
    if (!open.reasons.includes(LOST_REASON)) open.reasons.push(LOST_REASON);
    open.disturbed = true;
    grow(open.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
  };

  /**
   * O vão depois de uma linha que acaba em ":" ("…tendremos:") é a fórmula em destaque, desenhada, que o OCR
   * não leu: sem linha nenhuma para ele deixar de fora, só o vão a denuncia. O parágrafo de cima a leva.
   */
  const gapBefore = (read: ReadPage, line: OcrLine) => {
    const open = theory;
    const last = open?.lines.at(-1);
    if (!open || !last || last.pageNumber !== read.pageNumber || !/:\s*$/.test(last.text)) return;
    if (line.y - last.y < read.step * 1.9 || line.y - last.y > read.step * 9) return;
    if (!open.reasons.includes(LOST_REASON)) open.reasons.push(LOST_REASON);
    grow(open.slices, read.pageNumber, { x0: read.left, x1: read.right, y0: last.y + read.step * 0.3, y1: line.y - read.step * 0.8 });
  };

  /**
   * Põe a linha no parágrafo aberto, ou abre um. O que abre parágrafo novo: o vão maior que uma
   * entrelinha e meia; o recuo de parágrafo (3,3% da largura) depois de uma linha que terminou; o item
   * numerado ("1)", "a)"); a mudança entre texto e trecho em destaque; e o começo de outra seção.
   */
  const addTheory = (read: ReadPage, line: OcrLine, override?: string) => {
    const parentKey = state.sectionKey ?? state.chapterKey;
    if (parentKey === null || line.text.trim() === "") return;
    // A página de abertura de capítulo: a legenda da ilustração (em duas colunas), o rótulo "Capítulo I" e o título versal não são teoria.
    if (read.opening && line.y <= read.opening.rect.y1) return;
    const W = read.width;
    const text = (override ?? line.text).trim();
    // A legenda de ilustração em duas colunas vira uma linha só no OCR ("…se en- como la distribución…"), e o
    // texto miúdo de decoração (corpo 14, contra 22 do texto) é ruído: nenhum dos dois é o texto do livro.
    const gaps = line.pieces.slice(1).map((piece, index) => ({ gap: piece.x0 - line.pieces[index]!.x1, before: line.pieces[index]!.x1 - line.x0, after: line.x1 - piece.x0 }));
    if (gaps.some((g) => g.gap >= W * 0.045 && g.before >= W * 0.25 && g.after >= W * 0.25)) {
      // Duas colunas com conta ("1) 3⁵ ÷ 3² = … R.   3) 2ᵐ ÷ 2ⁿ = … R."): é a linha de exemplos, que só a visão lê.
      if (/=|\bR\./.test(text)) lose(read, line);
      return;
    }
    if ((line.pieces[0]?.size ?? MIN_TEXT_SIZE) < MIN_TEXT_SIZE) return;
    let kind = theoryLineKind(text, { x0: line.x0, x1: line.x1, left: read.left, right: read.right, width: W });
    // Em destaque, sem palavra de verdade (minúscula, 3 letras ou mais) e sem conta: o rótulo de uma figura
    // ("CONJUNTOS 1º CASO", "ABCD ABCDE ABC", "00 II Ne").
    if (kind === "aside" && !/\p{Ll}{3,}/u.test(text) && !/=/.test(text)) kind = "junk";
    if (kind === "junk") {
      // O que a camada leu de uma fórmula em destaque sem palavra ("alada]", "A =") some do texto, mas o
      // parágrafo de cima precisa saber que ali havia algo para a visão ler. Também o numerador e o
      // denominador soltos ("n n a", "b b b"): linha curtíssima de letras de 1 a 2 caracteres entre linhas de texto.
      if (/[=\d]/.test(text) || text.split(/\s+/).every((token) => token.replace(/[^\p{L}\p{N}]/gu, "").length <= 2)) lose(read, line);
      return;
    }
    gapBefore(read, line);
    // A linha com fração ou radical embutido: o OCR a lê com o corpo inflado (a altura do numerador entra na
    // altura da linha: corpo 45 e 56 contra 22 do texto na p. 359) ou com letra que o espanhol não tem ("Ñl").
    // O termo em versal que abre a frase vem maior (corpo 30) e não é fração: só contam os trechos com minúscula.
    const size = Math.max(...line.pieces.filter((piece) => /\p{Ll}/u.test(piece.text)).map((piece) => piece.size), 0);
    const pitch = Math.min(read.step, read.bodySize * 1.6);
    // A linha que abre com o termo em versal vermelho vem inteira com o corpo do termo (30 contra 22): não é fração.
    const inflated = size >= read.bodySize * 1.3 && capsRun(text) === null;
    const impossible = hasImpossibleToken(text);
    const disturbed = inflated || impossible;

    const previous = theory?.lines.at(-1);
    let fresh = theory === null || previous === undefined || theory.parentKey !== parentKey || theory.kind !== kind;
    if (!fresh && theory && previous) {
      const indented = line.x0 - read.left > W * 0.02;
      const ended = /[.:;!?)]\s*$/.test(previous.text) || previous.x1 < theory.right - W * 0.07;
      if (previous.pageNumber === read.pageNumber) {
        fresh = line.y - previous.y > read.step * 1.45;
        // O vão que a fórmula abre no meio da frase não parte o parágrafo: o que vem depois do vão continua a
        // frase (começa em minúscula, ou a de cima não terminou).
        if (fresh && (theory.disturbed || disturbed) && line.y - previous.y <= pitch * 3.2 && (/^\p{Ll}/u.test(text) || !/[.:;!?)]\s*$/.test(previous.text))) fresh = false;
        if (!fresh && kind === "prose") fresh = ended && (indented || /^\(?\d{1,2}\)\s|^[a-z]\)\s/.test(text));
        // A linha curta, sem pontuação no fim, e a frase que começa em maiúscula na de baixo: o subtítulo em
        // negrito do livro ("Conjuntos finitos e infinitos"), que é um trecho só dele.
        if (!fresh && kind === "prose") {
          fresh = previous.x1 < theory.right - W * 0.3 && !/[.,;:)?!]\s*$/.test(previous.text) && /^[¿¡(\p{Lu}]/u.test(text) && theory.lines.length <= 2;
        }
      } else {
        // A página virou: o parágrafo continua se a linha de cima ficou no meio da frase e esta não é recuada.
        const unfinished = !/[.:;!?)]\s*$/.test(previous.text) && previous.x1 >= theory.right - W * 0.05;
        fresh = !(kind === "prose" && unfinished && !indented);
      }
    }
    if (fresh) {
      flushTheory();
      theory = { parentKey, kind, lines: [], slices: new Map(), reasons: carried, disturbed: false, right: read.right };
      carried = [];
    }
    const current = theory!;
    current.right = Math.max(current.right, read.right);
    current.lines.push({ pageNumber: read.pageNumber, text, y: line.y, x1: line.x1 });
    current.disturbed = disturbed;
    if (disturbed) {
      const why = inflated ? STACKED_REASON : IMPOSSIBLE_REASON;
      if (!current.reasons.includes(why)) current.reasons.push(why);
      // O numerador fica acima da linha de base e o denominador abaixo: o recorte sobe e desce o corpo inflado.
      grow(current.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: line.y - Math.max(read.step * 0.8, size * 1.1), y1: line.y + Math.max(read.step * 0.45, size * 0.6) });
    } else {
      grow(current.slices, read.pageNumber, { x0: line.x0, x1: line.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 });
    }
  };

  const EXAMPLE_REASON =
    "caixa de exemplos com as contas em duas colunas: a camada de texto perde um dos lados e a ordem de leitura, e só a visão confere a caixa inteira";

  /**
   * A caixa de exemplos com as contas em duas colunas ("1) 3⁵ ÷ 3² = … R.     3) 2ᵐ ÷ 2ⁿ = … R."): o OCR lê a linha de
   * baixo com um lado só, e perde o lado esquerdo da seguinte ("2)" some, e o "4)" fica sozinho). A geometria da camada
   * não é de confiança, e nada pode sumir: a caixa inteira vira **um** trecho de teoria, com as linhas na ordem em que
   * o OCR as deu (de cima para baixo, cada linha da esquerda para a direita), e a visão lê o recorte da caixa toda.
   * Devolve `true` quando tomou as linhas da caixa; a caixa de uma coluna só segue o caminho normal.
   */
  const exampleBox = (read: ReadPage, rect: Rect, rowIndex: number, consumed: Set<number>): boolean => {
    const parentKey = state.sectionKey ?? state.chapterKey;
    if (parentKey === null) return false;
    const W = read.width;
    const width = rect.x1 - rect.x0;
    const inside: number[] = [];
    // O título (versal, ou com medalhão) que cai no fundo do retângulo da cor abre outra seção: a caixa acaba nele.
    const stop = Math.min(...read.medals.map((medal) => medal.rect.y0 - read.step * 0.5).filter((y) => y > rect.y0), Infinity);
    for (let i = rowIndex; i < read.lines.length; i++) {
      const candidate = read.lines[i]!;
      if (candidate.y > rect.y1 + read.step * 0.3 || candidate.y >= stop) break;
      if (i > rowIndex && isHeadingLine(candidate, read)) break;
      if (candidate.y >= rect.y0 && !consumed.has(i)) inside.push(i);
    }
    const lines = inside.map((i) => read.lines[i]!);
    const columnar = lines.some(
      (candidate) =>
        candidate.pieces.slice(1).some((piece, k) => piece.x0 - candidate.pieces[k]!.x1 >= W * 0.045 && piece.x0 >= rect.x0 + width * 0.4 && candidate.pieces[0]!.x0 <= rect.x0 + width * 0.25) ||
        (candidate.x0 >= rect.x0 + width * 0.4 && /^\d{1,2}\)/.test(candidate.text.trim())),
    );
    if (!columnar) return false;
    const kept = lines.filter((candidate) => (candidate.text.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2);
    if (kept.length === 0) return false;
    flushTheory();
    for (const i of inside) consumed.add(i);
    theory = {
      parentKey,
      kind: "prose",
      lines: kept.map((candidate) => ({ pageNumber: read.pageNumber, text: candidate.text.trim(), y: candidate.y, x1: candidate.x1 })),
      slices: new Map([[read.pageNumber, { x0: rect.x0, x1: rect.x1, y0: rect.y0, y1: rect.y1 }]]),
      reasons: [EXAMPLE_REASON],
      disturbed: false,
      right: read.right,
    };
    flushTheory();
    return true;
  };

  const heading = (read: ReadPage, rect: Rect, draft: Omit<DraftItem, "regions" | "pageNumber" | "printedPage" | "lines" | "confidence" | "latex" | "needsMath" | "metadata">) => {
    // O parágrafo de teoria que vinha aberto acaba aqui: o título é de outra seção.
    flushTheory();
    nodes.push({
      type: "draft",
      draft: {
        ...draft,
        pageNumber: read.pageNumber,
        printedPage: null,
        regions: [{ pageNumber: read.pageNumber, box: toNormalizedBox(rect, read), role: "PRIMARY" }],
        latex: null,
        needsMath: false,
        confidence: 0,
        metadata: {},
        lines: [],
      },
    });
  };

  const openChapter = (read: ReadPage, chapter: number | null, title: string | null, rect: Rect, source: string, fromHeader = false) => {
    const sameTitle = state.chapterTitle !== null && title !== null && similarity(state.chapterTitle, title) >= 0.6;
    // O cabeçalho corrente só abre capítulo quando a abertura não foi lida (a ilustração de página
    // inteira falhou no OCR): com título de verdade, o número seguinte ao do capítulo atual e um título
    // bem diferente do dele. O cabeçalho sujo do OCR ("Division e Anta A ama", "Capítulo XIV" sem
    // título) é o que mais gerava capítulo falso — 108 numa leitura que tem 55.
    if (fromHeader && state.chapterKey !== null) {
      const next = state.chapterNumber !== null && chapter === state.chapterNumber + 1;
      const real = title !== null && title.length >= 8 && state.chapterTitle !== null && similarity(state.chapterTitle, title) < 0.45;
      if (!(next && real)) return;
    }
    if (state.chapterKey !== null && (sameTitle || chapter === state.chapterNumber || (title === null && chapter === null))) return;
    const previous = state.chapterNumber;
    // O capítulo seguinte é o seguinte: a abertura traz o número em itálico grande, que o OCR erra
    // (VII lido VIII, IX lido X), e uma varredura contínua não pula capítulo. O número lido só vale
    // fora da sequência quando há um vão grande de páginas — uma amostra espalhada, ou um capítulo
    // que o OCR não deixou ler — e então ele pode saltar um tanto proporcional ao vão.
    const gap = read.pageNumber - state.chapterPage;
    const allowed = gap >= 30 ? 2 + Math.ceil(gap / 8) : 1;
    const fits = chapter !== null && (previous === null || (chapter > previous && chapter <= previous + allowed));
    const number = fits ? chapter : previous === null ? chapter : previous + 1;
    state.chapterNumber = number;
    state.chapterPage = read.pageNumber;
    state.chapterTitle = title;
    state.sectionKey = null;
    state.group = null;
    const key = uniqueKey(`CHAPTER:${read.pageNumber}:${number ?? "?"}`);
    state.chapterKey = key;
    const roman = number === null ? null : toRoman(number);
    const label = roman === null ? "Capítulo" : `Capítulo ${roman}`;
    heading(read, rect, {
      key,
      parentKey: null,
      kind: "CHAPTER",
      originalLabel: label,
      number: roman,
      title,
      text: [label, title ?? ""].join(" ").trim(),
      confidenceParts: { pattern: fits ? 0.92 : 0.7, layout: 0.9 },
      evidence: [source, fits ? "número romano lido" : "número pela sequência dos capítulos (o OCR não o leu)"],
    });
  };

  for (const page of pages) {
    const read = readPage(page);
    geometry.set(read.pageNumber, { pageNumber: read.pageNumber, width: read.width, height: read.height, boxes: read.boxes, step: read.step });
    const W = read.width;

    if (read.opening) openChapter(read, read.opening.chapter, read.opening.title, read.opening.rect, "abertura de capítulo: rótulo grande e título em versal");
    else if (read.header) openChapter(read, read.header.chapter, read.header.title, read.header.rect, "cabeçalho corrente da página", true);

    const rows = read.lines.map(cellsOf);
    const starts = columnStarts(rows, W);
    const columnAt = (x: number) => columnOf(starts, x, W);
    const examples = read.tabs.filter((tab) => tab.kind === "example");
    const exerciseTabs = read.tabs.filter((tab) => tab.kind === "exercise");
    const usedTabs = new Set<Tab>();

    // O bloco que vinha da página anterior só continua se esta abre com um item, ou com a volta
    // de uma resposta que quebrou de página.
    const colored = read.boxes !== null;
    if (state.group) {
      if (read.boxes !== null) {
        // Pela cor: o bloco continua se a primeira caixa da página não tem aba e começa no alto.
        const top = read.boxes[0];
        if (!top || top.tab || top.y0 > read.height * 0.15) state.group = null;
      } else {
        const first = rows[0]?.[0];
        const continues = first?.anchor != null && !first.anchor.tight && first.anchor.read !== 1;
        if (!continues && !/^\p{Ll}/u.test(first?.pieces[0]?.text ?? "")) state.group = null;
      }
    }
    let currentBox = -1;

    const open = new Map<number, ItemDraft>();
    let previous: OcrLine | undefined;
    let pending: OcrLine[] = [];
    const consumed = new Set<number>();

    const add = (item: ItemDraft, span: { readonly x0: number; readonly x1: number }, text: string, line: OcrLine, kind: "text" | "orphan") => {
      const extent: Extent = {
        x0: span.x0,
        x1: span.x1,
        y0: line.y - read.step * (kind === "orphan" ? 0.4 : 0.8),
        y1: line.y + read.step * (kind === "orphan" ? 0.4 : 0.45),
      };
      grow(item.slices, read.pageNumber, extent);
      if (state.group) grow(state.group.slices, read.pageNumber, extent);
      if (kind === "orphan") {
        item.orphans++;
        return;
      }
      item.texts.push(text);
      if (hasAnswerMark(item.texts.join(" "))) item.hasAnswer = true;
    };

    /**
     * O título em versal que abre uma seção, fora de bloco de exercícios: `section` (criou o nó), `junk`
     * (é versal, mas o OCR o leu com palavras que não existem no livro, ou é o título do capítulo de
     * novo: some do texto, e não vira seção) ou `text` (não é título).
     */
    const section = (rowIndex: number): "section" | "junk" | "text" => {
      const found = state.chapterKey ? sectionAt(read, rowIndex) : null;
      const line = read.lines[rowIndex]!;
      const insideOpening = read.opening !== null && line.y >= read.opening.rect.y0 && line.y <= read.opening.rect.y1;
      // Fora da coluna do texto não é título: a letra da figura ("A B C D") e o rótulo dela vêm recuados.
      if (!found || insideOpening || line.x0 > read.left + W * 0.16 || EXAMPLE_START.test(line.text)) return "text";
      for (let i = rowIndex; i <= found.last; i++) consumed.add(i);
      if (state.chapterTitle !== null && similarity(state.chapterTitle, found.title) >= 0.8) return "junk";
      // O que o tesseract inventa em versal ("Enero det ene oeo…", "Uliiflicaciun") não é título: é o OCR de
      // uma ilustração ou de um título que ele não leu. O título que de fato existe tem medalhão, e a cor o acha.
      const reading = titleReading(found.title, vocabulary);
      if (!reading.credible && !reading.doubtful) return "junk";
      state.sectionKey = uniqueKey(`SECTION:${read.pageNumber}:${rowIndex}`);
      heading(read, found.rect, {
        key: state.sectionKey,
        parentKey: state.chapterKey,
        kind: "SECTION",
        originalLabel: null,
        number: null,
        title: found.title,
        text: found.title,
        confidenceParts: { pattern: reading.credible ? 0.8 : 0.5, layout: 0.85 },
        evidence: [
          "título em versal, fora de bloco de exercícios",
          ...(reading.credible ? [] : [`palavras do título que o livro não confirma (${reading.unknown.join(", ")}): confira no recorte`]),
        ],
      });
      return "section";
    };

    /*
      Os parágrafos numerados: cada medalhão azul-ardósia na margem, com o título vermelho ao lado, abre
      uma seção. O título pode estar sozinho numa linha (com o filete embaixo) ou embutido, abrindo a
      frase do parágrafo; o OCR o lê em 93% das vezes, e o que não leu (ou leu com palavra que não existe
      no livro) fica sem título, marcado para revisão — "Ninanes" era o "UNIDADES" de p. 14.
    */
    interface MedalEvent {
      readonly y: number;
      readonly rect: Rect;
      readonly title: string | null;
      readonly evidence: readonly string[];
      readonly confidence: number;
      /** O OCR leu o corpo da linha do título e perdeu o termo vermelho: o primeiro parágrafo vai à visão. */
      readonly lostTerm: boolean;
    }
    const events: MedalEvent[] = [];
    /** O texto que vale no lugar do que o OCR leu na linha: o parágrafo embutido, sem o número do medalhão. */
    const overrides = new Map<OcrLine, string>();
    if (read.boxes !== null && state.chapterKey !== null) {
      for (const medal of read.medals) {
        const band = medal.title;
        if (!band) continue;
        const middle = (band.y0 + band.y1) / 2;
        // Dentro de uma caixa de exercício, o vermelho é a resposta ("R. Almispor"), não título.
        if (read.boxes.some((box) => middle >= box.y0 && middle <= box.y1)) continue;
        if (read.opening && band.y0 < read.opening.rect.y0) continue;
        const inBand = read.lines
          .map((candidate, index) => ({ candidate, index }))
          .filter(
            ({ candidate, index }) =>
              !consumed.has(index) &&
              candidate.y >= band.y0 - read.step * 0.1 &&
              candidate.y <= band.y1 + read.step * 0.35 &&
              candidate.x1 >= band.x0 - W * 0.02 &&
              candidate.x0 <= band.x1 + W * 0.02,
          );
        const first = inBand[0];
        const taken: number[] = [];
        let raw: string | null = null;
        let lostTerm = false;
        if (first) {
          const run = capsRun(first.candidate.text);
          if (run?.whole) {
            // O título sozinho na linha, e as linhas versais que o continuam logo abaixo.
            taken.push(first.index);
            raw = run.title;
            let tail = first.candidate;
            for (let next = first.index + 1; next < read.lines.length; next++) {
              const more = read.lines[next]!;
              const continued = capsRun(more.text);
              // "REGLA", "NOTA"…: o rótulo que o livro põe sob o título, e que não é parte dele.
              if (consumed.has(next) || more.y - tail.y > read.step * 1.7 || !continued?.whole || startsWithRoman(more.text) || more.y > band.y1 + read.step * 1.2 || LABEL_WORD.test(fold(continued.title))) break;
              taken.push(next);
              raw += ` ${continued.title}`;
              tail = more;
            }
          } else if (run) {
            // Embutido: o termo abre a frase, e a linha segue como texto do parágrafo — sem o número do medalhão
            // que o OCR deixou na frente ("190 || RACIONALIZAR…").
            raw = run.title;
            if (run.start > 0) overrides.set(first.candidate, first.candidate.text.slice(run.start));
          } else if (first.candidate.x1 <= band.x1 + W * 0.05) {
            // Uma linha só do tamanho do título, que o OCR leu sem versal ("Uliiflicaciun, dduú udje!i").
            taken.push(first.index);
            raw = first.candidate.text;
          } else {
            lostTerm = true;
          }
        }
        for (const index of taken) consumed.add(index);
        const cleaned = raw === null ? null : cleanTitle(raw);
        const reading = cleaned === null ? null : titleReading(cleaned, vocabulary);
        const credible = reading?.credible === true && cleaned !== null && cleaned.length >= 3;
        const doubtful = reading?.doubtful === true && cleaned !== null && cleaned.length >= 3;
        const lines = taken.map((index) => read.lines[index]!);
        const rect: Rect = {
          x0: Math.min(band.x0, ...lines.map((line) => line.x0)) - 4,
          x1: Math.max(band.x1, ...lines.map((line) => line.x1)) + 4,
          y0: band.y0 - 6,
          y1: band.y1 + 8,
        };
        events.push({
          y: middle,
          rect,
          title: credible || doubtful ? cleaned : null,
          lostTerm,
          confidence: credible ? 0.9 : doubtful ? 0.55 : 0.5,
          evidence: [
            "medalhão numerado e título em vermelho, lidos pela cor da página",
            raw === null
              ? "título em vermelho que o OCR não leu: confira no recorte"
              : credible
                ? "título lido pelo OCR, com palavras que existem no livro"
                : doubtful
                  ? `título lido pelo OCR, mas com palavras que o livro não confirma (${(reading?.unknown ?? []).join(", ")}): confira no recorte`
                  : `o OCR leu o título como «${cleaned}», com palavras que não existem no livro (${(reading?.unknown ?? []).join(", ")}): confira no recorte`,
          ],
        });
      }
      events.sort((a, b) => a.y - b.y);
    }
    const emitEvents = (upTo: number) => {
      while (events.length > 0 && events[0]!.y <= upTo) {
        const event = events.shift()!;
        // O parágrafo numerado abre fora de qualquer bloco: o exercício que vinha aberto acabou.
        state.group = null;
        open.clear();
        currentBox = -1;
        state.sectionKey = uniqueKey(`SECTION:${read.pageNumber}:m${Math.round(event.y)}`);
        heading(read, event.rect, {
          key: state.sectionKey,
          parentKey: state.chapterKey,
          kind: "SECTION",
          originalLabel: null,
          number: null,
          title: event.title,
          text: event.title ?? "",
          confidenceParts: { pattern: event.confidence, layout: 0.9 },
          evidence: [...event.evidence],
        });
        if (event.lostTerm) carried.push("o termo em vermelho que abre o parágrafo não foi lido pelo OCR");
      }
    };

    /** O recuo do texto do bloco nesta página: onde começam as linhas que continuam um item. */
    const indents: number[] = [];
    const indentNow = (): number | null => {
      if (indents.length > 0) return median(indents);
      const hangs = [...(state.group?.items ?? [])].filter((item) => item.pageNumber === read.pageNumber).length;
      return hangs > 0 ? hangX.at(-1)! + W * 0.021 : null;
    };
    const hangX: number[] = [];

    /** Abre um item no grupo e devolve o rascunho: com número lido, ou com o que a sequência dá. */
    const startItem = (group: GroupDraft, anchor: Anchor | null, column: number, multi: boolean, at: { readonly x: number; readonly y: number }): ItemDraft | null => {
      const picked = pickNumber(group, anchor, column, multi);
      if (picked === null) return null;
      const item: ItemDraft = {
        number: picked.number,
        column,
        pageNumber: read.pageNumber,
        texts: [],
        slices: new Map(),
        orphans: 0,
        hasAnswer: false,
        repaired: picked.repaired,
        anchorX: at.x,
        anchorY: at.y,
      };
      open.set(column, item);
      group.items.push(item);
      return item;
    };

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex]!;
      const line = read.lines[rowIndex]!;
      // O parágrafo numerado que abre acima desta linha vem antes dela.
      emitEvents(line.y + read.step * 0.1);
      if (consumed.has(rowIndex)) continue;

      /*
        Pela cor, a caixa manda: a linha fora de caixa é teoria (e fecha o bloco), a caixa com aba abre
        um Ejercicio, a sem aba no alto da página continua o último, e a sem aba no meio da página é
        exemplo resolvido — que não é exercício.
      */
      if (read.boxes !== null) {
        // Caixas que se sobrepõem na altura da linha (um fundo amarelo maior sob a caixa do exercício):
        // vale a que tem aba, e depois a menor.
        const box = read.boxes
          .map((candidate, index) => ({ candidate, index }))
          .filter(({ candidate }) => line.y >= candidate.y0 && line.y <= candidate.y1 + read.step * 0.5)
          .sort((a, b) => Number(b.candidate.tab) - Number(a.candidate.tab) || (a.candidate.x1 - a.candidate.x0) * (a.candidate.y1 - a.candidate.y0) - (b.candidate.x1 - b.candidate.x0) * (b.candidate.y1 - b.candidate.y0))[0]?.index ?? -1;
        if (box < 0) {
          state.group = null;
          open.clear();
          currentBox = -1;
          const example = read.examples.find((rect) => line.y >= rect.y0 && line.y <= rect.y1 && line.x0 >= rect.x0 - W * 0.02);
          if (example && exampleBox(read, example, rowIndex, consumed)) {
            previous = line;
            continue;
          }
          const verdict = section(rowIndex);
          pending = verdict === "section" ? [] : [...pending.slice(-3), line];
          if (verdict === "text") addTheory(read, line, overrides.get(line));
          previous = line;
          continue;
        }
        if (box !== currentBox) {
          currentBox = box;
          open.clear();
          indents.length = 0;
          hangX.length = 0;
          const shape = read.boxes[box]!;
          if (shape.tab) {
            // A aba abre o bloco; a instrução é o que a caixa traz antes do primeiro item.
            const inBox: number[] = [];
            for (let i = rowIndex; i < rows.length && read.lines[i]!.y <= shape.y1 + read.step * 0.5; i++) inBox.push(i);
            const firstItem = inBox.find((i) => rows[i]!.some((cell) => cell.anchor !== null));
            const before = (firstItem === undefined ? [] : inBox.filter((i) => i < firstItem)).map((i) => read.lines[i]!);
            const found = firstItem === undefined ? { text: "", issue: null } : instructionOf(before, read.lines[firstItem]!.y, read.step, true);
            const instruction = found.text;
            if (instruction !== "" || found.issue !== null) before.forEach((_, k) => consumed.add(inBox[k]!));
            const ocr = read.tabs.find((tab) => tab.kind === "exercise" && Math.abs(tab.y - shape.y0) < read.height * 0.2)?.number ?? null;
            const number = exerciseNumber(state, ocr, true);
            const group: GroupDraft = {
              key: uniqueKey(`EXERCISE_GROUP:${read.pageNumber}:${number.value ?? "?"}`),
              number: number.value,
              numberFrom: number.from,
              ocrNumber: ocr,
              pageNumber: read.pageNumber,
              instruction,
              instructionIssue: found.issue,
              fromTab: true,
              items: [],
              slices: new Map(),
              rawTexts: [],
              rawBox: [],
            };
            state.group = group;
            group.rawBox!.push({ pageNumber: read.pageNumber, extent: { x0: shape.x0, x1: shape.x1, y0: shape.y0, y1: shape.y1 }, whole: true });
            if (number.value !== null) state.lastExercise = number.value;
            flushTheory();
            nodes.push({ type: "group", group, parentKey: state.sectionKey ?? state.chapterKey });
            pending = [];
            if (consumed.has(rowIndex)) continue;
          } else if (!(state.group && box === 0)) {
            state.group = null;
          } else {
            state.group.rawBox?.push({ pageNumber: read.pageNumber, extent: { x0: shape.x0, x1: shape.x1, y0: shape.y0, y1: shape.y1 }, whole: true });
          }
        }
        if (!state.group) {
          // A caixa amarela sem aba fora do alto da página: o exemplo resolvido, que é teoria.
          if (exampleBox(read, read.boxes[box]!, rowIndex, consumed)) {
            previous = line;
            continue;
          }
          addTheory(read, line, overrides.get(line));
          previous = line;
          continue;
        }
      } else if (state.group && examples.some((tab) => line.y >= tab.y - 200)) {
        state.group = null;
        open.clear();
      }

      const anchors = row.filter((cell) => cell.anchor !== null);
      const tab = exerciseTabs.find((candidate) => !usedTabs.has(candidate) && line.y >= candidate.y - 230 && line.y <= candidate.y + 400);
      const first = anchors[0]?.anchor ?? null;

      // Um bloco novo abre embaixo de outro que ainda estava aberto: o item 1 de novo.
      if (!colored && state.group && first && !first.tight && first.read === 1 && state.group.items.some((item) => item.number === 1) && opensGroup(rows, rowIndex, first, tab !== undefined)) {
        state.group = null;
        open.clear();
      }

      let lostNumber = false;
      if (colored) {
        // Pela cor, a caixa já disse onde o bloco acaba: só o item de número perdido interessa.
        if (anchors.length === 0 && state.group!.items.length > 0) {
          const current = open.get(columnAt(line.x0)) ?? state.group!.items.at(-1);
          lostNumber = afterAnswer(line, previous, read.step, indentNow(), W, current?.hasAnswer === true) === "item";
        }
      } else if (!state.group) {
        if (first && opensGroup(rows, rowIndex, first, tab !== undefined)) {
          const instruction = instructionOf(pending, line.y, read.step, tab !== undefined);
          const number = exerciseNumber(state, tab?.number ?? null);
          const group: GroupDraft = {
            key: uniqueKey(`EXERCISE_GROUP:${read.pageNumber}:${number.value ?? "?"}`),
            number: number.value,
            numberFrom: number.from,
            pageNumber: read.pageNumber,
            instruction: instruction.text,
            instructionIssue: instruction.issue,
            fromTab: tab !== undefined,
            items: [],
            slices: new Map(),
            rawTexts: [],
            rawBox: [],
          };
          if (tab) usedTabs.add(tab);
          state.group = group;
          open.clear();
          indents.length = 0;
          hangX.length = 0;
          if (number.value !== null) state.lastExercise = number.value;
          flushTheory();
          nodes.push({ type: "group", group, parentKey: state.sectionKey ?? state.chapterKey });
          pending = [];
        } else {
          pending = section(rowIndex) === "section" ? [] : [...pending.slice(-3), line];
          previous = line;
          continue;
        }
      } else if (anchors.length === 0 && state.group.items.length > 0) {
        const current = open.get(columnAt(line.x0)) ?? state.group.items.at(-1);
        const verdict = afterAnswer(line, previous, read.step, indentNow(), W, current?.hasAnswer === true);
        if (verdict === "end") {
          state.group = null;
          open.clear();
          pending = section(rowIndex) === "section" ? [] : [line];
          previous = line;
          continue;
        }
        lostNumber = verdict === "item";
      }

      const group = state.group!;
      if (colored) {
        group.rawTexts?.push(line.text);
        group.rawBox?.push({ pageNumber: read.pageNumber, extent: { x0: line.x0, x1: line.x1, y0: line.y - read.step * 0.8, y1: line.y + read.step * 0.45 } });
      }
      const spanOf = (pieces: readonly Piece[]) => ({ x0: Math.min(...pieces.map((piece) => piece.x0)), x1: Math.max(...pieces.map((piece) => piece.x1)) });
      const usedNumbers = () => new Set(group.items.map((item) => item.number));

      /**
       * Põe o texto no item, e abre os itens que o OCR emendou nele: na grade de duas colunas o
       * trecho "R. 1 dam³ 603 m³ 10. 89,306 km³" traz o fim de um item e o começo do seguinte.
       * Só depois de uma resposta, e só um número ainda não usado seguido de ponto e espaço — o
       * decimal ("5.6") e o número no meio da resposta não abrem item.
       */
      const feed = (target: ItemDraft, span: { x0: number; x1: number }, text: string) => {
        const embedded = embeddedAnchor(text, usedNumbers());
        if (embedded === null) {
          add(target, span, text, line, "text");
          return;
        }
        const width = Math.max(1, text.length);
        const cut = span.x0 + ((span.x1 - span.x0) * embedded.index) / width;
        add(target, { x0: span.x0, x1: cut }, text.slice(0, embedded.index).replace(/\s*[—–-]\s*$/, "").trim(), line, "text");
        const column = columnAt(cut);
        const next = startItem(group, { read: embedded.read, tight: false, prefix: embedded.prefix }, column, true, { x: cut, y: line.y });
        if (next) feed(next, { x0: cut, x1: span.x1 }, `${next.number}. ${text.slice(embedded.index + embedded.prefix).trim()}`.trim());
      };

      if (lostNumber) {
        // O número se perdeu inteiro, mas o item está no recuo do texto: é o seguinte da coluna.
        const item = startItem(group, null, columnAt(line.x0), false, { x: line.x0, y: line.y });
        if (item) {
          const [head, ...rest] = row;
          feed(item, spanOf(head!.pieces), `${item.number}. ${joinPieces(head!.pieces).replace(/^\S{1,2}\s+(?=\p{Lu})/u, "")}`);
          for (const cell of rest) feed(item, spanOf(cell.pieces), joinPieces(cell.pieces));
          previous = line;
          continue;
        }
      }

      for (const cell of row) {
        const column = columnAt(cell.pieces[0]!.x0);
        const text = joinPieces(cell.pieces);
        const span = spanOf(cell.pieces);
        // Na grade, o número que o OCR deixou sem o ponto: "— 22 600es100?" no começo da coluna.
        const bare = cell.anchor === null && starts.length >= 2 ? /^[—–-]{0,2}\s*(\d{1,3})\s+(?=\S)/.exec(text) : null;
        const bareRead = bare ? Number.parseInt(bare[1]!, 10) : null;
        const anchor: Anchor | null =
          cell.anchor ??
          (bare && bareRead !== null && !usedNumbers().has(bareRead) && starts.some((start) => Math.abs(start - span.x0) <= W * 0.05)
            ? { read: bareRead, tight: false, prefix: bare[0].length }
            : null);
        if (anchor) {
          const item = startItem(group, anchor, column, anchors.length >= 2 || anchor !== cell.anchor, { x: span.x0, y: line.y });
          if (item === null) {
            // Um número que não cabe na sequência é texto do item aberto.
            const target = open.get(column) ?? group.items.at(-1);
            if (target) feed(target, span, text);
            continue;
          }
          hangX.push(cell.pieces[0]!.x0);
          feed(item, span, `${item.number}. ${text.slice(anchor.prefix).trim()}`.trim());
        } else {
          const target = open.get(column) ?? group.items.at(-1);
          if (!target) continue;
          const orphan = /^[\d.,]{1,5}$/.test(text);
          // A linha só de dígitos é o numerador ou o denominador de uma fração empilhada.
          if (orphan) add(target, span, text, line, "orphan");
          else {
            feed(target, span, text);
            if (/^\p{Ll}/u.test(text)) indents.push(cell.pieces[0]!.x0);
          }
        }
      }
      previous = line;
    }
    // Os parágrafos numerados abaixo da última linha da página.
    emitEvents(Infinity);
    // A grade que o OCR não sustentou inteira: os itens que faltam saem pela posição dos que ele leu.
    for (const node of nodes) {
      if (node.type !== "group" || !node.group.items.some((item) => item.slices.has(read.pageNumber))) continue;
      if (node.group.items.some((item) => item.pageNumber === read.pageNumber)) fillLattice(node.group, read);
      separateItems(node.group.items, read.pageNumber);
    }
    // Pela cor, o bloco só passa para a página seguinte se a caixa vai até o pé desta.
    const lastBox = read.boxes?.at(-1);
    if (read.boxes !== null && state.group && !(lastBox && lastBox.y1 >= read.height * 0.9)) state.group = null;
  }

  flushTheory();

  // ---- Os rascunhos, na ordem do livro ----
  const drafts: DraftItem[] = [];
  for (const node of nodes) {
    if (node.type === "draft") {
      drafts.push(node.draft);
      continue;
    }
    const { group } = node;
    // A região do bloco é a da caixa amarela em cada página, não só a das linhas que o OCR leu.
    for (const box of group.rawBox ?? []) if (box.whole) grow(group.slices, box.pageNumber, box.extent);
    // A caixa em que o OCR não sustentou nenhum número (a grade de frações): a aba prova que há
    // exercício, e a caixa inteira vira um item só — com o recorte à visão e a marca de que não foi
    // segmentado, para a revisão dividir. Melhor um item sinalizado que um bloco que some.
    if (group.items.length === 0 && (group.rawBox?.length ?? 0) > 0) {
      const slices = new Map<number, Extent>();
      for (const box of group.rawBox!) grow(slices, box.pageNumber, box.extent);
      for (const [pageNumber, extent] of slices) grow(group.slices, pageNumber, extent);
      group.items.push({
        number: 1,
        column: 0,
        pageNumber: Math.min(...slices.keys()),
        texts: group.rawTexts ?? [],
        slices,
        orphans: 0,
        hasAnswer: false,
        repaired: true,
        notSegmented: true,
      });
    }
    if (group.items.length === 0 || group.slices.size === 0) continue;
    const label = group.number === null ? "Ejercicio" : `Ejercicio ${group.number}`;
    drafts.push({
      key: group.key,
      parentKey: node.parentKey,
      kind: "EXERCISE_GROUP",
      originalLabel: label,
      number: group.number === null ? null : String(group.number),
      title: label,
      pageNumber: Math.min(...group.slices.keys()),
      printedPage: null,
      regions: regionsOf(group.slices, geometry),
      text: [label, group.instruction].filter((part) => part !== "").join("\n"),
      latex: null,
      needsMath: false,
      confidence: 0,
      confidenceParts: {
        pattern: group.fromTab ? 0.92 : 0.75,
        continuity: groupContinuity(group),
      },
      evidence: [
        group.numberFrom === "cor"
          ? "caixa amarela com aba vermelha, lida pela cor da página"
          : group.fromTab
            ? 'aba "Ejercicio" lida pelo OCR'
            : "item 1 seguido de resposta (a aba não foi lida)",
        groupNumberEvidence(group),
      ],
      metadata: group.instruction === "" ? {} : { instruction: group.instruction },
      lines: [],
    });

    const answered = group.items.filter((candidate) => candidate.hasAnswer).length;
    const groupAnswers = answered >= 2 && answered >= group.items.length * 0.5;
    for (const item of [...group.items].sort((a, b) => a.number - b.number)) {
      const text = item.texts.join("\n");
      const reasons: string[] = item.fromLattice ? ["item pela grade: o OCR não o leu, e o recorte da célula é o que importa"] : item.notSegmented ? ["caixa inteira como um item: o OCR não sustentou os itens (grade?), e o recorte é o que importa"] : [...mathSignals(text, item.orphans)];
      const mark = item.hasAnswer;
      if (!mark && groupAnswers && !item.fromLattice && !item.notSegmented) reasons.push('sem "R.": os outros itens do bloco têm resposta e a deste se perdeu no OCR');
      const review = [group.instructionIssue ?? null, item.notSegmented ? "a caixa inteira é um item: o OCR não sustentou a numeração" : null].filter((part): part is string => part !== null);
      drafts.push({
        key: uniqueKey(`QUESTION:${item.pageNumber}:${group.key}:${item.number}`),
        parentKey: group.key,
        kind: "QUESTION",
        originalLabel: `${item.number}.`,
        number: String(item.number),
        title: null,
        pageNumber: item.pageNumber,
        printedPage: null,
        regions: regionsOf(item.slices, geometry),
        text,
        latex: null,
        needsMath: reasons.length > 0,
        confidence: 0,
        confidenceParts: {
          pattern: item.repaired ? 0.7 : 0.9,
          layout: mark ? 0.9 : 0.6,
          continuity: item.repaired ? 0.6 : 0.97,
        },
        evidence: [
          item.fromLattice
            ? "item pela posição na grade (linha e coluna), sem texto do OCR"
            : item.notSegmented
            ? "itens não segmentados: a caixa inteira é um item para dividir na revisão"
            : item.repaired
              ? "número do item pela sequência (o OCR não o leu)"
              : "número lido, na sequência do bloco",
          mark ? 'resposta "R." no próprio item' : 'sem "R.": a resposta não foi encontrada',
          ...reasons.map((reason) => `visão: ${reason}`),
        ],
        metadata: {
          ...(group.number === null ? {} : { exercise: String(group.number) }),
          ...(group.instruction === "" ? {} : { instruction: group.instruction }),
          ...(mark ? { answerMark: "R." } : {}),
          // A saída da visão deste item passa pelas travas da captura (`capture-guard.ts`) na aprovação.
          captureGuard: 1,
          // A visão lê o item inteiro com o prompt de item (vision-prompts.ts), sem pedaços.
          visionPrompt: "aritmetica-item",
          // O bloco que não imprime respostas: um "R." na saída da visão é invenção.
          ...(groupAnswers ? {} : { answerless: 1 }),
          // O item sem texto do OCR (célula da grade, caixa inteira): sem a visão, não há o que aprovar.
          ...(item.fromLattice || item.notSegmented ? { captureNeedsVision: 1 } : {}),
          ...(review.length > 0 ? { captureReview: review.join("; ") } : {}),
        },
        lines: [],
      });
    }
  }
  return drafts;
}

// ---------------------------------------------------------------------------------------------
// O perfil
// ---------------------------------------------------------------------------------------------

const CONTAINS: Readonly<Record<string, readonly ScanKind[]>> = {
  ROOT: ["CHAPTER", "EXERCISE_GROUP", "QUESTION"],
  // O parágrafo de teoria é o corpo do capítulo (antes da primeira seção) ou da seção.
  CHAPTER: ["SECTION", "CONTENT", "EXERCISE_GROUP"],
  SECTION: ["CONTENT", "EXERCISE_GROUP"],
  // O item é uma questão por si: o grupo só a agrupa, e a instrução vai para dentro de cada uma.
  EXERCISE_GROUP: ["QUESTION"],
};

export const bookBaldorAritmeticaV1: CaptureProfile = {
  id: "book-baldor-aritmetica-v1",
  version: 3,
  label: "Baldor — Aritmética",
  documentKind: "BOOK",
  description:
    'A Aritmética de Baldor (Nueva Imagen, 2012), em espanhol, lida do PDF pesquisável (OCR): capítulos, seções (o parágrafo numerado em medalhão e o título vermelho) com a teoria como corpo, blocos "Ejercicio N" numerados de 1 a 363 pela aba vermelha, cada item uma questão com a resposta "R." no próprio texto.',
  kinds: ["CHAPTER", "SECTION", "CONTENT", "EXERCISE_GROUP", "QUESTION"],
  settings: {
    defaultQuestionType: "DISCURSIVE",
    // A teoria vira o corpo da seção (versão 3): o parágrafo, a definição, o exemplo e o problema resolvido.
    emitContent: true,
    autoAcceptThreshold: 0.85,
  },

  /*
    A nota: três assinaturas que um livro de OCR não finge. A aba "Ejercicio" lida na margem, o
    cabeçalho "CAPÍTULO <romano>" no alto da página e o "R." no meio das linhas. O texto de um
    livro qualquer tem um deles; o Baldor tem os três, página após página.
  */
  score(sample) {
    const paginas = Math.max(1, sample.length);
    let abas = 0;
    let cabecalhos = 0;
    let baldor = 0;
    let respostas = 0;
    for (const page of sample) {
      const read = readPage(page);
      abas += read.tabs.filter((tab) => tab.kind === "exercise").length;
      if (read.header || read.opening) cabecalhos++;
      if (page.lines.some((line) => line.y0 < page.height * 0.075 && /BALDOR/i.test(stripAccents(line.text)))) baldor++;
      if (read.lines.filter((line) => hasAnswerMark(line.text)).length >= 3) respostas++;
    }
    const sinais = abas * 2 + cabecalhos + baldor * 2 + respostas * 2;
    return {
      score: Math.min(1, sinais / (paginas * 2.5)),
      evidence: `${abas} abas "Ejercicio", ${cabecalhos} cabeçalhos de capítulo, ${baldor} cabeçalhos "BALDOR" e ${respostas} páginas com "R." no meio das linhas em ${paginas} páginas`,
    };
  },

  classifyLine: () => null,

  canContain(parent, child) {
    return (CONTAINS[parent ?? "ROOT"] ?? []).includes(child);
  },

  /*
    A cor da página: a caixa amarela do exercício e a aba vermelha que a abre (`color-boxes.ts`). O
    OCR lê a aba em metade das páginas e o número do círculo quase nunca; a cor os acha todos.
    36 dpi bastam — a caixa é grande — e custam uma renderização leve por página.
  */
  pixelGraphics: { dpi: 36, analyze: colorGraphics },

  buildItems,

  buildSemanticPrompt: (input) =>
    semanticPrompt(
      input,
      'O documento é a Aritmética de Baldor, digitalizada e lida por OCR, em espanhol: capítulo (CHAPTER), seção em versal (SECTION), bloco "Ejercicio N" (EXERCISE_GROUP) e item numerado com a resposta "R." no próprio texto (QUESTION).',
    ),
};
