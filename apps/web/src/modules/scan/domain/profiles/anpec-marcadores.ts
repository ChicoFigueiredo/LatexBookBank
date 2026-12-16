const LETTERS_OF_MARKS = ["a", "b", "c", "d", "e"] as const;
const CIRCLED_MARKS = "⓪①②③④";

/**
 * O marcador do item (⓪ a ④) como a visão o escreve: o ⓪ ("Ⓞ" no PDF) vem `$\circ$` (135 vezes na 5ª ed.), `$\odot$`,
 * `\bigcirc`, `○`; o ① a ④ vêm como o glifo ou `\textcircled{n}` (com ou sem `\scriptsize`). Os grupos: a quebra de linha antes,
 * o círculo "de zero" em LaTeX, o dígito do `\textcircled`, o glifo, e a letra que já está no texto ("b) ").
 */
const VISION_ITEM_MARK =
  /(^|\n)?[ \t]*(?:(\$?\\(?:odot|bigcirc|circledcirc|circ|ominus|oplus|otimes|Circle)\$?)|\$?\\(?:textcircled|mathcircled)\{(?:\\scriptsize\s*)?([0-4])\}\$?|([◎⊙○◯Ⓞ⓪①②③④])|([a-e])\)(?=\s))[ \t]*/gu;
/** `\begin{itemize}` com 2 a 5 `\item`: os itens (0) a (4) que a visão escreveu como lista. */
const ITEM_LIST = /\\begin\{(?:itemize|enumerate)\}([\s\S]*?)\\end\{(?:itemize|enumerate)\}/g;
/** Os `\item` soltos, sem o `\begin`, que fecham a leitura. */
const LOOSE_ITEMS = /(^|\n)(\\item\b[\s\S]*)$/;
/** A conta em display com a letra do item dentro: `\[ a) \ E[Y] = 4. \]`, ou várias linhas `a) …\\ b) …` no mesmo display. */
const LETTERED_DISPLAY = /\\\[\s*([a-e]\)[\s\S]*?)\s*\\\]/g;

/**
 * A letra do item que ficou dentro do `$…$` (a visão e o `relatex` do perfil põem a linha de conta toda em matemática): `$a) E(X)$`
 * vira `a) $E(X)$`, `$a) O$ processo…` vira `a) $O$ processo…` e `$b)$ Se…` vira `b) Se…`, que é a forma que o divisor de
 * subquestões reconhece.
 */
export function lettersOutOfMath(latex: string): string {
  return latex.replace(
    /(^|\n)[ \t]*\$\s*\(?([a-e])\)\s*([^$\n]*?)\s*\$/gu,
    (_all, before: string, letter: string, content: string) => content === "" ? `${before}${letter})` : `${before}${letter}) $${content}$`,
  );
}

/** Os itens de uma lista `\item`, cada um com o dígito do marcador do rótulo (`\item[①]`), ou `null` quando não há marcador. */
function entriesOf(block: string): { body: string; digit: number | null }[] {
  return block
    .split(/\\item\b\s*/)
    .slice(1)
    .map((raw) => {
      const label = /^\[([^\]]*)\]\s*/.exec(raw);
      const body = (label === null ? raw : raw.slice(label[0].length)).trim();
      const digits = label === null ? "" : label[1]!.replace(/[⓪①②③④]/gu, (c) => String(CIRCLED_MARKS.indexOf(c))).replace(/[^0-4]/g, "");
      return { body, digit: digits === "" ? null : Number(digits[0]) };
    });
}

/** A lista de 2 a 5 `\item` em parágrafos "a) …", ou `null` quando não é a lista dos itens (0) a (4). */
function lettered(block: string): string | null {
  const entries = entriesOf(block);
  if (entries.length < 2 || entries.length > 5) return null;
  return `\n\n${entries.map((entry, index) => `${LETTERS_OF_MARKS[entry.digit ?? index]!}) ${entry.body}`).join("\n\n")}\n\n`;
}

