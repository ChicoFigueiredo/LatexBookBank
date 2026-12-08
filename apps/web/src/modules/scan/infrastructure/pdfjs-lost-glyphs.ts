import type { RawSpan } from "@modules/scan/domain/page";
import { glyphNameChar } from "@modules/scan/domain/page";

/**
 * Os glifos que o `getTextContent` do pdf.js joga fora: o "+" do *Cálculo* de Stewart.
 *
 * A `MathematicalPi` do livro numera os glifos na ordem em que aparecem em cada objeto de fonte, e o
 * código do glifo é o do caractere que o pdf.js entrega. Quando o código cai em 9 a 13, o pdf.js recebe
 * "\t", "\n", "\v", "\f" ou "\r" — espaço em branco — e **descarta o glifo** (só avança a posição): num objeto
 * de fonte o "+" é o código 9, e "f(x) = 2 + 3x − x³" sai "f(x) = 2 3x − x³", sem aviso. O "±" é o código 10.
 * Nenhum parâmetro público do pdf.js liga o `keepWhiteSpace`.
 *
 * A lista de operadores não descarta nada: cada `showText` traz os glifos com o código original. Este
 * percurso refaz a posição de cada glifo (matriz de texto, espaçamentos, ajustes do `TJ`) e devolve só os que
 * o texto perdeu, já com o nome do glifo no lugar do código — o mesmo caractere de `withGlyphNames`.
 */

type Matrix = [number, number, number, number, number, number];

