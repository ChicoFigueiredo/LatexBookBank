import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import type { OpenedPdf, PdfDocumentOpener } from "@modules/scan/application/pdf-document";
import type { StorageProvider } from "@/shared/ports/storage-provider";
import { asStorageKey } from "@/shared/ports/storage-provider";

import type { PageCrops, PageImage } from "../application/cause-ports";

const CROP_DPI = 150;
/** A folga em volta da âncora (fração da página): a caixa justa corta o número e a linha vizinha ajuda a ler. */
const MARGIN = 0.015;

/**
 * Os recortes das âncoras do nó e das questões-pai, na ordem de leitura, tirados do PDF de origem
 * de cada âncora. Cada PDF é aberto uma vez.
 */
export class PrismaPageCrops implements PageCrops {
  private readonly opened = new Map<string, Promise<OpenedPdf>>();

  constructor(
    private readonly storage: StorageProvider,
    private readonly opener: PdfDocumentOpener,
  ) {}

  async cropsOf(nodeId: string): Promise<readonly PageImage[]> {
    const chain: string[] = [];
    for (let id: string | null = nodeId; id !== null; ) {
      const node: { parentId: string | null; kind: string } | null = await prisma.documentNode.findUnique({
        where: { id },
        select: { parentId: true, kind: true },
      });
      // Além do próprio nó, só as questões-pai.
      if (node === null || (chain.length > 0 && node.kind !== "QUESTION")) break;
      chain.unshift(id);
      id = node.parentId;
    }

    const out: PageImage[] = [];
    for (const id of chain) {
      const links = await prisma.documentNodeAnchor.findMany({
        where: { documentNodeId: id },
        orderBy: { sortOrder: "asc" },
        select: { role: true, sourceAnchor: true },
      });
      for (const { role, sourceAnchor: a } of links) {
        const x = Math.max(0, a.xNormalized - MARGIN);
        const y = Math.max(0, a.yNormalized - MARGIN);
        const pdf = await this.open(a.sourceAssetId);
        const png = await pdf.renderRegion(
          a.pageNumber,
          {
            x,
            y,
            width: Math.min(1 - x, a.widthNormalized + 2 * MARGIN),
            height: Math.min(1 - y, a.heightNormalized + 2 * MARGIN),
          },
          CROP_DPI,
        );
        out.push({ name: `paginas/p${a.pageNumber}-${role.toLowerCase()}-${a.id}.png`, png });
      }
    }
    return out;
  }

  async close(): Promise<void> {
    for (const pdf of this.opened.values()) await (await pdf).close();
    this.opened.clear();
  }

  private open(assetId: string): Promise<OpenedPdf> {
    let pdf = this.opened.get(assetId);
    if (pdf === undefined) {
      pdf = (async () => {
        const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true } });
        return this.opener.open((await this.storage.get(asStorageKey(asset.storageKey))).content);
      })();
      this.opened.set(assetId, pdf);
    }
    return pdf;
  }
}
