import { planTranscription, transcribeBatches, type ConferDeps, type ConferOptions } from "./confer-publication";
import { reviewLots, type ReviewLot, type Transcription } from "./review";

/**
 * Exporta para a revisão da transcrição o que a IA devolveu para cada item (do cache em disco, quando o
 * transcritor só lê o cache): os pares item + células, em lotes. Não roda o motor nem grava nada.
 */
export async function exportReview(
  deps: Pick<ConferDeps, "store" | "transcriber" | "lease">,
  options: Pick<ConferOptions, "publicationId" | "chapter" | "limit" | "batchItems" | "batchChars" | "onProgress">,
  lotSize?: number,
): Promise<{ lots: ReviewLot[]; items: number; withoutCells: string[]; problems: readonly string[] }> {
  const log = options.onProgress ?? (() => undefined);
  const { publication, built, batches } = await planTranscription(deps.store, options);
  log(`${built.length} itens em "${publication.title}"`);
  const transcribed = await transcribeBatches(deps, publication, batches, log);
  const transcriptions: Transcription[] = [];
  const withoutCells: string[] = [];
  for (const b of built) {
    const found = transcribed.cellsByItem.get(b.item.id);
    if (found === undefined) withoutCells.push(b.item.id);
    else transcriptions.push({ item: b.item, cells: found.celulas });
  }
  return { lots: reviewLots(transcriptions, lotSize), items: transcriptions.length, withoutCells, problems: transcribed.problems };
}
