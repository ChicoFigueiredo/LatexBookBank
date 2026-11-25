import type { QuestionLatexBlock } from "./question-latex";
import { inferLabelStyle, projectLabel } from "./subquestion-label";
import { cutLinesAtSubquestionsMark } from "./subquestion-position";

/**
 * A questão-pai compilada com as filhas (ADR 0012).
 *
 * O pai guarda o enunciado comum, e cada subquestão tem texto, resposta e resolução próprios. Na
 * página, as filhas entram **como lista, logo depois do enunciado do pai** (ou no lugar da marca
 * `% [subquestoes]`, quando o enunciado a traz: `subquestion-position.ts`) — antes das alternativas,
 * que na múltipla escolha continuam no pai e citam as subquestões presas pelo numeral. A resolução
 * e a resposta vêm no fim, a do pai primeiro e depois a de cada filha, com o rótulo dela.
 *
 * Genérico sobre o que é uma "questão" de propósito: o preview e a compilação enxergam a questão
 * com formas diferentes (a compilação aceita tipo que o produto não conhece), e a avaliação vai
 * usar esta mesma montagem. Quem chama diz como ler os filhos, o rótulo original e os blocos
 * **próprios** da questão — os que o plugin do tipo monta, sem as filhas. Aqui se decide só onde as
 * filhas entram e com que rótulo.
 *
 * Questão sem filhas devolve exatamente os blocos próprios: o corpo dela não muda um byte.
 */

export interface SubquestionAccess<Q> {
  /** As subquestões diretas, **na ordem dos nós**. */
  children(question: Q): readonly Q[];
  /** O rótulo que o livro imprimiu (`originalLabel` do nó): dele sai o estilo da projeção. */
  originalLabel(question: Q): string | null;
  /** Os blocos do tipo da questão, sem as filhas. */
  blocks(question: Q, includeSolution: boolean): readonly QuestionLatexBlock[];
}

/**
 * A origem dos blocos que vêm das filhas.
 *
 * Não é campo de texto do pai: o diagnóstico que cair aqui não leva o cursor a aba nenhuma, e é
 * isso que a origem diz. Reaproveitar `statementLatex` mandaria a pessoa a uma linha do enunciado
 * do pai que não tem nada a ver com o erro.
 */
export const SUBQUESTIONS_ORIGIN = "subquestions" as const;

/** Os blocos de `blocks()` que são resposta de alguma coisa — o que sobe para o fim do pai. */
const ANSWER_ORIGINS: ReadonlySet<string> = new Set([
  "solutionLatex",
  "answerLatex",
  "complementLatex",
]);

/**
 * A questão e as filhas, em blocos.
 *
 * Com `includeSolution`, a resolução (e a resposta e o complemento) de cada filha vem **depois** da
 * do pai, em ordem, cada uma sob o seu rótulo — e a da neta sob o rótulo da filha e o dela.
 */
export function composeWithSubquestions<Q>(
  question: Q,
  access: SubquestionAccess<Q>,
  includeSolution: boolean,
): readonly QuestionLatexBlock[] {
  const own = access.blocks(question, includeSolution);
  const children = access.children(question);
  if (children.length === 0) return own;

  const blocks = placeList(own, listBlock(children, access));

  if (includeSolution) blocks.push(...answerBlocks(children, access, []));
  return blocks;
}

/**
 * A lista entra no lugar da marca `% [subquestoes]` do enunciado, quando há: o que vem antes dela
 * fica antes e o que vem depois (o fechamento) sai depois da lista, e ainda antes das alternativas.
 * Sem marca, logo depois do enunciado. Plugin sem bloco de enunciado (não há hoje) deixa a lista
 * no começo, que é o lugar menos ruim: o pai sem texto próprio é só o título da lista.
 *
 * O bloco do enunciado se parte em dois, ambos com a origem dele, e a linha da marca some. O
 * segundo começa `index + 1` linhas depois do começo do campo, e `prefixLines` negativo diz isso ao
 * mapa (`locateLatexLine`): o cursor do diagnóstico cai na linha certa do editor.
 */
function placeList(
  own: readonly QuestionLatexBlock[],
  list: QuestionLatexBlock,
): QuestionLatexBlock[] {
  for (const [at, entry] of own.entries()) {
    if (entry.origin !== "statementLatex") continue;
    const cut = cutLinesAtSubquestionsMark(entry.lines);
    if (cut === null) continue;
    const head: QuestionLatexBlock = { ...entry, lines: cut.before };
    const tail: QuestionLatexBlock = {
      origin: entry.origin,
      lines: cut.after,
      prefixLines: entry.prefixLines - (cut.index + 1),
    };
    return [...own.slice(0, at), head, list, tail, ...own.slice(at + 1)];
  }

  const blocks = [...own];
  const statementAt = blocks.findIndex((entry) => entry.origin === "statementLatex");
  blocks.splice(statementAt + 1, 0, list);
  return blocks;
}

/** O rótulo de cada filha, pelo estilo que os rótulos originais do conjunto sugerem. */
function labelsOf<Q>(children: readonly Q[], access: SubquestionAccess<Q>): readonly string[] {
  const style = inferLabelStyle(children.map((child) => access.originalLabel(child)));
  return children.map((_, index) => projectLabel(index, style));
}

function listBlock<Q>(children: readonly Q[], access: SubquestionAccess<Q>): QuestionLatexBlock {
  const labels = labelsOf(children, access);
  const lines: string[] = ["\\begin{enumerate}[itemsep=2pt, topsep=4pt]"];

  children.forEach((child, index) => {
    // A filha pode ter filhas: a montagem é a mesma, e a lista dela entra dentro do `\item`.
    const body = composeWithSubquestions(child, access, false).flatMap((entry) => entry.lines);
    const [first = "", ...rest] = body;
    // O rótulo entre chaves: `\item[a]]` não fecha, e um `]` pode vir do estilo do livro (`[a]`).
    lines.push(`  \\item[{${labels[index]}}] ${first}`.trimEnd(), ...rest);
  });

  lines.push("\\end{enumerate}");
  return { origin: SUBQUESTIONS_ORIGIN, lines, prefixLines: 0 };
}

/** A resposta de cada filha, sob o rótulo dela; o caminho (`II. a)`) junta os níveis. */
function answerBlocks<Q>(
  children: readonly Q[],
  access: SubquestionAccess<Q>,
  path: readonly string[],
): QuestionLatexBlock[] {
  const labels = labelsOf(children, access);
  const out: QuestionLatexBlock[] = [];

  children.forEach((child, index) => {
    const here = [...path, labels[index] ?? ""];
    const own = access.blocks(child, true).filter((entry) => ANSWER_ORIGINS.has(entry.origin));
    const nested = answerBlocks(access.children(child), access, here);

    // Título só para quem tem o que dizer: a filha cujo conteúdo é só o das filhas dela não ganha
    // um "I." solto antes do "I. a)".
    if (own.length > 0) {
      out.push({
        origin: SUBQUESTIONS_ORIGIN,
        lines: ["", "\\medskip", `\\textbf{${here.join(" ")}}`],
        prefixLines: 0,
      });
      for (const entry of own) {
        out.push({ origin: SUBQUESTIONS_ORIGIN, lines: entry.lines, prefixLines: 0 });
      }
    }
    out.push(...nested);
  });

  return out;
}
