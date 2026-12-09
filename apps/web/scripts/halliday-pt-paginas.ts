import { readFileSync, writeFileSync } from "node:fs";

import { buildLines, type RawPage } from "../src/modules/scan/domain/page.ts";
import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";

/**
 * Despeja as páginas de um PDF no formato dos fixtures (`tests/fixtures/scan/*.json`) e, com `--linhas`, imprime as linhas
 * que o motor enxerga (x, y, corpo, fonte, texto) — a ferramenta com que se escreve um perfil de livro novo.
 *
 *   bun --conditions=react-server run scripts/halliday-pt-paginas.ts <pdf> <de> <ate> [saida.json] [--linhas]
 */
const [pdf, from, to, out, ...flags] = process.argv.slice(2);
if (!pdf || !from || !to) throw new Error("uso: fis-paginas <pdf> <de> <ate> [saida.json] [--linhas]");
const reader = new PdfjsDocumentReader();
const opened = await reader.open(new Uint8Array(readFileSync(pdf)));
const pages: RawPage[] = [];
for (let n = Number(from); n <= Math.min(Number(to), opened.pageCount); n++) pages.push(await opened.readPage(n));
await opened.close();
if (out && !out.startsWith("--")) writeFileSync(out, JSON.stringify({ pages }));
if ([out, ...flags].includes("--linhas")) {
  for (const raw of pages) {
    const page = buildLines(raw);
    console.log(`=== página ${page.pageNumber} (${Math.round(page.width)}x${Math.round(page.height)})`);
    for (const line of page.lines) console.log(`${String(Math.round(line.x0)).padStart(4)} ${String(Math.round(line.y0)).padStart(4)} ${line.size.toFixed(1).padStart(5)} ${line.text}`);
  }
}
process.exit(0);
