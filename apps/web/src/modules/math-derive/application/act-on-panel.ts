import { isCalc, type MathCell } from "../domain/cell";
import type { EngineResult, Verdict } from "../domain/engine";
import { editedSource, VERDICT_LABELS, type CellEdit } from "../domain/panel";
import { panelScope, type PanelDeps } from "./load-panel";
import { markCauses, type MarkDeps, type MarkOptions, type MarkOutcome } from "./mark-causes";
import type { StoredPanelCell } from "./panel-ports";
import { confirmarCelulas, type SendDeps } from "./send-to-acervo";

/**
 * O que uma pessoa faz no Painel e no Pop-up: confirmar, marcar a causa e guardar a fonte editada.
 * A regra é a das funções de aplicação que já existem (`confirmarCelulas`, `markCauses`); aqui só se
 * confere que as células são mesmo do nó aberto.
 */

export class PanelRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PanelRequestError";
  }
}

export interface ActDeps extends PanelDeps {
  readonly send: () => Promise<SendDeps>;
  readonly mark: MarkDeps;
}

export interface Target {
  readonly publicationId: string;
  readonly nodeId: string;
  readonly by: string;
}

export interface ConfirmOutcome {
  readonly confirmed: number;
  /** Seguem na fila do Acervo de Células. */
  readonly notSent: number;
  readonly errors: readonly string[];
}

async function cellsByKey(
  deps: ActDeps,
  target: Target,
  keys: readonly string[],
): Promise<StoredPanelCell[]> {
  if (!target.by.trim()) throw new PanelRequestError("Diga quem está confirmando ou marcando");
  if (keys.length === 0) throw new PanelRequestError("Nenhuma célula escolhida");
  const scope = await panelScope(deps, target.publicationId, target.nodeId);
  if (scope === null) throw new PanelRequestError("Nó que não é deste livro");
  return keys.map((key) => {
    const cell = scope.cells.find((c) => c.chave === key);
    if (cell === undefined) throw new PanelRequestError(`${key}: célula que não é desta questão`);
    return cell;
  });
}

export async function confirmCells(
  deps: ActDeps,
  target: Target,
  keys: readonly string[],
): Promise<ConfirmOutcome> {
  return confirmFound(deps, await cellsByKey(deps, target, keys), target.by);
}

/** As células de um capítulo, escolhidas pela chave: a tela da Revisão de fórmulas. */
export interface ChapterTarget {
  readonly publicationId: string;
  readonly chapter: number;
  readonly by: string;
}

async function chapterCells(
  deps: ActDeps,
  target: ChapterTarget,
  keys: readonly string[],
): Promise<StoredPanelCell[]> {
  if (!target.by.trim()) throw new PanelRequestError("Diga quem está confirmando ou marcando");
  if (keys.length === 0) throw new PanelRequestError("Nenhuma célula escolhida");
  const cells = new Map(
    (await deps.panel.cellsOfChapter(target.publicationId, target.chapter)).map((c) => [c.chave, c]),
  );
  return keys.map((key) => {
    const cell = cells.get(key);
    if (cell === undefined) throw new PanelRequestError(`${key}: célula que não é deste capítulo`);
    return cell;
  });
}

export async function confirmChapterCells(
  deps: ActDeps,
  target: ChapterTarget,
  keys: readonly string[],
): Promise<ConfirmOutcome> {
  return confirmFound(deps, await chapterCells(deps, target, keys), target.by);
}

export async function markChapterCells(
  deps: ActDeps,
  target: ChapterTarget,
  keys: readonly string[],
  choice: MarkChoice,
): Promise<readonly MarkOutcome[]> {
  await chapterCells(deps, target, keys);
  return markKeys(deps, target, keys, choice);
}

async function confirmFound(
  deps: ActDeps,
  cells: readonly StoredPanelCell[],
  by: string,
): Promise<ConfirmOutcome> {
  const send = await deps.send();
  let confirmed = 0;
  let notSent = 0;
  const errors: string[] = [];
  for (const nodeId of new Set(cells.map((cell) => cell.nodeId))) {
    const positions = cells.filter((c) => c.nodeId === nodeId).map((c) => c.position);
    const result = await confirmarCelulas(send, { nodeId, positions, by });
    confirmed += result.confirmed;
    notSent += result.notSent;
    errors.push(...result.errors);
  }
  // O mesmo aviso vale para o livro inteiro: uma vez só.
  return { confirmed, notSent, errors: [...new Set(errors)] };
}

export type MarkChoice = Pick<
  MarkOptions,
  "cause" | "note" | "correctAnswer" | "confirmTextChanges"
>;

export async function markCells(
  deps: ActDeps,
  target: Target,
  keys: readonly string[],
  choice: MarkChoice,
): Promise<readonly MarkOutcome[]> {
  await cellsByKey(deps, target, keys);
  return markKeys(deps, target, keys, choice);
}

async function markKeys(
  deps: ActDeps,
  target: { readonly publicationId: string; readonly by: string },
  keys: readonly string[],
  choice: MarkChoice,
): Promise<readonly MarkOutcome[]> {
  const report = await markCauses(deps.mark, {
    ...choice,
    publicationId: target.publicationId,
    keys,
    by: target.by,
    apply: true,
  });
  return report.outcomes;
}

export interface SaveInput extends CellEdit {
  readonly chave: string;
  /** A linha que o motor do navegador deu para a fonte editada. */
  readonly result: EngineResult;
}

/** Guardar como Célula Confirmada a fonte que a pessoa editou, com o resultado dela. */
export async function saveEditedCell(
  deps: ActDeps,
  target: Target,
  input: SaveInput,
): Promise<ConfirmOutcome> {
  const [cell] = (await cellsByKey(deps, target, [input.chave])) as [StoredPanelCell];
  const parsed = JSON.parse(cell.cellJson) as MathCell;
  if (!isCalc(parsed)) throw new PanelRequestError("Só célula de cálculo se edita");
  if (
    input.result?.chave !== input.chave ||
    !Object.hasOwn(VERDICT_LABELS, input.result.veredito as Verdict)
  ) {
    throw new PanelRequestError("Rode a célula antes de guardar");
  }
  const scope = await deps.publications.loadPublication(target.publicationId);
  const source = editedSource(input, (scope as NonNullable<typeof scope>).convention);
  if (source.ambiguous.length > 0) {
    throw new PanelRequestError(
      `Número que a convenção do livro não explica: ${source.ambiguous.join(", ")}`,
    );
  }
  if (!source.unicode) throw new PanelRequestError("A fonte está vazia");
  await deps.panel.saveEditedCell({
    id: cell.id,
    // `editada`: a próxima Conferência não troca esta fonte pela da IA.
    cellJson: JSON.stringify({
      ...parsed,
      unicode: source.unicode,
      latex: source.latex,
      editada: true,
    }),
    result: { ...input.result, notas: input.result.notas ?? [] },
    unicode: source.unicode,
    latex: source.latex,
  });
  return confirmCells(deps, target, [input.chave]);
}
