import { chapterSample, needsCause } from "../domain/cause-proposal";
import { buildItems, chapterNumber, type BuiltItem, type TreeRow } from "../domain/item";
import { profileOf } from "../domain/numeric-convention";
import type { PanelCell } from "../domain/panel";
import { chapterBoard, type ChapterReviewData } from "../domain/chapter-review";
import { toPanelCell, type PanelDeps } from "./load-panel";

/** A Revisão de fórmulas de um capítulo (ADR 0027): o placar, as divergências e a amostra. Só lê. */

const chaptersOf = (rows: readonly TreeRow[], built: readonly BuiltItem[]) => {
  const titles = new Map<number, string>();
  for (const row of rows) {
    const number = row.kind === "CHAPTER" ? chapterNumber(row.originalLabel) : null;
    if (number !== null) titles.set(number, [row.originalLabel, row.title].filter(Boolean).join(" "));
  }
  return [...new Set(built.map((item) => item.chapter))]
    .sort((a, b) => a - b)
    .map((number) => ({ number, title: titles.get(number) ?? String(number) }));
};

/** `null`: o livro não existe. Capítulo que o livro não tem cai no primeiro. */
export async function loadChapterReview(
  deps: PanelDeps,
  publicationId: string,
  wanted?: number,
): Promise<ChapterReviewData | null> {
  const publication = await deps.publications.loadPublication(publicationId);
  if (publication === null) return null;
  const built = buildItems(publication.rows);
  const chapters = chaptersOf(publication.rows, built);
  const chapter = chapters.find((c) => c.number === wanted)?.number ?? chapters[0]?.number ?? null;
  const items = built.filter((item) => item.chapter === chapter);
  const byNode = new Map(items.map((b) => [b.nodeId, b.item]));

  const stored = chapter === null ? [] : await deps.panel.cellsOfChapter(publicationId, chapter);
  const cells: PanelCell[] = stored.map((cell) => toPanelCell(cell, byNode.get(cell.nodeId)));
  const sample =
    chapter === null
      ? []
      : chapterSample(
          publicationId,
          chapter,
          cells
            .filter((cell) => cell.role === "calculo" && !cell.redo)
            .map((cell) => ({ ...cell, verdict: cell.storedVerdict })),
        ).map((cell) => cell.chave);
  const prefix = chapter === null ? "" : `cap${String(chapter).padStart(2, "0")}-`;
  const errata = (await deps.panel.errataOfPublication(publicationId)).filter((note) =>
    note.chave.startsWith(prefix),
  );
  const transcribed = await deps.panel.transcribedNodes(publicationId);

  return {
    title: publication.title,
    convention: publication.convention,
    profile: profileOf(publication.convention),
    area: (await deps.areaOf?.(publicationId)) ?? null,
    chapters,
    chapter,
    cells,
    errata,
    sample,
    divergent: cells
      .filter((c) => c.role === "calculo" && needsCause({ ...c, verdict: c.storedVerdict }))
      .map((c) => c.chave),
    board: chapterBoard(items, transcribed, cells, sample),
  };
}
