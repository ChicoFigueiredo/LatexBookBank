import { buildItems, type MathItem, type TreeRow } from "../domain/item";
import { profileOf } from "../domain/numeric-convention";
import type { PanelCell, PanelData } from "../domain/panel";
import type { PanelStore, StoredPanelCell } from "./panel-ports";
import type { ConferenceStore, LoadedPublication } from "./ports";

export interface PanelDeps {
  readonly publications: Pick<ConferenceStore, "loadPublication">;
  readonly panel: PanelStore;
  /** A área do livro no Math Derive, quando o `publicacoes.json` está à mão. */
  readonly areaOf?: (publicationId: string) => Promise<string | null>;
}

export interface PanelScope {
  readonly publication: LoadedPublication;
  /** O nó aberto e, na questão com subquestões, as filhas. */
  readonly rows: readonly TreeRow[];
  readonly cells: readonly StoredPanelCell[];
}

/** O nó e a descendência que é questão: o corpo de um capítulo não arrasta as questões dele. */
export function scopeRows(rows: readonly TreeRow[], nodeId: string): TreeRow[] {
  const root = rows.find((row) => row.id === nodeId);
  if (root === undefined) return [];
  if (root.kind !== "QUESTION") return [root];
  const found = [root];
  for (let i = 0; i < found.length; i += 1) {
    const parent = found[i] as TreeRow;
    found.push(...rows.filter((row) => row.parentId === parent.id && row.kind === "QUESTION"));
  }
  return found;
}

/** `null`: o livro não existe, ou o nó não é dele. */
export async function panelScope(
  deps: PanelDeps,
  publicationId: string,
  nodeId: string,
): Promise<PanelScope | null> {
  const publication = await deps.publications.loadPublication(publicationId);
  if (publication === null) return null;
  const rows = scopeRows(publication.rows, nodeId);
  if (rows.length === 0) return null;
  return { publication, rows, cells: await deps.panel.cellsOf(rows.map((row) => row.id)) };
}

export function toPanelCell(stored: StoredPanelCell, item: MathItem | undefined): PanelCell {
  const { id: _id, itemHash, itemJson: _item, cellJson: _json, ...cell } = stored;
  return {
    ...cell,
    bookAnswer: item?.resposta ?? item?.resposta_geral ?? "",
    stale: item?.hash !== itemHash,
  };
}

export async function loadPanel(
  deps: PanelDeps,
  publicationId: string,
  nodeId: string,
): Promise<PanelData | null> {
  const scope = await panelScope(deps, publicationId, nodeId);
  if (scope === null) return null;
  const items = new Map(
    buildItems(scope.publication.rows).map((built) => [built.nodeId, built.item]),
  );
  return {
    title: scope.publication.title,
    convention: scope.publication.convention,
    profile: profileOf(scope.publication.convention),
    area: (await deps.areaOf?.(publicationId)) ?? null,
    cells: scope.cells.map((cell) => toPanelCell(cell, items.get(cell.nodeId))),
    errata: await deps.panel.errataOf(scope.rows.map((row) => row.id)),
  };
}