/** O display `\[ a) … \\ b) … \]` em um parágrafo por item, cada conta em seu `$…$`. */
function itemsOfDisplay(body: string): string {
  return body
    .split(/\s*\\\\\s*|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const m = /^([a-e])\)\s*(?:\\\s+)?(.*)$/.exec(line);
      if (m === null) return line;
      const math = m[2]!.replace(/\\,?$/, "").trim();
      return `${m[1]!}) ${math === "" ? "" : `$${math}$`}`.trimEnd();
    })
    .join("\n\n");
}

/**
 * O enunciado da visão com os itens abrindo pela letra ("a)" a "e)"), que é a marca que o divisor de subquestões reconhece.
 *
 * A visão escreve o ⓪ ("Ⓞ" no PDF) como `$\circ$`, `○` ou `Ⓞ`, e muitas vezes repete o mesmo círculo nos cinco itens: a marca "de
 * zero" vale a letra seguinte à última (a primeira é o "a"), e o ① a ④ (glifo ou `\textcircled{n}`) vale a letra do dígito. O
 * marcador abre parágrafo, esteja no começo da linha ou no meio dela. Sobra tratar a letra que a visão pôs entre `$` ("$b)$"), a que
 * veio com o círculo entre colchetes ("a) [○]"), o display `\[ a) … \]` e a lista `\item` (com ou sem `\begin{itemize}`).
 *
 * `positional: false` é a passada por pedaço (o recorte da questão sai em pedaços, e cada um é lido sozinho): só o marcador que diz
 * o próprio dígito vira letra. O círculo repetido e a lista sem rótulo dependem de saber quantos itens vieram antes, e ficam para a
 * passada sobre a leitura inteira (`positional: true`, no aprovar).
 */
export function lettersOfMarks(latex: string, positional = true): string {
  const cleaned = lettersOutOfMath(
    latex.replace(/\b([a-e])\)\s*\[\s*(?:[◎⊙○◯Ⓞ⓪①②③④]|\$?\\(?:circ|odot|bigcirc)\$?)\s*\]\s*/gu, "$1) "),
  );
  const displayed = cleaned.replace(LETTERED_DISPLAY, (_all, body: string) => `\n\n${itemsOfDisplay(body)}\n\n`);
  const head = positional
    ? displayed
        .replace(ITEM_LIST, (all, block: string) => lettered(block) ?? all)
        .replace(LOOSE_ITEMS, (all, before: string, block: string) => {
          const list = lettered(block);
          return list === null ? all : `${before}${list}`;
        })
    : displayed;
  let last = -1;
  const marked = head.replace(
    VISION_ITEM_MARK,
    (all: string, before: string | undefined, zero: string | undefined, digit: string | undefined, glyph: string | undefined, letter: string | undefined, offset: number) => {
      // A letra que já está no texto só diz onde a contagem está.
      if (letter !== undefined) {
        if (before !== undefined || offset === 0) last = LETTERS_OF_MARKS.indexOf(letter as (typeof LETTERS_OF_MARKS)[number]);
        return all;
      }
      const explicit = digit !== undefined ? Number(digit) : glyph !== undefined && CIRCLED_MARKS.includes(glyph) && glyph !== "⓪" ? CIRCLED_MARKS.indexOf(glyph) : null;
      if (explicit === null && !positional) return all;
      // No meio da linha só vale o círculo "solto" entre espaços (`$\circ$`), que não é o grau de `20^\circ`.
      if (zero !== undefined && before === undefined && offset > 0 && !(/^\s/.test(all) && zero.startsWith("$"))) return all;
      const index = Math.min(4, explicit ?? last + 1);
      last = index;
      return `${before ?? "\n\n"}${LETTERS_OF_MARKS[index]!}) `;
    },
  );
  return marked.replace(/^\n+|\n+$/g, "").replace(/\n{3,}/g, "\n\n");
}

