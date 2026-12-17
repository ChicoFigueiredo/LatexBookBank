import type { Tx } from "@infrastructure/database/sqlite/transaction";
import type { NodeAnchorLink } from "@modules/assets/domain/node-anchors";
import { assetLatexName } from "@modules/assets/domain/asset-latex-name";
import { COPIED_SOLUTION_ANCHOR, type ResolutionPlan } from "@modules/scan/domain/anpec-resolucoes";

/**
 * A parte de banco da cópia de resoluções dos livros para as provas ANPEC (ADR 0025): as âncoras `SOLUTION` para a página do
 * PDF do livro (como a aprovação cruzada do livro de resoluções faz, ADR 0013: a âncora é do livro, o nó que a recebe é de
 * outra publicação) e o reaproveitamento das figuras do livro citadas no texto copiado.
 */
export const COPY_EXTRACTION_METHOD = "copia:anpec-resolucoes@1";

/** Cria as âncoras SOLUTION do plano (uma por região do livro) e devolve as ligações para o nó. */
export async function createSolutionAnchors(tx: Tx, plan: ResolutionPlan, chave: string): Promise<NodeAnchorLink[]> {
  const links: NodeAnchorLink[] = [];
  for (const anchor of plan.anchors) {
    const row = await tx.sourceAnchor.create({
      data: {
        publicationId: anchor.publicacao,
        sourceAssetId: anchor.ativo,
        pageNumber: anchor.pagina,
        xNormalized: anchor.x,
        yNormalized: anchor.y,
        widthNormalized: anchor.w,
        heightNormalized: anchor.h,
        sourceText: plan.blocks.join("\n\n").slice(0, 20_000),
        extractionMethod: COPY_EXTRACTION_METHOD,
        extractionModel: "cópia da resolução do livro",
        metadataJson: JSON.stringify({ itemKey: chave, role: "SOLUTION", resolucaoCopiada: true }),
      },
      select: { id: true },
    });
    links.push({ sourceAnchorId: row.id, role: "SOLUTION" });
  }
  return links;
}

/** Tira do nó as âncoras SOLUTION que uma cópia anterior criou (a de livro de resoluções, outra marca, fica). */
export async function removeCopiedSolutionAnchors(tx: Tx, nodeId: string): Promise<number> {
  const links = await tx.documentNodeAnchor.findMany({
    where: { documentNodeId: nodeId, role: "SOLUTION", sourceAnchor: { metadataJson: { contains: COPIED_SOLUTION_ANCHOR } } },
    select: { sourceAnchorId: true },
  });
  if (links.length === 0) return 0;
  const ids = links.map((link) => link.sourceAnchorId);
  await tx.documentNodeAnchor.deleteMany({ where: { documentNodeId: nodeId, sourceAnchorId: { in: ids } } });
  await tx.sourceAnchor.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}

/**
 * Cada figura que o texto copiado cita ganha, na questão que recebeu o texto, uma referência ao MESMO arquivo do livro (o
 * storage guarda o objeto uma vez; a tabela guarda referências, #156). Devolve os nomes que não achou no livro.
 */
export async function reuseBookFigures(
  tx: Tx,
  input: { readonly workspaceId: string; /** A publicação que recebe o texto (a prova): a referência passa a ser dela. */ readonly publicationId: string; readonly questionId: string; readonly figures: ResolutionPlan["figures"] },
): Promise<string[]> {
  const missing: string[] = [];
  for (const figure of input.figures) {
    const candidates = await tx.asset.findMany({
      where: { publicationId: figure.publicacaoId, kind: "CROP" },
      select: { id: true, kind: true, storageKey: true, mimeType: true, originalFilename: true, sha256: true, sizeBytes: true, width: true, height: true, metadataJson: true },
    });
    const source = candidates.find((asset) => assetLatexName(asset) === figure.name);
    if (!source) {
      missing.push(figure.name);
      continue;
    }
    const already = await tx.asset.findFirst({
      where: { questionId: input.questionId, sha256: source.sha256, originalFilename: source.originalFilename },
      select: { id: true },
    });
    if (already) continue;
    await tx.asset.create({
      data: {
        workspaceId: input.workspaceId,
        publicationId: input.publicationId,
        questionId: input.questionId,
        kind: source.kind,
        storageKey: source.storageKey,
        mimeType: source.mimeType,
        originalFilename: source.originalFilename,
        sha256: source.sha256,
        sizeBytes: source.sizeBytes,
        width: source.width,
        height: source.height,
        metadataJson: source.metadataJson,
      },
    });
  }
  return missing;
}
