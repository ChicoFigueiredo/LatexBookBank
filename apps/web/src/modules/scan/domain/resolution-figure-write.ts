import { figureEnvironment } from "./approval-latex";
import { hasResolutionMark, joinResolution, RESOLUTION_MARK } from "./resolution-write";

/**
 * Como a figura de uma resolução entra no texto da Resolução da questão, depois que o livro de
 * resoluções já a escreveu (ADR 0013).
 *
 * A figura vai **dentro do trecho do livro**, depois da marca `% [livro-de-resolucoes]`: no fim da
 * Resolução da subquestão da letra dela, ou — quando a questão guarda o texto inteiro, com as partes
 * "(a)", "(b)" em linhas — no ponto do texto em que a parte dela acaba. Por isso a retirada da
 * importação (`withoutResolution`, que corta da marca em diante) leva a figura junto.
 *
 * Idempotência: cada figura leva uma linha de comentário com a chave dela (`% [figura-do-livro:…]`),
 * e a Resolução que já a tem não recebe de novo. O nome do arquivo não serve de chave: o PDF recortado
 * não sai byte a byte igual de uma execução para a outra, e o nome carrega o hash do conteúdo.
 */

const FIGURE_MARK = "% [figura-do-livro:";

/** A linha-marca de uma figura: `% [figura-do-livro:p51:171:356]`, a chave `FIGURE:p51:171:356` sem o prefixo. */
export const figureMark = (figureKey: string): string => `${FIGURE_MARK}${figureKey.replace(/^FIGURE:/, "")}]`;

export const hasFigureMark = (solutionLatex: string, figureKey: string): boolean => solutionLatex.includes(figureMark(figureKey));

/** O bloco da figura: a marca e o ambiente `figure`, no formato das figuras das questões dos Tomos. */
export function figureBlock(input: { readonly key: string; readonly latexName: string; readonly widthFraction: unknown }): string {
  return `${figureMark(input.key)}\n${figureEnvironment(input.latexName, input.widthFraction)}`;
}

export type FigureWrite =
  | { readonly outcome: "written"; readonly solutionLatex: string }
  | { readonly outcome: "already"; readonly solutionLatex: string }
  /** A Resolução tem texto que não é do livro de resoluções (sem a marca): a figura não se junta a ele. */
  | { readonly outcome: "foreign"; readonly solutionLatex: string };

/** Uma linha que abre uma parte do texto: "(b) …" ou "b) …". */
const PART_LINE = /^\s*(?:\(([a-z])\)|([a-z])\))/;

/**
 * Onde a figura entra no texto de uma Resolução que **não foi repartida em subquestões**: logo antes da
 * primeira parte seguinte à dela — a figura da parte "(b)" vai antes da linha "(c) …" — e, sem letra
 * (a figura vem antes da "(a)"), antes da primeira parte. Sem parte seguinte, o fim do texto.
 * Só olha depois da marca do livro, que é o que o livro de resoluções escreveu.
 */
function insertInPlace(solutionLatex: string, block: string, letter: string | null): string {
  const at = solutionLatex.indexOf(RESOLUTION_MARK);
  const head = solutionLatex.slice(0, at + RESOLUTION_MARK.length);
  const lines = solutionLatex.slice(head.length).split("\n");
  const index = lines.findIndex((line) => {
    const found = PART_LINE.exec(line);
    const part = found?.[1] ?? found?.[2];
    return part !== undefined && (letter === null || part > letter);
  });
  if (index < 0) return `${solutionLatex.trimEnd()}\n\n${block}`;
  const before = lines.slice(0, index).join("\n").trimEnd();
  const after = lines.slice(index).join("\n");
  return `${head}${before}\n\n${block}\n\n${after}`;
}

/**
 * A Resolução depois de receber a figura.
 *
 * - com a marca do livro: o bloco entra no fim do trecho da subquestão (`inChild`) ou, no texto inteiro da
 *   questão, antes da parte seguinte à da figura (`insertInPlace`);
 * - vazia (a parte da resolução que era só o gráfico): nasce com a marca do livro e o bloco;
 * - com texto, mas sem a marca: é de outra origem, e fica como está (`foreign`).
 */
export function writeFigure(
  solutionLatex: string,
  input: { readonly key: string; readonly block: string; readonly letter?: string | null; readonly inChild?: boolean },
): FigureWrite {
  if (hasFigureMark(solutionLatex, input.key)) return { outcome: "already", solutionLatex };
  if (hasResolutionMark(solutionLatex)) {
    const inChild = input.inChild ?? false;
    return {
      outcome: "written",
      solutionLatex: inChild ? `${solutionLatex.trimEnd()}\n\n${input.block}` : insertInPlace(solutionLatex, input.block, input.letter ?? null),
    };
  }
  if (solutionLatex.trim() === "") return { outcome: "written", solutionLatex: joinResolution("", input.block) };
  return { outcome: "foreign", solutionLatex };
}

/** A letra de um rótulo de subquestão `a)`/`(a)`; os numerais e outras formas não têm. */
export const letterOfLabel = (label: string | null): string | null => /^\(?([a-z])\)$/.exec(label?.trim() ?? "")?.[1] ?? null;

export interface FigureTarget {
  readonly nodeId: string;
  readonly questionId: string;
  readonly solutionLatex: string;
  /** `true` quando a Resolução da subquestão recebe a figura, `false` quando é a da questão. */
  readonly inChild: boolean;
}

/**
 * Onde a figura entra: na subquestão da letra em que ela está (se a questão a tem) ou na questão.
 * Sem letra, ou com letra que nenhuma subquestão tem, é a questão — o trecho que vem antes da "(a)".
 */
export function chooseTarget(
  parent: { readonly nodeId: string; readonly questionId: string; readonly solutionLatex: string },
  children: readonly { readonly nodeId: string; readonly questionId: string; readonly label: string | null; readonly solutionLatex: string }[],
  letter: string | null,
): FigureTarget {
  const child = letter === null ? undefined : children.find((entry) => letterOfLabel(entry.label) === letter);
  return child
    ? { nodeId: child.nodeId, questionId: child.questionId, solutionLatex: child.solutionLatex, inChild: true }
    : { ...parent, inChild: false };
}
