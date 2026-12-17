import { escapeLatexText, hasUnreadableSymbol, UNICODE_MATH } from "@modules/latex/domain/latex-escape";

import { isEstatMathFont } from "./estat-symbols";
import type { Graphic, TextLine, TextSpan } from "./page";

/**
 * O texto de um item dos livros de Estatística, lido da camada do PDF digital.
 *
 * A camada traz os glifos certos (a prosa, os números, as letras de variável em itálico) e erra três coisas:
 * a conta empilhada (fração, somatório, raiz), o expoente e o índice miúdos, e o acento sobre a letra (x̄, p̂ — a
 * barra é um traço desenhado, o chapéu é um glifo solto). Este arquivo refaz o que dá para refazer **com
 * certeza** — a letra de variável vira `$x$`, o índice e o expoente que a linha de base explica viram `x_{1}` e
 * `s^{2}`, a barra desenhada sobre uma letra vira `\bar{x}`, o "n = 4" vira uma fórmula só — e **declara o que
 * não dá**: o `needsMath` com o motivo. Critério de visão (medido em `scripts/zz-ensaio-estat.ts`):
 *
 * 1. símbolo que a fonte de matemática não decodifica (U+F8FF): letra grega sem tabela, chapéu, raiz, delimitador alto;
 * 2. trecho miúdo que não é expoente nem índice pela linha de base, ou que não tem a que se colar;
 * 3. traço desenhado que é fração (texto acima e abaixo dele) ou barra que não está sobre uma letra só;
 * 4. letra de fonte de matemática onde a prosa não a explica (a conta em destaque, o somatório, o parêntese alto).
 *
 * Fora disso o item sai sem visão, e a trava da aprovação (`guardDigital`) confere o que a visão escrever contra a
 * camada.
 */

export interface EstatRendered {
  readonly plain: string;
  readonly latex: string;
  readonly needsMath: boolean;
  readonly reasons: readonly string[];
}

/** Junta os pedaços de uma fórmula: um comando ("\\sigma") seguido de letra ganha o espaço que o separa dela. */
export function joinMath(parts: readonly string[]): string {
  return parts.reduce((acc, part) => (/\\[A-Za-z]+$/.test(acc) && /^[A-Za-z]/.test(part) ? `${acc} ${part}` : acc + part), "");
}

/**
 * Dois índices (ou expoentes) seguidos que o PDF separa em trechos — "n^{-}^{x}" para n^{-x} — viram um só: o LaTeX recusa o duplo.
 */
export function mergeScripts(math: string): string {
  let out = math;
  for (let guard = 0; guard < 8; guard += 1) {
    const next = out.replace(/([\^_])\{((?:[^{}]|\{[^{}]*\})*)\}\1\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_m, mark: string, a: string, b: string) => `${mark}{${a}${b}}`);
    if (next === out) break;
    out = next;
  }
  return out;
}

type Kind = "text" | "var" | "weak" | "script";

interface Piece {
  readonly kind: Kind;
  /** O texto como a camada o deu (para o `plain`). */
  readonly plain: string;
  /** Em modo texto: já escapado. Em modo matemática: o que vai entre `$`. */
  readonly math: string;
  readonly text: string;
  /** Espaço antes do pedaço. */
  readonly gap: boolean;
}

const GREEK: Readonly<Record<string, string>> = {
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ε: "\\varepsilon", θ: "\\theta", λ: "\\lambda", μ: "\\mu", π: "\\pi",
  ρ: "\\rho", σ: "\\sigma", τ: "\\tau", φ: "\\varphi", χ: "\\chi", ω: "\\omega", Δ: "\\Delta", Σ: "\\sum", Π: "\\prod", Ω: "\\Omega", ν: "\\nu", η: "\\eta",
  "∑": "\\sum", "∞": "\\infty", "·": "\\cdot", "×": "\\times", "÷": "\\div", "≈": "\\approx",
};

const mathChar = (char: string): string => GREEK[char] ?? UNICODE_MATH[char] ?? char;

