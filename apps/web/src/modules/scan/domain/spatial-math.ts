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

/**
 * Um desenho que a geometria sabe ler além da barra: o teto de raiz **desenhado** (o *Complemento do
 * Fundamentos* não tem o "√" na camada de texto), o círculo do numeral e a chave de sistema.
 * `y0`/`y1` são o topo e a base do desenho.
 */
export interface MathBox {
  readonly kind: "radical" | "circle" | "brace";
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

/** O que muda de um livro para outro. Sem opções, a leitura é a do Solucionario. */
export interface ComposeOptions {
  /** Raiz, círculo e chave desenhados — ver `MathBox`. */
  readonly boxes?: readonly MathBox[];
  /**
   * A fonte não separa prosa de equação (o Franklin Gothic escreve as duas): as palavras do
   * português viram texto pelo vocabulário, e uma barra só é de fração com o numerador rente a ela
   * — senão é o traço de complemento sobre a letra.
   */
  readonly lexicon?: boolean;
  /**
   * As palavras curtas da língua do livro, além das do português (`SHORT_WORDS`): o espanhol da *Álgebra*
   * ("el", "la", "los", "con", "por"…). Só vale com `lexicon`.
   */
  readonly words?: readonly string[];
  /** Letras soltas que são a conjunção do idioma do livro ("y", "u" no espanhol), além do "a", "e", "o" do português. */
  readonly linking?: string;
  /**
   * As metades de palavra que a hifenização partiu na borda da faixa ("tan-" no fim, "cos" de "cardía-cos" no começo): quando
   * uma delas coincide com o nome de uma função, é pedaço de palavra, e não `\operatorname{tan}`. Só vale na ponta da faixa.
   */
  readonly broken?: readonly string[];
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
  /** O que a raiz, o círculo, o traço ou a chave já montou: este "glifo" é uma peça pronta. */
  readonly token?: { readonly latex: string; readonly plain: string };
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
  // O segundo, o terceiro e o expoente que a fonte de rótulos de gráfico entrega num caractere só (`stewart-symbols.ts`).
  "″": "''",
  "‴": "'''",
  "¹": "^{1}",
  "²": "^{2}",
  "³": "^{3}",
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
  // O P cursivo das partes de um conjunto: o livro desenha 𝒫(A), e é assim que se escreve em LaTeX.
  "℘": "\\mathcal{P}",
  "ℛ": "\\mathcal{R}",
};

/** Um caractere de equação em LaTeX; `null` quando o LaTeX não o tem e é preciso ler a imagem. */
function mathChar(ch: string): string | null {
  const letter = normalized(ch);
  if (/^[A-Za-z0-9]$/.test(letter)) return letter;
  // O hífen do texto ("vem-se", "ho-"): só passa pelo laço quando a palavra não fechou; no TeX é o hífen.
  if (letter === "-") return "-";
  if (/^[()[\]|=+<>,.;:!?/'"@]$/.test(letter)) return letter;
  // A letra grega e o símbolo que o LaTeX tem em matemática vêm antes da letra acentuada.
  const known = MATH_MAP[letter] ?? UNICODE_MATH[letter];
  // A letra acentuada ("ñ", "á") dentro da conta é texto.
  if (known === undefined && /^\p{L}$/u.test(letter) && letter.charCodeAt(0) > 127 && letter.charCodeAt(0) < 0x2000) return `\\text{${letter}}`;
  const mapped = known;
  if (mapped !== undefined) return mapped.endsWith(" ") || mapped.endsWith("}") || mapped.startsWith("^") ? mapped : `${mapped} `;
  return null;
}

/* ------------------------------------------------------------------------------------------------
 * A caixa: fração, raiz, expoente
 * ---------------------------------------------------------------------------------------------- */

/** O motivo da última leitura que devolveu `null`: serve à medição, e não muda o resultado. */
let lastFailure = "";
export const lastMathFailure = (): string => lastFailure;
const fail = (reason: string): null => {
  lastFailure = reason;
  return null;
};

/** O que a leitura de uma equação carrega de nível em nível. */
interface Stats {
  /** Quantos traços e desenhos viraram peça: tem de fechar com o que o chamador deu. */
  boxes: number;
  lexicon: boolean;
  /** Um símbolo sem LaTeX apareceu por dentro de uma peça: a leitura inteira não vale. */
  bad: boolean;
}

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

/** Parêntese, colchete e chave que o livro desenha maiores que o corpo (13 pt num texto de 10). */
const DELIMITER = /^[()[\]{}|]$/;

/**
 * O corpo do nível: o do texto, e não o do "√", que o Word desenha maior quando a raiz cobre uma
 * fração, nem o do parêntese grande do *Complemento* — que, tomado como corpo, faria do dígito um
 * índice.
 */
function bodySize(visible: readonly Glyph[], lexicon: boolean): number {
  const ordinary = visible.filter((glyph) => glyph.ch !== "√" && !(lexicon && DELIMITER.test(glyph.ch) && glyph.token === undefined));
  return Math.max(...(ordinary.length > 0 ? ordinary : visible).map((glyph) => glyph.size), 0);
}

/** Os glifos da camada de cima do nível, em ordem do x; e os traços, sem repetição. */
function build(glyphs: readonly Glyph[], bars: readonly MathBar[], stats: Stats): Token[] | null {
  const visible = glyphs.filter(real);
  if (visible.length === 0 && bars.length === 0) return [];
  // O corpo do nível: o do texto, e não o do "√", que o Word desenha maior quando a raiz cobre uma fração.
  const S = bodySize(visible, stats.lexicon);
  if (S <= 0) return fail("build#1");

  // Que traço é fração (texto em cima e embaixo) e qual é teto de raiz (texto só embaixo).
  // Com leitura por vocabulário, o numerador é o que está rente à barra: a linha de cima da página, a
  // 1,66 corpo, não é numerador de nada (`reachUp`/`reachDown`). O numerador do livro fica a 0,36 corpo.
  const reachUp = (g: Glyph): number => (stats.lexicon ? (g.size < 0.8 * S ? 1.15 : 0.5) : WINDOW) * S;
  const reachDown = (g: Glyph): number => (stats.lexicon ? (g.size < 0.8 * S ? 1.9 : 1.5) : WINDOW) * S;
  const above = (bar: MathBar) => visible.filter((g) => within(bar, g) && g.baseline <= bar.y + 0.1 * S && g.baseline > bar.y - reachUp(g));
  // O índice da raiz do denominador é pequeno e fica rente à barra: o corpo menor o separa da linha principal.
  const below = (bar: MathBar) =>
    visible.filter((g) => within(bar, g) && g.baseline > bar.y + (g.size < 0.8 * S ? 0.1 : 0.6) * S && g.baseline < bar.y + reachDown(g));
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
      if (num.length === 0 || den.length === 0) return fail("build#2");
      const all = visible.filter(
        (g) => within(bar, g) && g.baseline > bar.y - (stats.lexicon ? 1.2 : WINDOW) * S && g.baseline < bar.y + (stats.lexicon ? 1.65 : WINDOW) * S,
      );
      const numSet = new Set(num);
      const denSet = new Set(den);
      if (all.some((g) => !numSet.has(g) && !denSet.has(g) && !claimed.has(g))) return fail("build#3");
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
      if (!numTokens || !denTokens || numTokens.length === 0 || denTokens.length === 0) return fail("build#4");
      num.forEach((g) => claimed.add(g));
      den.forEach((g) => claimed.add(g));
      const n = latexOfTokens(numTokens, stats);
      const d = latexOfTokens(denTokens, stats);
      stats.boxes++;
      boxes.push({
        x0: bar.x0,
        token: { kind: "x", latex: `\\frac{${n.latex}}{${d.latex}}`, plain: `(${n.plain})/(${d.plain})`, sup: "", sub: "" },
      });
      continue;
    }

    // Raiz: o "√" encostado no começo do traço e o que está embaixo dele.
    const content = below(bar).filter((g) => !claimed.has(g));
    if (content.length === 0) return fail("build#5");
    const root = visible.find(
      (g) => g.ch === "√" && !claimed.has(g) && Math.abs(g.x1 - bar.x0) <= 0.45 * S + 1.5 && g.baseline >= bar.y - 0.2 * S,
    );
    if (!root) {
      // Sem "√": o traço é uma linha por cima — o período da dízima, "0,\overline{3}".
      const contentSet = new Set(content);
      const overlined = build(glyphs.filter((g) => contentSet.has(g)), [], stats);
      if (!overlined || overlined.length === 0 || overlined.some((t) => t.kind !== "g" || t.sup || t.sub || !/^[0-9A-Za-z\u{1D400}-\u{1D7FF}]$/u.test(t.ch))) {
        return fail("build#6");
      }
      content.forEach((g) => claimed.add(g));
      const body = latexOfTokens(overlined, stats);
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
    if (!tokens || tokens.length === 0) return fail("build#7");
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
    const body = latexOfTokens(tokens, stats);
    const index = indexGlyphs
      .sort((a, b) => a.x0 - b.x0)
      .map((g) => mathChar(g.ch) ?? "?")
      .join("");
    if (index.includes("?")) return fail("build#8");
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
  // O limite de baixo do operador em destaque ("lim" com "h → 0" embaixo, "max" com "x ∈ X"): os glifos miúdos que ficam
  // debaixo da palavra passam a vir depois dela, e viram o índice da última letra, e não de cada letra que cobrem.
  if (base !== null) {
    const letters = items.filter((it) => it.glyph !== undefined && it.glyph.size >= 0.8 * S && Math.abs(it.glyph.baseline - base) < 0.3 * S && /^[a-z]$/.test(it.glyph.ch));
    letters.sort((a, b) => a.glyph!.x0 - b.glyph!.x0);
    for (let at = 0; at < letters.length; ) {
      let end = at;
      while (end + 1 < letters.length && letters[end + 1]!.glyph!.x0 - letters[end]!.glyph!.x1 < 0.35 * S) end++;
      const word = letters.slice(at, end + 1).map((it) => it.glyph!.ch).join("");
      if (/^(lim|max|min|sup|inf)$/.test(word)) {
        const x0 = letters[at]!.glyph!.x0 - 4;
        const x1 = letters[end]!.glyph!.x1 + 4;
        const below = items
          .filter((it) => it.glyph !== undefined && it.glyph.size < 0.8 * S && it.glyph.baseline - base > 0.3 * S && it.glyph.baseline - base < 1.7 * S && it.glyph.x0 >= x0 && it.glyph.x1 <= x1 + 6)
          .sort((a, b) => a.glyph!.x0 - b.glyph!.x0);
        below.forEach((it, rank) => {
          it.x0 = letters[end]!.glyph!.x1 + 0.001 * (rank + 1);
        });
      }
      at = end + 1;
    }
  }
  // O expoente depois do que ele marca: com o x empatado, a linha principal vem primeiro.
  items.sort((a, b) => a.x0 - b.x0);

  const tokens: Token[] = [];
  const lastScript = new Map<Token, { size: number; drift: number; sign: number; x1: number; piece: string; nested: boolean }>();
  for (const [at, item] of items.entries()) {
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
    const fresh = (): Token =>
      glyph.token
        ? { kind: "x", latex: glyph.token.latex, plain: glyph.token.plain, sup: "", sub: "" }
        : { kind: "g", ch: glyph.ch, prose: glyph.prose, sup: "", sub: "" };
    if (glyph.size >= 0.8 * S) {
      if (Math.abs(drift) > 0.3 * S) return fail(`build#9 ${glyph.ch} drift=${drift.toFixed(1)} size=${glyph.size} S=${S}`);
      tokens.push(fresh());
      continue;
    }
    // Corpo menor: expoente (acima) ou índice (abaixo) do que veio antes.
    // O índice do Stewart cai só 0,1 do corpo (5,4 pt a 0,9 pt da linha): com o corpo claramente menor, 0,05 já é índice.
    if (Math.abs(drift) < (glyph.size < 0.7 * S ? 0.05 : 0.12) * S) {
      tokens.push(fresh());
      continue;
    }
    // A vírgula e o ponto no fim de um índice ("r₂,") são da frase, e não do índice.
    // Mas a vírgula decimal do índice ("log₁,₅"), com outro glifo miúdo logo depois, é do índice.
    const next = items[at + 1]?.glyph;
    const insideScript = next !== undefined && next.size < 0.8 * S && /[0-9]/.test(next.ch) && Math.abs(next.baseline - glyph.baseline) < 0.5 && /[0-9]/.test(tokens.at(-1)?.kind === "g" ? ((tokens.at(-1) as { sub: string }).sub || (tokens.at(-1) as { sup: string }).sup).slice(-1) : "");
    if (!glyph.token && /[,.;:]/.test(glyph.ch) && !insideScript) {
      tokens.push(fresh());
      continue;
    }
    const target = [...tokens].reverse().find((t) => !(t.kind === "g" && t.ch === " "));
    if (!target) return fail("build#10");
    const piece = glyph.token ? glyph.token.latex : mathChar(glyph.ch);
    if (piece === null) return fail("build#11");
    // A torre de expoentes ("e^{e^{10}}"): o glifo bem menor e mais afastado da linha, logo depois do último do expoente,
    // é expoente dele, e não mais um símbolo do mesmo expoente.
    const before = lastScript.get(target);
    const tower = before !== undefined && glyph.size <= 0.7 * before.size && Math.sign(drift) === before.sign && Math.abs(drift) > Math.abs(before.drift) + 1 && glyph.x0 >= before.x1 - 1;
    const sameTower = before !== undefined && before.nested && Math.abs(glyph.size - before.size) < 0.3 && Math.abs(drift - before.drift) < 0.8 && glyph.x0 >= before.x1 - 1;
    if (sameTower) {
      const key = drift < 0 ? "sup" : "sub";
      target[key] = `${target[key].slice(0, -1)}${piece}}`;
      lastScript.set(target, { ...before, x1: glyph.x1 });
      continue;
    }
    if (tower) {
      const key = drift < 0 ? "sup" : "sub";
      const mark = drift < 0 ? "^" : "_";
      const own = target[key];
      const last = before.piece;
      target[key] = `${own.slice(0, own.length - last.length)}${last}${mark}{${piece}}`;
      lastScript.set(target, { size: glyph.size, drift, sign: before.sign, x1: glyph.x1, piece: `${mark}{${piece}}`, nested: true });
      continue;
    }
    lastScript.set(target, { size: glyph.size, drift, sign: Math.sign(drift), x1: glyph.x1, piece, nested: false });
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

/* ------------------------------------------------------------------------------------------------
 * Prosa pelo vocabulário (livro que escreve a equação e a frase na mesma fonte)
 * ---------------------------------------------------------------------------------------------- */

/** As palavras curtas do português que aparecem entre as contas das resoluções. */
let extraWords: ReadonlySet<string> = new Set();
let extraLinking = "";
let brokenEdges: ReadonlySet<string> = new Set();
const SHORT_WORDS = new Set([
  "de", "da", "do", "das", "dos", "em", "na", "no", "nas", "nos", "um", "uma", "que", "tal", "por", "com", "sem", "ou", "se",
  "ao", "aos", "as", "os", "seu", "sua", "são", "foi", "há", "ser", "tem", "mas", "pois", "logo", "para", "como", "isto", "isso", "é",
  "ele", "ela", "eles", "elas", "tão", "já", "só", "nem", "mais", "cada", "todo", "toda", "todos", "todas", "ter", "pelo", "pela",
  "vem", "via", "ora", "sob", "sobre", "entre", "até", "dado", "dada", "onde", "pode", "dos", "vez", "tem", "seja", "então", "vale",
]);
const OPERATOR_NAMES = new Set([
  "sen", "cos", "tg", "tan", "cotg", "sec", "cossec", "cosec", "log", "ln", "lim", "mdc", "mmc", "max", "min", "sup", "inf",
  "det", "mod", "arcsen", "arccos", "arctg", "exp", "senh", "cosh", "tgh", "mín", "máx",
]);
/** Uma letra sozinha que é a conjunção ou o artigo quando está entre duas palavras. */
const LINKING_LETTERS = /^[aeoàéAO]$/;

const isPlainLetter = (token: Token): token is Extract<Token, { kind: "g" }> =>
  token.kind === "g" && !token.sup && !token.sub && isLetter(token.ch);
const isSpaceToken = (token: Token | undefined): boolean => token?.kind === "g" && token.ch === " ";
const wordOf = (tokens: readonly Token[], from: number, to: number): string =>
  tokens
    .slice(from, to)
    .map((t) => (t.kind === "g" ? normalized(t.ch) : ""))
    .join("");

/** Os nomes de função ("sen", "log"), como comando: o último caractere pode levar índice ou expoente. */
function operatorRuns(tokens: readonly Token[]): ReadonlyMap<number, { end: number; latex: string }> {
  const runs = new Map<number, { end: number; latex: string }>();
  const firstLive = tokens.findIndex((t) => !isSpaceToken(t));
  let lastLive = tokens.length - 1;
  while (lastLive > 0 && isSpaceToken(tokens[lastLive])) lastLive--;
  let i = 0;
  while (i < tokens.length) {
    if (!isPlainLetter(tokens[i]!) && !(tokens[i]!.kind === "g" && isLetter((tokens[i] as { ch: string }).ch))) {
      i++;
      continue;
    }
    let end = i;
    while (end < tokens.length) {
      const t = tokens[end]!;
      if (t.kind !== "g" || !isLetter(t.ch)) break;
      end++;
      // Um expoente ou índice só pode estar no último: "log₃", "sen²".
      if (t.sup || t.sub) break;
    }
    const word = wordOf(tokens, i, end).toLowerCase();
    // A metade de palavra na ponta da faixa ("tan-" / "gente", "cardía-" / "cos"): é texto, e não o nome da função.
    const splitWord = brokenEdges.has(word) && (i === firstLive || end - 1 === lastLive);
    if (OPERATOR_NAMES.has(word) && !splitWord) {
      runs.set(i, { end, latex: `\\operatorname{${word}}` });
    }
    i = Math.max(end, i + 1);
  }
  return runs;
}

/**
 * As palavras de verdade: uma letra ou mais, sem expoente, que o vocabulário ou o tamanho (quatro
 * letras ou mais) dizem ser português. A variável solta ("x", "ab", "mn") continua matemática. Uma
 * palavra de uma letra ("e", "a", "o") é texto só entre duas palavras, ou — o "e" — com um espaço de
 * cada lado entre dois operandos ("A e c"), que um produto nunca escreve.
 */
function lexiconRuns(tokens: readonly Token[]): ReadonlyMap<number, number> {
  interface Word {
    readonly from: number;
    readonly to: number;
    readonly text: boolean;
  }
  const names = new Set<number>();
  for (const [start, run] of operatorRuns(tokens)) for (let k = start; k < run.end; k++) names.add(k);

  const words: Word[] = [];
  let i = 0;
  while (i < tokens.length) {
    const first = tokens[i]!;
    if (!(first.kind === "g" && isLetter(first.ch)) || names.has(i)) {
      i++;
      continue;
    }
    let to = i;
    while (to < tokens.length) {
      const t = tokens[to]!;
      if (!(t.kind === "g" && isLetter(t.ch)) || names.has(to)) break;
      to++;
      if (t.sup || t.sub) break;
    }
    const word = wordOf(tokens, i, to);
    const lower = word.toLowerCase();
    const scripted = tokens.slice(i, to).some((t) => t.sup || t.sub);
    // A letra acentuada do português ("é", "daí") nunca é variável.
    const accented = /[\u00C0-\u00FF]/.test(word) && !/[×÷]/.test(word);
    const text = !scripted && (accented || (word.length >= 4 ? /\p{Ll}/u.test(word) && !/^[A-Z]+$/.test(word) : (SHORT_WORDS.has(lower) || extraWords.has(lower)) && word.length >= 2));
    words.push({ from: i, to, text });
    i = to;
  }

  const runs = new Map<number, number>();
  // Uma palavra de uma letra entre duas de texto: "Como a união", "ou x e y".
  for (let w = 0; w < words.length; w++) {
    const word = words[w]!;
    if (word.text || word.to - word.from !== 1) continue;
    const letter = normalized((tokens[word.from] as { ch: string }).ch);
    if (!LINKING_LETTERS.test(letter) && !(extraLinking !== "" && extraLinking.includes(letter.toLowerCase()))) continue;
    // A linha só com "e": a conjunção entre duas linhas de um sistema.
    if (tokens.filter((t) => !isSpaceToken(t)).length === 1 && letter === "e") {
      words[w] = { ...word, text: true };
      continue;
    }
    // "e b = −1": o "e" que abre a linha, seguido de um espaço e de um operando.
    if (letter.toLowerCase() === "e" && word.from === 0 && isSpaceToken(tokens[word.to]) && tokens[word.to + 1] !== undefined && tokens[word.to + 1]!.kind === "g" && /[\p{L}0-9(]/u.test((tokens[word.to + 1] as { ch: string }).ch)) {
      words[w] = { ...word, text: true };
      continue;
    }
    // O artigo que abre a frase ("O sistema formado por …").
    const opener = word.from > 0 && tokens[word.from - 1]!.kind === "g" && /^[¿¡«]$/.test((tokens[word.from - 1] as { ch: string }).ch);
    if ((word.from === 0 || opener) && words[w + 1]?.text === true && words[w + 1]!.from === word.to + 1 && isSpaceToken(tokens[word.to])) {
      words[w] = { ...word, text: true };
      continue;
    }
    const before = tokens[word.from - 1];
    const after = tokens[word.to];
    // Com vocabulário próprio (o livro em prosa), a palavra no fim ou no começo da linha tem o espaço do outro lado.
    const edge = extraWords.size > 0;
    const openParen = edge && before !== undefined && before.kind === "g" && before.ch === "(" && !before.sup && !before.sub;
    if (!(isSpaceToken(before) || (edge && before === undefined) || openParen) || !(isSpaceToken(after) || (edge && after === undefined))) continue;
    const previous = words[w - 1];
    const next = words[w + 1];
    const textBefore = previous?.text === true && previous.to === word.from - 1;
    const textAfter = next?.text === true && next.from === word.to + 1;
    if ((textBefore || textAfter) && letter === letter.toLowerCase()) {
      words[w] = { ...word, text: true };
      continue;
    }
    if (letter.toLowerCase() !== "e" && !(extraWords.size > 0 && letter === "y")) continue;
    // "A e c": o "e" entre dois operandos, sem operador nem vírgula encostados nele.
    const left = tokens[word.from - 2];
    const right = tokens[word.to + 1];
    const operand = (t: Token | undefined, side: "left" | "right"): boolean => {
      if (t === undefined) return false;
      if (t.kind === "x") return true;
      if (isLetter(t.ch) || /[0-9∅∞∀∃ℝℕℤℚℂ]/.test(t.ch)) return true;
      return side === "left" ? /[)\]}|⟩⟧]/.test(t.ch) : /[(\[{|⟨⟦]/.test(t.ch);
    };
    // O "e" que fecha a linha ("l = 2 cm e" / "P = …"): o operando da direita está na linha de baixo.
    const closesLine = edge && after === undefined && isSpaceToken(before) && left?.kind === "g" && /[\p{L}0-9]/u.test(left.ch) && !left.sup && !left.sub;
    if (operand(left, "left") && (operand(right, "right") || closesLine)) words[w] = { ...word, text: true };
  }

  // As palavras de texto que se tocam por um espaço só formam uma frase; a pontuação colada no fim
  // ("Então:", "Portanto,") é dela.
  let w = 0;
  while (w < words.length) {
    if (!words[w]!.text) {
      w++;
      continue;
    }
    const from = words[w]!.from;
    let to = words[w]!.to;
    let last = w;
    while (last + 1 < words.length && words[last + 1]!.text && words[last + 1]!.from === to + 1 && isSpaceToken(tokens[to])) {
      last++;
      to = words[last]!.to;
    }
    while (to < tokens.length) {
      const t = tokens[to]!;
      const afterLetter = t.kind === "g" && t.ch === "-" && to > from && isLetter((tokens[to - 1] as { ch: string }).ch ?? "");
      if (t.kind === "g" && !t.sup && !t.sub && (/[.,;:!?]/.test(t.ch) || (extraWords.size > 0 && afterLetter)) && (isSpaceToken(tokens[to + 1]) || to + 1 >= tokens.length)) to++;
      else break;
    }
    // A abertura de interrogação e exclamação do espanhol ("¿Cuántos…") é da frase.
    let start = from;
    while (start > 0 && tokens[start - 1]!.kind === "g" && /^[¿¡«]$/.test((tokens[start - 1] as { ch: string }).ch) && !runs.has(start - 1)) start--;
    // O parêntese que só abraça a frase ("(o tienen raíz cuadrada exacta)") é dela.
    if (extraWords.size > 0 && start > 0 && to < tokens.length) {
      const open = tokens[start - 1]!;
      const close = tokens[to]!;
      if (open.kind === "g" && close.kind === "g" && open.ch === "(" && close.ch === ")" && !open.sup && !close.sup && !runs.has(start - 1)) {
        start--;
        to++;
      }
    }
    runs.set(start, to);
    w = last + 1;
  }
  return runs;
}

function latexOfTokens(tokens: readonly Token[], stats?: Stats): { latex: string; plain: string } {
  const pieces = piecesOf(tokens, false, stats?.lexicon ?? false);
  if (pieces === null) {
    if (stats) stats.bad = true;
    return { latex: "?", plain: "?" };
  }
  return {
    latex: pieces.map((p) => (p.kind === "text" ? `\\text{${p.latex}}` : p.latex)).join(""),
    plain: pieces.map((p) => p.plain).join(""),
  };
}

/** `null` quando um símbolo não tem LaTeX. */
function piecesOf(tokens: readonly Token[], proseAllowed: boolean, lexicon = false): Piece[] | null {
  const runs = lexicon ? lexiconRuns(tokens) : textRuns(tokens);
  const operators = lexicon ? operatorRuns(tokens) : new Map<number, { end: number; latex: string }>();
  const pieces: Piece[] = [];
  const push = (kind: Piece["kind"], latex: string, plain: string) => {
    const last = pieces.at(-1);
    if (last && last.kind === kind) pieces[pieces.length - 1] = { kind, latex: last.latex + latex, plain: last.plain + plain };
    else pieces.push({ kind, latex, plain });
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const operator = operators.get(i);
    if (operator !== undefined) {
      // "sen", "log", "mdc": o nome da função em romano, com o índice ou o expoente da última letra.
      const last = tokens[operator.end - 1]!;
      const name = tokens
        .slice(i, operator.end)
        .map((t) => (t.kind === "g" ? normalized(t.ch) : ""))
        .join("");
      push("math", `${operator.latex}${scriptLatex(last)} `, `${name}${scriptPlain(last)}`);
      i = operator.end - 1;
      continue;
    }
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
/** O nome de função dentro do expoente ou do índice ("e^{−2 ln 5}"): em romano, e não o produto de duas letras. */
const SCRIPT_FUNCTION = /(?<![A-Za-z\\])(ln|log|sen|sin|cos|tg|tan|cot|sec|csc|exp|lim|max|min)(?![A-Za-z])/g;
const inScript = (value: string): string => value.replace(SCRIPT_FUNCTION, "\\operatorname{$1}");
function scriptLatex(token: Token): string {
  return `${token.sup ? `^${braced(inScript(token.sup))}` : ""}${token.sub ? `_${braced(inScript(token.sub))}` : ""}`;
}
function scriptPlain(token: Token): string {
  return `${token.sup ? `^${token.sup}` : ""}${token.sub ? `_${token.sub}` : ""}`;
}

/* ------------------------------------------------------------------------------------------------
 * Raiz, círculo, chave e traço de complemento: peças que viram um "glifo" pronto
 * ---------------------------------------------------------------------------------------------- */

const PIECE_GLYPH = "￼";

/** O LaTeX de um grupo de glifos e traços, ou `null` quando algum símbolo não tem LaTeX. */
function latexOfGroup(glyphs: readonly Glyph[], bars: readonly MathBar[], stats: Stats): { latex: string; plain: string } | null {
  const tokens = build(glyphs, bars, stats);
  if (tokens === null || tokens.length === 0) return null;
  const pieces = piecesOf(tokens, false, stats.lexicon);
  if (pieces === null) return null;
  const latex = pieces.map((p) => (p.kind === "text" ? `\\text{${p.latex}}` : p.latex)).join("").trim();
  return { latex, plain: pieces.map((p) => p.plain).join("").trim() };
}

/** Os espaços que estão entre os glifos de um grupo: sem eles "ou x" vira "oux". */
function spacesAmong(pool: readonly Glyph[], group: readonly Glyph[]): Glyph[] {
  const main = group.filter((g) => real(g));
  if (main.length === 0) return [];
  const lo = Math.min(...main.map((g) => g.x0));
  const hi = Math.max(...main.map((g) => g.x1));
  return pool.filter(
    (g) => !real(g) && g.x0 >= lo - 0.2 && g.x1 <= hi + 0.2 && main.some((m) => Math.abs(m.baseline - g.baseline) <= 0.6 * m.size),
  );
}

/** Um glifo pronto no lugar de um grupo: a posição e o corpo vêm do que ele substitui. */
function readyGlyph(group: readonly Glyph[], token: { latex: string; plain: string }, bars: readonly MathBar[] = []): Glyph {
  const main = group.filter((g) => real(g));
  const size = bodySize(main, true);
  const biggest = main.filter((g) => g.size >= 0.8 * size);
  // Com fração por dentro, a linha de base da peça é a da conta: o eixo da barra, 0,31 corpo acima.
  const axis = bars.length > 0 ? bars.reduce((sum, bar) => sum + bar.y, 0) / bars.length + 0.31 * size : null;
  return {
    ch: PIECE_GLYPH,
    x0: Math.min(...main.map((g) => g.x0)),
    x1: Math.max(...main.map((g) => g.x1)),
    baseline: axis ?? median((biggest.length > 0 ? biggest : main).map((g) => g.baseline)),
    size,
    prose: false,
    token,
  };
}

/** As linhas de uma chave de sistema: as linhas de base dos trechos que começam logo à direita dela. */
function braceRows(pool: readonly Glyph[], brace: MathBox, S: number): number[] {
  const starts = pool.filter(
    (g) =>
      real(g) &&
      g.size >= 0.8 * S &&
      g.baseline >= brace.y0 - 2 &&
      g.baseline <= brace.y1 + 2 &&
      g.x0 >= brace.x1 - 1.5 &&
      g.x0 <= brace.x1 + 14,
  );
  const rows: number[] = [];
  for (const base of starts.map((g) => g.baseline).sort((a, b) => a - b)) {
    if (rows.length === 0 || base - rows.at(-1)! > 1.6) rows.push(base);
  }
  return rows;
}

/**
 * A leitura que o *Complemento do Fundamentos* pede: nenhum "√" na camada de texto, a barra de
 * complemento sobre a letra, o círculo do numeral e a chave de sistema são desenhos.
 *
 * Cada peça vira um glifo pronto (`token`) no lugar do que ela cobre, de dentro para fora — a raiz
 * dentro da raiz, o traço dentro da raiz —, e o que sobra é a linha comum, com fração. Devolve
 * `null` quando alguma peça não se explica: o chamador manda a linha para a visão.
 */
function collapse(
  glyphs: readonly Glyph[],
  bars: readonly MathBar[],
  boxes: readonly MathBox[],
  stats: Stats,
): { glyphs: Glyph[]; bars: MathBar[] } | null {
  let pool = [...glyphs];
  const visible = pool.filter(real);
  const S = visible.length > 0 ? bodySize(visible, true) : 0;
  if (S <= 0) return boxes.length === 0 && bars.length === 0 ? { glyphs: pool, bars: [] } : null;

  const reachUp = (g: Glyph): number => (g.size < 0.8 * S ? 1.15 : 0.5) * S;
  const reachDown = (g: Glyph): number => (g.size < 0.8 * S ? 1.9 : 1.5) * S;
  const under = (bar: MathBar): Glyph[] => visible.filter((g) => within(bar, g) && g.baseline > bar.y + (g.size < 0.8 * S ? 0.1 : 0.6) * S && g.baseline < bar.y + reachDown(g));
  const over = (bar: MathBar): Glyph[] => visible.filter((g) => within(bar, g) && g.baseline <= bar.y - 0.12 * S && g.baseline > bar.y - reachUp(g));

  // Fração: numerador e denominador rentes à barra, os dois centrados nela. O que não é, é o traço
  // sobre a letra, e a linha de cima da página não o faz virar fração.
  const fractions: MathBar[] = [];
  const overlines: MathBar[] = [];
  for (const bar of bars) {
    const up = over(bar);
    const down = under(bar);
    const centred = (group: readonly Glyph[]): boolean => {
      if (group.length === 0) return false;
      const lo = Math.min(...group.map((g) => g.x0));
      const hi = Math.max(...group.map((g) => g.x1));
      return Math.abs((lo + hi) / 2 - (bar.x0 + bar.x1) / 2) <= 0.3 * (bar.x1 - bar.x0) + 2;
    };
    if (up.length > 0 && down.length > 0 && centred(up) && centred(down)) fractions.push(bar);
    else overlines.push(bar);
  }

  type Piece =
    | { readonly kind: "radical" | "circle"; readonly box: MathBox; readonly area: number }
    | { readonly kind: "overline"; readonly bar: MathBar; readonly area: number };
  const pieces: Piece[] = [
    ...boxes
      .filter((box) => box.kind !== "brace")
      .map((box): Piece => ({ kind: box.kind as "radical" | "circle", box, area: (box.x1 - box.x0) * (box.y1 - box.y0) })),
    ...overlines.map((bar): Piece => ({ kind: "overline", bar, area: Math.max(1, bar.x1 - bar.x0) * 1.3 * S })),
  ].sort((a, b) => a.area - b.area);

  const consumed = new Set<MathBar>();
  const fractionsIn = (x0: number, x1: number, y0: number, y1: number): MathBar[] =>
    fractions.filter((bar) => !consumed.has(bar) && (bar.x0 + bar.x1) / 2 >= x0 && (bar.x0 + bar.x1) / 2 <= x1 && bar.y >= y0 && bar.y <= y1);

  for (const piece of pieces) {
    const live = pool.filter(real);
    if (piece.kind === "overline") {
      const { bar } = piece;
      const content = live.filter((g) => within(bar, g) && g.baseline - bar.y >= 0.25 * g.size && g.baseline - bar.y <= 1.3 * g.size);
      if (content.length === 0) return fail("collapse#1");
      // O "√" da camada de texto encostado no começo do traço (o *Cálculo* de Stewart): o traço é o teto da raiz, e não uma
      // linha por cima. O índice ("³√") é o glifo pequeno acima do "√".
      const root = live.find((g) => g.ch === "√" && !content.includes(g) && Math.abs(g.x1 - bar.x0) <= 0.45 * S + 1.5 && g.baseline >= bar.y - 0.2 * S);
      if (root) {
        const index = live.filter((g) => !content.includes(g) && g !== root && g.size < 0.8 * S && centerOf(g) >= root.x0 - 3 && centerOf(g) <= root.x1 + 1 && g.baseline < root.baseline - 0.2 * S && g.baseline > root.baseline - 1.2 * S);
        const inner = latexOfGroup([...content, ...spacesAmong(pool, content)], [], stats);
        if (inner === null) return fail("collapse#2");
        let marker = "";
        if (index.length > 0) {
          const idx = latexOfGroup(index, [], stats);
          if (idx === null) return fail("collapse#7");
          marker = idx.latex;
        }
        stats.boxes++;
        const used = new Set<Glyph>([...content, ...spacesAmong(pool, content), root, ...index]);
        const ready = readyGlyph(
          [...content, root, ...index],
          { latex: marker === "" ? `\\sqrt{${inner.latex}}` : `\\sqrt[${marker}]{${inner.latex}}`, plain: `${marker}√(${inner.plain})` },
        );
        pool = [...pool.filter((g) => !used.has(g)), ready];
        continue;
      }
      const body = latexOfGroup([...content, ...spacesAmong(pool, content)], [], stats);
      if (body === null) return fail("collapse#2");
      stats.boxes++;
      const set = new Set<Glyph>([...content, ...spacesAmong(pool, content)]);
      const ready = readyGlyph(content, { latex: `\\overline{${body.latex}}`, plain: body.plain });
      pool = [...pool.filter((g) => !set.has(g)), ready];
      continue;
    }
    const { box } = piece;
    const h = box.y1 - box.y0;
    if (piece.kind === "circle") {
      const content = live.filter((g) => centerOf(g) >= box.x0 && centerOf(g) <= box.x1 && g.baseline - 0.3 * g.size >= box.y0 && g.baseline - 0.3 * g.size <= box.y1);
      if (content.length === 0) return fail("collapse#3");
      const raw = content.sort((a, b) => a.x0 - b.x0).map((g) => normalized(g.ch)).join("");
      if (!/^[A-Za-z0-9]{1,4}$/.test(raw)) return fail("collapse#4");
      stats.boxes++;
      const set = new Set<Glyph>(content);
      const ready = readyGlyph(content, { latex: `\\text{\\textcircled{${raw}}}`, plain: `(${raw})` });
      pool = [...pool.filter((g) => !set.has(g)), ready];
      continue;
    }
    // Raiz: o gancho e o teto são um desenho só; o radicando começa depois do gancho.
    const hook = 0.42 * h;
    const content = live.filter(
      (g) =>
        centerOf(g) >= box.x0 + hook - 0.5 &&
        centerOf(g) <= box.x1 + 0.8 &&
        g.baseline > box.y0 + Math.min(0.35 * h, 0.8 * g.size) &&
        g.baseline <= box.y1 + 0.25 * S,
    );
    if (content.length === 0) return fail("collapse#5");
    const index = live.filter(
      (g) => !content.includes(g) && g.size < 0.8 * S && centerOf(g) >= box.x0 - 3 && centerOf(g) <= box.x0 + hook && g.baseline < box.y0 + 0.65 * h && g.baseline > box.y0 - S,
    );
    const inner = fractionsIn(box.x0 + hook, box.x1 + 1, box.y0, box.y1 + 0.25 * S);
    const body = latexOfGroup([...content, ...spacesAmong(pool, content)], inner, stats);
    if (body === null) return fail("collapse#6");
    inner.forEach((bar) => consumed.add(bar));
    let marker = "";
    if (index.length > 0) {
      const idx = latexOfGroup(index, [], stats);
      if (idx === null) return fail("collapse#7");
      marker = idx.latex;
    }
    stats.boxes++;
    const set = new Set<Glyph>([...content, ...index, ...spacesAmong(pool, content)]);
    const ready = readyGlyph(
      content,
      {
        latex: marker === "" ? `\\sqrt{${body.latex}}` : `\\sqrt[${marker}]{${body.latex}}`,
        plain: `${marker}√(${body.plain})`,
      },
      inner,
    );
    pool = [...pool.filter((g) => !set.has(g)), { ...ready, x0: Math.min(ready.x0, box.x0), x1: Math.max(ready.x1, box.x1) }];
  }

  // A chave de sistema, depois de tudo o que cabe nas linhas dela (raiz, círculo, traço).
  const spent = new Set<MathBox>();
  for (const brace of boxes.filter((box) => box.kind === "brace")) {
    if (spent.has(brace)) continue;
    const live = pool.filter(real);
    const rows = braceRows(live, brace, S);
    // As linhas de um sistema começam alinhadas, uma sob a outra, logo à direita da chave.
    const alignStarts = rows.map((base) =>
      Math.min(...live.filter((g) => g.size >= 0.8 * S && Math.abs(g.baseline - base) <= 1.6 && g.x0 >= brace.x1 - 1.5 && g.x0 <= brace.x1 + 14).map((g) => g.x0)),
    );
    const aligned = rows.length >= 2 && Math.max(...alignStarts) - Math.min(...alignStarts) <= 3;
    const partner = boxes.find(
      (other) =>
        other.kind === "brace" && other !== brace && !spent.has(other) && other.x0 > brace.x1 && Math.abs(other.y0 - brace.y0) <= 3 && Math.abs(other.y1 - brace.y1) <= 3,
    );
    const fractionBetween = partner !== undefined && fractionsIn(brace.x1, partner.x0, brace.y0 - 2, brace.y1 + 2).length > 0;
    if (!aligned || fractionBetween) {
      // O conjunto entre chaves grandes, "S = { x ∈ ℝ | … }", ou o parêntese alto em volta de uma
      // fração: a outra peça tem a mesma altura. A chave é mais larga (4,2 pt) que o parêntese (3,5).
      if (partner === undefined) return fail("collapse#8");
      const content = live.filter(
        (g) => centerOf(g) >= brace.x1 - 0.5 && centerOf(g) <= partner.x0 + 0.5 && g.baseline - 0.3 * g.size >= brace.y0 - 1 && g.baseline - 0.3 * g.size <= brace.y1 + 1,
      );
      if (content.length === 0) return fail("collapse#9");
      const inner = fractionsIn(brace.x1, partner.x0, brace.y0 - 1, brace.y1 + 1);
      const body = latexOfGroup([...content, ...spacesAmong(pool, content)], inner, stats);
      if (body === null) return null;
      inner.forEach((bar) => consumed.add(bar));
      spent.add(brace);
      spent.add(partner);
      stats.boxes += 2;
      const curly = brace.x1 - brace.x0 >= 4;
      const open = curly ? "\\{" : "(";
      const close = curly ? "\\}" : ")";
      const set = new Set<Glyph>([...content, ...spacesAmong(pool, content)]);
      const ready = readyGlyph(content, { latex: `\\left${open} ${body.latex} \\right${close}`, plain: `${curly ? "{" : "("}${body.plain}${curly ? "}" : ")"}` }, inner);
      pool = [...pool.filter((g) => !set.has(g)), { ...ready, x0: brace.x0, x1: partner.x1 }];
      continue;
    }
    spent.add(brace);
    const rowOf = (g: Glyph): number => {
      let best = -1;
      let distance = Infinity;
      rows.forEach((base, index) => {
        const d = Math.abs(g.baseline - base);
        if (d < distance) {
          distance = d;
          best = index;
        }
      });
      return distance <= 1.8 ? best : -1;
    };
    const starts = rows.map(() => Infinity);
    const taken: Glyph[][] = rows.map(() => []);
    for (const g of live.filter((g) => g.size >= 0.8 * S && g.x0 >= brace.x1 - 1.5).sort((a, b) => a.x0 - b.x0)) {
      const row = rowOf(g);
      if (row < 0) continue;
      const last = taken[row]!.at(-1);
      // A linha acaba onde o vão passa de três corpos: o resto é de outra coisa.
      if (last !== undefined && g.x0 - last.x1 > 3 * S) continue;
      if (last === undefined && g.x0 > brace.x1 + 14) continue;
      taken[row]!.push(g);
      starts[row] = Math.min(starts[row]!, g.x0);
    }
    if (taken.some((row) => row.length === 0)) return fail("collapse#11");
    // Fração dentro das linhas da chave: o numerador e o denominador não estão na linha de base delas.
    const rowsEnd = Math.max(...taken.flat().map((g) => g.x1));
    if (fractionsIn(brace.x1 - 1, rowsEnd + 2, brace.y0 - 2, brace.y1 + 2).length > 0) return fail("collapse#12");
    // Expoente e índice das linhas: o corpo menor, entre as linhas de base e dentro da extensão.
    const rest = new Set<Glyph>();
    const rowsOut: string[] = [];
    const rowPlain: string[] = [];
    for (const [row, members] of taken.entries()) {
      const end = Math.max(...members.map((g) => g.x1));
      const base = rows[row]!;
      const small = live.filter((g) => g.size < 0.8 * S && g.x0 >= starts[row]! - 1 && g.x1 <= end + 2 && g.baseline >= base - 6.5 && g.baseline <= base + 4 && !members.includes(g));
      const group = [...members, ...small];
      const spaces = spacesAmong(pool, group);
      const body = latexOfGroup([...group, ...spaces], [], stats);
      if (body === null) return fail("collapse#13");
      rowsOut.push(body.latex);
      rowPlain.push(body.plain);
      [...group, ...spaces].forEach((g) => rest.add(g));
    }
    stats.boxes++;
    const all = [...rest];
    const ready = readyGlyph(all, {
      latex: `\\begin{cases} ${rowsOut.join(" \\\\ ")} \\end{cases}`,
      plain: `{${rowPlain.join("; ")}`,
    });
    pool = [...pool.filter((g) => !rest.has(g)), { ...ready, x0: brace.x0, baseline: rows.reduce((a, b) => a + b, 0) / rows.length }];
  }

  const left = fractions.filter((bar) => !consumed.has(bar));
  return { glyphs: pool, bars: left };
}

/**
 * Um bloco de equação: os trechos dele e os traços desenhados em volta.
 *
 * Devolve `null` quando a geometria não se explica (pilha de linhas, chave, símbolo sem LaTeX, traço
 * solto) — o item vai então para a visão.
 */
export function composeMath(spans: readonly MathSpan[], bars: readonly MathBar[], options: ComposeOptions = {}): MathComposition | null {
  extraWords = new Set(options.words ?? []);
  extraLinking = options.linking ?? "";
  brokenEdges = new Set((options.broken ?? []).map((word) => word.toLowerCase()));
  try {
    return composeMathWith(spans, bars, options);
  } finally {
    extraWords = new Set();
    extraLinking = "";
    brokenEdges = new Set();
  }
}

function composeMathWith(spans: readonly MathSpan[], bars: readonly MathBar[], options: ComposeOptions): MathComposition | null {
  const lexicon = options.lexicon === true;
  // O espaço entre uma palavra de prosa e a conta que vem depois não está em trecho nenhum: está no vão.
  const ordered = [...spans].sort((a, b) => a.x0 - b.x0);
  const glyphs = ordered.flatMap((span, index) => {
    const previous = ordered[index - 1];
    const gap = previous ? span.x0 - previous.x1 : 0;
    // Na leitura por vocabulário a fonte não diz o que é prosa: todo vão na mesma linha é espaço.
    const spaced =
      previous !== undefined &&
      gap > 0.12 * span.size &&
      (lexicon || span.prose || previous.prose) &&
      Math.abs(previous.baseline - span.baseline) < 0.5 * span.size;
    const space: Glyph[] = spaced
      ? [{ ch: " ", x0: previous!.x1, x1: span.x0, baseline: span.baseline, size: span.size, prose: !lexicon }]
      : [];
    return [...space, ...glyphsOf(span)];
  });
  if (glyphs.some((g) => g.ch === "" || (g.ch.charCodeAt(0) >= 0xe000 && g.ch.charCodeAt(0) <= 0xf8ff))) return fail("collapse#14");
  const stats: Stats = { boxes: 0, lexicon, bad: false };
  const boxes = options.boxes ?? [];
  let level: { glyphs: Glyph[]; bars: readonly MathBar[] } = { glyphs, bars };
  if (lexicon) {
    const prepared = collapse(glyphs, bars, boxes, stats);
    if (prepared === null) return null;
    level = prepared;
  } else if (boxes.length > 0) {
    return fail("collapse#16");
  }
  const tokens = build(level.glyphs, level.bars, stats);
  if (tokens === null) return null;
  if (stats.bad && lexicon) return fail("bad-pieces");
  // Todo traço tem de ter virado fração, raiz ou traço de complemento: sobrou um, a geometria tem
  // algo que não entendi.
  if (stats.boxes !== bars.length + boxes.length) return fail("collapse#18");
  const raw = piecesOf(tokens, true, stats.lexicon);
  if (raw === null) return fail("pieces-null");
  // Um número solto ("69 456", "3,5") não precisa de modo matemático: é texto, e o espaço do milhar
  // fica como espaço.
  const pieces: Piece[] = [];
  for (const piece of raw) {
    const isNumber = !lexicon && piece.kind === "math" && /^\s*[0-9][0-9 .,]*\s*$/.test(piece.plain) && /^[0-9 .,\\]*$/.test(piece.latex);
    const tidy: Piece = piece.kind === "math" ? { ...piece, latex: piece.latex.replace(/ {2,}/g, " ") } : piece;
    const next: Piece = isNumber ? { kind: "text", latex: piece.plain, plain: piece.plain } : tidy;
    const last = pieces.at(-1);
    if (last && last.kind === next.kind && next.kind === "text") pieces[pieces.length - 1] = { kind: "text", latex: last.latex + next.latex, plain: last.plain + next.plain };
    else pieces.push(next);
  }
  if (lexicon) {
    // O vão entre a palavra e a conta que o PDF não traz como espaço: a frase não cola na fórmula.
    for (let i = 0; i + 1 < pieces.length; i++) {
      const a = pieces[i]!;
      const b = pieces[i + 1]!;
      if (a.kind === "text" && b.kind === "math" && /[\p{L}0-9.,;:]$/u.test(a.latex) && !/^\s/.test(b.latex)) pieces[i] = { ...a, latex: `${a.latex} `, plain: `${a.plain} ` };
      else if (a.kind === "math" && b.kind === "text" && /^\p{L}/u.test(b.latex) && !/\s$/.test(a.latex)) pieces[i + 1] = { ...b, latex: ` ${b.latex}`, plain: ` ${b.plain}` };
    }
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
