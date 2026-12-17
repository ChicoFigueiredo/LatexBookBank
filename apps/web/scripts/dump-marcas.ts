import { readFileSync } from "node:fs";

import { HILL_MARKS, MADDALA_MARKS, marginMarkGraphics } from "../src/modules/scan/domain/margin-marks.ts";
import { PdfjsDocumentReader } from "../src/modules/scan/infrastructure/pdfjs-document-reader.ts";

/** Imprime as marcas de número na margem que `marginMarkGraphics` acha (bun --conditions=react-server run scripts/dump-marcas.ts <pdf> <de> <até> [dpi] [hill|maddala]). */
const [pdf, from, to, dpi, book] = process.argv.slice(2);
if (!pdf || !from || !to) throw new Error("uso: dump-marcas.ts <pdf> <de> <até> [dpi]");
const opened = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(pdf)));
for (let n = Number(from); n <= Number(to); n++) {
  const raw = await opened.readPage(n);
  const pixels = await opened.readPixels!(n, Number(dpi ?? 100));
  const marks = marginMarkGraphics(pixels, raw, book === "maddala" ? MADDALA_MARKS : HILL_MARKS);
  console.log(`p${n}: ${marks.length} marcas`, marks.map((m) => `x${Math.round(m.x0)}-${Math.round(m.x1)} y${Math.round(m.y0)}`).join("  "));
}
process.exit(0);
