import type { AnchorMatch, DraftItem, WalkContext } from "../capture-profile";
import type { DocLine } from "../document";
import type { TextLine, TextSpan } from "../page";

/**
 * O que os dois livros de estatística (*Probabilidade e Estatística*, de Pinheiro e outros, e a *Econometria
 * Básica*, de Gujarati e Porter) têm em comum: a **leitura da matemática da camada de texto** e o **critério de
 * visão**. Os dois são PDF digital, mas a conta vem estragada da mesma maneira:
 *
 * - a fonte de símbolos do editor de equações (MathType: `MTSY`, `RMTMI`, `MT-Extra`, `Symbol`) troca o símbolo por
 *   outro caractere: "=" sai "D", "+" sai "C", "−" sai "°", β sai "Ø", e "∩" e "∪" saem "I" e "U";
 * - o expoente e o índice são trechos de corpo menor, na mesma altura ou abaixo, e a camada os cola ao texto
 *   ("r2", "D1", "Yi"), sem dizer se eram `r^2` ou `r_2`;
 * - o somatório, a fração e a matriz perdem os limites e o numerador (sai "SQE", "STQ" no Gujarati);
 * - o chapéu e a barra (ŷ, X̄) saem como o acento solto, ou somem.
 *
 * Então a camada serve para a **prosa** (o texto exato, com os acentos) e a **ordem das linhas**, e a visão lê o
 * que tem marca de matemática. O critério de visão é por trecho (`mathReason`), medido nos dois livros:
 *
 *  1. fonte de símbolos de matemática no trecho (a conta tem símbolo trocado);
 *  2. letra grega ou símbolo de conta que a camada traz (α β γ … ∑ ∫ ≤ ≈ ±);
 *  3. expoente ou índice (trecho de corpo ≤ 80% do corpo do livro, colado ao texto): a camada não diz qual dos dois;
 *  4. o símbolo ilegível (área privada), o acento solto (ˆ ¯ ˜) e o ponto de interrogação no lugar do símbolo;
 *  5. a linha de conta sem prosa (só letras soltas, parênteses e operadores): fórmula em destaque;
 *  6. a linha de tabela de dados sem moldura (4 ou mais números lado a lado): a camada embaralha as colunas.
 *
 * O item que não tem nenhum desses sinais é prosa, e o texto da camada vira o LaTeX (escapado); o resto vai à
 * visão, com o recorte do item. A trava do livro digital (`digitalGuard`) não é ligada: ela compara a leitura com os
 * dígitos e as letras da camada, e aqui a camada troca letras (β por Ø), o que daria falso conflito em quase toda
 * conta.
 */

/** A fonte do trecho é de símbolos de matemática de editor de equações (o nome varia: `RMTMI`, `MTSY`, `MT-Extra`…). */
export const MATH_FONT = /(?:^|\+)(?:R?MT(?:MI|SY|EX|-?Extra)|MT-?Extra|Symbol(?:MT)?|Mathematica|MathematicalPi|CambriaMath|Euclid|Wingdings)/i;

const GREEK_OR_OPERATOR = /[αβγδεζηθικλμνξπρσςτυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΠΡΣΤΥΦΧΨΩ∑∏∫∂∇√∞≤≥≠≈≡±∓×÷∈∉⊂⊃⊆⊇∪∩∅∀∃→←↔⇒⇔′″ˆ¯˜ˇ˙‾̂̄̃]/u;
/** O símbolo que a camada não decodificou: área privada, o caractere de substituição e o ponto de interrogação isolado. */
const UNREADABLE = /[-�\u0000-\u0008]|(?:^|\s)\?(?:\s|$)/;
/** Pedaço de conta sem prosa: nenhuma palavra de três letras ou mais. */
const WORD = /\p{L}{3,}/u;

export interface MathVerdict {
  readonly needsMath: boolean;
  /** Os motivos, por ordem do critério, sem repetição. */
  readonly reasons: readonly string[];
}

const isMathFont = (span: TextSpan): boolean => span.math || MATH_FONT.test(span.fontName);

/** O corpo do texto da linha: o mais frequente, ponderado pelos caracteres. */
export function bodySizeOf(lines: readonly TextLine[]): number {
  const bySize = new Map<number, number>();
  for (const line of lines) for (const span of line.spans) bySize.set(Math.round(span.size * 2) / 2, (bySize.get(Math.round(span.size * 2) / 2) ?? 0) + span.text.length);
  let best = 10;
  let chars = 0;
  for (const [size, count] of bySize) if (count > chars) [best, chars] = [size, count];
  return best;
}

