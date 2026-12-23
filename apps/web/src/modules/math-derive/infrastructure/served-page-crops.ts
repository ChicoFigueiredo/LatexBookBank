import "server-only";

import { prisma } from "@infrastructure/database/sqlite/client";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";
import { storage } from "@/infrastructure/composition";

import { PrismaPageCrops } from "./prisma-page-crops";

/**
 * Os recortes servidos à tela. O PDF do livro fica aberto entre um cartão e outro (abrir de novo a
 * cada um é o que custa), e um recorte é desenhado por vez.
 */
let open: { readonly publicationId: string; readonly crops: PrismaPageCrops } | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** `data:` URL de cada recorte; `null` quando o nó não é do livro. */
export async function cropsOfNode(publicationId: string, nodeId: string): Promise<readonly string[] | null> {
  const node = await prisma.documentNode.findFirst({ where: { id: nodeId, publicationId }, select: { id: true } });
  if (node === null) return null;
  const result = queue.then(async () => {
    if (open?.publicationId !== publicationId) {
      await open?.crops.close();
      open = { publicationId, crops: new PrismaPageCrops(storage(), new PdfjsDocumentReader()) };
    }
    const images = await open.crops.cropsOf(nodeId);
    return images.map((image) => `data:image/png;base64,${Buffer.from(image.png).toString("base64")}`);
  });
  queue = result.catch(() => undefined);
  return result;
}
