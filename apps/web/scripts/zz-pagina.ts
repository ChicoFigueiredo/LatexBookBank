// Despeja páginas no modelo do app: bun --conditions=react-server run scripts/zz-pagina.ts <pdf> <p1> [p2] [raw]
import { readFileSync } from "node:fs";
import { buildLinesWith } from "@modules/scan/domain/page";
import { PdfjsDocumentReader } from "@modules/scan/infrastructure/pdfjs-document-reader";

const [PDF, A, B, RAW] = process.argv.slice(2);
const from = Number(A), to = Number(B ?? A);
const pdf = await new PdfjsDocumentReader().open(new Uint8Array(readFileSync(PDF!)));
for (let n = from; n <= to; n++) {
  const raw = await pdf.readPage(n);
  console.log(`=== p${n} ${raw.width}x${raw.height} spans=${raw.spans.length} graphics=${raw.graphics.map((g) => `${g.kind}[${g.x0.toFixed(0)},${g.y0.toFixed(0)},${g.x1.toFixed(0)},${g.y1.toFixed(0)}]`).join(" ")}`);
  if (RAW) {
    for (const s of raw.spans) console.log(`  s x${s.x0.toFixed(1)}-${s.x1.toFixed(1)} b${s.baseline.toFixed(1)} sz${s.size.toFixed(1)} ${s.fontName} ${JSON.stringify(s.text)}`);
    continue;
  }
  const page = buildLinesWith(undefined)(raw);
  for (const l of page.lines) console.log(`  L x${l.x0.toFixed(0)}-${l.x1.toFixed(0)} y${l.y0.toFixed(0)}-${l.y1.toFixed(0)} sz${l.size.toFixed(1)} ${l.bold ? "B" : " "}${l.italic ? "I" : " "} ${JSON.stringify(l.text)}`);
}
await pdf.close();
process.exit(0);
