import { readFileSync } from "node:fs";

import { buildLines } from "../src/modules/scan/domain/page.ts";
import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";

/**
 * Imprime as LINHAS que o scan monta de um PDF (corpo, x, y, negrito/itálico, texto): é o que um perfil de captura enxerga.
 *
 *   bun --conditions=react-server run scripts/dump-linhas.ts <pdf> <de> <até>
 */
const [pdf, from, to] = process.argv.slice(2);
if (!pdf || !from || !to) throw new Error("uso: dump-linhas.ts <pdf> <de> <até>");
const opened = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(pdf)));
for (let n = Number(from); n <= Number(to); n++) {
  const page = buildLines(await opened.readPage(n));
  console.log(`=== p${n} ${Math.round(page.width)}x${Math.round(page.height)}`);
  for (const line of page.lines) {
    const flags = `${line.bold ? "B" : "-"}${line.italic ? "I" : "-"}`;
    console.log(`${line.size.toFixed(1).padStart(5)} x${Math.round(line.x0).toString().padStart(3)} y${Math.round(line.y0).toString().padStart(3)} ${flags} ${line.text.slice(0, 110)}`);
  }
}
process.exit(0);
