import { escapeLatexText, UNICODE_MATH } from "@modules/latex/domain/latex-escape";

/**
 * A matemática que o Word desenha, remontada pela geometria (livro de resoluções da Aritmética).
 *
 * O Word grava a equação como trechos soltos: o numerador numa linha de base, o denominador em
 * outra, o expoente num corpo menor, e a barra da fração e o traço da raiz como **desenhos** — nada
 * na camada de texto diz "isto é uma fração". A leitura ordinária devolve "3 / 2 / 𝑥 + $20 = 𝑥 / 8"
 * ou "√64 × 81 × 100" sem dizer o que a raiz cobre. Aqui a posição diz tudo: a barra com texto em
 * cima e embaixo é fração; a barra com texto só embaixo e um "√" colado à esquerda é raiz; o trecho
 * menor e fora da linha é expoente ou índice.
 *
 * É propositalmente conservador. Qualquer coisa que a geometria não explica — uma pilha de linhas
 * com chave, um desenho que não é barra, um símbolo que o LaTeX não tem — devolve `null`, e quem
 * chama marca o item para a visão ler o recorte. Montar errado em silêncio é pior do que pedir ajuda.
 */

/** Um trecho de texto como o PDF o deu: o que o leitor da página devolve. */
export interface MathSpan {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly baseline: number;
  readonly size: number;
  /** Texto de prosa (Calibri), e não da equação (Cambria Math). */
  readonly prose: boolean;
}

/** Um traço horizontal desenhado: a barra de fração ou o teto da raiz. `y` é o centro. */
export interface MathBar {
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
}

export interface MathComposition {
  /** O parágrafo em LaTeX: prosa escapada, matemática em `$ $`. */
  readonly latex: string;
  /** A mesma coisa em texto simples, para o `text` do item. */
  readonly plain: string;
  /** Só há matemática, sem uma palavra de prosa: pede `\[ \]`. */
  readonly onlyMath: boolean;
}

interface Glyph {
  readonly ch: string;
  readonly x0: number;
  readonly x1: number;
  readonly baseline: number;
  readonly size: number;
  readonly prose: boolean;
}

/**
 * A largura de um caractere, em corpos da fonte, para repartir a largura de um trecho entre os
 * caracteres dele. Cambria Math, medido no próprio livro: o dígito tem 0,556 do corpo, o "√" 0,656
 * e o operador com os espaços em volta pouco mais de um corpo. O resultado é reescalado para fechar
 * com a largura real do trecho; o erro que sobra é menor que meio caractere, que é o que a conferência
 * do traço da raiz tolera.
 */