interface Ops {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

interface Glyph {
  readonly originalCharCode?: number;
  readonly width?: number;
  readonly isSpace?: boolean;
  readonly unicode?: string;
}

/** Os códigos que a regex `\s` do pdf.js trata como branco. */
const WHITESPACE_CODES = new Set([9, 10, 11, 12, 13]);
const GLYPH_NAME = /^(HS?)(\d{3,6})$/;

const multiply = (m1: readonly number[], m2: readonly number[]): Matrix => {
  const [a1 = 1, b1 = 0, c1 = 0, d1 = 1, e1 = 0, f1 = 0] = m1;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = m2;
  return [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1];
};

export interface LostGlyphDeps {
  readonly ops: Ops;
  readonly OPS: Readonly<Record<string, number>>;
  readonly base: Matrix;
  /** O nome de glifo de cada código da fonte (o `differences` do objeto de fonte), ou `null`. */
  readonly tableOf: (loadedName: string) => readonly (string | undefined)[] | null;
  readonly nameOf: (loadedName: string) => string;
  /** A unidade da largura dos glifos da fonte (`fontMatrix[0]`): 0,001 por padrão. */
  readonly unitOf?: (loadedName: string) => number;
  /** Se dado, recebe cada `showText` como um trecho (texto, posição, corpo): serve a `splitMixedSizes`. */
  readonly runs?: RawSpan[];
}

export function lostGlyphs({ ops, OPS, base, tableOf, nameOf, unitOf, runs }: LostGlyphDeps): RawSpan[] {
  const found: RawSpan[] = [];
  const stack: { ctm: Matrix; text: TextState }[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];

  interface TextState {
    tm: Matrix;
    x: number;
    y: number;
    lineX: number;
    lineY: number;
    leading: number;
    fontSize: number;
    font: string;
    charSpacing: number;
    wordSpacing: number;
    hScale: number;
    rise: number;
  }
  let t: TextState = { tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0, leading: 0, fontSize: 0, font: "", charSpacing: 0, wordSpacing: 0, hScale: 1, rise: 0 };

  const moveText = (tx: number, ty: number): void => {
    t.x = t.lineX += tx;
    t.y = t.lineY += ty;
  };

  const show = (glyphs: readonly (Glyph | number)[]): void => {
    const table = tableOf(t.font);
    const scale = unitOf?.(t.font) ?? 0.001;
    let advance = 0;
    let runText = "";
    const page = multiply(base, multiply(ctm, t.tm));
    const scaleX = Math.hypot(page[0], page[1]);
    const scaleY = Math.hypot(page[2], page[3]);
    const startLocal = t.x;
    for (const glyph of glyphs) {
      if (typeof glyph === "number") {
        advance -= (glyph * t.fontSize) / 1000;
        continue;
      }
      // A largura do glifo vem na unidade da fonte: 1/1000 numa Type1, mas a TrueType do livro (Times-Italic-TT) é 1/2048.
      const width = (glyph.width ?? 0) * t.fontSize * scale;
      const code = glyph.originalCharCode;
      const name = code === undefined ? undefined : table?.[code];
      const named = typeof name === "string" ? GLYPH_NAME.exec(name) : null;
      if (named && code !== undefined && WHITESPACE_CODES.has(code)) {
        const local = t.x + advance * t.hScale;
        const x0 = page[0] * local + page[2] * (t.y + t.rise) + page[4];
        const baseline = page[1] * local + page[3] * (t.y + t.rise) + page[5];
        const x1 = x0 + width * t.hScale * scaleX;
        if ([x0, x1, baseline].every(Number.isFinite)) {
          found.push({ text: glyphNameChar(named[1] === "HS", Number(named[2])), x0, x1, baseline, size: t.fontSize * scaleY, fontName: nameOf(t.font), endsLine: false });
        }
      }
      runText += glyph.unicode ?? "";
      advance += width + t.charSpacing + (glyph.isSpace ? t.wordSpacing : 0);
    }
    if (runs && runText !== "") {
      const x0 = page[0] * startLocal + page[2] * (t.y + t.rise) + page[4];
      const x1 = page[0] * (startLocal + advance * t.hScale) + page[2] * (t.y + t.rise) + page[4];
      const baseline = page[1] * startLocal + page[3] * (t.y + t.rise) + page[5];
      if ([x0, x1, baseline].every(Number.isFinite)) runs.push({ text: runText, x0, x1, baseline, size: t.fontSize * scaleY, fontName: nameOf(t.font), endsLine: false });
    }
    t.x += advance * t.hScale;
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = (ops.argsArray[i] ?? []) as unknown[];
    switch (fn) {
      case OPS["save"]:
        stack.push({ ctm, text: { ...t } });
        break;
      case OPS["restore"]: {
        const saved = stack.pop();
        if (saved) {
          ctm = saved.ctm;
          t = { ...saved.text };
        }
        break;
      }
      case OPS["transform"]:
        ctm = multiply(ctm, args as number[]);
        break;
      case OPS["paintFormXObjectBegin"]:
        stack.push({ ctm, text: { ...t } });
        if (Array.isArray(args[0]) || ArrayBuffer.isView(args[0])) ctm = multiply(ctm, Array.from(args[0] as ArrayLike<number>));
        break;
      case OPS["paintFormXObjectEnd"]: {
        const saved = stack.pop();
        if (saved) {
          ctm = saved.ctm;
          t = { ...saved.text };
        }
        break;
      }
      case OPS["beginText"]:
        t.tm = [1, 0, 0, 1, 0, 0];
        t.x = t.lineX = t.y = t.lineY = 0;
        break;
      case OPS["setFont"]:
        t.font = String(args[0]);
        t.fontSize = Number(args[1]);
        break;
      case OPS["setTextMatrix"]:
        t.tm = (ArrayBuffer.isView(args[0]) || Array.isArray(args[0]) ? Array.from(args[0] as ArrayLike<number>) : (args as number[])) as unknown as Matrix;
        t.x = t.lineX = t.y = t.lineY = 0;
        break;
      case OPS["moveText"]:
        moveText(Number(args[0]), Number(args[1]));
        break;
      case OPS["setLeadingMoveText"]:
        t.leading = -Number(args[1]);
        moveText(Number(args[0]), Number(args[1]));
        break;
      case OPS["setLeading"]:
        t.leading = Number(args[0]);
        break;
      case OPS["nextLine"]:
        moveText(0, -t.leading);
        break;
      case OPS["setCharSpacing"]:
        t.charSpacing = Number(args[0]);
        break;
      case OPS["setWordSpacing"]:
        t.wordSpacing = Number(args[0]);
        break;
      case OPS["setHScale"]:
        t.hScale = Number(args[0]) / 100;
        break;
      case OPS["setTextRise"]:
        t.rise = Number(args[0]);
        break;
      case OPS["showText"]:
      case OPS["showSpacedText"]:
        show(args[0] as readonly (Glyph | number)[]);
        break;
      case OPS["nextLineShowText"]:
        moveText(0, -t.leading);
        show(args[0] as readonly (Glyph | number)[]);
        break;
      case OPS["nextLineSetSpacingShowText"]:
        t.wordSpacing = Number(args[0]);
        t.charSpacing = Number(args[1]);
        moveText(0, -t.leading);
        show(args[2] as readonly (Glyph | number)[]);
        break;
      default:
        break;
    }
  }
  return found;
}

/**
 * Põe cada glifo recuperado no lugar do texto: logo depois do trecho da mesma linha que termina mais perto dele,
 * à esquerda. A linha é montada na ordem do conteúdo, e o "+" tem de ficar entre o "2" e o "3x".
 */
export function insertLost(spans: readonly RawSpan[], lost: readonly RawSpan[]): RawSpan[] {
  const out = [...spans];
  for (const glyph of [...lost].sort((a, b) => a.x0 - b.x0)) {
    let at = -1;
    let best = Infinity;
    out.forEach((span, index) => {
      if (Math.abs(span.baseline - glyph.baseline) > Math.max(2, span.size * 0.4)) return;
      const gap = glyph.x0 - span.x1;
      if (gap >= -1.5 && gap < best) {
        best = gap;
        at = index;
      }
    });
    if (at >= 0) out.splice(at + 1, 0, glyph);
    else {
      const next = out.findIndex((span) => Math.abs(span.baseline - glyph.baseline) <= Math.max(2, span.size * 0.4) && span.x0 >= glyph.x1 - 1);
      if (next >= 0) out.splice(next, 0, glyph);
      else out.push(glyph);
    }
  }
  return out;
}

/**
 * O pdf.js junta, num trecho só, os `showText` seguidos da mesma fonte — e junta o "f" do corpo com o "n" de índice
 * ("fn(x)"), que o livro desenha em corpo menor e mais baixo. Sem o tamanho de cada um, o "n" vira letra do corpo, e a
 * conta lê "fn" em vez de f com índice n.
 *
 * Aqui o trecho que traz dentro de si um `showText` bem menor que o dele é partido nos `showText` que o formam, cada
 * um com o seu corpo e a sua linha de base. Só parte quando os comprimentos fecham: o texto do trecho tem de ser,
 * exatamente, a soma dos textos dos `showText` que caem nele — senão fica como veio.
 */
export function splitMixedSizes(spans: readonly RawSpan[], runs: readonly RawSpan[]): RawSpan[] {
  if (runs.length === 0) return [...spans];
  const out: RawSpan[] = [];
  for (const span of spans) {
    const inside = runs
      .filter((run) => run.fontName === span.fontName && Math.abs(run.baseline - span.baseline) <= span.size * 0.5 && run.x0 >= span.x0 - 0.6 && run.x0 < span.x1)
      .sort((a, b) => a.x0 - b.x0);
    const smaller = inside.some((run) => run.size < span.size * 0.8 || run.size > span.size * 1.25);
    const joined = inside.map((run) => run.text).join("");
    // O espaço entre dois trechos pode ser só um vão do TJ: a conferência ignora o branco.
    if (!smaller || inside.length < 2 || joined.replace(/\s/g, "") !== span.text.replace(/\s/g, "")) {
      out.push(span);
      continue;
    }
    inside.forEach((run, index) => out.push({ ...run, endsLine: index === inside.length - 1 ? span.endsLine : false }));
  }
  return out;
}
