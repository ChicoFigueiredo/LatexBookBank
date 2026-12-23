import { parseProposals, type ProposedFix } from "../domain/cause-proposal";
import { buildItems } from "../domain/item";
import type { CauseStore } from "./cause-ports";
import { questionFieldsOf } from "./export-causes";

/**
 * Religa o `propostas.json` do ajudante às células, como **proposta**: a causa continua sem marca.
 * Célula já marcada por uma pessoa não muda, e item que mudou depois da Conferência fica de fora.
 */

export async function proposeCauses(
  deps: { readonly store: CauseStore; readonly now?: () => Date },
  options: { readonly publicationId: string; readonly json: string; readonly by: string },
): Promise<{ saved: number; problems: string[] }> {
  const { proposals, problems } = parseProposals(options.json);
  const publication = await deps.store.loadPublication(options.publicationId);
  if (publication === null) throw new Error(`Publicação ${options.publicationId} não encontrada`);
  const items = new Map(buildItems(publication.rows).map((b) => [b.nodeId, b.item]));
  const rows = new Map(publication.rows.map((row) => [row.id, row]));
  const cells = new Map((await deps.store.loadCells(options.publicationId)).map((c) => [c.chave, c]));
  const at = (deps.now ?? (() => new Date()))();

  let saved = 0;
  for (const proposal of proposals) {
    const cell = cells.get(proposal.chave);
    if (cell === undefined) {
      problems.push(`${proposal.chave}: célula que não existe neste livro`);
      continue;
    }
    if (cell.cause !== null) {
      problems.push(`${proposal.chave}: já tem causa marcada`);
      continue;
    }
    if (items.get(cell.nodeId)?.hash !== cell.itemHash) {
      problems.push(`${proposal.chave}: o item mudou depois da Conferência`);
      continue;
    }
    let fix: ProposedFix = proposal.correctAnswer !== null ? { respostaCerta: proposal.correctAnswer } : {};
    if (proposal.cause === "CAPTURA" && proposal.correctedText !== null) {
      const fields = questionFieldsOf(rows.get(cell.nodeId));
      if (fields === null) problems.push(`${proposal.chave}: texto de teoria se corrige no editor; guardada sem o texto`);
      else {
        fix = {
          ...fix,
          campo: proposal.field,
          textoCorrigido: proposal.correctedText,
          textoAnterior: fields[proposal.field],
        };
      }
    }
    await deps.store.saveProposal(cell.id, { cause: proposal.cause, reason: proposal.reason, fix, by: options.by }, at);
    saved += 1;
  }
  return { saved, problems };
}