/** O trecho miúdo (expoente ou índice) colado a um trecho de corpo normal da mesma linha. */
function isScript(span: TextSpan, line: TextLine, body: number): boolean {
  if (span.size > 0.82 * body || span.text.trim() === "") return false;
  // Nota de rodapé, número de página e legenda de figura são o corpo menor da página, não expoente.
  return line.spans.some((other) => other !== span && other.size > 0.9 * body && Math.abs(other.x1 - span.x0) < 0.6 * body + 2 && !isMathFont(other)) || line.spans.some((other) => other !== span && other.size > 0.9 * body && Math.abs(other.x0 - span.x1) < 0.6 * body + 2);
}

/** Por que a linha precisa da visão — ou `null` quando é prosa que a camada traz inteira. */
export function lineMathReasons(line: TextLine, body: number): string[] {
  const reasons: string[] = [];
  const text = line.text.normalize("NFC");
  if (line.spans.some(isMathFont)) reasons.push("fonte de símbolos de matemática");
  if (GREEK_OR_OPERATOR.test(text)) reasons.push("letra grega ou símbolo de conta");
  if (line.spans.some((span) => isScript(span, line, body))) reasons.push("expoente ou índice");
  if (UNREADABLE.test(text)) reasons.push("símbolo ilegível");
  const tokens = text.split(/\s+/).filter((token) => token !== "");
  const numeric = tokens.filter((token) => /^[-−–+]?\d[\d.,]*%?$/.test(token)).length;
  if (tokens.length >= 4 && numeric / tokens.length >= 0.7) reasons.push("linha de tabela de dados");
  // A fórmula em destaque que a camada perdeu deixa só as vírgulas que a separavam: ", , , ,".
  if ((/^[\s,;:]+$/.test(text) && /[,;:]/.test(text)) || /(?:^|\s),(?:\s+,){2,}/.test(text)) reasons.push("pontuação solta no lugar da conta");
  if (reasons.length === 0 && text.length >= 3 && !WORD.test(text) && /[=+<>()|]/.test(text) && /\p{L}/u.test(text)) reasons.push("linha de conta sem prosa");
  return reasons;
}

/** O veredito do item: junta as linhas. */
export function itemMath(lines: readonly TextLine[], body: number): MathVerdict {
  const reasons = new Set<string>();
  for (const line of lines) for (const reason of lineMathReasons(line, body)) reasons.add(reason);
  // Tabela de dados sem moldura: a camada entrega célula por célula, uma por linha ("6", "4,4567", "3"…).
  const cells = lines.filter((line) => /^[-−–+]?\d[\d.,]*%?(?:\s+[-−–+]?\d[\d.,]*%?)?$/.test(line.text.trim())).length;
  if (cells >= 6) reasons.add("tabela de dados em células soltas");
  return { needsMath: reasons.size > 0, reasons: [...reasons] };
}

/**
 * O gancho `refineDrafts` dos dois perfis: aplica o critério de visão aos itens que a visão pode ler (questão,
 * teoria, exemplo, nota) e marca o prompt. O que o motor já marcou (`needsMath`) fica marcado.
 */
export function applyVisionCriterion(drafts: readonly DraftItem[], prompts: { readonly item: string; readonly teoria: string; readonly exemplo?: string }): readonly DraftItem[] {
  const all = drafts.flatMap((draft) => draft.lines as readonly DocLine[]);
  const body = bodySizeOf(all);
  return drafts.map((draft) => {
    if (draft.kind !== "QUESTION" && draft.kind !== "CONTENT" && draft.kind !== "EXAMPLE" && draft.kind !== "NOTE") return draft;
    const verdict = itemMath(draft.lines, body);
    const needsMath = draft.needsMath || verdict.needsMath;
    if (!needsMath) return draft;
    return {
      ...draft,
      needsMath: true,
      latex: null,
      evidence: [...draft.evidence, `visão: ${verdict.reasons.length > 0 ? verdict.reasons.join("; ") : "o motor achou matemática na linha"}`],
      metadata: { ...draft.metadata, visionPrompt: draft.kind === "QUESTION" ? prompts.item : draft.kind === "EXAMPLE" && prompts.exemplo ? prompts.exemplo : prompts.teoria },
    };
  });
}

/**
 * O começo de um parágrafo de teoria: a primeira linha recuada, de corpo de texto, dentro de uma seção. Cada parágrafo
 * é um `CONTENT` (um item de teoria) que vai até o próximo recuo ou título, com a conta em destaque que o segue.
 * Sem isto o motor junta a seção inteira num texto só.
 */
const margins = new WeakMap<object, Map<number, number>>();

