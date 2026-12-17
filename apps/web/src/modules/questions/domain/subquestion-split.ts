import {
  consecutiveRun,
  findMarkers,
  letterOf,
  letterRun,
  plainOf,
  powerOfTwoRun,
  prepare,
  segmentsOf,
  splitAtClosing,
  splitAtParagraph,
  withoutTrailingFigures,
  type Marker,
  type MarkerKind,
  type PreparedText,
} from "./subquestion-markers";
// Os plugins se registram ao serem importados, e é o plugin que diz como o tipo se divide.
import "./plugins";
import { withSubquestionsClosing } from "./subquestion-position";
import { isQuestionType } from "./question-type";
import { subquestionReadingOf } from "./question-type-plugin";

/**
 * O divisor: dado o texto de uma questão, decide se ela tem **subquestões** (ADR 0012) e, se tem,
 * o que é de quem — o enunciado do pai, o texto, a resposta e a resolução de cada filha.
 *
 * Função pura, sem banco e sem tipo de nó: serve à aprovação do scan, que decide na hora de criar,
 * e ao script que corrige os livros já aprovados. As duas precisam da **mesma** decisão, e é por
 * isso que ela mora aqui, e não no scan.
 *
 * A decisão é uma de cinco, e o que separa `problem` de `doubtful` é quem resolve depois:
 *
 * - `none` — não há o que dividir;
 * - `split` — o enunciado do pai e as filhas, em ordem **pela letra** (as colunas do livro
 *   produzem a, e, b, f), com a resposta e a resolução repartidas pela mesma letra;
 * - `toMultipleChoice` — a lista a)–e) era de alternativas, e a resposta é uma letra;
 * - `problem` — o texto diz o que é, e o que a resposta traz não casa com ele (V/F sem letra, um
 *   número de outra questão no meio, figuras sem como atribuir): precisa de gente, e o que dava
 *   para fazer com segurança vem em `fallback`;
 * - `doubtful` — o texto não basta (letra faltando ou repetida, lista que parece de alternativas e
 *   não tem resposta): uma IA de visão olha o PDF.
 *
 * As regras, decididas com o dono do acervo, estão nos comentários de cada passo.
 */

export interface SplitInput {
  /** O tipo da questão agora. Só o que o plugin declara `subquestions` (discursiva, escolha simples) se divide. */
  readonly type: string;
  readonly statementLatex: string;
  readonly answerLatex: string;
  readonly solutionLatex: string;
  /** As alternativas já registradas (múltipla escolha). Elas não mudam; só se procuram afirmações. */
  readonly options: readonly { readonly statementLatex: string; readonly isCorrect: boolean }[];
  /**
   * Os itens a) a e) são subquestões livres por construção (o perfil os pôs, um parágrafo cada, depois do enunciado comum: ANPEC, ADR
   * 0025): só vale a letra que abre parágrafo ("(a + b)" no meio da frase não é item) e a lista nunca é tida por alternativas.
   */
  readonly freeItems?: boolean;
}

export interface SubquestionPart {
  /** O rótulo que o livro imprimiu: `a)`, `(a)`, `II.`, `1)`, `(01)`. */
  readonly originalLabel: string;
  readonly statementLatex: string;
  readonly answerLatex?: string;
  readonly solutionLatex?: string;
  /** Presa: as alternativas a citam, ou ela só se julga junto com as outras. */
  readonly bound: boolean;
}

export interface SplitResult {
  /** O enunciado que sobra no pai. */
  readonly statementLatex: string;
  /** Na ordem da letra. */
  readonly parts: readonly SubquestionPart[];
  /** A resposta e a resolução que sobram no pai. */
  readonly answerLatex: string;
  readonly solutionLatex: string;
}

export interface SplitOption {
  readonly statementLatex: string;
  readonly isCorrect: boolean;
}

export type SubquestionDecision =
  | { readonly kind: "none" }
  | ({ readonly kind: "split" } & SplitResult)
  | {
      readonly kind: "toMultipleChoice";
      readonly statementLatex: string;
      /** Na ordem da letra, a correta marcada. */
      readonly options: readonly SplitOption[];
      /** As afirmações que as alternativas citam, presas; vazio quando não há. */
      readonly parts: readonly SubquestionPart[];
      readonly answerLatex: string;
      readonly solutionLatex: string;
    }
  | {
      readonly kind: "problem";
      readonly reason: string;
      /** O que dava para fazer com segurança: as filhas do enunciado, a resposta inteira no pai. */
      readonly fallback: SplitResult | null;
    }
  | { readonly kind: "doubtful"; readonly reason: string };

const NONE: SubquestionDecision = { kind: "none" };

/** Quantas alternativas tem uma múltipla escolha — o mesmo mínimo da aprovação. */
const MIN_ALTERNATIVES = 4;

