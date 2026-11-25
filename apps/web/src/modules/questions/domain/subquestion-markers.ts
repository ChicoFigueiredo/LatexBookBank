/**
 * Os marcadores de subquestão num texto em LaTeX: `a)`, `(a)`, `I.`, `1)`, `(01)`.
 *
 * É a parte do divisor (`subquestion-split.ts`) que **lê** o texto; quem decide o que fazer com o
 * que foi lido é o divisor. O texto é LaTeX de livro, e o livro engana de quatro jeitos que este
 * arquivo trata, e que são a razão de ele existir separado:
 *
 * - **a matemática tem letras e parênteses**: `$n(A \cap B)$` tem um `B)`, e `$(a, b)$` tem um `b)`.
 *   Os marcadores só se procuram no texto com a matemática (e os ambientes, e os comentários)
 *   **apagada** — cada caractere vira espaço, e o tamanho não muda, então o índice achado vale no
 *   texto original;
 * - **o `enumerate` com `\item[a)]` é uma lista de marcadores** que o scan escreveu. Ele é
 *   desembrulhado antes de tudo — o `\item[a)]` do primeiro nível vira uma linha que começa em
 *   `a)` — e o que está dentro dele, uma lista interna, fica como está;
 * - **o livro põe vários marcadores na mesma linha** (`a) 6 b) 9 c) 4`) e em colunas, e a ordem de
 *   leitura sai a, e, b, f. Este arquivo devolve os marcadores **na ordem em que aparecem**; a
 *   ordem que vale, a da letra, é do divisor;
 * - **o texto corrido tem falsos marcadores**: "30 m.", "arc sen x) é igual a:", "(a, b)", "(d)" no
 *   meio da frase, "f(x) = …" no começo de linha. O marcador na linha tem de vir depois de espaço
 *   (ou do começo), de fora de qualquer parêntese aberto, e a forma com parêntese `(a)` só vale no
 *   começo da linha.
 */

export type MarkerKind = "letter" | "roman" | "number";

export interface Marker {
  readonly kind: MarkerKind;
  /** `a` = 1, `II` = 2, `3.` = 3, `(08)` = 8. */
  readonly rank: number;
  /** Como o livro imprimiu, sem espaço: `a)`, `(a)`, `II.`, `1)`, `(01)`. */
  readonly label: string;
  /** O índice do primeiro caractere do marcador, e o do que vem logo depois dele. */
  readonly start: number;
  readonly end: number;
  /** Só espaço antes dele na linha. */
  readonly lineStart: boolean;
}

export interface PreparedText {
  /** O texto com o `enumerate` desembrulhado. É deste que se recortam os pedaços. */
  readonly text: string;
  /** O mesmo texto, do mesmo tamanho, com a matemática, os ambientes e os comentários apagados. */
  readonly mask: string;
}

const ROMAN: Readonly<Record<string, number>> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
};

/** O que um `\item[…]` pode trazer para valer como marcador de subquestão. */
const ITEM_LABEL =
  /^(?:\([a-z]\)|[a-z]\)|\((?:IX|IV|VIII|VII|VI|V|III|II|I|X)\)|(?:IX|IV|VIII|VII|VI|V|III|II|I|X)[.)]|\(\d{1,2}\)|\d{1,2}[.)])$/;

const LIST_TOKEN = /\\begin\{(enumerate|itemize)\}(?:\[[^\]]*\])?|\\end\{(enumerate|itemize)\}|\\item(?![A-Za-z])(?:\s*\[([^\]]*)\])?/g;

/** Troca cada caractere de `[from, to)` por espaço, menos as quebras de linha. */
function blank(text: string, from: number, to: number): string {
  return text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, " ") + text.slice(to);
}