/** A margem do texto de corpo da página: a mais frequente entre as linhas de prosa (o recuo do parágrafo é a exceção). */
export function marginOf(context: WalkContext): number {
  const { doc, line } = context;
  const cache = margins.get(doc) ?? new Map<number, number>();
  margins.set(doc, cache);
  const known = cache.get(line.pageNumber);
  if (known !== undefined) return known;
  const body = doc.style.bodySize;
  const counts = new Map<number, number>();
  const prose = doc.lines.filter((other) => other.pageNumber === line.pageNumber && other.size > 0.88 * body && other.size < 1.12 * body && other.text.length >= 40);
  for (const other of prose) counts.set(Math.round(other.x0), (counts.get(Math.round(other.x0)) ?? 0) + 1);
  let best = context.columnLeft;
  let most = 0;
  for (const [x, count] of counts) if (count > most || (count === most && x < best)) [best, most] = [x, count];
  cache.set(line.pageNumber, best);
  return best;
}

export function paragraphStart(context: WalkContext, containers: readonly string[], options: { readonly lowerStart?: boolean } = {}): AnchorMatch | null {
  const { line, style } = context;
  const parent = [...context.open].reverse().find((element) => element.kind !== "CONTENT");
  if (!parent || !containers.includes(parent.kind)) return null;
  const body = style.bodySize;
  if (line.size < 0.88 * body || line.size > 1.12 * body) return null;
  const indent = line.x0 - marginOf(context);
  if (indent < 0.9 * body || indent > 2.6 * body) return null;
  const text = line.text.normalize("NFC").replace(/^[\s\uE000-\uF8FF]+/, "");
  if (text.length < 20 || !WORD.test(text) || !(options.lowerStart === true ? /^[\p{L}\d(“"]/u : /^[\p{Lu}\d(“"]/u).test(text)) return null;
  const previous = context.doc.lines[line.order - 1];
  if (previous && previous.pageNumber === line.pageNumber && Math.abs(previous.y0 - line.y0) < 3) return null;
  return {
    kind: "CONTENT",
    label: null,
    number: null,
    title: null,
    extent: "until-boundary",
    lines: 1,
    confidence: { pattern: 0.85, layout: 0.9 },
    evidence: ["primeira linha recuada: começa um parágrafo de teoria"],
  };
}

/**
 * As letras "a.", "b.", "c." do Gujarati viram "a)", "b)", "c)": é o marcador que o divisor de subquestões (ADR 0012)
 * conhece, e com "a." ele não divide nada. Vale para a lista que começa em "a" e segue em ordem (pelo menos duas), no
 * começo de uma linha ou depois do ponto final de uma frase, e nunca dentro de `tabular` (ali "a." é a célula de uma
 * tabela). Cada letra começa a sua linha. O número do exercício que a leitura deixou colado ("2. a. Usando…") sai.
 */
export function letterDotToParen(latex: string): string {
  const parts = latex.split(/(\\begin\{tabular\}[\s\S]*?\\end\{tabular\})/);
  const marker = /(^|\n|(?<=[.?!:;)]\s))([a-h])\.[ \t]+(?=\S)/g;
  const found: { part: number; at: number; length: number; lead: string; letter: string }[] = [];
  parts.forEach((part, index) => {
    if (part.startsWith("\\begin{tabular}")) return;
    for (const match of part.matchAll(marker)) found.push({ part: index, at: match.index!, length: match[0].length, lead: match[1]!, letter: match[2]! });
  });
  // Só a sequência a, b, c… em ordem; o resto ("e. g.", uma sigla) fica como está.
  const keep: typeof found = [];
  let expected = "a".charCodeAt(0);
  for (const item of found) {
    if (item.letter.charCodeAt(0) === expected) {
      keep.push(item);
      expected++;
    }
  }
  if (keep.length < 2) return latex;
  const rebuilt = [...parts];
  for (const item of [...keep].reverse()) {
    const part = rebuilt[item.part]!;
    // No começo da linha fica como está; no meio da frase ("… b. Faça…") a letra abre uma linha nova.
    const atLineStart = item.at === 0 || part[item.at - 1] === "\n" || item.lead === "\n";
    const lead = atLineStart ? item.lead : "\n";
    rebuilt[item.part] = `${part.slice(0, item.at)}${lead}${item.letter}) ${part.slice(item.at + item.length)}`;
  }
  return rebuilt.join("").replace(/^\d{1,2}\.\s+(?=a\)\s)/, "");
}

/**
 * O rótulo que a visão leu pela metade: o exercício "8.30" sai "30. Voltemos…" (o "8." fica na lateral do livro), e a
 * aprovação só tira o rótulo inteiro. Sobra "30. " no começo do enunciado: sai também, quando é o fim do número que o
 * prompt pediu ("o exercício de número 8.30").
 */
export function withoutStrayNumber(latex: string, number: string | null): string {
  if (number === null || !/^\d{1,2}\.\d{1,3}$/.test(number)) return latex;
  const tail = number.slice(number.lastIndexOf(".") + 1);
  if (!/^\d{1,3}$/.test(tail)) return latex;
  return latex.replace(new RegExp(`^${tail}\\.\\s+(?=\\S)`), "");
}
