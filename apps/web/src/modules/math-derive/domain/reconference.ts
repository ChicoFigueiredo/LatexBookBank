/**
 * Depois de uma correção de captura, sem IA: a célula que já não fala do texto da questão vai para a
 * fila de refazer; as outras só rodam de novo no motor.
 */
import type { MathCell } from "./cell";
import { isCalc } from "./cell";
import type { MathItem } from "./item";
import { normalizeFormula } from "./panel";

type ItemText = Pick<MathItem, "latex" | "enunciado_geral" | "resposta" | "resposta_geral">;

/** Abaixo disso, achar a fórmula no texto é coincidência (`2`, `x`). */
const MIN_VERBATIM = 3;

const MATH = /\$\$([\s\S]+?)\$\$|\$([^$]+?)\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\\begin\{(equation|align|gather|multline|cases|[pbv]?matrix|array)\*?\}([\s\S]+?)\\end\{\5\*?\}/g;

const formulasIn = (text: string): string[] =>
  [...text.matchAll(MATH)]
    .map((found) => normalizeFormula(found[1] ?? found[2] ?? found[3] ?? found[4] ?? found[6] ?? ""))
    .filter((formula) => formula !== "");

/** Sumiu do texto alguma fórmula que estava nele? */
function mathRemoved(before: string, after: string): boolean {
  const left = formulasIn(after);
  return formulasIn(before).some((formula) => {
    const at = left.indexOf(formula);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

/**
 * `written` saiu do texto? A que estava escrita nele como está, basta ver se continua; a que a IA
 * compôs (não dá para achar no texto) cai quando alguma fórmula do texto mudou.
 */
function gone(written: string, before: string, after: string): boolean {
  if (before === after) return false;
  const target = normalizeFormula(written);
  const was = normalizeFormula(before);
  const is = normalizeFormula(after);
  if (target.length >= MIN_VERBATIM && was.includes(target)) return !is.includes(target);
  return mathRemoved(before, after);
}

const join = (...parts: readonly (string | undefined)[]): string => parts.filter(Boolean).join("\n\n");

export function cellIsObsolete(cell: MathCell, before: ItemText, after: ItemText): boolean {
  if (!isCalc(cell)) return false;
  const whole = (item: ItemText) => join(item.enunciado_geral, item.latex, item.resposta_geral, item.resposta);
  if (gone(cell.latex, whole(before), whole(after))) return true;
  const answer = (item: ItemText) => join(item.resposta_geral, item.resposta);
  const [was, is] = [answer(before), answer(after)];
  if (was === is) return false;
  const expected = cell.esperado;
  // V/F e "não é proposição" não se acham no texto: mudou a resposta, refaz.
  if (expected === null) return false;
  if (!("valor" in expected) || expected.tipo === "verdade") return true;
  return gone(expected.latex ?? expected.valor, was, is);
}