/**
 * O `enumerate` de primeiro nível com todo `\item` rotulado vira linhas que começam no rótulo.
 *
 * Só o primeiro nível: o `enumerate` de dentro de um item, e o `itemize` de dados (sem rótulo), ficam
 * onde estão — e, adiante, apagados da busca por `maskOf`. Um `enumerate` com algum `\item` sem
 * rótulo não é lista de subquestões, e fica inteiro.
 */
function unwrapEnumerates(latex: string): string {
  interface Level {
    readonly name: string;
    readonly begin: { readonly at: number; readonly end: number };
    readonly items: { readonly at: number; readonly end: number; readonly label: string | null }[];
  }
  const stack: Level[] = [];
  const edits: { at: number; end: number; with: string }[] = [];

  for (const token of latex.matchAll(LIST_TOKEN)) {
    const at = token.index ?? 0;
    const end = at + token[0].length;
    if (token[0].startsWith("\\begin")) {
      stack.push({ name: token[1] ?? "", begin: { at, end }, items: [] });
    } else if (token[0].startsWith("\\end")) {
      const closed = stack.pop();
      if (!closed || closed.name !== token[2]) return latex;
      const top = stack.length === 0;
      const labelled =
        closed.name === "enumerate" &&
        closed.items.length > 0 &&
        closed.items.every((item) => item.label !== null && ITEM_LABEL.test(item.label));
      if (top && labelled) {
        edits.push({ at: closed.begin.at, end: closed.begin.end, with: "\n" });
        for (const item of closed.items) {
          edits.push({ at: item.at, end: item.end, with: `\n${item.label} ` });
        }
        edits.push({ at, end, with: "\n" });
      }
    } else {
      // `\item` solto, fora de lista, é de uma lista que este texto não abre: não é nosso.
      const level = stack[stack.length - 1];
      if (level && stack.length === 1) {
        const label = token[3] === undefined ? null : token[3].replace(/[{}\s]/g, "");
        level.items.push({ at, end, label });
      }
    }
  }
  if (stack.length > 0 || edits.length === 0) return latex;

  let out = "";
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.at - b.at)) {
    out += latex.slice(cursor, edit.at) + edit.with;
    cursor = edit.end;
  }
  return out + latex.slice(cursor);
}

/** Os ambientes (`tabular`, `figure`, `cases`, `enumerate` interno…), do `\begin` ao `\end` de fora. */
function maskEnvironments(text: string): string {
  let out = text;
  let depth = 0;
  let from = -1;
  for (const token of text.matchAll(/\\(begin|end)\{[^}]*\}/g)) {
    const at = token.index ?? 0;
    if (token[1] === "begin") {
      if (depth === 0) from = at;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) out = blank(out, from, at + token[0].length);
    }
  }
  return out;
}

/** Os trechos de matemática: `$$…$$`, `$…$`, `\[…\]` e `\(…\)`. */
const MATH = /\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g;

/** O texto com tudo o que não é prosa apagado; o tamanho não muda. */
export function maskOf(text: string): string {
  // Os especiais escapados (`\$`, `\%`, `\&`…) primeiro: um `\$` solto abriria matemática onde há só
  // "R\$ 700" — e o `%` que sobra depois disto é comentário de verdade.
  let mask = text.replace(/\\[$%&#_{}]/g, "  ");
  mask = mask.replace(/%[^\n]*/g, (found) => " ".repeat(found.length));
  mask = maskEnvironments(mask);
  return mask.replace(MATH, (found) => found.replace(/[^\n]/g, " "));
}

/** Desembrulha o `enumerate` e apaga o que não é prosa. */
export function prepare(latex: string): PreparedText {
  const text = unwrapEnumerates(latex);
  return { text, mask: maskOf(text) };
}

const LETTER = /(?<![^\s])(\()?([a-z])\)(?=\s|$)/g;
const ROMAN_MARK =
  /(?<![^\s])(?:\((IX|IV|VIII|VII|VI|V|III|II|I|X)\)|(IX|IV|VIII|VII|VI|V|III|II|I|X)[.)])(?=\s|$)/g;
const NUMBER_MARK = /(?<![^\s])(?:\((\d{1,2})\)|(\d{1,2})[.)])(?=\s|$)/g;

