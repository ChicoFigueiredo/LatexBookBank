import type { CalcCell } from "../domain/cell";
import {
  approximation,
  directComparison,
  firstNumber,
  firstVerdict,
  sameDecimal,
  sealedTrue,
  secondChance,
  settleSecondChance,
  type Verdict,
} from "../domain/comparison";
import type { EngineLine, MathEngine } from "../domain/engine";

/** Uma célula de cálculo pronta para o motor: os números já pela Convenção numérica do livro. */
export interface PreparedCell {
  readonly chave: string;
  readonly cell: CalcCell;
  /** A fórmula como vai ao motor, nas duas escritas. */
  readonly unicode: string;
  readonly latex: string;
  /** O esperado de valor como vai ao motor; `null` quando não há (verdade, não-proposição, nada). */
  readonly expectedSource: string | null;
  /** Números que a convenção do livro não explica: a célula não vai ao motor. */
  readonly ambiguous: readonly string[];
}

export interface CellJudgment {
  readonly chave: string;
  readonly verdict: Verdict;
  readonly unicodeOutput: string | null;
  readonly latexOutput: string | null;
  readonly unicodeSeal: "V" | "F" | null;
  readonly latexSeal: "V" | "F" | null;
  readonly parity: boolean | null;
  readonly notes: readonly string[];
  /** A Saída do esperado no motor, e a pergunta `(Saída) = (esperado)` que ele respondeu. */
  readonly comparison: string | null;
  readonly engineError: boolean;
  readonly engineState: string | null;
  readonly line: EngineLine | null;
}

const byKey = (lines: ReadonlyMap<string, EngineLine>, chave: string): EngineLine | undefined => lines.get(chave);

/**
 * Roda as células e dá o veredito de cada uma, perguntando ao motor tudo o que não for o texto
 * igual. Cada `engine.run` é uma sessão nova: a Saída em Unicode, a em LaTeX (a paridade) e o
 * esperado (a resposta do livro) rodam em sessões separadas, como o Math Derive faz.
 */
