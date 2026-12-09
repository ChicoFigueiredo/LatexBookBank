import { planTranscription, transcribeBatches, type ConferDeps, type ConferOptions } from "./confer-publication";
import type { CellTranscriber } from "./ports";
import { reviewLots, type ReviewLot, type Transcription } from "./review";

/**
 * Exporta para a revisão da transcrição o que a IA devolveu para cada item (do cache em disco, quando o
 * transcritor só lê o cache): os pares item + células, em lotes. Não roda o motor nem grava nada.
 */
export async function exportReview(
  deps: Pick<ConferDeps, "store" | "transcriber" | "lease" | "publications">,
  options: Pick<ConferOptions, "publicationId" | "chapter" | "limit" | "batchItems" | "batchChars" | "onProgress"> & {
    /** Só estes itens vão para os lotes (as chamadas à IA seguem as mesmas, para o cache valer). */
    readonly onlyItems?: ReadonlySet<string>;
  },
  lotSize?: number,
): Promise<{ lots: ReviewLot[]; items: number; withoutCells: string[]; problems: readonly string[] }> {
  const log = options.onProgress ?? (() => undefined);
  const { publication, built, batches } = await planTranscription(deps.store, options);
  log(`${built.length} itens em "${publication.title}"`);
  // Item que a IA nunca devolveu não está no cache (só o que deu certo é guardado): fica de fora dos lotes, sem derrubar a exportação.
  const inner = deps.transcriber;
  const tolerant: CellTranscriber = {
    model: inner.model,
    instructionsDigest: inner.instructionsDigest,
    transcribe: async (items, convention, topics) => {
      try {
        return await inner.transcribe(items, convention, topics);
      } catch (error) {
        if (!/Sem resposta no cache/.test(error instanceof Error ? error.message : String(error))) throw error;
        return { parsed: { items: [], problems: items.map((i) => `${i.id}: sem resposta no cache`) }, cached: true, elapsedMs: 0 };
      }
    },
  };
  const transcribed = await transcribeBatches({ ...deps, transcriber: tolerant }, publication, batches, log);
  const transcriptions: Transcription[] = [];
  const withoutCells: string[] = [];
  for (const b of built) {
    if (options.onlyItems !== undefined && !options.onlyItems.has(b.item.id)) continue;
    const found = transcribed.cellsByItem.get(b.item.id);
    if (found === undefined) withoutCells.push(b.item.id);
    else transcriptions.push({ item: b.item, cells: found.celulas });
  }
  return { lots: reviewLots(transcriptions, lotSize), items: transcriptions.length, withoutCells, problems: transcribed.problems };
}