/** Quantos parênteses (e colchetes) ficaram abertos entre o começo da linha e `index`. */
function openBefore(mask: string, lineBegin: number, index: number): boolean {
  let round = 0;
  let square = 0;
  for (const char of mask.slice(lineBegin, index)) {
    if (char === "(") round++;
    else if (char === ")") round--;
    else if (char === "[") square++;
    else if (char === "]") square--;
  }
  // `]a, b)` sobra um fechamento sem abertura: também não é lista.
  return round > 0 || square !== 0;
}

/**
 * Todos os marcadores candidatos do texto, na ordem em que aparecem.
 *
 * "Candidato" porque nada aqui sabe se `d)` faz parte de uma lista: o divisor olha a série.
 */
export function findMarkers(prepared: PreparedText): readonly Marker[] {
  const { mask } = prepared;
  const found: Marker[] = [];

  const place = (index: number): { lineBegin: number; lineStart: boolean } => {
    const lineBegin = mask.lastIndexOf("\n", index - 1) + 1;
    return { lineBegin, lineStart: mask.slice(lineBegin, index).trim() === "" };
  };

  for (const match of mask.matchAll(LETTER)) {
    const start = match.index ?? 0;
    const { lineBegin, lineStart } = place(start);
    // `(a)` só abre linha; `a)` aceita estar no meio dela, fora de qualquer parêntese aberto.
    if (match[1] !== undefined ? !lineStart : !lineStart && openBefore(mask, lineBegin, start)) continue;
    found.push({
      kind: "letter",
      rank: (match[2] ?? "a").charCodeAt(0) - 96,
      label: match[0],
      start,
      end: start + match[0].length,
      lineStart,
    });
  }

  for (const match of mask.matchAll(ROMAN_MARK)) {
    const start = match.index ?? 0;
    const { lineBegin, lineStart } = place(start);
    const paren = match[1] !== undefined;
    if (paren ? !lineStart : !lineStart && openBefore(mask, lineBegin, start)) continue;
    found.push({
      kind: "roman",
      rank: ROMAN[match[1] ?? match[2] ?? ""] ?? 0,
      label: match[0],
      start,
      end: start + match[0].length,
      lineStart,
    });
  }

  // Número: só no começo da linha. "2.5" e "30 m." não abrem nada, e o meio da frase tem número demais.
  for (const match of mask.matchAll(NUMBER_MARK)) {
    const start = match.index ?? 0;
    const { lineStart } = place(start);
    if (!lineStart) continue;
    found.push({
      kind: "number",
      rank: Number(match[1] ?? match[2]),
      label: match[0],
      start,
      end: start + match[0].length,
      lineStart,
    });
  }

  return found.sort((a, b) => a.start - b.start);
}

/**
 * A série consecutiva a partir de 1 — I, II, III… ou 1, 2, 3…, na ordem em que aparecem.
 *
 * Pega o primeiro de cada número depois do anterior, e exige **dois ou mais**: um "I." sozinho é
 * começo de frase, e "Capítulo III" não tem o II antes. Vazia quando não há série.
 */
export function consecutiveRun(markers: readonly Marker[]): readonly Marker[] {
  const run: Marker[] = [];
  for (const marker of markers) {
    if (marker.rank === run.length + 1) run.push(marker);
  }
  return run.length >= 2 ? run : [];
}

/** O somatório do vestibular: `(01)`, `(02)`, `(04)`… — a série das potências de dois. */
export function powerOfTwoRun(markers: readonly Marker[]): readonly Marker[] {
  const run: Marker[] = [];
  for (const marker of markers) {
    if (marker.kind === "number" && /^\(\d{2}\)$/.test(marker.label) && marker.rank === 2 ** run.length) {
      run.push(marker);
    }
  }
  return run.length >= 3 ? run : [];
}

