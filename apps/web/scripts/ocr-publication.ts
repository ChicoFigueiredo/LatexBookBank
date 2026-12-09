import { ocrDeps } from "../src/modules/ocr/infrastructure/ocr-deps.ts";
import { startOcr } from "../src/modules/ocr/application/recognize-publication.ts";

/**
 * Reconhece o texto (OCR, ADR 0014) de um livro só imagem, numa CÓPIA do banco: troca o PDF fonte pela versão
 * pesquisável e guarda o original. Uso (de `apps/web`):
 *
 *   DATABASE_URL=file:<cópia> STORAGE_ROOT=<storage> OCR_TESSDATA_DIR=… \
 *     bun --conditions=react-server run scripts/ocr-publication.ts <publicationId> [idiomas]
 */
const [publicationId, languages] = process.argv.slice(2);
if (!publicationId) throw new Error("uso: ocr-publication.ts <publicationId> [idiomas]");
if (!(process.env["DATABASE_URL"] ?? "").includes("copia")) throw new Error('Só roda numa cópia do banco (o nome precisa ter "copia").');

const deps = ocrDeps();
const { job } = await startOcr(deps, { publicationId, ...(languages ? { languages } : {}) });
console.log(new Date().toISOString().slice(11, 19), "OCR iniciado", job.state);
let last = "";
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 15000));
  const now = deps.jobs.get(publicationId);
  const line = JSON.stringify(now);
  if (line !== last) console.log(new Date().toISOString().slice(11, 19), line);
  last = line;
  if (!now || now.state === "DONE" || now.state === "FAILED" || now.state === "CANCELLED") break;
}
process.exit(0);