export async function judgeCells(
  engine: MathEngine,
  title: string,
  cells: readonly PreparedCell[],
): Promise<Map<string, CellJudgment>> {
  const runnable = cells.filter((c) => c.ambiguous.length === 0);

  const [unicode, latex, expected] = await Promise.all([
    engine.run(title, runnable.map((c) => ({ chave: c.chave, fonte: c.unicode }))),
    engine.run(`${title} (LaTeX)`, runnable.map((c) => ({ chave: c.chave, fonte: c.latex }))),
    engine.run(
      `${title} (esperado)`,
      runnable.flatMap((c) => (c.expectedSource === null ? [] : [{ chave: c.chave, fonte: c.expectedSource }])),
    ),
  ]);

  const verdicts = new Map<string, Verdict>();
  const comparisons = new Map<string, string>();
  const toCompare: PreparedCell[] = [];

  for (const c of runnable) {
    const u = byKey(unicode, c.chave);
    if (u === undefined) {
      verdicts.set(c.chave, "falhou");
      continue;
    }
    const first = firstVerdict(c.cell.esperado, u, byKey(expected, c.chave) ?? null);
    if (first.kind === "final") verdicts.set(c.chave, first.verdict);
    else toCompare.push(c);
  }
  for (const c of cells.filter((x) => x.ambiguous.length > 0)) verdicts.set(c.chave, "falhou");

  // (2) o motor decide `(Saída) = (esperado)`.
  if (toCompare.length > 0) {
    const asked = toCompare.map((c) => ({
      chave: c.chave,
      fonte: directComparison(c.unicode, (byKey(unicode, c.chave) as EngineLine).natural, (byKey(expected, c.chave) as EngineLine).natural),
    }));
    const answers = await engine.run(`${title} (comparação)`, asked);
    for (const c of toCompare) {
      const answer = byKey(answers, c.chave);
      if (answer?.natural) comparisons.set(c.chave, answer.natural);
      verdicts.set(c.chave, sealedTrue(answer) ? "ok" : "falhou");
    }
  }

  const failed = toCompare.filter((c) => verdicts.get(c.chave) === "falhou");

  // (4) esperado decimal com vírgula contra Saída exata: `aproximar`.
  const approx = new Map<string, { target: string; ratio: boolean }>();
  const approxCells: { chave: string; fonte: string }[] = [];
  for (const c of failed) {
    const u = byKey(unicode, c.chave) as EngineLine;
    const expectedValue = c.cell.esperado && "valor" in c.cell.esperado ? c.cell.esperado.valor : "";
    if (u.selo !== null) continue;
    const a = approximation(expectedValue, u.natural);
    if (a === null) continue;
    approxCells.push({ chave: `${c.chave}#v`, fonte: a.fonte });
    approx.set(`${c.chave}#v`, { target: a.target, ratio: false });
    if (a.ratioFonte !== null) {
      approxCells.push({ chave: `${c.chave}#r`, fonte: a.ratioFonte });
      approx.set(`${c.chave}#r`, { target: a.target, ratio: true });
    }
  }
  if (approxCells.length > 0) {
    const answers = await engine.run(`${title} (aproximação)`, approxCells);
    for (const [key, { target }] of approx) {
      const chave = key.slice(0, key.lastIndexOf("#"));
      const got = firstNumber(byKey(answers, key)?.natural ?? "");
      if (got !== null && sameDecimal(got, target) && verdicts.get(chave) === "falhou") {
        verdicts.set(chave, "ok");
        comparisons.set(chave, `aproximado: ${got.replace(".", ",")}`);
      }
    }
  }

  // (3) a segunda chance: `equivalentes(a; b)`.
  const plans = new Map<string, NonNullable<ReturnType<typeof secondChance>>>();
  const secondCells: { chave: string; fonte: string }[] = [];
  for (const c of failed.filter((x) => verdicts.get(x.chave) === "falhou")) {
    const plan = secondChance((byKey(unicode, c.chave) as EngineLine).natural, (byKey(expected, c.chave) as EngineLine).natural);
    if (plan === null) continue;
    plans.set(c.chave, plan);
    if (plan.kind === "par") secondCells.push({ chave: `${c.chave}~par`, fonte: plan.fonte });
    else for (const [i, j, fonte] of plan.pairs) secondCells.push({ chave: `${c.chave}~${i}~${j}`, fonte });
  }
  if (secondCells.length > 0) {
    const answers = await engine.run(`${title} (equivalência)`, secondCells);
    for (const [chave, plan] of plans) {
      const settled = settleSecondChance(plan, (key) => byKey(answers, `${chave}~${key}`));
      if (settled) {
        verdicts.set(chave, "ok");
        comparisons.set(chave, `${comparisons.get(chave) ?? ""}  [equivalentes]`.trim());
      } else if (plan.kind === "par") {
        const natural = byKey(answers, `${chave}~par`)?.natural;
        if (natural) comparisons.set(chave, natural);
      }
    }
  }

  const out = new Map<string, CellJudgment>();
  for (const c of cells) {
    const u = byKey(unicode, c.chave) ?? null;
    const l = byKey(latex, c.chave) ?? null;
    let verdict = verdicts.get(c.chave) ?? "falhou";
    if (verdict === "falhou" && c.cell.suspeita) verdict = "gabarito_suspeito";
    out.set(c.chave, {
      chave: c.chave,
      verdict,
      unicodeOutput: u ? u.natural || u.estado : null,
      latexOutput: l ? l.natural || l.estado : null,
      unicodeSeal: u?.selo ?? null,
      latexSeal: l?.selo ?? null,
      parity: u && l ? u.natural === l.natural && u.selo === l.selo : null,
      notes: [...(u?.notas ?? []), ...(l?.notas ?? [])],
      comparison: comparisons.get(c.chave) ?? null,
      engineError: u?.erro ?? false,
      engineState: u?.estado ?? null,
      line: u,
    });
  }
  return out;
}
