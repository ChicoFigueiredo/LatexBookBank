import "server-only";

import { storage as storageProvider } from "@infrastructure/composition";
import { PrismaNodeAnchors, type NodeAnchorView } from "@modules/assets/infrastructure/prisma-node-anchors";
import { findAssetContentRef } from "@modules/assets/infrastructure/prisma-provenance-reader";
import type { OpenedPdf } from "@modules/scan/application/pdf-document";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { storageKeyOfAsset } from "@modules/scan/infrastructure/prisma-scan-store";
import { asStorageKey, type StorageProvider } from "@/shared/ports";

/**
 * A imagem do trecho do livro de onde uma questão veio — o que a revisão precisa ver ao lado do
 * texto (ADR 0015).
 *
 * Duas fontes, na ordem: o **recorte** guardado quando a âncora tem um (`cropAssetId`), e, sem ele,
 * a região da página, renderizada do PDF fonte pelo mesmo leitor que o scan usa. A âncora é o dado;
 * a imagem é derivada dela (CONTEXT.md, *Recorte*).
 */

export interface SourceImage {
  readonly anchor: NodeAnchorView;
  readonly data: Uint8Array;
  readonly mimeType: string;
  /** `recorte` quando saiu do que estava guardado; `página` quando foi renderizada do PDF. */
  readonly origin: "recorte" | "página";
}

export interface SourceImages {
  /** Todas as âncoras da questão, mesmo as que não viraram imagem. */
  readonly anchors: readonly NodeAnchorView[];
  readonly images: readonly SourceImage[];
  /** Por que alguma âncora ficou sem imagem. */
  readonly problems: readonly string[];
}

/** Resolução do trecho renderizado: legível para a conferência, sem passar de algumas centenas de KB. */
const RENDER_DPI = 150;
/** Uma questão que passa de várias colunas e páginas não precisa mandar todas ao chat. */
export const MAX_IMAGES = 4;

export async function readSourceImages(
  questionId: string,
  options: { readonly storage?: StorageProvider; readonly maxImages?: number } = {},
): Promise<SourceImages> {
  const storage = options.storage ?? storageProvider();
  const anchors = await new PrismaNodeAnchors().listForQuestion(questionId);
  const images: SourceImage[] = [];
  const problems: string[] = [];

  const opener = new PdfjsDocumentReader();
  const opened = new Map<string, OpenedPdf>();

  try {
    for (const anchor of anchors.slice(0, options.maxImages ?? MAX_IMAGES)) {
      try {
        images.push(await imageOf(anchor, storage, opener, opened));
      } catch (error) {
        problems.push(
          `Página ${anchor.pageNumber}: ${error instanceof Error ? error.message : "não foi possível gerar a imagem."}`,
        );
      }
    }
  } finally {
    for (const pdf of opened.values()) await pdf.close().catch(() => undefined);
  }

  return { anchors, images, problems };
}

async function imageOf(
  anchor: NodeAnchorView,
  storage: StorageProvider,
  opener: PdfjsDocumentReader,
  opened: Map<string, OpenedPdf>,
): Promise<SourceImage> {
  if (anchor.cropAssetId !== null) {
    const ref = await findAssetContentRef(anchor.cropAssetId);
    if (ref !== null) {
      try {
        const stored = await storage.get(asStorageKey(ref.storageKey));
        return { anchor, data: stored.content, mimeType: stored.mimeType, origin: "recorte" };
      } catch {
        // O recorte sumiu do storage (é derivado): a página ainda está lá.
      }
    }
  }

  const key = await storageKeyOfAsset(anchor.sourceAssetId);
  if (key === null) throw new Error("o PDF de origem não está mais no acervo.");

  let pdf = opened.get(anchor.sourceAssetId);
  if (pdf === undefined) {
    const stored = await storage.get(asStorageKey(key));
    pdf = await opener.open(stored.content);
    opened.set(anchor.sourceAssetId, pdf);
  }
  if (anchor.pageNumber < 1 || anchor.pageNumber > pdf.pageCount) {
    throw new Error("a página da âncora não existe no PDF.");
  }

  const data = await pdf.renderRegion(anchor.pageNumber, anchor.box, RENDER_DPI);
  return { anchor, data, mimeType: "image/png", origin: "página" };
}
