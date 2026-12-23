import type { Expected } from "./cell";
import type { EngineResult } from "./engine";
import { evaluate, isFunctionName, normalizeMath } from "./numeric-eval";
import { dimensionOf, splitUnit } from "./numeric-units";

/**
 * A segunda leitura de um `falhou` do motor: a Saída e a resposta do livro que são o mesmo número
 * escrito de outro jeito (diagnóstico de 23/12/2026 sobre 8.442 falhas). Só transforma `falhou` em `ok`,
 * e diz por qual regra. Desigualdade, ±, várias soluções e expressão com variável livre ficam de fora,
 * assim como a comparação de expressões em pontos sorteados (só com pontos positivos ela aceitaria
 * `|x|` por `x`).
 */

export type Rule = "A1" | "A2" | "B1" | "B3" | "C1" | "C2" | "F";

const LABELS: Readonly<Record<Rule, string>> = {
  A1: "bate: mesmo número, unidade só de um lado",
  A2: "bate: mesmo valor, outra escrita",
  B1: "bate por arredondamento",
  B3: "bate por arredondamento",
  C1: "bate por conversão de unidade",
  C2: "bate por conversão de unidade e arredondamento",
  F: "bate: proposição numérica",
};

export interface RuleMatch {
  readonly rule: Rule;
}

export interface RuleInput {
  /** A fonte unicode que foi ao motor. */
  readonly source: string;
  readonly expected: Expected;
  /** A Saída unicode do motor. */
  readonly output: string;
}

const UNREADABLE = /^(Erro|inv[aá]lida)/;
/** O `=` que afirma ou mostra o resultado; `:=`, `<=`, `>=` e `!=` não contam. */
const EQUALS = /:=|≈|≅|(?<![<>!:])=/;
const CONDITION = /\s*\((?:se|para|válido)(?![\p{L}\p{N}_]).*\)\s*$/u;
const ENGINE_TAG = /\s*\[[^\]]*(cobertura|indefinido|inconclusivo)[^\]]*\]\s*/g;

/** A parte depois do último `=` ou `≈`, sem as condições e os avisos do motor. */
const resultSide = (text: string): string =>
  (
    text.trim().replace(CONDITION, "").replace(ENGINE_TAG, "").split(EQUALS).at(-1) as string
  ).trim();

const close = (a: number, b: number, tolerance = 1e-9): boolean =>
  Math.abs(b) > 1e-6
    ? Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b))
    : Math.abs(a - b) <= tolerance * Math.abs(b) + 1e-300;

/** De um número impresso: quanto vale a última casa e quantos algarismos significativos ele tem. */
function lastPlace(text: string): { readonly unit: number; readonly digits: number } | null {
  const match =
    /^\s*[-+]?\s*(\d+)(?:[.,](\d+))?\s*(?:(?:\*|x)?\s*10\s*\^\s*\(?\s*([-+]?\d+)\s*\)?)?\s*$/.exec(
      text,
    );
  if (match === null) return null;
  const [, whole = "", decimals = "", exponent = "0"] = match;
  return {
    unit: 10 ** (Number(exponent) - decimals.length),
    digits: (whole + decimals).replace(/^0+/, "").length,
  };
}

/** As pontas de cada lado do `=` fora de parênteses. */
function equationSides(source: string): string[] {
  const sides = [""];
  let depth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i] as string;
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    if (depth === 0 && char === "=" && !":<>!".includes(source[i - 1] ?? " ")) sides.push("");
    else sides[sides.length - 1] += char;
  }
  return sides.map((side) => side.trim());
}

/** Um nome (ou produto de nomes), sem conta: `x`, `m_π c^2`, `f'(2)`. */
function isNameOnly(side: string): boolean {
  const name = /([\p{L}∂∆Δ]+(?:_[\p{L}\p{N}_]+)?)'*(?:\^\(?-?\d+\)?)?(?:\([^()+\-*/;=]*\))?/gu;
  let called = false;
  const rest = side.replace(name, (_, word: string) => {
    called ||= isFunctionName(word);
    return "";
  });
  return !called && /^[\s*]*$/.test(rest) && /\p{L}/u.test(side);
}