const nonEmpty = (text: string): boolean => text.trim() !== "";

/** "20." sozinho antes da primeira letra é o número da questão que vazou, e não enunciado. */
const cleanIntro = (text: string): string => (/^\s*\d{1,3}\s*[.)]?\s*$/.test(text) ? "" : text.trim());

const join = (...pieces: readonly string[]): string => pieces.filter(nonEmpty).join("\n\n");

/* ------------------------------------------------------------------------------------------------
 * A resposta e a resolução, repartidas pelo rótulo
 * ---------------------------------------------------------------------------------------------- */

type Repartition =
  | {
      readonly ok: true;
      /** O que vem antes do primeiro rótulo: fica no pai. */
      readonly prefix: string;
      readonly byRank: ReadonlyMap<number, string>;
      /** Figuras que não casaram com rótulo nenhum: ficam no pai. */
      readonly leftover: readonly string[];
    }
  | { readonly ok: false; readonly why: "noMarkers" | "leak" | "unknown" | "duplicate" | "figures"; readonly detail: string };

/**
 * As figuras soltas no fim, entregues aos itens.
 *
 * Item **só com rótulo** ("a)" e nada) espera figura, e a figura `i` vai ao item `i` quando o
 * número bate e os rótulos vieram em ordem — com os rótulos fora de ordem (b, a, c) não há como
 * saber qual figura é de qual. Com todos os itens com texto, a figura é de cada um só quando o
 * número bate e a ordem é a da letra; senão é do pai.
 */
function assignFigures(
  items: readonly { readonly rank: number; readonly body: string }[],
  figures: readonly string[],
): { readonly bodies: ReadonlyMap<number, string>; readonly leftover: readonly string[]; readonly problem: "mismatch" | "ambiguous" | null } {
  const bodies = new Map(items.map((item) => [item.rank, item.body]));
  if (figures.length === 0) return { bodies, leftover: [], problem: null };

  const empties = items.filter((item) => item.body === "");
  const target = empties.length > 0 ? empties : items;
  const ascending = target.every((item, index) => index === 0 || item.rank > (target[index - 1]?.rank ?? 0));

  if (figures.length === target.length && ascending) {
    target.forEach((item, index) => bodies.set(item.rank, figures[index] ?? ""));
    return { bodies, leftover: [], problem: null };
  }
  if (empties.length > 0) {
    return { bodies, leftover: [], problem: figures.length === target.length ? "ambiguous" : "mismatch" };
  }
  return { bodies, leftover: figures, problem: null };
}

/** Uma linha que abre com um número de três ou quatro algarismos e ponto: o gabarito de outra questão. */
const LEAKED_NUMBER = /^[ \t]*\d{3,4}\.(?=\s|$)/m;

function repartition(text: string, kind: MarkerKind, allowed: ReadonlySet<number>): Repartition {
  const prepared = prepare(text.trim());
  if (LEAKED_NUMBER.test(prepared.mask)) {
    return { ok: false, why: "leak", detail: "a resposta traz o número de outra questão no meio" };
  }

  const candidates = findMarkers(prepared).filter((marker) => marker.kind === kind);
  const used = candidates.filter((marker) => allowed.has(marker.rank));
  if (kind === "letter" && candidates.length > used.length) {
    const unknown = candidates.filter((marker) => !allowed.has(marker.rank)).map(letterOf);
    return { ok: false, why: "unknown", detail: `a resposta tem a letra ${unknown.join(", ")}, que o enunciado não tem` };
  }
  if (used.length === 0) return { ok: false, why: "noMarkers", detail: "" };
  if (new Set(used.map((marker) => marker.rank)).size !== used.length) {
    return { ok: false, why: "duplicate", detail: "a resposta repete um rótulo" };
  }

  const { intro, segments } = segmentsOf(prepared.text, used);
  const last = segments.length - 1;
  let figures: readonly string[] = [];
  const items = segments.map((segment, index) => {
    if (index !== last) return { rank: segment.marker.rank, body: segment.raw.trim() };
    const tail = withoutTrailingFigures(segment.raw);
    figures = tail.figures;
    return { rank: segment.marker.rank, body: tail.rest.trim() };
  });

  const assigned = assignFigures(items, figures);
  if (assigned.problem !== null) {
    return {
      ok: false,
      why: "figures",
      detail:
        assigned.problem === "ambiguous"
          ? "as figuras da resposta não vieram na ordem das letras"
          : `a resposta tem rótulos sem texto e ${figures.length} figura(s) que não casam com eles`,
    };
  }
  return { ok: true, prefix: intro.trim(), byRank: assigned.bodies, leftover: assigned.leftover };
}