/** O texto de uma peça de matemática (número, operador, letra) já em LaTeX de fórmula. */
function toMath(text: string): string {
  return [...text]
    .map((char) => {
      if (char === "%") return "\\%";
      if (char === "&") return "\\&";
      if (char === "#") return "\\#";
      if (char === "_" || char === "{" || char === "}" || char === "$" || char === "^" || char === "~" || char === "\\") return "";
      if (char === ",") return "{,}";
      if (char === "–" || char === "—" || char === "−") return "-";
      const out = mathChar(char);
      return /^\\[A-Za-z]+$/.test(out) ? `${out} ` : out;
    })
    .join("")
    .trim();
}

const ITALIC_VAR = /^[A-Za-z]{1,2}$|^[α-ωΑ-Ω]$/u;
/** Itálico com pontuação colada: o miolo é a variável. */
const ITALIC_EDGED = /^([\s,.;:…([]*)([A-Za-z]{1,2})([\s,.;:…)\]]*)$/;
const PUNCT_EDGE = /^[,.;:!?]+$/;

interface Context {
  readonly graphics?: readonly Graphic[];
}

/** As palavras do livro: as do miolo das linhas (a primeira e a última de cada linha podem ser pedaço de palavra partida). */
export function vocabularyOf(lines: readonly { readonly text: string }[]): Set<string> {
  const words = new Set<string>();
  for (const line of lines) {
    const tokens = line.text.trim().split(/\s+/);
    for (const token of tokens.slice(1, -1)) {
      const word = token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "").toLowerCase();
      if (/^\p{L}{2,}$/u.test(word)) words.add(word);
    }
  }
  return words;
}

/** A linha anterior termina num pedaço de palavra e a seguinte começa com o resto: a junção é palavra do livro e o resto, sozinho, não é. */
function brokenWord(before: string, after: string, vocabulary: ReadonlySet<string>): boolean {
  const a = /(\p{L}{1,})$/u.exec(before)?.[1]?.toLowerCase();
  const b = /^(\p{Ll}{2,})/u.exec(after)?.[1]?.toLowerCase();
  if (!a || !b) return false;
  return vocabulary.has(a + b) && !vocabulary.has(b);
}

function plainOf(span: TextSpan): string {
  return span.text.replace(/\s+/g, " ");
}

/** A linha de base do corpo da linha: o corpo mais comum, ponderado pelo número de caracteres. */
function bodyOf(line: TextLine): number {
  const sizes = new Map<number, number>();
  for (const span of line.spans) {
    const key = Math.round(span.size * 2) / 2;
    sizes.set(key, (sizes.get(key) ?? 0) + span.text.trim().length);
  }
  let best = line.size;
  let weight = -1;
  for (const [size, count] of sizes) if (count > weight || (count === weight && size > best)) [best, weight] = [size, count];
  return best;
}

/** A barra desenhada logo acima de uma letra só (x̄): devolve a barra se há. */
function overbar(span: TextSpan, pageNumber: number, graphics: readonly Graphic[] | undefined): boolean {
  if (!graphics) return false;
  return graphics.some(
    (bar) =>
      bar.kind === "drawing" &&
      bar.y1 - bar.y0 <= 1.4 &&
      bar.x1 - bar.x0 >= 2 &&
      bar.x1 - bar.x0 <= span.size * 1.4 &&
      Math.min(bar.x1, span.x1) - Math.max(bar.x0, span.x0) >= 0.6 * Math.min(span.x1 - span.x0, bar.x1 - bar.x0) &&
      span.y0 - bar.y1 >= -span.size * 0.35 &&
      span.y0 - bar.y1 <= span.size * 0.45,
  );
}

/**
 * Lê as linhas de um item em texto e LaTeX.
 *
 * `graphicsOf` devolve os traços desenhados da página de uma linha (para a barra do x̄); sem ele, a barra não é vista.
 */