const plainWords = (text: string): string[] =>
  text
    .replace(/\\(?:text|mathrm|mathbf)\{([^}]*)\}/g, " $1 ")
    .replace(/\\[A-Za-z]+/g, " ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .match(/[a-z]{3,}/g) ?? [];

/**
 * A leitura da visão que perdeu o marcador dos itens: o recorte da questão inteira às vezes sai com cada item como um parágrafo
 * sem o "a)" (a visão trata o círculo do livro como enfeite). Os itens do perfil (`itemTexts`, na ordem, cada um com o texto da
 * camada) dizem quais parágrafos são eles: cada item é o parágrafo seguinte ao anterior que mais divide palavras com o texto dele.
 * Só vale quando **todos** os itens se acham (a metade das palavras, pelo menos), e o parágrafo que já abre pela letra certa fica.
 */
export function lettersFromItems(latex: string, itemTexts: readonly string[]): string {
  if (itemTexts.length < 2 || itemTexts.length > 5) return latex;
  const paragraphs = latex.split(/\n{2,}/);
  const found: number[] = [];
  let from = 0;
  for (const text of itemTexts) {
    const words = plainWords(text.replace(/^\(?[a-e0-4]\)\s*/, ""));
    if (words.length === 0) return latex;
    let best = -1;
    let bestScore = 0;
    for (let index = from; index < paragraphs.length; index += 1) {
      const have = new Set(plainWords(paragraphs[index]!));
      const score = words.filter((word) => have.has(word)).length / words.length;
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
      if (score >= 0.9) break;
    }
    if (best < 0 || bestScore < 0.5) return latex;
    found.push(best);
    from = best + 1;
  }
  const lettersAt = new Map(found.map((index, order) => [index, LETTERS_OF_MARKS[order]!]));
  return paragraphs
    .map((paragraph, index) => {
      const letter = lettersAt.get(index);
      if (letter === undefined) return paragraph;
      if (new RegExp(`^\\s*${letter}\\)\\s`).test(paragraph)) return paragraph;
      return `${letter}) ${paragraph.replace(/^\s*(?:\$?\s*[a-e]\)\s*\$?\s*)/, "")}`;
    })
    .join("\n\n");
}

/**
 * O corpo do item (ANPEC, `itemsApart`) sem o marcador que abre a leitura: o círculo do livro como a visão o escreve (`$\circ$`, `\odot`,
 * `\textcircled{1}`, o glifo ⓪ a ④) ou a letra/o número que a camada pôs ("a) ", "(0) "). O marcador que a visão pôs **dentro** da conta
 * (`$\odot \int x$`, `$a) x$`) sai e deixa a conta aberta (`$\int x$`).
 */
const LEADING_ITEM_MARK =
  /^\s*(?:(\$?\\(?:odot|bigcirc|circledcirc|circ|ominus|oplus|otimes|Circle)\$?)|(\$?\\(?:textcircled|mathcircled)\{(?:\\scriptsize\s*)?[0-4]\}\$?)|([◎⊙○◯Ⓞ⓪①②③④])|(\$?)\s*(?:\(?[a-e]\)|\([0-4]\)))[ \t]*/u;

export function withoutItemMark(latex: string): string {
  let body = latex;
  for (let pass = 0; pass < 2; pass += 1) {
    const mark = LEADING_ITEM_MARK.exec(body);
    if (mark === null) break;
    // O `$` que abre e não fecha dentro do marcador é o da conta que vem depois: fica aberto.
    const opening = mark[1] ?? mark[2] ?? mark[4];
    const keepsMath = opening !== undefined && opening.startsWith("$") && !(mark[1] ?? mark[2] ?? "").endsWith("$") ? "$" : "";
    body = `${keepsMath}${body.slice(mark[0].length)}`;
  }
  return body.trim();
}