/**
 * O texto repartido pelas letras de uma lista que já existe: o que vem antes da primeira letra, e o
 * texto de cada uma, pela letra (`a`, `b`…).
 *
 * É o `repartition` do divisor com a porta de fora: quem já tem as subquestões — o livro de
 * resoluções, que escreve a resolução de cada letra na filha dela (ADR 0013) — repartiria o texto
 * pelo mesmo critério que dividiu o enunciado, e não por um segundo.
 */
export type LetterRepartition =
  | {
      readonly ok: true;
      readonly prefix: string;
      readonly byLetter: ReadonlyMap<string, string>;
      /** Figuras que não casaram com letra nenhuma: ficam com o que vem antes da primeira. */
      readonly leftover: readonly string[];
    }
  | { readonly ok: false; readonly why: "noMarkers" | "leak" | "unknown" | "duplicate" | "figures"; readonly detail: string };

export function repartitionByLetters(text: string, letters: readonly string[]): LetterRepartition {
  const allowed = new Set(letters.map((letter) => letter.toLowerCase().charCodeAt(0) - 96));
  const result = repartition(text, "letter", allowed);
  if (!result.ok) return result;
  return {
    ok: true,
    prefix: result.prefix,
    leftover: result.leftover,
    byLetter: new Map([...result.byRank].map(([rank, body]) => [String.fromCharCode(96 + rank), body])),
  };
}

/** Por que uma resposta sem rótulo não se reparte — o que ela é, quando dá para dizer. */
function unrepartableReason(answer: string): string {
  const plain = plainOf(answer);
  if (/^[VF](?:[\s,;.]+[VF])+\.?$/.test(plain)) return "a resposta é V/F por posição, sem a letra de cada item";
  if (/(?:^|[\s,])[a-z]\s*(?:,|\be\b)\s*[a-z]\b/.test(plain)) return "a resposta cita as letras no meio do texto";
  if (/^(?:todas|nenhuma|demonstra)/i.test(plain)) return "a resposta é uma só para vários itens";
  return "a resposta não se reparte pelas letras do enunciado";
}

/* ------------------------------------------------------------------------------------------------
 * O enunciado, em pedaços
 * ---------------------------------------------------------------------------------------------- */

interface Statement {
  readonly intro: string;
  /** Na ordem do rótulo. */
  readonly parts: readonly { readonly marker: Marker; readonly body: string }[];
  /**
   * O que o livro diz **depois** da lista, em texto: a pergunta de fechamento do último item
   * ("É (são) verdadeira(s):"). Sai depois da marca de posição (`parentStatement`).
   */
  readonly closing: readonly string[];
  /** As figuras que não casaram com item nenhum: ficam com o enunciado do pai, antes da lista. */
  readonly leftover: readonly string[];
}

type StatementOutcome =
  | { readonly ok: true; readonly statement: Statement }
  | { readonly ok: false; readonly decision: SubquestionDecision };

/**
 * `cutParagraph`: a lista é de afirmações (ou de proposições do somatório) e o último item acaba na
 * primeira linha em branco, ou na linha que abre uma frase de fechamento (`splitAtClosing`) — o que
 * vem depois ("A quantidade de proposições verdadeiras é:") é do enunciado do pai, e não do item. É
 * o **fechamento**: no livro vem depois da lista, e por isso o enunciado do pai o leva depois da
 * marca de posição (`parentStatement`).
 *
 * Sem ele, a lista é de itens livres e o último item leva tudo o que vem depois, menos as figuras
 * soltas no fim, que vão aos itens ou ao pai (`assignFigures`).
 */
function statementOf(prepared: PreparedText, run: readonly Marker[], cutParagraph: boolean): StatementOutcome {
  const { intro, segments } = segmentsOf(prepared.text, run);
  const last = segments.length - 1;
  const closing: string[] = [];
  const loose: string[] = [];
  let figures: readonly string[] = [];

  const items = segments.map((segment, index) => {
    if (index !== last) return { rank: segment.marker.rank, body: segment.raw.trim() };
    if (cutParagraph) {
      const at = segment.marker.end;
      const cut = splitAtClosing(segment.raw, prepared.mask.slice(at, at + segment.raw.length));
      // Depois da lista só há figura: não é fechamento, e fica com o enunciado (`leftover`).
      const onlyFigures = cut.orphans.replace(/\\begin\{figure\*?\}[\s\S]*?\\end\{figure\*?\}/g, "").trim() === "";
      if (nonEmpty(cut.orphans)) (onlyFigures ? loose : closing).push(cut.orphans);
      return { rank: segment.marker.rank, body: cut.head };
    }
    const stripped = withoutTrailingFigures(segment.raw);
    figures = stripped.figures;
    return { rank: segment.marker.rank, body: stripped.rest.trim() };
  });

  const assigned = assignFigures(items, figures);
  if (assigned.problem === "ambiguous") {
    return {
      ok: false,
      decision: { kind: "doubtful", reason: "rótulos sem texto e figuras fora da ordem das letras: não há como saber qual figura é de qual" },
    };
  }
  if (assigned.problem === "mismatch") {
    return {
      ok: false,
      decision: {
        kind: "problem",
        reason: `${items.filter((item) => item.body === "").length} item(ns) só com o rótulo e ${figures.length} figura(s): não casam`,
        fallback: null,
      },
    };
  }
  if (items.some((item) => (assigned.bodies.get(item.rank) ?? "") === "")) {
    return { ok: false, decision: { kind: "problem", reason: "item sem texto e sem figura", fallback: null } };
  }

  const parts = [...segments]
    .sort((a, b) => a.marker.rank - b.marker.rank)
    .map((segment) => ({ marker: segment.marker, body: assigned.bodies.get(segment.marker.rank) ?? "" }));
  return {
    ok: true,
    statement: { intro: cleanIntro(intro), parts, closing, leftover: [...loose, ...assigned.leftover] },
  };
}