/** A célula que só escreve a resposta (`x = 3`, `m c² = 139 MeV`): não há conta que confirme nada. */
function onlyStates(source: string): boolean {
  const sides = equationSides(normalizeMath(source));
  if (sides.length !== 2) return false;
  const [left, right] = sides as [string, string];
  const literal = (side: string): boolean => lastPlace(splitUnit(side).head) !== null;
  return (isNameOnly(left) && literal(right)) || (isNameOnly(right) && literal(left));
}

/** `x = -1 ou x = 1`, `x = -1, x = 1`, `x = 1 e y = 2`; a cadeia `M = N m e N m = 46` é uma só. */
function hasManyAnswers(output: string): boolean {
  if (/[;{}]|,\s|(?<![\p{L}])ou(?![\p{L}])/u.test(output)) return true;
  const parts = output.split(/\s+e\s+/).map((part) => part.split(EQUALS).map((s) => s.trim()));
  return parts.some((part, i) => i > 0 && part[0] !== parts[i - 1]?.at(-1));
}

interface Reading {
  readonly text: string;
  readonly value: number;
  readonly unit: string;
}

/** Lê a expressão sem a unidade; se não der, o texto inteiro (a "unidade" era parte da conta). */
function read(side: string): Reading | null {
  const { head, unit } = splitUnit(side);
  for (const [text, kept] of [
    [head, unit],
    [side, ""],
  ] as const) {
    const found = evaluate(text);
    if (found !== null)
      return found.variables.size === 0 ? { text, value: found.value, unit: kept } : null;
  }
  return null;
}

function matchValue(expected: string, output: string): Rule | null {
  const book = normalizeMath(expected);
  // A condição só sai quando é o fim da Saída: com um aviso depois dela, a célula fica de fora.
  const engine = normalizeMath(output).replace(CONDITION, "");
  if (
    /[;±∓]|[≠<>≤≥∨∧,]\s| ou /.test(book) ||
    /[;≠<>≤≥∨∧±∓]/.test(engine) ||
    hasManyAnswers(engine.replace(ENGINE_TAG, ""))
  )
    return null;

  const e = read(resultSide(book));
  const o = read(resultSide(engine).replace(/\s*\[[A-Za-z]+\]\s*$/, ""));
  if (e === null || o === null) return null;
  const a = o.value;
  const b = e.value;
  const bookUnit = e.unit ? dimensionOf(e.unit) : null;
  const engineUnit = o.unit ? dimensionOf(o.unit) : null;

  let sameScale = true;
  if (e.unit && o.unit) {
    if (bookUnit === null || engineUnit === null || bookUnit.dimension !== engineUnit.dimension)
      return null;
    sameScale = Math.abs(bookUnit.factor / engineUnit.factor - 1) < 1e-12;
  }

  const printed = lastPlace(e.text);
  const within = (x: number, place: number, limit: number): boolean =>
    b !== 0 &&
    Math.abs(x - b) <= 0.5 * place * (1 + 1e-9) &&
    Math.abs(x - b) <= limit * Math.abs(b);
  const rounds = (x: number): boolean =>
    printed !== null && printed.digits >= 2 && within(x, printed.unit, 0.02);

  if (sameScale) {
    if (close(a, b)) return Boolean(e.unit) === Boolean(o.unit) ? "A2" : "A1";
    if (rounds(a)) return "B1";
    if (printed?.digits === 1 && within(a, printed.unit, 0.02)) return "B1";
    // Inteiro terminado em zero (`1560`): a última casa impressa é a última que não é zero.
    const integer = e.text.trim();
    if (
      printed !== null &&
      !/[.,]|10\s*\^/.test(integer) &&
      integer.endsWith("0") &&
      Math.abs(b) >= 100
    ) {
      const significant = integer.replace(/0+$/, "");
      const zeros = integer.length - significant.length;
      if (significant.replace(/^-+/, "").length >= 2 && within(a, 10 ** zeros, 0.005)) return "B3";
    }
  }

  // Conversão de unidade: o livro imprime em kV, mT, pF…; o motor responde no SI.
  if (e.unit && bookUnit !== null && Math.abs(bookUnit.factor - 1) > 1e-12) {
    const converted = (a * (engineUnit?.factor ?? 1)) / bookUnit.factor;
    if (close(converted, b)) return "C1";
    if (rounds(converted)) return "C2";
  }
  return null;
}