export function renderEstat(
  lines: readonly TextLine[],
  graphicsOf?: (pageNumber: number) => readonly Graphic[],
  vocabulary?: ReadonlySet<string>,
): EstatRendered {
  const reasons: string[] = [];
  const flag = (reason: string) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  const out: { plain: string; latex: string; lineStart: boolean }[] = [];
  const lineTexts: { plain: string; latex: string }[] = [];

  lines.forEach((line, lineIndex) => {
    const spans = [...line.spans].filter((s) => s.text.trim() !== "" || s.text.length > 0).sort((a, b) => a.x0 - b.x0);
    const body = bodyOf(line);
    const pieces: Piece[] = [];
    let prev: TextSpan | null = null;
    let prevMain: TextSpan | null = null;
    let pendingBar = false;

    for (const span of spans) {
      const raw = plainOf(span);
      const text = raw.trim();
      if (text === "") {
        prev = span;
        continue;
      }
      // O chapéu (β̂, Ŷ) e o til (μ̃) que a fonte de matemática põe depois da letra (U+0302, U+0303): o Stock e Watson os entrega como
      // códigos soltos, decodificados em `estat-symbols-stock-watson.ts`.
      if (text === "\u0302" || text === "\u0303") {
        const before = pieces.at(-1);
        const accent = text === "\u0302" ? "hat" : "tilde";
        if (before && before.kind === "var" && !/^\\(?:hat|tilde|bar)/.test(before.math)) {
          pieces[pieces.length - 1] = { ...before, plain: before.plain + text, math: `\\${accent}{${before.math}}` };
        } else flag(`${accent === "hat" ? "chapéu" : "til"} sem a letra a que se cola`);
        prev = span;
        continue;
      }
      // A barra da média (x̄) que a fonte de matemática põe depois da letra (U+0304) ou antes dela (U+0305, a fonte em negrito).
      if (text === "\u0304" || text === "\u0305") {
        const before = pieces.at(-1);
        if (text === "\u0305") pendingBar = true;
        else if (before && before.kind === "var" && !before.math.startsWith("\\bar")) {
          pieces[pieces.length - 1] = { ...before, plain: before.plain + "\u0304", math: `\\bar{${before.math}}` };
        } else flag("barra sem a letra a que se cola");
        prev = span;
        continue;
      }
      const gap = prev !== null && span.x0 - prev.x1 > span.size * 0.12;
      const small = span.size < body * 0.82 && prevMain !== null;
      const mathFont = isEstatMathFont(span.fontName);
      const unreadable = hasUnreadableSymbol(text);
      if (unreadable) flag("símbolo que a fonte não decodifica");

      if (small && prevMain !== null) {
        const dy = span.baseline - prevMain.baseline;
        const sup = dy < -body * 0.18;
        const sub = dy > body * 0.1;
        if (!unreadable && (sup || sub) && /^[A-Za-z0-9+\-−,.()]{1,6}$/.test(text)) {
          pieces.push({ kind: "script", plain: raw, text: sup ? `^${text}` : `_${text}`, math: `${sup ? "^" : "_"}{${toMath(text)}}`, gap: false });
        } else {
          flag("expoente ou índice que a linha de base não explica");
          pieces.push({ kind: "text", plain: raw, text: escapeLatexText(text), math: "", gap });
        }
        prev = span;
        continue;
      }

      let piece: Piece;
      if (pieces.length === 0 && lineIndex === 0 && span.bold && /^\d{1,3}\.$/.test(text)) {
        // O número do exercício ("25.") é rótulo, e não número de conta.
        piece = { kind: "text", plain: raw, text: escapeLatexText(text), math: "", gap };
      } else if (span.bold && /^[a-h]\.$/.test(text)) {
        // A letra da parte ("a.") vira "(a)": o separador de subquestão que o acervo reconhece (ADR 0012).
        piece = { kind: "text", plain: `(${text[0]})`, text: `(${text[0]})`, math: "", gap };
      } else if (unreadable) {
        piece = { kind: "text", plain: raw, text: escapeLatexText(text), math: "", gap };
      } else if (mathFont) {
        // Letra, número ou operador de fonte de matemática: peça de fórmula.
        const strongLetter = /[\p{L}]/u.test(text) && !/^\d+$/.test(text);
        piece = { kind: strongLetter ? "var" : "weak", plain: raw, text: escapeLatexText(text), math: toMath(text), gap };
        if (/[∑Σ√∫∏]/u.test(text)) flag("somatório, produto, raiz ou integral");
      } else if (span.italic && !ITALIC_VAR.test(text) && ITALIC_EDGED.test(text)) {
        // O itálico que traz a pontuação junto da letra (", x", "(E", "x,"): a letra é variável, o resto é texto.
        const [, before, core, after] = ITALIC_EDGED.exec(text)!;
        if (before) pieces.push({ kind: "text", plain: before, text: escapeLatexText(before), math: "", gap });
        pieces.push({ kind: "var", plain: core!, text: escapeLatexText(core!), math: toMath(core!), gap: before ? false : gap });
        if (after) pieces.push({ kind: "text", plain: after, text: escapeLatexText(after), math: "", gap: false });
        prev = span;
        prevMain = span;
        continue;
      } else if (span.italic && ITALIC_VAR.test(text)) {
        piece = { kind: "var", plain: raw, text: escapeLatexText(text), math: toMath(text), gap };
        if (span.text.length === 1 && overbar(span, line.pageNumber, graphicsOf?.(line.pageNumber))) {
          piece = { ...piece, math: `\\bar{${piece.math}}` };
        }
      } else if (/^[=<>≤≥≠≈±+−×÷]$/u.test(text)) {
        piece = { kind: "weak", plain: raw, text: escapeLatexText(text), math: toMath(text), gap };
      } else if (/^[\d.,]+%?$/.test(text) || /^[()\[\]]$/.test(text)) {
        piece = { kind: "weak", plain: raw, text: escapeLatexText(text), math: toMath(text), gap };
      } else {
        piece = { kind: "text", plain: raw, text: escapeLatexText(text), math: "", gap };
      }
      if (pendingBar) {
        pendingBar = false;
        if (piece.kind === "var") piece = { ...piece, plain: piece.plain + "\u0304", math: `\\bar{${piece.math}}` };
        else flag("barra sem a letra a que se cola");
      }
      pieces.push(piece);
      prev = span;
      prevMain = span;
    }

    // Junta o que é matemática numa fórmula só: variável e script, com os operadores e números vizinhos.
    let latex = "";
    let plain = "";
    const emit = (text: string, gap: boolean) => {
      latex += (latex !== "" && gap ? " " : "") + text;
    };
    let i = 0;
    while (i < pieces.length) {
      const p = pieces[i]!;
      plain += (plain !== "" && p.gap ? " " : "") + p.plain;
      if (p.kind === "text") {
        emit(p.text, p.gap);
        i++;
        continue;
      }
      // Um trecho de matemática: do primeiro "var"/"weak" ao último consecutivo.
      let j = i;
      while (j < pieces.length && pieces[j]!.kind !== "text") j++;
      const run = pieces.slice(i, j);
      for (const q of run.slice(1)) plain += (q.gap ? " " : "") + q.plain;
      const hasVar = run.some((q) => q.kind === "var");
      const hasScript = run.some((q) => q.kind === "script");
      if (!hasVar && !hasScript) {
        // Só números e operadores: texto comum.
        run.forEach((q, k) => emit(q.text, k === 0 ? p.gap : q.gap));
      } else {
        let lead = 0;
        let tail = run.length;
        // Pontuação de fim fica fora da fórmula.
        while (tail > 0 && PUNCT_EDGE.test(run[tail - 1]!.text)) tail--;
        // Parêntese solto nas pontas fica fora.
        const body2 = run.slice(lead, tail);
        const opens = body2.filter((q) => q.text === "(").length;
        const closes = body2.filter((q) => q.text === ")").length;
        let from = lead;
        let to = tail;
        if (closes > opens && body2[body2.length - 1]?.text === ")") to--;
        if (opens > closes && body2[0]?.text === "(") from++;
        let inner = run.slice(from, to);
        let trailing = "";
        const lastPiece = inner.at(-1);
        if (lastPiece && lastPiece.kind === "weak" && /[,.;:]$/.test(lastPiece.text) && lastPiece.text.length > 1) {
          trailing = lastPiece.text.slice(-1);
          inner = [...inner.slice(0, -1), { ...lastPiece, text: lastPiece.text.slice(0, -1), math: toMath(lastPiece.text.slice(0, -1)) }];
        }
        const host = from === 0 && i > 0 ? pieces[i - 1] : undefined;
        const hosted = host !== undefined && host.kind === "text" && /[A-Za-z0-9)]$/.test(host.plain.trim());
        if (inner.some((q) => q.kind === "script") && inner[0]?.kind === "script" && !hosted) flag("expoente ou índice sem a letra a que se cola");
        const formula = mergeScripts(joinMath(inner.map((q, k) => (k > 0 && q.kind !== "script" && q.gap ? " " : "") + q.math)));
        run.slice(0, from).forEach((q, k) => emit(q.text, k === 0 ? p.gap : q.gap));
        if (inner.length > 0) emit(`$${formula}$`, from === 0 ? p.gap : run[from]!.gap);
        if (trailing !== "") latex += trailing;
        run.slice(to).forEach((q) => emit(q.text, q.gap));
      }
      i = j;
    }
    lineTexts.push({ plain, latex });
    void lineIndex;
  });

  // Une as linhas: a palavra partida no fim da linha volta inteira; o "(a)" abre linha nova.
  let plainAll = "";
  let latexAll = "";
  lineTexts.forEach((line, index) => {
    if (index === 0) {
      plainAll = line.plain;
      latexAll = line.latex;
      return;
    }
    const startsItem = /^\(?[a-h][.)]\s/.test(line.plain);
    if (startsItem) {
      plainAll += `\n${line.plain}`;
      latexAll += `\n${line.latex}`;
    } else if (vocabulary && brokenWord(plainAll, line.plain, vocabulary)) {
      // A palavra partida no fim da linha: o pdf.js perde o hífen macio, e quem diz que a junção é palavra é o vocabulário do livro.
      plainAll += line.plain;
      latexAll += line.latex;
    } else if (/[\p{L}]\s?[-\u00AD\u2010]$/u.test(plainAll) && /^\p{Ll}/u.test(line.plain)) {
      // A palavra partida pelo hífen de fim de linha (o hífen é um trecho solto, com espaço antes dele).
      plainAll = plainAll.replace(/\s?[-\u00AD\u2010]$/u, "") + line.plain;
      latexAll = latexAll.replace(/\s?[-\u00AD\u2010]$/u, "") + line.latex;
    } else {
      plainAll += ` ${line.plain}`;
      latexAll += ` ${line.latex}`;
    }
  });
  plainAll = plainAll.replace(/\u00AD/g, "");
  void out;

  // A fração desenhada: texto acima e abaixo de um traço fino.
  if (graphicsOf) {
    for (const page of new Set(lines.map((l) => l.pageNumber))) {
      const mine = lines.filter((l) => l.pageNumber === page).flatMap((l) => l.spans.filter((s) => s.text.trim() !== ""));
      const bars = graphicsOf(page).filter((g) => g.kind === "drawing" && g.y1 - g.y0 <= 1.2 && g.x1 - g.x0 >= 4);
      for (const bar of bars) {
        const width = bar.x1 - bar.x0;
        const over = (s: TextSpan) => Math.min(s.x1, bar.x1) - Math.max(s.x0, bar.x0) >= 0.5 * Math.min(s.x1 - s.x0, width);
        const above = mine.some((s) => over(s) && s.size * 15 >= width && bar.y0 - s.baseline >= s.size * 0.1 && bar.y0 - s.baseline <= s.size * 0.9);
        const below = mine.some((s) => over(s) && s.size * 15 >= width && s.baseline - bar.y1 >= s.size * 0.5 && s.baseline - bar.y1 <= s.size * 1.5);
        if (above && below) flag("fração desenhada");
      }
    }
  }

  return { plain: plainAll.trim(), latex: latexAll.replace(/[ \t]+\n/g, "\n").trim(), needsMath: reasons.length > 0, reasons };
}