/**
 * O enunciado do pai: a abertura (com as figuras que sobraram) e, **depois da marca de posição**, o
 * que o livro põe depois da lista (o fechamento). Sem fechamento não há marca, e a lista vem logo
 * depois do enunciado, como sempre. A figura que sobrou fica na abertura de propósito: ela ilustra o
 * enunciado ("Na figura ao lado…"), e o scan só a deixou no fim da página.
 */
const parentStatement = (statement: Statement): string =>
  withSubquestionsClosing(join(statement.intro, ...statement.leftover), join(...statement.closing));

/* ------------------------------------------------------------------------------------------------
 * A lista livre: as letras (e os numerais, quando a resposta os usa) de uma discursiva
 * ---------------------------------------------------------------------------------------------- */

function freeSplit(
  prepared: PreparedText,
  run: readonly Marker[],
  kind: MarkerKind,
  input: SplitInput,
): SubquestionDecision {
  const outcome = statementOf(prepared, run, false);
  if (!outcome.ok) return outcome.decision;
  const { statement } = outcome;
  const allowed = new Set(run.map((marker) => marker.rank));

  // A resolução primeiro: ela nunca derruba a decisão. Quando não se reparte, fica toda no pai.
  const solution = nonEmpty(input.solutionLatex) ? repartition(input.solutionLatex, kind, allowed) : null;
  const solutionByRank = solution?.ok ? solution.byRank : null;
  const solutionParent = solution === null ? "" : solution.ok ? join(solution.prefix, ...solution.leftover) : input.solutionLatex.trim();

  const build = (answer: Repartition | null): SplitResult => {
    const answerByRank = answer?.ok ? answer.byRank : null;
    return {
      statementLatex: parentStatement(statement),
      parts: statement.parts.map(({ marker, body }) => {
        const answerPart = answerByRank?.get(marker.rank) ?? "";
        const solutionPart = solutionByRank?.get(marker.rank) ?? "";
        return {
          originalLabel: marker.label,
          statementLatex: body,
          ...(nonEmpty(answerPart) ? { answerLatex: answerPart } : {}),
          ...(nonEmpty(solutionPart) ? { solutionLatex: solutionPart } : {}),
          bound: false,
        };
      }),
      // Sem repartição (não há resposta, ou ela não casou), a resposta inteira fica no pai.
      answerLatex: answer?.ok ? join(answer.prefix, ...answer.leftover) : input.answerLatex.trim(),
      solutionLatex: solutionParent,
    };
  };

  if (!nonEmpty(input.answerLatex)) return { kind: "split", ...build(null) };

  const answer = repartition(input.answerLatex, kind, allowed);
  if (answer.ok) return { kind: "split", ...build(answer) };
  const reason = answer.why === "noMarkers" ? unrepartableReason(input.answerLatex) : answer.detail;
  return { kind: "problem", reason, fallback: build(null) };
}

/* ------------------------------------------------------------------------------------------------
 * A lista presa: as afirmações e as proposições do somatório
 * ---------------------------------------------------------------------------------------------- */

function boundParts(statement: Statement): readonly SubquestionPart[] {
  return statement.parts.map(({ marker, body }) => ({
    originalLabel: marker.label,
    statementLatex: body,
    bound: true,
  }));
}

/** As proposições (01), (02), (04)… do somatório. A resposta, a soma, fica no pai. */
function sumSplit(prepared: PreparedText, run: readonly Marker[], input: SplitInput): SubquestionDecision {
  const outcome = statementOf(prepared, run, true);
  if (!outcome.ok) return outcome.decision;
  return {
    kind: "split",
    statementLatex: parentStatement(outcome.statement),
    parts: boundParts(outcome.statement),
    answerLatex: input.answerLatex.trim(),
    solutionLatex: input.solutionLatex.trim(),
  };
}

