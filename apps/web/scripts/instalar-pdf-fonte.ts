import { readFileSync } from "node:fs";
import path from "node:path";

import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";

/**
 * Troca o PDF fonte de um livro por outro arquivo (por exemplo, o das folhas duplas separadas em páginas simples), numa
 * CÓPIA do banco; o PDF de antes vira `SOURCE_PDF_ORIGINAL`. O novo PDF entra SEM o bloco `ocr` no metadado, então um
 * reconhecimento de texto depois (`ocr-publication.ts`) parte dele, e não do arquivo anterior. Uso (de `apps/web`):
 *
 *   DATABASE_URL=file:<cópia> STORAGE_ROOT=<storage> bun --conditions=react-server run scripts/instalar-pdf-fonte.ts \
 *     <publicationId> <arquivo.pdf> "<nota>"
 */
const [publicationId, file, note] = process.argv.slice(2);
if (!publicationId || !file) throw new Error("uso: instalar-pdf-fonte.ts <publicationId> <arquivo.pdf> [nota]");
if (!(process.env["DATABASE_URL"] ?? "").includes("copia")) throw new Error('Só roda numa cópia do banco (o nome precisa ter "copia").');

const ocr = ocrDeps();
const current = await ocr.store.read(publicationId);
if (!current?.source) throw new Error("o livro não tem PDF fonte");
const content = new Uint8Array(readFileSync(file));
const filename = path.basename(file);
const saved = await ocr.storage.put({ workspaceId: current.workspaceId, content, mimeType: "application/pdf", originalFilename: filename });
const swapped = await ocr.store.swapSource({
  publicationId: current.publicationId,
  workspaceId: current.workspaceId,
  expectedSourceAssetId: current.source.assetId,
  originalAssetId: current.source.assetId,
  stored: { storageKey: saved.storageKey, sha256: saved.sha256, sizeBytes: saved.sizeBytes },
  filename,
  metadataJson: JSON.stringify({ fonteTrocada: { anteriorAssetId: current.source.assetId, nota: note ?? "", em: new Date().toISOString() } }),
});
console.log("PDF fonte trocado; asset", swapped.assetId, "anterior", current.source.assetId);
process.exit(0);
