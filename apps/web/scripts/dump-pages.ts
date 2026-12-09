import { readFileSync, writeFileSync } from "node:fs";

import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";

/**
 * Lê as páginas de um PDF como o scan as lê (`RawPage`: trechos com fonte, tamanho e posição) e as grava em JSON.
 * Serve para fixtures de teste e para estudar a camada de OCR de um livro.
 *
 *   bun --conditions=react-server run scripts/dump-pages.ts <pdf> <de> <até> <saida.json>
 */
const [pdf, from, to, out] = process.argv.slice(2);
if (!pdf || !from || !to || !out) throw new Error("uso: dump-pages.ts <pdf> <de> <até> <saida.json>");
const opened = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(pdf)));
const pages = [];
for (let n = Number(from); n <= Number(to); n++) pages.push(await opened.readPage(n));
writeFileSync(out, JSON.stringify(pages));
console.log(`${pages.length} páginas em ${out}`);
process.exit(0);
