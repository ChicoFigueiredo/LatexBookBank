import type { Graphic, TextSpan } from "../page";
import { UNREADABLE_SYMBOL } from "../symbol-fonts";
import { escapeTex, plainOf, type Band, type Rendered } from "./algebra-layout";

/**
 * A linha de uma obra de física composta em Times (as *Lições* e as *Dicas de Física* de Feynman), refeita dos trechos de texto.
 *
 * Aqui a conta do texto corrido é simples e regular: variável é um trecho de itálico curto, índice e expoente são trechos
 * miúdos acima ou abaixo da linha de base, a letra grega vem da fonte `Symbol` e o resto é prosa em romano. Isto separa a prosa
 * da conta pelo tipo do trecho (e não por vocabulário, como `renderBand`), e só entrega à visão o que a geometria não explica:
 * fração armada (uma barra desenhada entre numerais), raiz, símbolo sem tradução, imagem no meio da frase.
 */

const GREEK: Readonly<Record<string, string>> = {
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ε: "\\epsilon", ζ: "\\zeta", η: "\\eta", θ: "\\theta", ι: "\\iota", κ: "\\kappa", λ: "\\lambda", μ: "\\mu",
  ν: "\\nu", ξ: "\\xi", π: "\\pi", ρ: "\\rho", σ: "\\sigma", τ: "\\tau", υ: "\\upsilon", φ: "\\phi", ϕ: "\\varphi", χ: "\\chi", ψ: "\\psi", ω: "\\omega", ϑ: "\\vartheta", ϖ: "\\varpi",
  Γ: "\\Gamma", Δ: "\\Delta", Θ: "\\Theta", Λ: "\\Lambda", Ξ: "\\Xi", Π: "\\Pi", Σ: "\\Sigma", Φ: "\\Phi", Ψ: "\\Psi", Ω: "\\Omega",
  "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∂": "\\partial", "∇": "\\nabla", "∞": "\\infty", "±": "\\pm", "∓": "\\mp", "×": "\\times", "·": "\\cdot", "•": "\\cdot", "⋅": "\\cdot",
  "≈": "\\approx", "⬇": "\\approx", "≠": "\\neq", "≤": "\\leq", "≥": "\\geq", "→": "\\to", "←": "\\leftarrow", "↔": "\\leftrightarrow", "∝": "\\propto", "⊥": "\\perp", "∥": "\\parallel",
  "∈": "\\in", "∼": "\\sim", "≡": "\\equiv", "ℏ": "\\hbar", "°": "^{\\circ}", "′": "'", "″": "''", "⟨": "\\langle ", "⟩": "\\rangle ", "〈": "\\langle ", "〉": "\\rangle ", "∙": "\\cdot", "⏐": "|", "⎜": "|", "⎟": "|", "⎢": "|", "⎥": "|", "⎯": "\\text{---}",
  "½": "\\frac{1}{2}", "¼": "\\frac{1}{4}", "¾": "\\frac{3}{4}", "⫻": "\\times", "⫹": "+", "⬀": "\\propto",
};

/** O vocabulário curto que o itálico pode trazer como ênfase ("não", "que"), e não como variável. */
const EMPHASIS_SHORT = new Set(["não", "que", "uma", "mas", "com", "por", "sem", "são", "foi", "era", "ser", "tem", "isso", "eis", "ele", "ela", "nós", "mais", "só", "já", "há", "lei", "ver", "um", "em", "ou", "se", "ao", "as", "os", "no", "na", "do", "da", "de", "é"]);

const isSymbolFont = (s: TextSpan): boolean => /Symbol|MathematicalPi|Mathematica|Math/i.test(s.fontName);
const isItalic = (s: TextSpan): boolean => s.italic || /Italic|Oblique/i.test(s.fontName);

type Kind = "text" | "emph" | "math" | "sub" | "sup" | "space";
interface Token {
  readonly kind: Kind;
  readonly text: string;
  readonly span: TextSpan;
  /** O LaTeX já pronto (a letra em negrito: `\mathbf{F}`), no lugar do mapa de símbolos. */
  readonly tex?: string;
}

