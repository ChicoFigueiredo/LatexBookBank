import type { Expected } from "./cell";
import type { EngineLine } from "./engine";

/**
 * Como o app decide se a Saída bate com a resposta do livro — **só pelo motor**. O app não calcula
 * nada: monta células que perguntam ao Math Derive (`(Saída) = (esperado)`, `equivalentes(…)`,
 * `aproximar(…)`) e lê o selo que ele devolve. O texto normalizado serve só para o caso trivial de
 * as duas escritas serem a mesma. A ordem é a que o Math Derive usa (ADR 0018):
 *
 *  1. Saída e esperado normalizados como texto: iguais, `ok`;
 *  2. o motor decide `(Saída) = (esperado)` (na primitiva, `equivalente(Saída; esperado; x)`, que
 *     aceita diferença por constante): selo `V` é acerto;
 *  3. o que falhou ganha a segunda chance `equivalentes(a; b)` (entre conjuntos, cada elemento da
 *     Saída tem um equivalente no esperado e vice-versa, com o mesmo número de elementos). Conta só
 *     `≡`: `≢` e `(inconclusivo)` não batem;
 *  4. esperado decimal com vírgula contra uma Saída exata: vale se `aproximar(Saída; casas)` der o
 *     mesmo número.
 *
 * O esperado também roda no motor, numa sessão à parte, antes da comparação.
 */

export type Verdict = "ok" | "falhou" | "sem_gabarito" | "gabarito_suspeito" | "figura";

/** Notas que o motor põe depois da Saída: o selo `   [V]` e a condição `  (se x ≠ 0)`. */
const NOTE = /(\s*\[[^\]]*\]|\s{2,}\(se [^)]*(?:\([^)]*\)[^)]*)*\))\s*$/;

export function stripNotes(text: string): string {
  let current = text.trim();
  for (let guard = 0; guard < 8 && NOTE.test(current); guard += 1) current = current.replace(NOTE, "");
  return current;
}