export type LetterRun =
  | { readonly status: "none"; readonly stray: readonly Marker[] }
  | {
      readonly status: "clean" | "gap" | "duplicate";
      /** Os marcadores da lista, na ordem em que aparecem; os de longe (ruído) ficam de fora. */
      readonly markers: readonly Marker[];
      readonly letters: readonly string[];
    };

/** A letra de um marcador: `a`, `b`… */
export const letterOf = (marker: Marker): string => String.fromCharCode(96 + marker.rank);

/** Até quantas letras a mais, depois do primeiro buraco, ainda são "lista com letra faltando". */
const GAP_REACH = 3;

/**
 * A lista de letras do texto.
 *
 * **Sem ordem**: as colunas do livro produzem a, e, b, f. O que define a lista é o **conjunto**: tem
 * de ter o `a`, e as letras seguidas dele (a, b, c…) formam o corpo. Letra que vem depois de um buraco
 * grande (um "x)" solto) é ruído e sai; a que vem logo depois de um buraco pequeno (a, b, d) é lista
 * com letra faltando, e quem chama decide o que fazer.
 */
export function letterRun(markers: readonly Marker[]): LetterRun {
  const candidates = markers.filter((marker) => marker.kind === "letter");
  const ranks = new Set(candidates.map((marker) => marker.rank));
  if (!ranks.has(1)) return { status: "none", stray: candidates };

  let contiguous = 1;
  while (ranks.has(contiguous + 1)) contiguous++;
  const kept = candidates.filter((marker) => marker.rank <= contiguous + 1 + GAP_REACH);
  if (kept.length < 2) return { status: "none", stray: candidates };

  const seen = new Set<number>();
  const duplicated = kept.some((marker) => {
    const again = seen.has(marker.rank);
    seen.add(marker.rank);
    return again;
  });
  const gap = kept.some((marker) => marker.rank > contiguous);
  return {
    status: duplicated ? "duplicate" : gap ? "gap" : "clean",
    markers: kept,
    letters: [...seen].sort((a, b) => a - b).map((rank) => String.fromCharCode(96 + rank)),
  };
}

export interface Segment {
  readonly marker: Marker;
  /** O que vem depois do marcador e antes do seguinte (de qualquer lista), sem aparar. */
  readonly raw: string;
}

/**
 * O texto em pedaços: o que vem antes do primeiro marcador (`intro`) e o corpo de cada um, até o
 * marcador seguinte **na posição**. Uma linha que continua depois do marcador é do marcador.
 */
export function segmentsOf(
  text: string,
  markers: readonly Marker[],
): { readonly intro: string; readonly segments: readonly Segment[] } {
  const sorted = [...markers].sort((a, b) => a.start - b.start);
  const first = sorted[0];
  if (first === undefined) return { intro: text, segments: [] };
  return {
    intro: text.slice(0, first.start),
    segments: sorted.map((marker, index) => ({
      marker,
      raw: text.slice(marker.end, sorted[index + 1]?.start ?? text.length),
    })),
  };
}