const ROMAN_TOKEN = /(?<![\p{L}\p{N}])(VIII|VII|VI|IX|IV|III|II|I|V|X)(?![\p{L}\p{N}])/gu;
const ROMAN_RANK: Readonly<Record<string, number>> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
const NUMBERS_CITED = /(?:afirmativas?|afirma[çc][õo]es|afirma[çc][ãa]o|proposi[çc][õo]es|proposi[çc][ãa]o|itens?|senten[çc]as?|assertivas?)\s*\(?\d|\d\s*(?:,|\be\b)\s*\d|(?:apenas|somente|s[óo])\s+(?:o\s+|a\s+)?\d/i;

/** Quantas alternativas citam as afirmações pelo numeral. */
function citations(kind: MarkerKind, count: number, options: readonly string[]): number {
  return options.filter((option) => {
    if (kind === "roman") {
      return [...option.matchAll(ROMAN_TOKEN)].some((token) => (ROMAN_RANK[token[1] ?? ""] ?? 99) <= count);
    }
    if (!NUMBERS_CITED.test(option)) return false;
    return [...option.matchAll(/(?<![\d,.])\d(?![\d,.]\d)/g)].every((digit) => Number(digit[0]) <= count);
  }).length;
}

/** As afirmações se julgam em conjunto: "V ou F para cada uma", ou "quantas são verdadeiras". */
function judgedTogether(statement: string, options: readonly string[]): boolean {
  if (/(?:verdadeir[oa]s?|certo|certa)\s+ou\s+(?:fals[oa]s?|errad[oa]s?)|\bV\s+ou\s+F\b|\bC\s+ou\s+E\b|\bjulgue/i.test(statement)) {
    return true;
  }
  const counts = options.length >= 3 && options.every((option) => /^\d+\.?$/.test(option));
  if (!counts) return false;
  const values = options.map((option) => Number.parseInt(option, 10)).sort((a, b) => a - b);
  const consecutive = values.every((value, index) => index === 0 || value === (values[index - 1] ?? 0) + 1);
  return consecutive && /(?:quantas?|quantidade|n[úu]mero)\b[^.?:]{0,80}(?:verdadeir|corret|fals|certa|incorret|errad)/i.test(statement);
}

/**
 * As afirmações citadas pelas alternativas, ou julgadas em conjunto, são subquestões presas.
 * Ficam **no enunciado**: a lista para associar (I–V com a)–e), "I – d; II – e"), os gráficos
 * numerados de uma figura ("I, III e II" — a ordem importa, e eles não são texto), e a lista de
 * dados ("Considere: I. A = {1, 2}; II. …") que nenhuma alternativa cita.
 */
function bindsAfirmacoes(
  kind: MarkerKind,
  run: readonly Marker[],
  options: readonly string[],
  statementText: string,
): boolean {
  const plains = options.map(plainOf);
  if (plains.some((plain) => /\b[IVX]+\s*[–—-]\s*[a-e]\b/.test(plain))) return false;
  if (kind === "roman") {
    const permuted = plains.some((plain) => {
      const ranks = [...plain.matchAll(ROMAN_TOKEN)].map((token) => ROMAN_RANK[token[1] ?? ""] ?? 0);
      return ranks.length >= 2 && ranks.some((rank, index) => index > 0 && rank < (ranks[index - 1] ?? 0));
    });
    if (permuted) return false;
  }
  if (citations(kind, run.length, plains) >= 2) return true;
  return judgedTogether(plainOf(statementText), plains);
}

/** A série de afirmações do texto: I, II, III… ou 1., 2., 3…, a primeira que existir. */
function afirmacaoRuns(markers: readonly Marker[], before: number): readonly (readonly Marker[])[] {
  const inRegion = markers.filter((marker) => marker.start < before);
  return [
    consecutiveRun(inRegion.filter((marker) => marker.kind === "roman")),
    consecutiveRun(inRegion.filter((marker) => marker.kind === "number" && marker.lineStart && !/^\(\d{2}\)$/.test(marker.label))),
  ].filter((run) => run.length > 0);
}

/* ------------------------------------------------------------------------------------------------
 * Múltipla escolha
 * ---------------------------------------------------------------------------------------------- */

function decideMultipleChoice(input: SplitInput, prepared: PreparedText, markers: readonly Marker[]): SubquestionDecision {
  const sum = powerOfTwoRun(markers);
  if (sum.length > 0) return sumSplit(prepared, sum, input);

  // As alternativas ficam como estão. O que não pode haver é "a) b)" no enunciado: ou são subitens
  // de um problema cujas "alternativas" repetem o texto, ou são alternativas coladas no enunciado.
  const stray = markers.filter((marker) => marker.kind === "letter" && marker.lineStart);
  if (stray.length >= 2) {
    return {
      kind: "problem",
      reason: `o enunciado da múltipla escolha tem marcadores de letra soltos (${stray.map(letterOf).join(", ")})`,
      fallback: null,
    };
  }

  const options = input.options.map((option) => option.statementLatex);
  for (const run of afirmacaoRuns(markers, Number.POSITIVE_INFINITY)) {
    const kind = run[0]?.kind ?? "roman";
    if (!bindsAfirmacoes(kind, run, options, prepared.text)) continue;
    const outcome = statementOf(prepared, run, true);
    if (!outcome.ok) return outcome.decision;
    return {
      kind: "split",
      statementLatex: parentStatement(outcome.statement),
      parts: boundParts(outcome.statement),
      answerLatex: input.answerLatex.trim(),
      solutionLatex: input.solutionLatex.trim(),
    };
  }
  return NONE;
}

/* ------------------------------------------------------------------------------------------------
 * Discursiva
 * ---------------------------------------------------------------------------------------------- */

/** A resposta é uma letra só: "d", "d)", "(d)", "d.". */
function singleLetter(answer: string): number | null {
  const found = /^\(?([a-zA-Z])\)?\.?$/.exec(answer.trim());
  return found === null ? null : (found[1] ?? "a").toLowerCase().charCodeAt(0) - 96;
}

const VESTIBULAR_TAG = /^\s*\(\s*[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ.\s–-]{1,30}\)/;
const ENDS_LIKE_QUESTION = /\b(?:é|são|vale|valem|iguais? a|igual)\s*:\s*$/i;

/** Lista a)–e) sem resposta que tem cara de múltipla escolha: quem decide é a IA que olha o PDF. */
function looksMultipleChoice(intro: string, bodies: readonly string[]): boolean {
  const plain = plainOf(intro);
  if (ENDS_LIKE_QUESTION.test(plain) || /\bassinal[ae]\b/i.test(plain)) return true;
  return VESTIBULAR_TAG.test(intro) && bodies.length >= 4 && bodies.length <= 5 && bodies.every((body) => plainOf(body).length <= 80);
}

function toMultipleChoice(
  prepared: PreparedText,
  markers: readonly Marker[],
  run: readonly Marker[],
  correctRank: number,
  input: SplitInput,
): SubquestionDecision {
  const firstAlternative = Math.min(...run.map((marker) => marker.start));
  const alternatives = segmentsOf(prepared.text, run);

  // A última alternativa, na posição, leva o que vier depois dela: o parágrafo solto e as figuras
  // são do enunciado.
  const lastAt = alternatives.segments.length - 1;
  const trailing: string[] = [];
  const bodies = alternatives.segments.map((segment, index) => {
    if (index !== lastAt) return { rank: segment.marker.rank, body: segment.raw.trim() };
    const stripped = withoutTrailingFigures(segment.raw);
    const cut = splitAtParagraph(stripped.rest);
    trailing.push(cut.orphans, ...stripped.figures);
    return { rank: segment.marker.rank, body: cut.head };
  });
  if (bodies.some((alternative) => alternative.body === "")) {
    return { kind: "doubtful", reason: "alternativa sem texto (a letra está, o conteúdo deve estar numa figura)" };
  }
  const options = [...bodies]
    .sort((a, b) => a.rank - b.rank)
    .map((alternative) => ({ statementLatex: alternative.body, isCorrect: alternative.rank === correctRank }));

  // As afirmações que as alternativas citam ("só I", "I e II") são presas; ficam fora do enunciado.
  let parts: readonly SubquestionPart[] = [];
  let intro = prepared.text.slice(0, firstAlternative);
  let afterList: readonly string[] = [];
  for (const afirmacoes of afirmacaoRuns(markers, firstAlternative)) {
    const kind = afirmacoes[0]?.kind ?? "roman";
    if (!bindsAfirmacoes(kind, afirmacoes, options.map((option) => option.statementLatex), prepared.text)) continue;
    const segments = segmentsOf(prepared.text, [...afirmacoes, ...run]);
    const own = segments.segments.slice(0, afirmacoes.length);
    const lastOwn = own[own.length - 1];
    if (lastOwn === undefined) continue;
    const cut = splitAtClosing(lastOwn.raw, prepared.mask.slice(lastOwn.marker.end, lastOwn.marker.end + lastOwn.raw.length));
    parts = own.map((segment, index) => ({
      originalLabel: segment.marker.label,
      statementLatex: index === own.length - 1 ? cut.head : segment.raw.trim(),
      bound: true,
    }));
    if (parts.some((part) => part.statementLatex === "")) return { kind: "doubtful", reason: "afirmação sem texto" };
    intro = prepared.text.slice(0, afirmacoes[0]?.start ?? firstAlternative);
    afterList = [cut.orphans];
    break;
  }

  // O fechamento da lista de afirmações ("Destas, é (são) falsa(s)") vem depois dela no livro: vai
  // depois da marca de posição. O que vem depois das alternativas (parágrafo, figuras) fica com o
  // enunciado, antes da lista, como sempre foi.
  return {
    kind: "toMultipleChoice",
    statementLatex: withSubquestionsClosing(join(cleanIntro(intro), ...trailing), join(...afterList)),
    options,
    parts,
    answerLatex: "",
    solutionLatex: input.solutionLatex.trim(),
  };
}

/** Sem lista de letras: ainda pode haver numerais (1) 2) 3), I) II)) que a resposta repartiu. */
function withoutLetters(
  prepared: PreparedText,
  markers: readonly Marker[],
  stray: readonly Marker[],
  input: SplitInput,
): SubquestionDecision {
  if (singleLetter(input.answerLatex) !== null && stray.some((marker) => marker.lineStart)) {
    return {
      kind: "doubtful",
      reason: `a resposta é uma letra, mas o enunciado só traz as alternativas ${[...new Set(stray.map(letterOf))].join(", ")}`,
    };
  }
  if (!nonEmpty(input.answerLatex)) return NONE;

  // Numeral não é, por si, subquestão: "I) … II) …" costuma ser dado do problema. Só é, aqui, se a
  // resposta se reparte pelos mesmos numerais.
  const lineStart = markers.filter((marker) => marker.lineStart && !/^\(\d{2}\)$/.test(marker.label));
  for (const kind of ["number", "roman"] as const) {
    const run = consecutiveRun(lineStart.filter((marker) => marker.kind === kind));
    if (run.length === 0) continue;
    const allowed = new Set(run.map((marker) => marker.rank));
    const answer = repartition(input.answerLatex, kind, allowed);
    if (answer.ok && answer.byRank.size >= 2) return freeSplit(prepared, run, kind, input);
    if (!answer.ok && answer.why === "noMarkers" && /^[VF](?:[\s,;.]+[VF])+\.?$/.test(plainOf(input.answerLatex))) {
      const free = freeSplit(prepared, run, kind, { ...input, answerLatex: "" });
      return {
        kind: "problem",
        reason: "a resposta é V/F por posição, sem o número de cada item",
        fallback:
          free.kind === "split" ? { ...free, answerLatex: input.answerLatex.trim() } : null,
      };
    }
  }
  return NONE;
}

function decideDiscursive(input: SplitInput, prepared: PreparedText, markers: readonly Marker[]): SubquestionDecision {
  const sum = powerOfTwoRun(markers);
  if (sum.length > 0) return sumSplit(prepared, sum, input);

  const letters = letterRun(markers);
  if (letters.status === "none") return withoutLetters(prepared, markers, letters.stray, input);

  if (letters.status === "duplicate") {
    const seen = new Set<number>();
    const again = letters.markers.filter((marker) => seen.has(marker.rank) || (seen.add(marker.rank), false)).map(letterOf);
    return { kind: "doubtful", reason: `letra repetida no enunciado (${[...new Set(again)].join(", ")})` };
  }
  if (letters.status === "gap") {
    return { kind: "doubtful", reason: `letra faltando na sequência do enunciado (${letters.letters.join(", ")})` };
  }

  const run = letters.markers;
  const count = run.length;
  const rank = singleLetter(input.answerLatex);

  // Lista a)–e) cuja resposta é uma letra só é de alternativas, mesmo com o tipo discursivo.
  if (rank !== null) {
    if (count >= MIN_ALTERNATIVES && rank <= count) return toMultipleChoice(prepared, markers, run, rank, input);
    return {
      kind: "doubtful",
      reason: `a resposta é a letra ${String.fromCharCode(96 + rank)}, mas a lista tem ${count} itens (${letters.letters.join(", ")})`,
    };
  }

  // Sem resposta, a lista que parece de alternativas fica para a IA; as outras são discursivas
  // comuns — "Determine primitivas: a) … b) …" sem resposta é subquestão. O tamanho do item não decide.
  if (!nonEmpty(input.answerLatex) && input.freeItems !== true) {
    const outcome = statementOf(prepared, run, false);
    if (outcome.ok && looksMultipleChoice(outcome.statement.intro, outcome.statement.parts.map((part) => part.body))) {
      return { kind: "doubtful", reason: "lista a)–e) sem resposta, com cara de múltipla escolha" };
    }
  }

  return freeSplit(prepared, run, "letter", input);
}

/** A decisão para uma questão. Só discursiva e múltipla escolha se dividem. */
export function decideSubquestions(input: SplitInput): SubquestionDecision {
  const reading = isQuestionType(input.type) ? subquestionReadingOf(input.type) : undefined;
  if (reading === undefined || !nonEmpty(input.statementLatex)) return NONE;
  const prepared = prepare(input.statementLatex);
  const found = findMarkers(prepared);
  const markers = input.freeItems === true ? found.filter((marker) => marker.kind !== "letter" || marker.lineStart) : found;
  return reading === "choice"
    ? decideMultipleChoice(input, prepared, markers)
    : decideDiscursive(input, prepared, markers);
}

/* ------------------------------------------------------------------------------------------------
 * O veredito de quem olhou o PDF
 * ---------------------------------------------------------------------------------------------- */

/** O que quem olhou a página disse da lista de letras: o texto não bastava para saber. */
export type StructureVerdict =
  | { readonly nature: "subquestions"; readonly labels: readonly string[] }
  | { readonly nature: "alternatives"; readonly labels: readonly string[] };

/** "a", "b", "c"… em sequência, a partir do `a`, com ao menos dois. */
function contiguousLetters(labels: readonly string[]): boolean {
  return labels.length >= 2 && labels.every((label, index) => label === String.fromCharCode(97 + index));
}

/**
 * Os marcadores de letra do texto que **são** os rótulos do veredito: um por rótulo, todos eles e
 * nenhum a mais. A letra repetida no texto se resolve pelo começo de linha ("a)" no meio da frase
 * não é item); se ainda sobrar mais de um, ou faltar um, o texto e o veredito não concordam e a
 * decisão não é nossa.
 */
function runFor(markers: readonly Marker[], labels: readonly string[]): readonly Marker[] | null {
  const letters = markers.filter((marker) => marker.kind === "letter");
  const pick = (candidates: readonly Marker[]): readonly Marker[] | null => {
    const run: Marker[] = [];
    for (const [index, label] of labels.entries()) {
      const found = candidates.filter((marker) => letterOf(marker) === label);
      if (found.length !== 1 || found[0] === undefined) return null;
      run[index] = found[0];
    }
    const extra = candidates.filter((marker) => marker.rank <= labels.length && !run.includes(marker));
    return extra.length === 0 ? run : null;
  };
  return pick(letters) ?? pick(letters.filter((marker) => marker.lineStart));
}

/**
 * A decisão de uma lista que o texto não decidiu (`doubtful`), dado o que quem olhou a página disse.
 *
 * Só **escolhe a leitura**: quem divide e quem monta as alternativas são os mesmos passos de
 * `decideSubquestions` — a IA nunca escreve texto da questão. O que não casar (rótulos que o texto
 * não tem, resposta que não é uma letra, nenhuma alternativa certa conhecida) volta como `doubtful`
 * de novo, e `correctUnknown` diz que a alternativa certa não se sabe.
 */
export function decideWithVerdict(
  input: SplitInput,
  verdict: StructureVerdict,
): { readonly decision: SubquestionDecision; readonly correctUnknown: boolean } {
  const refused = (reason: string) => ({ decision: { kind: "doubtful", reason } as const, correctUnknown: false });
  const reading = isQuestionType(input.type) ? subquestionReadingOf(input.type) : undefined;
  if (reading !== "free" || !nonEmpty(input.statementLatex)) return refused("só a discursiva se lê com o veredito");
  if (!contiguousLetters(verdict.labels)) return refused(`os rótulos que a IA viu (${verdict.labels.join(", ")}) não são uma sequência a, b, c…`);

  const prepared = prepare(input.statementLatex);
  const markers = findMarkers(prepared);
  const run = runFor(markers, verdict.labels);
  if (run === null) return refused(`os rótulos que a IA viu (${verdict.labels.join(", ")}) não casam com os marcadores do texto`);

  if (verdict.nature === "subquestions") {
    return { decision: freeSplit(prepared, run, "letter", input), correctUnknown: false };
  }

  // Alternativas: a resposta é uma letra dentro da lista, ou não há resposta.
  const rank = singleLetter(input.answerLatex);
  if (rank === null && nonEmpty(input.answerLatex)) {
    return refused("a IA viu alternativas, mas a resposta não é uma letra");
  }
  if (rank !== null && rank > run.length) {
    return refused(`a resposta é a letra ${String.fromCharCode(96 + rank)}, fora da lista de ${run.length} alternativas`);
  }
  if (run.length < MIN_ALTERNATIVES) return refused(`a IA viu alternativas, mas a lista tem só ${run.length} itens`);
  return { decision: toMultipleChoice(prepared, markers, run, rank ?? 0, input), correctUnknown: rank === null };
}