/** Quebra em `;` fora de parênteses, chaves e colchetes. */
export function elements(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if ("{([".includes(ch)) depth += 1;
    else if ("})]".includes(ch)) depth -= 1;
    if (ch === ";" && depth === 0) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/**
 * A Saída como fonte que o motor relê: sem as notas, e `x = a; x = b` (as soluções de uma equação)
 * como o conjunto `{a; b}`.
 */
export function asSource(natural: string): string {
  const text = stripNotes(natural);
  const parts = elements(text);
  if (parts.length >= 1 && parts.every((p) => /^[a-z]\s*=[^=]/.test(p)) && !/^[a-z](?:\s*,\s*[a-z])+\s*=/.test(text)) {
    return `{${parts.map((p) => p.split("=").slice(1).join("=").trim()).join("; ")}}`;
  }
  return text;
}

/** Texto comparável: sem espaços nem barras; conjunto vira o conjunto dos seus elementos. */
export function normalText(text: string): string {
  let t = stripNotes(text).replace(/[\s ]/g, "").replace(/−/g, "-").replace(/\\/g, "");
  if (t.includes(":=")) t = t.slice(t.indexOf(":=") + 2);
  if (t === "semsolução") t = "∅";
  if (/^[a-z](,[a-z])*=/.test(t) && t.includes(";")) {
    return [...t.split(/;(?=[a-z](?:,[a-z])*=)/)].sort().join("|");
  }
  if (t.startsWith("{") && t.endsWith("}") && !t.includes("|")) {
    return `{${elements(t.slice(1, -1).replace(/,/g, ";")).sort().join(";")}}`;
  }
  return t;
}

/** A variável de uma integral indefinida (`∫ f dx`, `integral(f; x)`), ou `null` se não é uma. */
export function primitiveVariable(source: string): string | null {
  const text = source.trim();
  const fn = /^(?:integral|integrate)\((.*)\)$/s.exec(text);
  if (fn) {
    const parts = elements(fn[1] as string);
    const variable = parts[1];
    return parts.length === 2 && variable !== undefined && /^[A-Za-zα-ωΑ-Ω]\w*$/u.test(variable) ? variable : null;
  }
  const sign = /^∫(?!\s*[_^])(.*)\sd([A-Za-zα-ωΑ-Ω])\s*$/su.exec(text);
  return sign ? (sign[2] as string) : null;
}

export type FirstVerdict =
  | { readonly kind: "final"; readonly verdict: "ok" | "falhou" | "sem_gabarito" }
  | { readonly kind: "compare" };

/**
 * A primeira decisão, sem perguntar nada ao motor além do que já rodou. `g` é o esperado avaliado
 * pelo motor numa sessão à parte (`null` quando não há esperado de valor).
 */
export function firstVerdict(expected: Expected | null, u: EngineLine, g: EngineLine | null): FirstVerdict {
  if (expected === null) return { kind: "final", verdict: "sem_gabarito" };
  if (expected.tipo === "verdade") {
    return { kind: "final", verdict: u.selo === expected.valor ? "ok" : "falhou" };
  }
  if (expected.tipo === "nao_proposicao") {
    return { kind: "final", verdict: u.selo === null && !u.erro ? "ok" : "falhou" };
  }
  if (u.erro || !u.natural) return { kind: "final", verdict: "falhou" };

  const saida = normalText(u.natural);
  if (saida === normalText(expected.valor)) return { kind: "final", verdict: "ok" };
  if (g === null || g.erro || !g.natural) {
    // O motor não lê o esperado: sobra o texto do livro, e o que não bate com ele não se decide.
    return { kind: "final", verdict: "sem_gabarito" };
  }
  if (saida === normalText(g.natural)) return { kind: "final", verdict: "ok" };
  return { kind: "compare" };
}

/** A pergunta ao motor: `(Saída) = (esperado)`, ou a igualdade a menos de constante na primitiva. */
export function directComparison(unicodeSource: string, saida: string, esperado: string): string {
  const a = asSource(saida);
  const b = asSource(esperado);
  const variable = primitiveVariable(unicodeSource);
  return variable ? `equivalente(${a}; ${b}; ${variable})` : `(${a}) = (${b})`;
}

/** O motor selou `V`? */
export const sealedTrue = (line: EngineLine | undefined): boolean => line !== undefined && !line.erro && line.selo === "V";

/** O motor decidiu `equivalentes(a; b)` como `a ≡ b` (nem `≢` nem inconclusivo)? */
export function isEquivalent(line: EngineLine | undefined): boolean {
  if (line === undefined) return false;
  const natural = line.natural;
  return natural.includes("≡") && !natural.includes("≢") && !natural.includes("inconclusivo");
}

export interface PairPlan {
  readonly kind: "par";
  readonly fonte: string;
}

export interface SetPlan {
  readonly kind: "conjunto";
  readonly saida: number;
  readonly esperado: number;
  /** `[i, j, fonte]`: a pergunta sobre o elemento `i` da Saída e o `j` do esperado. */
  readonly pairs: readonly (readonly [number, number, string])[];
}

/** A segunda chance: `equivalentes(a; b)` por par, ou por elemento entre conjuntos. */
export function secondChance(saida: string, esperado: string): PairPlan | SetPlan | null {
  const a = asSource(saida);
  const b = asSource(esperado);
  const isSet = (t: string): boolean => t.startsWith("{") && t.endsWith("}");
  if (!isSet(a) || !isSet(b)) return { kind: "par", fonte: `equivalentes(${a}; ${b})` };

  const ea = elements(a.slice(1, -1));
  const eb = elements(b.slice(1, -1));
  const nested = (x: string): boolean => x.startsWith("{") || x.startsWith("(");
  if (ea.length === 0 || ea.length !== eb.length || [...ea, ...eb].some(nested)) return null;
  const pairs: [number, number, string][] = [];
  ea.forEach((x, i) => eb.forEach((y, j) => pairs.push([i, j, `equivalentes(${x}; ${y})`])));
  return { kind: "conjunto", saida: ea.length, esperado: eb.length, pairs };
}

/** Decide o plano com as respostas do motor, indexadas por `<prefixo><i>~<j>` ou `<prefixo>`. */
export function settleSecondChance(
  plan: PairPlan | SetPlan,
  answer: (key: string) => EngineLine | undefined,
): boolean {
  if (plan.kind === "par") return isEquivalent(answer("par"));
  const eq = (i: number, j: number): boolean => isEquivalent(answer(`${i}~${j}`));
  const range = (n: number): number[] => Array.from({ length: n }, (_, k) => k);
  return (
    range(plan.saida).every((i) => range(plan.esperado).some((j) => eq(i, j))) &&
    range(plan.esperado).every((j) => range(plan.saida).some((i) => eq(i, j)))
  );
}

/** Esperado decimal com vírgula (`0,866`), ou porcentagem (`4,57%`); `null` se não é um. */
const DECIMAL = /^\s*(-?\d+)(?:,(\d+))?\s*(%|[A-Za-zµ°/²³]+)?\s*$/;

export interface Approximation {
  /** O decimal do esperado como `-12.34`, para comparar com a resposta do motor. */
  readonly target: string;
  readonly fonte: string;
  /** Para porcentagem, a razão (`× 100`) também vale. */
  readonly ratioFonte: string | null;
}

export function approximation(esperado: string, saida: string): Approximation | null {
  const match = DECIMAL.exec(esperado);
  if (!match) return null;
  const [, whole, decimals, unit] = match;
  if (decimals === undefined && unit !== "%") return null; // inteiro: a comparação exata já decidiu
  const source = asSource(saida);
  const places = (decimals ?? "").length;
  return {
    target: `${whole}.${decimals ?? "0"}`,
    fonte: `aproximar((${source}); ${places})`,
    ratioFonte: unit === "%" ? `aproximar(((${source}) * 100); ${places})` : null,
  };
}

/** O primeiro número da Saída do `aproximar`, como `-12.34`. */
export function firstNumber(natural: string): string | null {
  const m = /-?\d+(?:,\d+)?/.exec(natural.replace(/−/g, "-"));
  return m ? m[0].replace(",", ".") : null;
}

/** Os mesmos decimais, mesmo com zeros à direita (`0.50` = `0.5`)? */
export function sameDecimal(a: string, b: string): boolean {
  const norm = (x: string): string => {
    const [w, f = ""] = x.split(".");
    const frac = f.replace(/0+$/, "");
    return frac ? `${w}.${frac}` : (w as string);
  };
  return norm(a) === norm(b);
}