const TRAILING_FIGURE = /\\begin\{figure\*?\}(?:(?!\\begin\{figure)[\s\S])*?\\end\{figure\*?\}\s*$/;

/** As figuras soltas no fim do texto, na ordem, e o texto sem elas. */
export function withoutTrailingFigures(raw: string): { readonly rest: string; readonly figures: readonly string[] } {
  const figures: string[] = [];
  let rest = raw.trimEnd();
  for (;;) {
    const found = TRAILING_FIGURE.exec(rest);
    if (found === null) break;
    figures.unshift(found[0].trim());
    rest = rest.slice(0, found.index).trimEnd();
  }
  return { rest, figures };
}

/** O que vem depois da primeira linha em branco: o parágrafo que já não é do item. */
export function splitAtParagraph(raw: string): { readonly head: string; readonly orphans: string } {
  const at = raw.trimEnd().search(/\n[ \t]*\n/);
  // O corte é pela posição na linha em branco: o que vier antes é o item.
  if (at < 0) return { head: raw.trim(), orphans: "" };
  return { head: raw.slice(0, at).trim(), orphans: raw.slice(at).trim() };
}

/**
 * A linha que abre uma frase de **fechamento**: a pergunta ou a instrução que o livro põe depois da
 * lista de afirmações ("É (são) verdadeira(s):", "Destas, é (são) falsa(s)", "Assinale…"). Testada
 * na linha com a matemática apagada, e sem o espaço da frente.
 */
const CLOSING_LINE = new RegExp(
  "^\\s*(?:" +
    [
      "É\\s*\\(\\s*s[ãa]o\\s*\\)",
      "São\\s+(?:verdadeir|corret|fals|incorret|errad)",
      "Est[áa]\\s*\\(\\s*[ãa]o\\s*\\)",
      "Est[ãa]o\\s+(?:corret|incorret|errad|fals|verdadeir)",
      "Est[áa]\\s+(?:corret|incorret|errad|fals|verdadeir)",
      "Destas?\\b",
      "Dessas?\\b",
      "Das\\s+(?:afirma|proposi|assertiv|senten[çc]|alternativ)",
      "Dentre\\s+(?:as|essas|estas)\\b",
      "Ent[ãa]o\\b",
      "Pode-se\\s+afirmar",
      "Podemos\\s+afirmar",
      "Assinale\\b",
      "Conclui-se",
      "Com\\s+rela[çc][ãa]o",
      "Logo\\b",
      "Portanto\\b",
      "Quais\\b",
      "Qual\\b",
    ].join("|") +
    ")",
  "u",
);

/** Uma linha de pergunta ou de instrução: termina em ":" (o texto fora da matemática). */
const ENDS_WITH_COLON = /\S\s*:\s*$/;

/**
 * O fim do último item de uma lista de afirmações **presas**: o item acaba na primeira linha em
 * branco (`splitAtParagraph`) **ou** na primeira linha que abre uma frase de fechamento — o livro
 * nem sempre deixa a linha em branco entre a afirmação IV e o "É (são) verdadeira(s)…". A linha de
 * fechamento é a que começa com uma das frases de `CLOSING_LINE`, ou a que termina em ":" (uma
 * pergunta de enunciado). A primeira linha do item é a do marcador e nunca é fechamento.
 *
 * `mask` é o mesmo texto de `raw`, com a matemática e os ambientes apagados: é nele que se lê a
 * linha, para que um `$…$` ou um `\begin{…}` no começo dela não passe por frase.
 *
 * Só para afirmações presas: o item da lista livre (discursiva) tem várias linhas com frequência, e
 * cortar nelas partiria o item.
 */
export function splitAtClosing(
  raw: string,
  mask: string,
): { readonly head: string; readonly orphans: string } {
  const paragraph = raw.trimEnd().search(/\n[ \t]*\n/);
  let at = paragraph < 0 ? raw.length : paragraph;

  let lineStart = raw.indexOf("\n");
  while (lineStart >= 0 && lineStart < at) {
    const next = raw.indexOf("\n", lineStart + 1);
    const line = mask.slice(lineStart + 1, next < 0 ? mask.length : next);
    if (CLOSING_LINE.test(line) || ENDS_WITH_COLON.test(line)) {
      at = lineStart;
      break;
    }
    lineStart = next;
  }

  if (at >= raw.length) return { head: raw.trim(), orphans: "" };
  return { head: raw.slice(0, at).trim(), orphans: raw.slice(at).trim() };
}

/** O texto sem marcação: matemática e ambientes apagados, espaços juntos. */
export function plainOf(latex: string): string {
  return maskOf(latex)
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, " ")
    .replace(/[{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