/** A proposição sem letra solta que o motor devolveu sem decidir; identidade com letra só confirma um V. */
function matchTruth(truth: "V" | "F", output: string): Rule | null {
  const proposition = output.trim().replace(/\s*\((?:se|para)(?![\p{L}\p{N}_]).*\)\s*$/u, "");
  if (/\[(indefinido|inconclusivo)|[∀∃∧∨→↔¬∈±∓]/.test(proposition)) return null;
  const parts = normalizeMath(proposition).split(/(≠|≤|≥|<=|>=|!=|=|<|>)/);
  if (parts.length !== 3) return null;
  const [left, operator, right] = parts as [string, string, string];

  const holds: boolean[] = [];
  for (let point = 0; point < 4; point += 1) {
    const values = new Map<string, number>();
    const valueOf = (name: string): number => {
      let value = values.get(name);
      if (value === undefined) {
        // Pontos fixos e espalhados em (1,1; 1,9): o mesmo resultado em toda rodada.
        value = 1.1 + 0.8 * (((values.size + 1) * 0.6180339887 + (point + 1) * 0.4142135624) % 1);
        values.set(name, value);
      }
      return value;
    };
    const l = evaluate(left.trim(), valueOf);
    const r = evaluate(right.trim(), valueOf);
    if (l === null || r === null) return null;
    // Com letra solta, só a igualdade que confirma um V; e nunca com módulo, porque os pontos são positivos.
    if (values.size > 0 && (truth !== "V" || operator !== "=" || /abs|\|/.test(proposition)))
      return null;
    const a = l.value;
    const b = r.value;
    const equal = close(a, b, 1e-10);
    if (operator === "=") holds.push(equal);
    else if (operator === "≠" || operator === "!=") holds.push(!equal);
    else if (operator === "<") holds.push(a < b && !equal);
    else if (operator === ">") holds.push(a > b && !equal);
    else if (operator === "≤" || operator === "<=") holds.push(a <= b || equal);
    else holds.push(a >= b || equal);
  }
  const wanted = truth === "V";
  return holds.every((h) => h === wanted) ? "F" : null;
}

/** A regra que aceita a célula, ou `null`. */
export function matchByRules({ source, expected, output }: RuleInput): RuleMatch | null {
  if (!output || UNREADABLE.test(output) || expected.tipo === "nao_proposicao") return null;
  let rule: Rule | null;
  if (expected.tipo === "verdade") rule = matchTruth(expected.valor, output);
  else rule = onlyStates(source) ? null : matchValue(expected.valor, output);
  return rule === null ? null : { rule };
}

/** O resultado do motor depois das regras: o `falhou` aceito vira `ok`, com a regra nas notas. */
export function applyNumericRules(result: EngineResult, source: string): EngineResult {
  if (result.veredito !== "falhou" || result.esperado === null || result.saida_unicode === null)
    return result;
  const match = matchByRules({ source, expected: result.esperado, output: result.saida_unicode });
  if (match === null) return result;
  return {
    ...result,
    veredito: "ok",
    notas: [...result.notas, `${LABELS[match.rule]} (regra ${match.rule})`],
  };
}

/** O "bate por arredondamento" guardado nas notas da célula; `null` quando o veredito é só do motor. */
export function ruleMatchOfNotes(notes: readonly string[]): string | null {
  for (const note of notes) {
    const match = /^(bate.*) \(regra (?:A1|A2|B1|B3|C1|C2|F)\)$/.exec(note);
    if (match !== null) return match[1] as string;
  }
  return null;
}