function advance(ch: string): number {
  if (ch === " ") return 0.26;
  if (/[0-9]/.test(ch)) return 0.556;
  if (ch === "√") return 0.656;
  if (/[=+−×÷<>≤≥≠±*∗·⋅]/.test(ch)) return 0.62;
  if (/[()[\]{}|]/.test(ch)) return 0.34;
  if (/[.,;:'′!]/.test(ch)) return 0.26;
  if (/[mwMW\u{1D45A}\u{1D464}]/u.test(ch)) return 0.82;
  if (/[iljtfr]/.test(ch)) return 0.36;
  return 0.55;
}

function glyphsOf(span: MathSpan): Glyph[] {
  const chars = [...span.text];
  if (chars.length === 0) return [];
  const widths = chars.map(advance);
  const total = widths.reduce((sum, w) => sum + w, 0) || 1;
  const scale = (span.x1 - span.x0) / total;
  let x = span.x0;
  return chars.map((ch, index) => {
    const x0 = x;
    x += widths[index]! * scale;
    return { ch, x0, x1: x, baseline: span.baseline, size: span.size, prose: span.prose };
  });
}

/* ------------------------------------------------------------------------------------------------
 * Caracteres
 * ---------------------------------------------------------------------------------------------- */

const MATH_ITALIC_LATIN = /[\u{1D400}-\u{1D7FF}]/u;

/** A letra ou dígito do bloco "Mathematical Alphanumeric Symbols", sem o estilo; `null` se não for. */
function plainLetter(ch: string): string | null {
  const code = ch.codePointAt(0)!;
  if (code >= 0x1d7ce && code <= 0x1d7ff) return String((code - 0x1d7ce) % 10);
  if (code >= 0x1d400 && code <= 0x1d6a3) {
    const index = (code - 0x1d400) % 52;
    return String.fromCharCode(index < 26 ? 65 + index : 97 + index - 26);
  }
  // O "h" itálico tem lugar próprio (U+210E), por causa do buraco do bloco no Planck.
  if (ch === "ℎ") return "h";
  return null;
}

/** O caractere no texto simples: a letra do bloco matemático vira a letra comum. */
const normalized = (ch: string): string => (MATH_ITALIC_LATIN.test(ch) || ch === "ℎ" ? (plainLetter(ch) ?? ch) : ch);

const MATH_MAP: Readonly<Record<string, string>> = {
  "−": "-",
  "–": "-",
  "×": "\\times ",
  "÷": "\\div ",
  "∗": "\\ast ",
  "·": "\\cdot ",
  "⋅": "\\cdot ",
  "{": "\\{",
  "}": "\\}",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  "&": "\\&",
  _: "\\_",
  "°": "^{\\circ}",
  "′": "'",
  "√": "\\surd ",
  "∞": "\\infty ",
  "≅": "\\cong ",
  "∼": "\\sim ",
  "→": "\\rightarrow ",
  "⇒": "\\Rightarrow ",
  "⇔": "\\Leftrightarrow ",
  "≈": "\\approx ",
  "≡": "\\equiv ",
  "∣": "\\mid ",
  "∠": "\\angle ",
  "△": "\\triangle ",
  "∴": "\\therefore ",
  // O ordinal "1º" e "2ª", as reticências, a razão "a : b" e a proporção "a : b :: c : d".
  º: "^{\\mathrm{o}}",
  ª: "^{\\mathrm{a}}",
  "…": "\\ldots ",
  "⋯": "\\cdots ",
  "∷": "::",
  "∶": ":",
  "⁄": "/",
  "𝜋": "\\pi ",
  "𝜃": "\\theta ",
  "𝛼": "\\alpha ",
  "𝛽": "\\beta ",
};

/** Um caractere de equação em LaTeX; `null` quando o LaTeX não o tem e é preciso ler a imagem. */
function mathChar(ch: string): string | null {
  const letter = normalized(ch);
  if (/^[A-Za-z0-9]$/.test(letter)) return letter;
  if (/^[()[\]|=+<>,.;:!?/'"@]$/.test(letter)) return letter;
  // A letra acentuada ("ñ", "á") dentro da conta é texto.
  if (/^\p{L}$/u.test(letter) && letter.charCodeAt(0) > 127 && letter.charCodeAt(0) < 0x2000) return `\\text{${letter}}`;
  const mapped = MATH_MAP[letter] ?? UNICODE_MATH[letter];
  if (mapped !== undefined) return mapped.endsWith(" ") || mapped.startsWith("^") ? mapped : `${mapped} `;
  return null;
}

/* ------------------------------------------------------------------------------------------------
 * A caixa: fração, raiz, expoente
 * ---------------------------------------------------------------------------------------------- */

type Token =
  | { readonly kind: "g"; readonly ch: string; readonly prose: boolean; sup: string; sub: string }
  | { readonly kind: "x"; readonly latex: string; readonly plain: string; sup: string; sub: string };

const BAR_SLACK = 2;
/** Um glifo é da fração só se o centro dele cai entre as pontas da barra: o parêntese colado fica de fora. */
const CELL_SLACK = 0.8;
const WINDOW = 2.4;

const real = (glyph: Glyph): boolean => glyph.ch !== " " && glyph.ch !== " ";
const centerOf = (glyph: Glyph): number => (glyph.x0 + glyph.x1) / 2;
const within = (bar: MathBar, glyph: Glyph): boolean => centerOf(glyph) >= bar.x0 - CELL_SLACK && centerOf(glyph) <= bar.x1 + CELL_SLACK;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
};

/** Os glifos da camada de cima do nível, em ordem do x; e os traços, sem repetição. */
function build(glyphs: readonly Glyph[], bars: readonly MathBar[], stats: { boxes: number }): Token[] | null {
  const visible = glyphs.filter(real);
  if (visible.length === 0 && bars.length === 0) return [];
  // O corpo do nível: o do texto, e não o do "√", que o Word desenha maior quando a raiz cobre uma fração.
  const ordinary = visible.filter((glyph) => glyph.ch !== "√");
  const S = Math.max(...(ordinary.length > 0 ? ordinary : visible).map((glyph) => glyph.size), 0);
  if (S <= 0) return null;

  // Que traço é fração (texto em cima e embaixo) e qual é teto de raiz (texto só embaixo).
  const above = (bar: MathBar) => visible.filter((g) => within(bar, g) && g.baseline <= bar.y + 0.1 * S && g.baseline > bar.y - WINDOW * S);
  // O índice da raiz do denominador é pequeno e fica rente à barra: o corpo menor o separa da linha principal.
  const below = (bar: MathBar) =>
    visible.filter((g) => within(bar, g) && g.baseline > bar.y + (g.size < 0.8 * S ? 0.1 : 0.6) * S && g.baseline < bar.y + WINDOW * S);
  const isFraction = (bar: MathBar) => above(bar).length > 0;

  const wide = (bar: MathBar) => bar.x1 - bar.x0;
  const contains = (outer: MathBar, inner: MathBar): boolean => {
    if (outer === inner) return false;
    if (Math.abs(outer.y - inner.y) >= WINDOW * S) return false;
    const inside = inner.x0 >= outer.x0 - BAR_SLACK && inner.x1 <= outer.x1 + BAR_SLACK;
    if (!inside) return false;
    // Mesma largura: a raiz que cobre uma fração está acima dela.
    if (wide(outer) - wide(inner) <= 2 * BAR_SLACK) return !isFraction(outer) && isFraction(inner) && outer.y < inner.y;
    return true;
  };
  const top = bars.filter((bar) => !bars.some((other) => contains(other, bar))).sort((a, b) => a.x0 - b.x0);

  const claimed = new Set<Glyph>();
  const boxes: { x0: number; token: Token }[] = [];

  for (const bar of top) {
    const inner = bars.filter((other) => contains(bar, other));
    if (isFraction(bar)) {
      const num = above(bar).filter((g) => !claimed.has(g));
      const den = below(bar).filter((g) => !claimed.has(g));
      if (num.length === 0 || den.length === 0) return null;
      const all = visible.filter((g) => within(bar, g) && g.baseline > bar.y - WINDOW * S && g.baseline < bar.y + WINDOW * S);
      const numSet = new Set(num);
      const denSet = new Set(den);
      if (all.some((g) => !numSet.has(g) && !denSet.has(g) && !claimed.has(g))) return null;
      const numTokens = build(
        glyphs.filter((g) => numSet.has(g) || (g.ch === " " && g.baseline <= bar.y && within(bar, g))),
        inner.filter((b) => b.y < bar.y),
        stats,
      );
      const denTokens = build(
        glyphs.filter((g) => denSet.has(g) || (g.ch === " " && g.baseline > bar.y && within(bar, g))),
        inner.filter((b) => b.y > bar.y),
        stats,
      );
      if (!numTokens || !denTokens || numTokens.length === 0 || denTokens.length === 0) return null;
      num.forEach((g) => claimed.add(g));
      den.forEach((g) => claimed.add(g));
      const n = latexOfTokens(numTokens);
      const d = latexOfTokens(denTokens);
      stats.boxes++;
      boxes.push({
        x0: bar.x0,
        token: { kind: "x", latex: `\\frac{${n.latex}}{${d.latex}}`, plain: `(${n.plain})/(${d.plain})`, sup: "", sub: "" },
      });
      continue;
    }

    // Raiz: o "√" encostado no começo do traço e o que está embaixo dele.
    const content = below(bar).filter((g) => !claimed.has(g));
    if (content.length === 0) return null;
    const root = visible.find(
      (g) => g.ch === "√" && !claimed.has(g) && Math.abs(g.x1 - bar.x0) <= 0.45 * S + 1.5 && g.baseline >= bar.y - 0.2 * S,
    );
    if (!root) {
      // Sem "√": o traço é uma linha por cima — o período da dízima, "0,\overline{3}".
      const contentSet = new Set(content);
      const overlined = build(glyphs.filter((g) => contentSet.has(g)), [], stats);
      if (!overlined || overlined.length === 0 || overlined.some((t) => t.kind !== "g" || t.sup || t.sub || !/^[0-9A-Za-z\u{1D400}-\u{1D7FF}]$/u.test(t.ch))) {
        return null;
      }
      content.forEach((g) => claimed.add(g));
      const body = latexOfTokens(overlined);
      stats.boxes++;
      boxes.push({
        x0: Math.min(...content.map((g) => g.x0)),
        token: { kind: "x", latex: `\\overline{${body.latex}}`, plain: body.plain, sup: "", sub: "" },
      });
      continue;
    }
    const contentSet = new Set(content);
    const tokens = build(
      glyphs.filter((g) => contentSet.has(g) || (g.ch === " " && g.baseline > bar.y && within(bar, g))),
      inner,
      stats,
    );
    if (!tokens || tokens.length === 0) return null;
    // O índice: um corpo menor, em cima do "√".
    const indexGlyphs = visible.filter(
      (g) =>
        g !== root &&
        !claimed.has(g) &&
        g.size < 0.8 * S &&
        centerOf(g) >= root.x0 - 2 &&
        centerOf(g) <= root.x1 + 1.5 &&
        g.baseline < root.baseline - 0.2 * S,
    );
    claimed.add(root);
    content.forEach((g) => claimed.add(g));
    indexGlyphs.forEach((g) => claimed.add(g));
    const body = latexOfTokens(tokens);
    const index = indexGlyphs
      .sort((a, b) => a.x0 - b.x0)
      .map((g) => mathChar(g.ch) ?? "?")
      .join("");
    if (index.includes("?")) return null;
    stats.boxes++;
    boxes.push({
      x0: Math.min(root.x0, ...indexGlyphs.map((g) => g.x0)),
      token: {
        kind: "x",
        latex: index === "" ? `\\sqrt{${body.latex}}` : `\\sqrt[${index}]{${body.latex}}`,
        plain: `${index}√(${body.plain})`,
        sup: "",
        sub: "",
      },
    });
  }

  // O que restou: a linha principal, com expoentes e índices.
  const rest = glyphs.filter((g) => !claimed.has(g));
  const big = rest.filter((g) => real(g) && g.size >= 0.8 * S);
  const base = big.length > 0 ? median(big.map((g) => g.baseline)) : null;

  const items: { x0: number; glyph?: Glyph; token?: Token; script?: "sup" | "sub" }[] = [
    ...rest.map((glyph) => ({ x0: glyph.x0, glyph })),
    ...boxes.map(({ x0, token }) => ({ x0, token })),
  ];
  // O expoente depois do que ele marca: com o x empatado, a linha principal vem primeiro.
  items.sort((a, b) => a.x0 - b.x0);

  const tokens: Token[] = [];
  for (const item of items) {
    if (item.token) {
      tokens.push(item.token);
      continue;
    }
    const glyph = item.glyph!;
    if (!real(glyph)) {
      const last = tokens[tokens.length - 1];
      if (last && !(last.kind === "g" && last.ch === " ")) tokens.push({ kind: "g", ch: " ", prose: glyph.prose, sup: "", sub: "" });
      continue;
    }
    const drift = base === null ? 0 : glyph.baseline - base;
    if (glyph.size >= 0.8 * S) {
      if (Math.abs(drift) > 0.3 * S) return null;
      tokens.push({ kind: "g", ch: glyph.ch, prose: glyph.prose, sup: "", sub: "" });
      continue;
    }
    // Corpo menor: expoente (acima) ou índice (abaixo) do que veio antes.
    if (Math.abs(drift) < 0.12 * S) {
      tokens.push({ kind: "g", ch: glyph.ch, prose: glyph.prose, sup: "", sub: "" });
      continue;
    }
    const target = [...tokens].reverse().find((t) => !(t.kind === "g" && t.ch === " "));
    if (!target) return null;
    const piece = mathChar(glyph.ch);
    if (piece === null) return null;
    if (drift < 0) target.sup += piece;
    else target.sub += piece;
  }
  // Espaço no começo e no fim não diz nada.
  while (tokens[0]?.kind === "g" && tokens[0].ch === " ") tokens.shift();
  while (tokens.at(-1)?.kind === "g" && (tokens.at(-1) as { ch: string }).ch === " ") tokens.pop();
  return tokens;
}

/* ------------------------------------------------------------------------------------------------
 * De fichas para LaTeX
 * ---------------------------------------------------------------------------------------------- */

const isLetter = (ch: string): boolean => /^\p{L}$/u.test(normalized(ch));

interface Piece {
  readonly kind: "text" | "math";
  readonly latex: string;
  readonly plain: string;
}

/**
 * Onde há uma palavra de verdade escrita em Cambria Math ("𝑣𝑎𝑙𝑜𝑟 𝑟𝑒𝑙𝑎𝑡𝑖𝑣𝑜 𝑑𝑒 𝑙𝑎 𝑐𝑖𝑓𝑟𝑎"): uma sequência de
 * palavras que tem pelo menos uma de quatro letras. A variável solta ("𝑥", "𝑎𝑏") continua matemática.
 */
function textRuns(tokens: readonly Token[]): ReadonlyMap<number, number> {
  const runs = new Map<number, number>();
  let i = 0;
  while (i < tokens.length) {
    const first = tokens[i]!;
    if (first.kind !== "g" || !isLetter(first.ch) || first.sup || first.sub) {
      i++;
      continue;
    }
    // Uma palavra: letras sem expoente.
    let end = i;
    let longest = 0;
    let cursor = i;
    while (cursor < tokens.length) {
      let wordEnd = cursor;
      while (wordEnd < tokens.length) {
        const t = tokens[wordEnd]!;
        if (t.kind === "g" && !t.sup && !t.sub && (isLetter(t.ch) || (wordEnd > cursor && /[.,;:]/.test(t.ch)))) wordEnd++;
        else break;
      }
      if (wordEnd === cursor) break;
      longest = Math.max(longest, wordEnd - cursor);
      end = wordEnd;
      // Outra palavra depois de um espaço só.
      const space = tokens[end];
      const next = tokens[end + 1];
      if (space?.kind === "g" && space.ch === " " && next?.kind === "g" && !next.sup && !next.sub) {
        if (isLetter(next.ch)) {
          // A palavra seguinte: duas letras ou mais ("de", "la"), ou um conectivo de uma ("y", "o").
          let length = 0;
          while (end + 1 + length < tokens.length && isLetter((tokens[end + 1 + length] as { ch: string }).ch) && tokens[end + 1 + length]!.kind === "g") length++;
          if (length < 2 && !/^[yoeu]$/i.test(normalized(next.ch))) break;
          cursor = end + 1;
        } else if (/[0-9]/.test(next.ch)) {
          // Um número que fecha a frase ("cifra 7:") é dela; o número no meio da conta não.
          let digitEnd = end + 1;
          while (digitEnd < tokens.length && tokens[digitEnd]!.kind === "g" && /[0-9]/.test((tokens[digitEnd] as { ch: string }).ch) && !(tokens[digitEnd] as Token).sup && !(tokens[digitEnd] as Token).sub) digitEnd++;
          const closing = tokens[digitEnd];
          if (closing?.kind === "g" && closing.ch === ":") end = digitEnd + 1;
          break;
        } else break;
      } else break;
    }
    if (longest >= 4) {
      runs.set(i, end);
      i = end;
    } else i = Math.max(end, i + 1);
  }
  return runs;
}

function latexOfTokens(tokens: readonly Token[]): { latex: string; plain: string } {
  const pieces = piecesOf(tokens, false);
  if (pieces === null) return { latex: "?", plain: "?" };
  return {
    latex: pieces.map((p) => (p.kind === "text" ? `\\text{${p.latex}}` : p.latex)).join(""),
    plain: pieces.map((p) => p.plain).join(""),
  };
}

/** `null` quando um símbolo não tem LaTeX. */
function piecesOf(tokens: readonly Token[], proseAllowed: boolean): Piece[] | null {
  const runs = textRuns(tokens);
  const pieces: Piece[] = [];
  const push = (kind: Piece["kind"], latex: string, plain: string) => {
    const last = pieces.at(-1);
    if (last && last.kind === kind) pieces[pieces.length - 1] = { kind, latex: last.latex + latex, plain: last.plain + plain };
    else pieces.push({ kind, latex, plain });
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const run = runs.get(i);
    if (run !== undefined) {
      const raw = tokens
        .slice(i, run)
        .map((t) => (t.kind === "g" ? normalized(t.ch) : ""))
        .join("");
      push("text", escapeLatexText(raw), raw);
      i = run - 1;
      continue;
    }
    if (token.kind === "g" && token.prose && proseAllowed) {
      const script = `${token.sup ? `^${token.sup}` : ""}${token.sub ? `_${token.sub}` : ""}`;
      // A prosa com expoente ("m²", "cm³") é matemática no meio do texto.
      if (script !== "") push("math", `${escapeMath(token.ch)}${scriptLatex(token)}`, `${token.ch}${scriptPlain(token)}`);
      else push("text", escapeLatexText(token.ch), token.ch);
      continue;
    }
    if (token.kind === "g" && token.ch === " ") {
      // Dígito, espaço, dígito: o milhar do livro ("2 000 002"), que o TeX come se ficar solto.
      const before = tokens[i - 1];
      const after = tokens[i + 1];
      const digits =
        before?.kind === "g" && after?.kind === "g" && /[0-9]/.test(before.ch) && /[0-9]/.test(after.ch) && !before.sup && !before.sub && !before.prose;
      const inProse = (before?.kind === "g" && before.prose) || (after?.kind === "g" && after.prose);
      if (inProse && proseAllowed && !digits) push("text", " ", " ");
      else push("math", digits ? "\\," : " ", " ");
      continue;
    }
    if (token.kind === "x") {
      push("math", `${token.latex}${scriptLatex(token)}`, `${token.plain}${scriptPlain(token)}`);
      continue;
    }
    const piece = mathChar(token.ch);
    if (piece === null) return null;
    push("math", `${piece}${scriptLatex(token)}`, `${normalized(token.ch)}${scriptPlain(token)}`);
  }
  return pieces;
}

const escapeMath = (ch: string): string => mathChar(ch) ?? ch;

const braced = (value: string): string => `{${value}}`;
function scriptLatex(token: Token): string {
  return `${token.sup ? `^${braced(token.sup)}` : ""}${token.sub ? `_${braced(token.sub)}` : ""}`;
}
function scriptPlain(token: Token): string {
  return `${token.sup ? `^${token.sup}` : ""}${token.sub ? `_${token.sub}` : ""}`;
}

/**
 * Um bloco de equação: os trechos dele e os traços desenhados em volta.
 *
 * Devolve `null` quando a geometria não se explica (pilha de linhas, chave, símbolo sem LaTeX, traço
 * solto) — o item vai então para a visão.
 */
export function composeMath(spans: readonly MathSpan[], bars: readonly MathBar[]): MathComposition | null {
  // O espaço entre uma palavra de prosa e a conta que vem depois não está em trecho nenhum: está no vão.
  const ordered = [...spans].sort((a, b) => a.x0 - b.x0);
  const glyphs = ordered.flatMap((span, index) => {
    const previous = ordered[index - 1];
    const gap = previous ? span.x0 - previous.x1 : 0;
    const spaced =
      previous !== undefined && gap > 0.12 * span.size && (span.prose || previous.prose) && Math.abs(previous.baseline - span.baseline) < 0.5 * span.size;
    const space: Glyph[] = spaced
      ? [{ ch: " ", x0: previous!.x1, x1: span.x0, baseline: span.baseline, size: span.size, prose: true }]
      : [];
    return [...space, ...glyphsOf(span)];
  });
  if (glyphs.some((g) => g.ch === "" || (g.ch.charCodeAt(0) >= 0xe000 && g.ch.charCodeAt(0) <= 0xf8ff))) return null;
  const stats = { boxes: 0 };
  const tokens = build(glyphs, bars, stats);
  if (tokens === null) return null;
  // Todo traço tem de ter virado fração ou raiz: sobrou um, a geometria tem algo que não entendi.
  if (stats.boxes !== bars.length) return null;
  const raw = piecesOf(tokens, true);
  if (raw === null) return null;
  // Um número solto ("69 456", "3,5") não precisa de modo matemático: é texto, e o espaço do milhar
  // fica como espaço.
  const pieces: Piece[] = [];
  for (const piece of raw) {
    const isNumber = piece.kind === "math" && /^\s*[0-9][0-9 .,]*\s*$/.test(piece.plain) && /^[0-9 .,\\]*$/.test(piece.latex);
    const tidy: Piece = piece.kind === "math" ? { ...piece, latex: piece.latex.replace(/ {2,}/g, " ") } : piece;
    const next: Piece = isNumber ? { kind: "text", latex: piece.plain, plain: piece.plain } : tidy;
    const last = pieces.at(-1);
    if (last && last.kind === next.kind && next.kind === "text") pieces[pieces.length - 1] = { kind: "text", latex: last.latex + next.latex, plain: last.plain + next.plain };
    else pieces.push(next);
  }
  const onlyMath = pieces.every((p) => p.kind === "math");
  // Matemática entre duas matemáticas separadas por espaço de prosa: junta, para não pôr `$ $` à toa.
  const latex = onlyMath
    ? pieces
        .map((p) => p.latex)
        .join("")
        .trim()
    : mergeNeighbours(pieces);
  return { latex, plain: pieces.map((p) => p.plain).join("").replace(/\s+/g, " ").trim(), onlyMath };
}

function mergeNeighbours(pieces: readonly Piece[]): string {
  return pieces
    .map((piece) => {
      if (piece.kind === "text") return piece.latex;
      const body = piece.latex.trim();
      if (body === "") return piece.latex.includes(" ") ? " " : "";
      const lead = /^\s/.test(piece.latex) ? " " : "";
      const trail = /\s$/.test(piece.latex) ? " " : "";
      return `${lead}$${body}$${trail}`;
    })
    .join("");
}