const mathy = (text: string): boolean => /^[\s0-9+\-−–=()[\]/,.×·*<>:;%|]+$/.test(text);

function mapSymbols(text: string): { tex: string; bad: boolean } {
  let bad = false;
  let tex = "";
  for (const ch of text) {
    const mapped = GREEK[ch];
    if (mapped !== undefined) tex += mapped.startsWith("\\") && !/[}]$/.test(mapped) ? `${mapped} ` : mapped;
    else if (ch === UNREADABLE_SYMBOL || /[\u0000-\u001f\u00ad\ufffd\p{Co}]/u.test(ch)) bad = true;
    else if (ch === "–" || ch === "−") tex += "-";
    else if (ch === "^" || ch === "~") bad = true;
    else if (/[#$%&_{}~^\\]/.test(ch)) tex += `\\${ch}`;
    else tex += ch;
  }
  return { tex, bad };
}

/**
 * Renderiza a faixa: prosa em romano, ênfase em itálico longo, e cada trecho de conta (itálico curto, `Symbol`, índices e
 * expoentes, mais o romano de numerais e sinais colado a eles) vira um `$…$`.
 */
export function renderFeynmanBand(band: Band, column: { readonly left: number; readonly right: number }, pieces: readonly Graphic[]): Rendered {
  const spans = band.spans.filter((s) => s.text !== "" && !(s.text.trim() === "" && s.text.length === 0));
  const plain = plainOf(band.spans);
  const fail = (reason: string): Rendered => ({ plain, latex: null, onlyMath: false, failed: true, reason, result: false });
  if (band.spans.some((s) => s.text.includes(UNREADABLE_SYMBOL))) return fail("símbolo-imagem no meio da linha");
  // A barra de fração, o teto da raiz e o traço de matriz que o PDF desenhou ao lado da linha: a geometria dos glifos não os lê.
  const rect = { x0: band.x0 - 2, x1: band.x1 + 2, y0: band.y0 - 3, y1: band.y1 + 3 };
  const bars = pieces.filter((g) => g.kind === "drawing" && g.x0 >= rect.x0 && g.x1 <= rect.x1 && g.y0 >= rect.y0 && g.y1 <= rect.y1 && g.x1 - g.x0 >= 3 && g.y1 - g.y0 <= 2.5);
  if (bars.length > 0) return fail("fração ou raiz desenhada");
  if (spans.length === 0) return { plain: "", latex: "", onlyMath: false, failed: false, result: false };
  // Duas linhas de corpo na mesma faixa (a fração armada, a matriz, o sistema): a geometria não as lê com segurança.
  const bases = [...new Set(spans.filter((x) => x.size >= band.size * 0.85 && x.text.trim() !== "").map((x) => Math.round(x.baseline / 4)))];
  if (bases.length > 1 && Math.max(...spans.map((x) => x.baseline)) - Math.min(...spans.filter((x) => x.size >= band.size * 0.85).map((x) => x.baseline)) > 5) return fail("várias linhas na mesma faixa");

  const main = band.size;
  const ordered = [...spans].sort((a, b) => a.x0 - b.x0 || a.baseline - b.baseline);
  const mainSpans = ordered.filter((s) => s.size >= main * 0.85 && s.text.trim() !== "");
  const refBaseline = mainSpans.length === 0 ? band.baseline : mainSpans.map((s) => s.baseline).sort((a, b) => a - b)[Math.floor(mainSpans.length / 2)]!;

  const tokens: Token[] = [];
  for (const span of ordered) {
    const text = span.text.replace(/\s+/g, " ");
    if (text.trim() === "") {
      tokens.push({ kind: "space", text: " ", span });
      continue;
    }
    if (span.size < main * 0.85) {
      const kind: Kind = span.baseline >= refBaseline + 1 ? "sub" : span.baseline <= refBaseline - 1 ? "sup" : "math";
      tokens.push({ kind, text: text.trim(), span });
      if (/\s$/.test(text)) tokens.push({ kind: "space", text: " ", span });
      continue;
    }
    if (isSymbolFont(span)) {
      tokens.push({ kind: "math", text, span });
      continue;
    }
    // O vetor do texto: a letra em negrito (F, v), sozinha.
    if (/Times-Bold/.test(span.fontName) && /^[A-Za-z]{1,2}$/.test(text.trim())) {
      tokens.push({ kind: "math", text, span, tex: `\\mathbf{${text.trim()}}${/\s$/.test(text) ? " " : ""}` });
      continue;
    }
    if (isItalic(span)) {
      const trimmed = text.trim();
      const letters = trimmed.replace(/[^\p{L}]/gu, "");
      const word = /\p{L}{4,}/u.test(trimmed) || (letters.length === 3 && (/[^\x00-\x7f]/.test(letters) || EMPHASIS_SHORT.has(letters.toLowerCase())) && !/[0-9=+()]/.test(trimmed)) || (letters.length === 2 && EMPHASIS_SHORT.has(letters.toLowerCase()) && trimmed.length === 2);
      tokens.push({ kind: word ? "emph" : "math", text, span });
      continue;
    }
    // O sinal solto no romano ("½", "°", "×"): é conta.
    const parts = text.split(/([½¼¾±×≈≠≤≥→∞∝·])/u);
    if (parts.length === 1) tokens.push({ kind: "text", text, span });
    else {
      let at = span.x0;
      const width = (span.x1 - span.x0) / Math.max(1, text.length);
      for (const part of parts) {
        if (part === "") continue;
        const piece = { ...span, text: part, x0: at, x1: at + width * part.length };
        tokens.push({ kind: /^[½¼¾±×≈≠≤≥→∞∝·]$/u.test(part) ? "math" : "text", text: part, span: piece });
        at += width * part.length;
      }
    }
  }

  // O sublinhado e o sobrescrito na mesma coluna ("r_1^2") se juntam; a fração miúda (dois numerais empilhados sem base) vai à visão.
  const out: { kind: "text" | "emph" | "math"; tex: string; gapBefore: number }[] = [];
  let bad = false;
  let last: Token | null = null;
  const gapOf = (t: Token): number => (last === null ? 0 : t.span.x0 - last.span.x1);
  const pushText = (kind: "text" | "emph" | "math", tex: string, gap: number) => out.push({ kind, tex, gapBefore: gap });
  const tail = () => out.at(-1);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "space") {
      if (out.length > 0) pushText("text", " ", 0);
      continue;
    }
    const gap = gapOf(t);
    last = t;
    // O espaço que a camada não traz como trecho: o vão entre duas palavras.
    const before = tail();
    if (before !== undefined && t.kind !== "sub" && t.kind !== "sup" && gap > 0.15 * main && !/\s$/.test(before.tex) && !/^\s/.test(t.text)) pushText("text", " ", 0);
    if (t.kind === "text") {
      pushText("text", t.text, gap);
      continue;
    }
    if (t.kind === "emph") {
      pushText("emph", t.text, gap);
      continue;
    }
    if (t.kind === "math") {
      const mapped = t.tex !== undefined ? { tex: t.tex, bad: false } : mapSymbols(t.text);
      bad ||= mapped.bad;
      pushText("math", mapped.tex, gap);
      continue;
    }
    // sub ou sup
    const mapped = mapSymbols(t.text);
    bad ||= mapped.bad;
    const script = t.kind === "sub" ? "_" : "^";
    const previous = tail();
    // Dois miúdos empilhados na mesma coluna (sub e sup do mesmo lugar): "r_1^2".
    const neighbour = tokens[i + 1];
    if (neighbour && neighbour.kind !== "space" && (neighbour.kind === "sub" || neighbour.kind === "sup") && neighbour.kind !== t.kind && Math.abs(neighbour.span.x0 - t.span.x0) < 2.5) {
      const other = mapSymbols(neighbour.text);
      bad ||= other.bad;
      const sub = t.kind === "sub" ? mapped.tex : other.tex;
      const sup = t.kind === "sup" ? mapped.tex : other.tex;
      pushText("math", `_{${sub}}^{${sup}}`, gap);
      last = neighbour;
      i++;
      continue;
    }
    // Sem base à esquerda (nada, ou espaço): numeral miúdo solto, ou fração miúda empilhada — a visão lê.
    if (previous === undefined || (previous.kind === "text" && /\s$/.test(previous.tex))) {
      bad = true;
      continue;
    }
    // A chamada de nota de rodapé ("Newton1"): numeral miúdo colado a uma palavra de romano comprida, fora de conta.
    if (previous.kind === "text" && t.kind === "sup" && /^\d{1,2}$/.test(t.text) && /\p{L}{5,}[.,;:)]?$/u.test(previous.tex)) continue;
    // A base é o último pedaço de letras e numerais do romano ("cm" em "cm²", "10" em "10⁵").
    if (previous.kind === "text") {
      const m = /([A-Za-z0-9.]{1,6})$/.exec(previous.tex);
      if (m && !/^[.]+$/.test(m[1]!)) {
        previous.tex = previous.tex.slice(0, previous.tex.length - m[1]!.length);
        pushText("math", `${m[1]!}${script}{${mapped.tex}}`, 0);
        continue;
      }
      bad = true;
      continue;
    }
    pushText("math", `${script}{${mapped.tex}}`, 0);
  }
  if (bad) return fail("índice ou símbolo que a geometria não traduz");
  // O operador grande com limites (integral, soma, limite): os limites ficam soltos na linha, e a geometria não os prende ao símbolo.
  if (out.some((piece) => piece.kind === "math" && /\\(?:int|oint|sum|prod|lim)(?![A-Za-z])/.test(piece.tex))) return fail("operador com limites");

  // Junta o romano de numerais e sinais que está colado a trechos de conta e fecha cada trecho em `$ $`.
  const runs: { kind: "text" | "emph" | "math"; tex: string }[] = [];
  // O numeral e o sinal colados à conta, no fim ou no começo de um trecho de romano ("é 2" + "πx", "3" depois de "H/"), são dela.
  const edges = out.map((p) => ({ ...p }));
  for (let i = 0; i < edges.length; i++) {
    const piece = edges[i]!;
    if (piece.kind !== "text" || piece.tex.trim() === "") continue;
    const next = edges[i + 1];
    const previous = edges[i - 1];
    const nextIsMath = next !== undefined && next.kind === "math";
    const prevIsMath = previous !== undefined && previous.kind === "math";
    if (nextIsMath) {
      const m = /(?:[(\[]?[0-9]+(?:[.,][0-9]+)?|[(\[+\-−–=×·/*<>])$/.exec(piece.tex);
      if (m && piece.tex.length > m[0].length) {
        edges.splice(i, 1, { ...piece, tex: piece.tex.slice(0, piece.tex.length - m[0].length) }, { kind: "math", tex: m[0], gapBefore: 0 });
        i++;
        continue;
      }
    }
    if (prevIsMath) {
      const m = /^(?:[)\]]|[0-9]+(?:[.,][0-9]+)?|[+\-−–=×·/*<>])+/.exec(piece.tex);
      if (m && piece.tex.length > m[0].length) {
        edges.splice(i, 1, { kind: "math", tex: m[0], gapBefore: 0 }, { ...piece, tex: piece.tex.slice(m[0].length) });
        i++;
        continue;
      }
    }
  }
  out.length = 0;
  out.push(...edges);
  for (let i = 0; i < out.length; i++) {
    const piece = out[i]!;
    if (piece.kind === "text" && mathy(piece.tex) && piece.tex.trim() !== "" && !/^[\s.,;:]+$/.test(piece.tex)) {
      const before = out[i - 1] ?? null;
      const after = out[i + 1] ?? null;
      const joinsBefore = before !== null && (before.kind === "math" || (before.kind === "text" && before.tex === " " && out[i - 2]?.kind === "math"));
      const joinsAfter = after !== null && (after.kind === "math" || (after.kind === "text" && after.tex === " " && out[i + 2]?.kind === "math"));
      if (joinsBefore || joinsAfter) {
        runs.push({ kind: "math", tex: piece.tex });
        continue;
      }
    }
    runs.push({ kind: piece.kind, tex: piece.tex });
  }
  // Um espaço entre dois trechos de conta pertence à conta (a vírgula ou o ponto depois dela, não).
  for (let i = 1; i < runs.length - 1; i++) {
    if (runs[i]!.kind === "text" && runs[i]!.tex === " " && runs[i - 1]!.kind === "math" && runs[i + 1]!.kind === "math") runs[i] = { kind: "math", tex: " " };
  }
  // Dois expoentes (ou dois índices) seguidos na mesma base ("10^{-}^{12}") são um só.
  const mergeScripts = (text: string): string => {
    let current = text;
    for (let guard = 0; guard < 6; guard++) {
      const next = current.replace(/\^\{([^{}]*)\}\^\{([^{}]*)\}/g, "^{$1$2}").replace(/_\{([^{}]*)\}_\{([^{}]*)\}/g, "_{$1$2}");
      if (next === current) break;
      current = next;
    }
    return current;
  };
  for (const r of runs) if (r.kind === "math") r.tex = mergeScripts(r.tex);
  let latex = "";
  let run = "";
  const flush = () => {
    if (run === "") return;
    // O parêntese que abre sem fechar na conta (ou fecha sem abrir) volta para a prosa.
    const edge = /^(\s*)([\s\S]*?)(\s*)$/.exec(mergeScripts(run))!;
    const wsBefore = edge[1]!;
    const wsAfter = edge[3]!;
    let core = edge[2]!;
    let lead = "";
    let trail = "";
    const opens = (core.match(/\(/g) ?? []).length;
    const closes = (core.match(/\)/g) ?? []).length;
    if (opens > closes) {
      const at = core.indexOf("(");
      if (at === 0) {
        lead = "(";
        core = core.slice(1).trim();
      } else if (core.endsWith("(")) {
        trail = "(";
        core = core.slice(0, -1).trim();
      }
    } else if (closes > opens) {
      if (core.endsWith(")")) {
        trail = ")";
        core = core.slice(0, -1).trim();
      } else if (core.startsWith(")")) {
        lead = ")";
        core = core.slice(1).trim();
      }
    }
    const punct = /^(.*?)([.,;:]+)$/s.exec(core);
    let after = "";
    if (punct && punct[1] !== "") {
      core = punct[1]!.trim();
      after = punct[2]!;
    }
    latex += `${wsBefore === "" ? "" : " "}${core === "" ? `${lead}${trail}${after}` : `${lead}$${core.replace(/\s+/g, " ")}$${trail}${after}`}${wsAfter === "" ? "" : " "}`;
    run = "";
  };
  let proseChars = 0;
  for (const r of runs) {
    if (r.kind === "math") run += r.tex;
    else {
      if (r.kind === "text" && r.tex.trim() === "" && run !== "") {
        // espaço depois da conta: fecha o trecho
        flush();
        latex += r.tex;
        continue;
      }
      flush();
      if (r.kind === "emph") {
        latex += `\\emph{${escapeTex(r.tex.trim())}}${/\s$/.test(r.tex) ? " " : ""}`;
        proseChars += r.tex.length;
      } else {
        latex += escapeTex(r.tex);
        proseChars += r.tex.replace(/\s/g, "").length;
      }
    }
  }
  flush();
  // A ligadura "fi"/"fl" que a camada parte em duas palavras ("defi nições"): o espaço sobra.
  latex = latex.replace(/(?<=\p{L}f[il])[ \u00a0](?=\p{Ll})/gu, "").replace(/\s+/g, " ").trim();
  // Só conta, centrada na coluna: é uma equação em destaque.
  const mathOnly = proseChars <= 2 && runs.some((r) => r.kind === "math") && band.x0 >= column.left + 28 && band.x1 <= column.right - 30;
  if (mathOnly) {
    const bare = mergeScripts(runs.map((r) => r.tex).join("")).replace(/\s+/g, " ").trim().replace(/[.,;:]+$/, (m) => m);
    return { plain, latex: `$${bare}$`, bare, onlyMath: true, failed: false, result: false };
  }
  return { plain, latex, onlyMath: false, failed: false, result: false };
}
